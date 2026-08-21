import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import type { Pool } from 'pg';
import {
  ResyncRequestSchema,
  SetStateRequestSchema,
  type EntityExtractedEvent,
  type IncidentStateEvent,
  type MatchHistoricalEvent,
  type ServerEvent,
  type SetStateRequest,
  type TranscriptSegmentEvent,
} from '@clausetrace/shared';
import { readSegmentsAfter } from '../db/segments.js';

const REPLAY_LIMIT = 300;

/**
 * The context a reconnecting client needs before the transcript means anything.
 * Sent whole regardless of `lastSeq`: it is bounded by the incident rather than by
 * the length of the call, and every piece is an upsert or a replace on the client,
 * so sending it again is free — while sending it conditionally would mean a second,
 * subtler correctness argument for the case where the client already has some of it.
 */
export interface IncidentSnapshot {
  state: IncidentStateEvent | null;
  entities: EntityExtractedEvent[];
  matches: MatchHistoricalEvent | null;
}

export interface GatewayDeps {
  pool: Pool;
  /** Called with an incident id whenever a client subscribes or resyncs. */
  onSubscribe?: (incidentId: string) => void;
  /** Persists and broadcasts the change. Throwing rejects it for that one client. */
  onSetState?: (req: SetStateRequest) => Promise<void>;
  snapshot?: (incidentId: string) => Promise<IncidentSnapshot>;
  /**
   * Whether this client may touch this incident. The socket is the other door into an
   * incident, and an api that scopes its http endpoints and not this one is not
   * scoped. Absent means development: everything is permitted.
   */
  authorise?: (incidentId: string, token: string | null) => Promise<boolean>;
}

export interface Gateway {
  io: Server;
  /**
   * Sends any server event on the channel named by its `type`. The client listens
   * per channel and parses through the shared union, so an event delivered on the
   * wrong channel would be dropped at the schema boundary without a word.
   */
  broadcast(event: ServerEvent): void;
  close(): Promise<void>;
}

export function attachGateway(httpServer: HttpServer, deps: GatewayDeps): Gateway {
  // Defaults are a 25 s ping every 20 s of grace, so a client whose network dies
  // keeps showing "Live" for the better part of a minute. The status pill is a truth
  // claim about whether the room is still receiving context, and 45 s of a confident
  // lie during an incident is worse than a brief flicker of "Offline".
  const io = new Server(httpServer, {
    cors: { origin: '*' },
    pingInterval: 10_000,
    pingTimeout: 5_000,
  });

  io.on('connection', (socket) => {
    // socket.io carries auth in the handshake rather than a header, and a browser
    // cannot set headers on a websocket.
    const token =
      typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : null;

    const permitted = async (incidentId: string): Promise<boolean> => {
      if (deps.authorise === undefined) return true;
      try {
        return await deps.authorise(incidentId, token);
      } catch {
        // A failed check is a refusal. Failing open here would make an outage in the
        // auth path into a tenancy breach.
        return false;
      }
    };

    socket.on('incident:subscribe', (payload: unknown) => {
      const parsed = ResyncRequestSchema.safeParse({
        incidentId: (payload as { incidentId?: unknown })?.incidentId,
        lastSeq: null,
      });
      if (!parsed.success) {
        socket.emit('incident:error', { error: 'invalid_subscribe' });
        return;
      }
      void (async () => {
        if (!(await permitted(parsed.data.incidentId))) {
          socket.emit('incident:error', { error: 'forbidden' });
          return;
        }
        await socket.join(parsed.data.incidentId);
        deps.onSubscribe?.(parsed.data.incidentId);
        // Acknowledge, so a client knows when it is actually in the room.
        // Without this, callers can only guess with a timer.
        socket.emit('incident:subscribed', { incidentId: parsed.data.incidentId });
      })();
    });

    socket.on('incident:setState', (payload: unknown) => {
      const parsed = SetStateRequestSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit('incident:error', { error: 'invalid_set_state' });
        return;
      }

      void (async () => {
        if (!(await permitted(parsed.data.incidentId))) {
          socket.emit('incident:error', { error: 'forbidden' });
          return;
        }
        try {
          await deps.onSetState?.(parsed.data);
          // The change itself arrives as a broadcast incident:state, through the same
          // reducer as every other client's. This only says the request was accepted.
          socket.emit('incident:state:ack', { incidentId: parsed.data.incidentId });
        } catch {
          // A rejected state change is a message to one commander, not a reason to
          // drop every other client in the room.
          socket.emit('incident:error', { error: 'set_state_failed' });
        }
      })();
    });

    socket.on('incident:resync', (payload: unknown) => {
      const parsed = ResyncRequestSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit('incident:error', { error: 'invalid_resync' });
        return;
      }
      const { incidentId, lastSeq } = parsed.data;

      void (async () => {
        if (!(await permitted(incidentId))) {
          socket.emit('incident:error', { error: 'forbidden' });
          return;
        }
        await socket.join(incidentId);
        deps.onSubscribe?.(incidentId);

        // Context first: a transcript replayed into an empty context rail is exactly
        // the failure acceptance criterion 8 describes — it looks fine and is wrong.
        const snapshot = await deps.snapshot?.(incidentId);
        if (snapshot?.state) socket.emit('incident:state', snapshot.state);
        for (const entity of snapshot?.entities ?? []) socket.emit('entity:extracted', entity);
        if (snapshot?.matches) socket.emit('match:historical', snapshot.matches);

        const rows = await readSegmentsAfter(deps.pool, incidentId, lastSeq, REPLAY_LIMIT);
        for (const row of rows) {
          const event: TranscriptSegmentEvent = {
            type: 'transcript:segment',
            incidentId: row.incidentId,
            seq: row.seq,
            segmentId: row.externalId,
            speaker: row.speaker,
            text: row.text,
            isFinal: row.isFinal,
            ts: row.ts,
          };
          socket.emit('transcript:segment', event);
        }
        socket.emit('incident:replay:done', { incidentId, count: rows.length });
      })();
    });
  });

  return {
    io,
    broadcast(event) {
      io.to(event.incidentId).emit(event.type, event);
    },
    async close() {
      await io.close();
    },
  };
}

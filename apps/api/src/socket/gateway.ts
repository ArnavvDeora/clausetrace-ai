import type { MeetingClosedEvent, RecommendationsEvent, TaskUpdateEvent } from '@clausetrace/shared';
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import type { Pool } from 'pg';
import {
  ResyncRequestSchema,
  SetStateRequestSchema,
  type AgendaUpdateEvent,
  type BriefReadyEvent,
  type TicketFiledEvent,
  type ContradictionEvent,
  type EntityExtractedEvent,
  type IncidentStateEvent,
  type MatchHistoricalEvent,
  type MeetingTypeEvent,
  type NotesUpdateEvent,
  type ServerEvent,
  type SetStateRequest,
  type TranscriptSegmentEvent,
} from '@clausetrace/shared';
import { readSegmentsAfter } from '../db/segments.js';
import { roleAtLeast, type Principal } from '../auth/roles.js';

const REPLAY_LIMIT = 300;

/**
 * The context a reconnecting client needs before the transcript means anything.
 * Sent whole regardless of `lastSeq`: it is bounded by the meeting rather than by
 * the length of the call, and every piece is an upsert or a replace on the client,
 * so sending it again is free — while sending it conditionally would mean a second,
 * subtler correctness argument for the case where the client already has some of it.
 */
export interface MeetingSnapshot {
  state: IncidentStateEvent | null;
  entities: EntityExtractedEvent[];
  matches: MatchHistoricalEvent | null;
  notes: NotesUpdateEvent | null;
  meetingType: MeetingTypeEvent | null;
  contradictions: ContradictionEvent[];
  agenda?: AgendaUpdateEvent | null;
  brief?: BriefReadyEvent | null;
  tickets?: TicketFiledEvent[];
  recommendations?: RecommendationsEvent | null;
  /** Present once the meeting is over: a reload shows the final duration. */
  closed?: MeetingClosedEvent | null;
}

export interface GatewayDeps {
  pool: Pool;
  /** Called with a meeting id whenever a client subscribes or resyncs. */
  onSubscribe?: (meetingId: string) => void;
  /** Persists and broadcasts the change. Throwing rejects it for that one client. */
  onSetState?: (req: SetStateRequest) => Promise<void>;
  snapshot?: (meetingId: string) => Promise<MeetingSnapshot>;
  /**
   * Whether this client may touch this meeting. The socket is the other door into an
   * meeting, and an api that scopes its http endpoints and not this one is not
   * scoped. Absent means development: everything is permitted.
   */
  authorise?: (meetingId: string, token: string | null) => Promise<boolean>;
  /**
   * The handshake check. A refused handshake never connects, so a removed or signed-out
   * person cannot even open the socket. Absent means development: everyone connects.
   */
  authenticate?: (token: string | null) => Promise<Principal | null>;
}

export interface Gateway {
  io: Server;
  /**
   * Sends any server event on the channel named by its `type`. The client listens
   * per channel and parses through the shared union, so an event delivered on the
   * wrong channel would be dropped at the schema boundary without a word.
   */
  broadcast(event: ServerEvent): void;
  /** To the whole team (and the task's meeting room, for development's unsigned sockets). */
  broadcastTask(event: TaskUpdateEvent): void;
  close(): Promise<void>;
  /** Closes every socket this person holds for this team (spec: removal disconnects). */
  disconnectUser(userId: string, orgId: string): void;
}

export function attachGateway(httpServer: HttpServer, deps: GatewayDeps): Gateway {
  // Defaults are a 25 s ping every 20 s of grace, so a client whose network dies
  // keeps showing "Live" for the better part of a minute. The status pill is a truth
  // claim about whether the room is still receiving context, and 45 s of a confident
  // lie during a meeting is worse than a brief flicker of "Offline".
  const io = new Server(httpServer, {
    cors: { origin: '*' },
    pingInterval: 10_000,
    pingTimeout: 5_000,
  });

  const userRoom = (userId: string, orgId: string): string => `user:${userId}:${orgId}`;
  const teamRoom = (orgId: string): string => `team:${orgId}`;

  io.use((socket, next) => {
    if (deps.authenticate === undefined) {
      next();
      return;
    }
    const token = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : null;
    deps.authenticate(token).then(
      (principal) => {
        if (principal === null) {
          next(new Error('unauthorized'));
          return;
        }
        socket.data.principal = principal;
        next();
      },
      (err: unknown) => {
        // The message only: an error object could carry the request or the token.
        console.error(
          JSON.stringify({ msg: 'socket auth failed', error: err instanceof Error ? err.message : 'unknown' }),
        );
        // A fault is not a refusal: the client must retry, not sign the person out.
        next(new Error('auth_unavailable'));
      },
    );
  });

  io.on('connection', (socket) => {
    // socket.io carries auth in the handshake rather than a header, and a browser
    // cannot set headers on a websocket.
    const token =
      typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : null;
    const principal = socket.data.principal as Principal | undefined;
    if (principal?.userId) void socket.join(userRoom(principal.userId, principal.orgId));
    if (principal) void socket.join(teamRoom(principal.orgId));

    /**
     * 'yes' | 'no' | 'unavailable'. A failed check is never a yes: failing open would
     * make an outage in the auth path into a tenancy breach. But it is not a 'no'
     * either, so the client can tell a fault (retry) from a refusal (sign out / not yours).
     */
    const permitted = async (meetingId: string): Promise<'yes' | 'no' | 'unavailable'> => {
      if (deps.authorise === undefined) return 'yes';
      try {
        return (await deps.authorise(meetingId, token)) ? 'yes' : 'no';
      } catch {
        return 'unavailable';
      }
    };
    /** Emits the refusal for a non-yes verdict; true when it did. */
    const refused = (verdict: 'yes' | 'no' | 'unavailable'): boolean => {
      if (verdict === 'yes') return false;
      socket.emit('meeting:error', { error: verdict === 'no' ? 'forbidden' : 'auth_unavailable' });
      return true;
    };

    socket.on('meeting:subscribe', (payload: unknown) => {
      const parsed = ResyncRequestSchema.safeParse({
        meetingId: (payload as { meetingId?: unknown })?.meetingId,
        lastSeq: null,
      });
      if (!parsed.success) {
        socket.emit('meeting:error', { error: 'invalid_subscribe' });
        return;
      }
      void (async () => {
        if (refused(await permitted(parsed.data.meetingId))) return;
        await socket.join(parsed.data.meetingId);
        deps.onSubscribe?.(parsed.data.meetingId);
        // Acknowledge, so a client knows when it is actually in the room.
        // Without this, callers can only guess with a timer.
        socket.emit('meeting:subscribed', { meetingId: parsed.data.meetingId });
      })();
    });

    socket.on('meeting:setState', (payload: unknown) => {
      const parsed = SetStateRequestSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit('meeting:error', { error: 'invalid_set_state' });
        return;
      }

      void (async () => {
        if (refused(await permitted(parsed.data.meetingId))) return;
        // Re-read, not taken from the handshake: a demotion reaches an open socket too.
        if (deps.authenticate !== undefined) {
          let fresh: Principal | null;
          try {
            fresh = await deps.authenticate(token);
          } catch {
            socket.emit('meeting:error', { error: 'auth_unavailable' });
            return;
          }
          if (fresh === null) {
            socket.emit('meeting:error', { error: 'forbidden' });
            return;
          }
          if (!roleAtLeast(fresh.role, 'member')) {
            socket.emit('meeting:error', { error: 'forbidden_role' });
            return;
          }
        }
        try {
          await deps.onSetState?.(parsed.data);
          // The change itself arrives as a broadcast meeting:state, through the same
          // reducer as every other client's. This only says the request was accepted.
          socket.emit('meeting:state:ack', { meetingId: parsed.data.meetingId });
        } catch {
          // A rejected state change is a message to one commander, not a reason to
          // drop every other client in the room.
          socket.emit('meeting:error', { error: 'set_state_failed' });
        }
      })();
    });

    socket.on('meeting:resync', (payload: unknown) => {
      const parsed = ResyncRequestSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit('meeting:error', { error: 'invalid_resync' });
        return;
      }
      const { meetingId, lastSeq } = parsed.data;

      void (async () => {
        if (refused(await permitted(meetingId))) return;
        await socket.join(meetingId);
        deps.onSubscribe?.(meetingId);

        // Context first: a transcript replayed into an empty context rail is exactly
        // the failure acceptance criterion 8 describes — it looks fine and is wrong.
        const snapshot = await deps.snapshot?.(meetingId);
        if (snapshot?.state) socket.emit('meeting:state', snapshot.state);
        if (snapshot?.meetingType) socket.emit('meeting:type', snapshot.meetingType);
        if (snapshot?.brief) socket.emit('brief:ready', snapshot.brief);
        if (snapshot?.agenda) socket.emit('agenda:update', snapshot.agenda);
        if (snapshot?.notes) socket.emit('notes:update', snapshot.notes);
        for (const entity of snapshot?.entities ?? []) socket.emit('entity:extracted', entity);
        if (snapshot?.matches) socket.emit('match:historical', snapshot.matches);
        for (const c of snapshot?.contradictions ?? []) socket.emit('memory:contradiction', c);
        for (const t of snapshot?.tickets ?? []) socket.emit('ticket:filed', t);
        if (snapshot?.recommendations) socket.emit('recommendations:update', snapshot.recommendations);
        if (snapshot?.closed) socket.emit('meeting:closed', snapshot.closed);

        const rows = await readSegmentsAfter(deps.pool, meetingId, lastSeq, REPLAY_LIMIT);
        for (const row of rows) {
          const event: TranscriptSegmentEvent = {
            type: 'transcript:segment',
            meetingId: row.meetingId,
            seq: row.seq,
            segmentId: row.externalId,
            speaker: row.speaker,
            text: row.text,
            isFinal: row.isFinal,
            ts: row.ts,
          };
          socket.emit('transcript:segment', event);
        }
        socket.emit('meeting:replay:done', { meetingId, count: rows.length });
      })();
    });
  });

  return {
    io,
    broadcast(event) {
      io.to(event.meetingId).emit(event.type, event);
    },
    broadcastTask(event) {
      // One emit to the union of rooms: a socket in both gets it once.
      const rooms = event.meetingId ? [teamRoom(event.orgId), event.meetingId] : [teamRoom(event.orgId)];
      io.to(rooms).emit('task:update', event);
    },
    disconnectUser(userId, orgId) {
      io.in(userRoom(userId, orgId)).disconnectSockets(true);
    },
    async close() {
      await io.close();
    },
  };
}

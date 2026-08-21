import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import type { Pool } from 'pg';
import {
  ResyncRequestSchema,
  type ServerEvent,
  type TranscriptSegmentEvent,
} from '@clausetrace/shared';
import { readSegmentsAfter } from '../db/segments.js';

const REPLAY_LIMIT = 300;

export interface GatewayDeps {
  pool: Pool;
  /** Called with an incident id whenever a client subscribes or resyncs. */
  onSubscribe?: (incidentId: string) => void;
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
  const io = new Server(httpServer, { cors: { origin: '*' } });

  io.on('connection', (socket) => {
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
        await socket.join(parsed.data.incidentId);
        deps.onSubscribe?.(parsed.data.incidentId);
        // Acknowledge, so a client knows when it is actually in the room.
        // Without this, callers can only guess with a timer.
        socket.emit('incident:subscribed', { incidentId: parsed.data.incidentId });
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
        await socket.join(incidentId);
        deps.onSubscribe?.(incidentId);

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

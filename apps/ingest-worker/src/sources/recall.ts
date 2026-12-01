import { createServer, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { AsyncQueue, BYTES_PER_MS, type AudioSource, type PcmChunk } from '@clausetrace/shared';
import { createVadGate } from '../audio/vad.js';

/**
 * Where Recall.ai's meeting bot (Google Meet, Teams) streams each participant's audio.
 * Recall connects to us, not the other way round, so this is a server: Caddy routes
 * wss://DOMAIN/recall/* here. Recall sends base64 S16LE at 16 kHz mono, the
 * pipeline's own format, so a packet becomes a chunk with nothing resampled.
 */
export interface RecallHub {
  readonly port: number;
  /** Accept connections for this meeting that present this token (from the api). */
  expect(meetingId: string, token: string): void;
  source(meetingId: string): AudioSource;
  /** The meeting is over: the source ends and the token stops working. */
  end(meetingId: string): void;
  close(): Promise<void>;
}

interface Expected {
  token: string;
  queue: AsyncQueue<PcmChunk>;
}

interface RecallMessage {
  event?: string;
  data?: { data?: { buffer?: string; participant?: { id?: number; name?: string | null } } };
}

const PATH = /^\/recall\/ws\/([^/?]+)$/;

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function createRecallHub(opts: {
  port: number;
  vad?: boolean;
  /**
   * The bot's audio connection for a meeting opened, or its last one closed while the
   * meeting was still expected. The api closes a meeting whose audio stays gone.
   */
  onConnection?: (meetingId: string, state: 'open' | 'closed') => void;
}): Promise<RecallHub> {
  const meetings = new Map<string, Expected>();
  const sockets = new Map<string, number>();
  const useVad = opts.vad ?? true;
  const http: Server = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true });

  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const meetingId = PATH.exec(url.pathname)?.[1];
    const expected = meetingId === undefined ? undefined : meetings.get(meetingId);
    const token = url.searchParams.get('token') ?? '';
    if (meetingId === undefined || expected === undefined || !sameToken(token, expected.token)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const gates = new Map<string, (pcm: Buffer, ms: number) => boolean>();
      // Recall drops a connection that stays idle; a ping keeps it open.
      const ping = setInterval(() => ws.ping(), 25_000);
      sockets.set(meetingId, (sockets.get(meetingId) ?? 0) + 1);
      opts.onConnection?.(meetingId, 'open');
      ws.on('close', () => {
        clearInterval(ping);
        const left = (sockets.get(meetingId) ?? 1) - 1;
        if (left > 0) {
          sockets.set(meetingId, left);
          return;
        }
        sockets.delete(meetingId);
        // A meeting we ended ourselves needs no report: it is already closed.
        if (meetings.has(meetingId)) opts.onConnection?.(meetingId, 'closed');
      });
      ws.on('message', (raw) => {
        let m: RecallMessage;
        try {
          m = JSON.parse(String(raw)) as RecallMessage;
        } catch {
          return;
        }
        if (m.event !== 'audio_separate_raw.data') return;
        const d = m.data?.data;
        if (!d?.buffer) return;
        const pcm = Buffer.from(d.buffer, 'base64');
        if (pcm.length === 0) return;
        const speaker = d.participant?.name || `Participant ${d.participant?.id ?? '?'}`;
        let gate = gates.get(speaker);
        if (gate === undefined) {
          gate = createVadGate();
          gates.set(speaker, gate);
        }
        if (useVad && !gate(pcm, pcm.length / BYTES_PER_MS)) return;
        // Looked up per packet: a meeting that ended mid-connection takes no more audio.
        meetings.get(meetingId)?.queue.push({
          meetingId,
          speaker,
          pcm: new Uint8Array(pcm),
          ts: new Date().toISOString(),
        });
      });
    });
  });

  await new Promise<void>((resolve) => http.listen(opts.port, resolve));

  const hub: RecallHub = {
    port: (http.address() as AddressInfo).port,
    expect(meetingId, token) {
      if (!meetings.has(meetingId)) meetings.set(meetingId, { token, queue: new AsyncQueue() });
    },
    source(meetingId) {
      return {
        async *subscribe() {
          const expected = meetings.get(meetingId);
          if (expected === undefined) throw new Error(`no Recall bot expected for ${meetingId}`);
          yield* expected.queue;
        },
      };
    },
    end(meetingId) {
      meetings.get(meetingId)?.queue.close();
      meetings.delete(meetingId);
    },
    async close() {
      for (const id of [...meetings.keys()]) hub.end(id);
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
  return hub;
}

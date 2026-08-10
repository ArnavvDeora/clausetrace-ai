import WebSocket from 'ws';
import {
  AsyncQueue,
  type AudioTranscriber,
  type PcmChunk,
  type TranscriptSegment,
} from '@clausetrace/shared';
import { parseDeepgramMessage } from './deepgram-protocol.js';
import { keytermParams } from './keyterms.js';

export interface DeepgramOptions {
  apiKey: string;
  /** Override for tests. Defaults to Deepgram's production endpoint. */
  baseUrl?: string;
  keyterms?: string[];
  model?: string;
}

interface SpeakerConnection {
  socket: WebSocket;
  ready: Promise<void>;
  /** Bumped on speech_final so the next utterance gets a fresh externalId. */
  utterance: number;
}

const SPEAKER_UNKNOWN = 'unknown';

export class DeepgramTranscriber implements AudioTranscriber {
  constructor(private readonly opts: DeepgramOptions) {}

  private url(): string {
    const base = this.opts.baseUrl ?? 'wss://api.deepgram.com';
    const params = [
      `model=${encodeURIComponent(this.opts.model ?? 'nova-3')}`,
      'encoding=linear16',
      'sample_rate=16000',
      'channels=1',
      'interim_results=true',
      'punctuate=true',
      ...keytermParams(this.opts.keyterms ?? []),
    ];
    return `${base}/v1/listen?${params.join('&')}`;
  }

  async *stream(chunks: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment> {
    const out = new AsyncQueue<TranscriptSegment>();
    const connections = new Map<string, SpeakerConnection>();

    const connect = (speaker: string, incidentId: string): SpeakerConnection => {
      const socket = new WebSocket(this.url(), {
        headers: { Authorization: `Token ${this.opts.apiKey}` },
      });
      const conn: SpeakerConnection = {
        socket,
        utterance: 0,
        ready: new Promise<void>((resolve, reject) => {
          socket.once('open', () => resolve());
          socket.once('error', reject);
        }),
      };

      socket.on('message', (raw: Buffer) => {
        const msg = parseDeepgramMessage(raw.toString('utf8'));
        if (msg === null) return;

        const text = msg.channel.alternatives[0]!.transcript.trim();
        if (text === '') return; // Deepgram emits empty interims during silence.

        out.push({
          incidentId,
          externalId: `${speaker}:${conn.utterance}`,
          speaker: speaker === SPEAKER_UNKNOWN ? null : speaker,
          text,
          isFinal: msg.is_final,
          ts: new Date().toISOString(),
        });

        if (msg.speech_final) conn.utterance++;
      });

      socket.on('error', (err) => out.fail(err));
      return conn;
    };

    const closeAll = (): void => {
      for (const conn of connections.values()) {
        if (conn.socket.readyState === WebSocket.OPEN) {
          // CloseStream tells Deepgram to flush pending audio before hanging up.
          conn.socket.send(JSON.stringify({ type: 'CloseStream' }));
          conn.socket.close();
        }
      }
    };

    // The input loop MUST run concurrently with consumption of `out`. If the
    // generator awaited the loop before yielding, no segment would ever surface
    // — the loop only ends when the caller stops sending audio.
    const pump = (async () => {
      try {
        for await (const chunk of chunks) {
          const speaker = chunk.speaker ?? SPEAKER_UNKNOWN;
          let conn = connections.get(speaker);
          if (conn === undefined) {
            conn = connect(speaker, chunk.incidentId);
            connections.set(speaker, conn);
          }
          await conn.ready;
          conn.socket.send(Buffer.from(chunk.pcm));
        }
      } finally {
        closeAll();
        out.close();
      }
    })();

    try {
      yield* out;
    } finally {
      // Tear the sockets down immediately, but do NOT await the pump: it is
      // blocked reading `chunks`, which a caller that stopped consuming may
      // never close. Awaiting here would deadlock.
      closeAll();
      void pump.catch(() => undefined);
    }
  }
}

import {
  AsyncQueue,
  BYTES_PER_MS,
  type AudioTranscriber,
  type PcmChunk,
  type TranscriptSegment,
} from '@clausetrace/shared';
import { parseDeepgramMessage } from './deepgram-protocol.js';
import { DeepgramConnection } from './deepgram-connection.js';
import { keytermParams } from './keyterms.js';

export interface DeepgramOptions {
  apiKey: string;
  /** Override for tests. Defaults to Deepgram's production endpoint. */
  baseUrl?: string;
  keyterms?: string[];
  model?: string;
  /**
   * Unset keeps Deepgram's default (English). `multi` is Nova-3's code-switching mode:
   * one utterance may move between languages, as Hinglish does mid-sentence.
   */
  language?: string;
  /** With `multi`: the languages to expect, e.g. ['hi', 'en']. */
  languageHints?: string[];
  keepAliveMs?: number;
  reconnect?: { attempts?: number; baseDelayMs?: number };
}

interface Speaker {
  conn: DeepgramConnection;
  /** Bumped on speech_final, and on reconnect, so the next utterance gets a fresh externalId. */
  utterance: number;
}

const SPEAKER_UNKNOWN = 'unknown';
const BUFFER_MS = 5_000;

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
      ...this.languageParams(),
      ...keytermParams(this.opts.keyterms ?? []),
    ];
    return `${base}/v1/listen?${params.join('&')}`;
  }

  private languageParams(): string[] {
    const language = this.opts.language;
    if (language === undefined || language === '') return [];
    const params = [`language=${encodeURIComponent(language)}`];
    if (language === 'multi') {
      for (const hint of this.opts.languageHints ?? []) params.push(`language_hint=${encodeURIComponent(hint)}`);
      // Deepgram's code-switching guidance: close an utterance after a short pause,
      // so a switch of language starts a fresh one rather than dragging the last along.
      params.push('endpointing=100');
    }
    return params;
  }

  async *stream(chunks: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment> {
    const out = new AsyncQueue<TranscriptSegment>();
    const speakers = new Map<string, Speaker>();

    const connect = (speaker: string, meetingId: string): Speaker => {
      const state = { utterance: 0 } as Speaker;
      state.conn = new DeepgramConnection({
        url: this.url(),
        apiKey: this.opts.apiKey,
        keepAliveMs: this.opts.keepAliveMs ?? 5_000,
        maxAttempts: this.opts.reconnect?.attempts ?? 5,
        baseDelayMs: this.opts.reconnect?.baseDelayMs ?? 250,
        maxBufferBytes: BUFFER_MS * BYTES_PER_MS,
        onMessage: (raw) => {
          const msg = parseDeepgramMessage(raw);
          if (msg === null) return;

          const text = msg.channel.alternatives[0]!.transcript.trim();
          if (text === '') return; // Deepgram emits empty interims during silence.

          out.push({
            meetingId,
            externalId: `${speaker}:${state.utterance}`,
            speaker: speaker === SPEAKER_UNKNOWN ? null : speaker,
            text,
            isFinal: msg.is_final,
            ts: new Date().toISOString(),
          });

          if (msg.speech_final) state.utterance++;
        },
        // The utterance in flight when the socket dropped is abandoned; a fresh id
        // stops the next one's interims overwriting what was already said.
        onReconnect: () => {
          state.utterance++;
        },
        onGiveUp: (err) => out.fail(err),
      });
      return state;
    };

    const closeAll = (): void => {
      for (const s of speakers.values()) s.conn.close();
    };

    // The input loop MUST run concurrently with consumption of `out`. If the
    // generator awaited the loop before yielding, no segment would ever surface
    // — the loop only ends when the caller stops sending audio.
    const pump = (async () => {
      try {
        for await (const chunk of chunks) {
          const name = chunk.speaker ?? SPEAKER_UNKNOWN;
          let s = speakers.get(name);
          if (s === undefined) {
            s = connect(name, chunk.meetingId);
            speakers.set(name, s);
          }
          s.conn.send(Buffer.from(chunk.pcm));
        }
      } catch (err: unknown) {
        // A source that failed (the voice connection gave up) must read as a
        // failure, not as a meeting that went quiet.
        out.fail(err);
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

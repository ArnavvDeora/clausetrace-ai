import { randomUUID } from 'node:crypto';
import {
  BYTES_PER_MS,
  pcmToWav,
  type AudioTranscriber,
  type PcmChunk,
  type TranscriptSegment,
} from '@clausetrace/shared';

export interface FasterWhisperOptions {
  /** A local server exposing OpenAI's /v1/audio/transcriptions. */
  baseUrl?: string;
  model?: string;
  windowMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Four seconds, chosen against one: Whisper's accuracy falls off sharply on very
 * short clips because it has no context to disambiguate with, and technical
 * identifiers — the words this product exists to catch — are what suffers first.
 * Four seconds of context for four seconds of delay.
 */
const DEFAULT_WINDOW_MS = 4000;
const DEFAULT_BASE_URL = 'http://127.0.0.1:8000/v1';
const DEFAULT_MODEL = 'Systran/faster-whisper-small';

/**
 * The local ASR path for §6's egress control. Deepgram streams over a websocket and
 * returns interim results; faster-whisper takes a complete file, so this buffers PCM
 * into fixed windows and emits one final segment per window.
 *
 * That is a real degradation and this is the fallback rather than the demo: no
 * interim results, latency is the window rather than 300 ms, and a sentence that
 * spans a window boundary becomes two segments because a fixed window does not know
 * where sentences end.
 */
export class FasterWhisperTranscriber implements AudioTranscriber {
  readonly baseUrl: string;
  private readonly model: string;
  private readonly windowBytes: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: FasterWhisperOptions) {
    this.baseUrl = opts.baseUrl ?? process.env.WHISPER_BASE_URL ?? DEFAULT_BASE_URL;
    this.model = opts.model ?? process.env.WHISPER_MODEL ?? DEFAULT_MODEL;
    this.windowBytes = (opts.windowMs ?? DEFAULT_WINDOW_MS) * BYTES_PER_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async *stream(chunks: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment> {
    let buffered: Uint8Array[] = [];
    let bufferedBytes = 0;
    let window: { incidentId: string; speaker: string | null; ts: string } | null = null;

    const flush = async (): Promise<TranscriptSegment | null> => {
      if (window === null || bufferedBytes === 0) return null;

      const pcm = Buffer.concat(buffered.map((b) => Buffer.from(b)));
      const current = window;
      buffered = [];
      bufferedBytes = 0;
      window = null;

      const text = await this.transcribe(pcm);
      // Silence is most of a war-room call. An empty segment would fill the
      // transcript with blank lines and trigger extraction on nothing.
      if (text === null || text.trim() === '') return null;

      return {
        incidentId: current.incidentId,
        externalId: `fw-${randomUUID()}`,
        speaker: current.speaker,
        text: text.trim(),
        isFinal: true,
        ts: current.ts,
      };
    };

    for await (const chunk of chunks) {
      // The window is stamped with the time and speaker of the audio that opened it.
      window ??= { incidentId: chunk.incidentId, speaker: chunk.speaker, ts: chunk.ts };
      buffered.push(chunk.pcm);
      bufferedBytes += chunk.pcm.length;

      if (bufferedBytes >= this.windowBytes) {
        const segment = await flush();
        if (segment) yield segment;
      }
    }

    // The last words of a call are usually the resolution; dropping them because
    // nobody spoke for another two seconds would lose the most useful part.
    const last = await flush();
    if (last) yield last;
  }

  /** Null on a failed window: one lost window must not end the transcript. */
  private async transcribe(pcm: Buffer): Promise<string | null> {
    const form = new FormData();
    form.append('model', this.model);
    form.append('response_format', 'json');
    form.append('file', new Blob([pcmToWav(pcm)], { type: 'audio/wav' }), 'window.wav');

    try {
      const res = await this.fetchImpl(`${this.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        body: form,
      });
      if (!res.ok) throw new Error(`transcription failed: ${res.status}`);
      const body: unknown = await res.json();
      const text = (body as { text?: unknown }).text;
      return typeof text === 'string' ? text : null;
    } catch (err: unknown) {
      console.error(JSON.stringify({ msg: 'whisper window dropped' }), err);
      return null;
    }
  }
}

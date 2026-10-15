import { readFile } from 'node:fs/promises';
import {
  BYTES_PER_MS,
  type AudioTranscriber,
  type PcmChunk,
  type TranscriptSegment,
} from '@clausetrace/shared';

export interface ScriptedLine {
  /** Position in the audio, in milliseconds, at which this line is emitted. */
  atMs: number;
  externalId: string;
  speaker: string | null;
  text: string;
  isFinal: boolean;
}

export async function loadScript(path: string): Promise<ScriptedLine[]> {
  return JSON.parse(await readFile(path, 'utf8')) as ScriptedLine[];
}

/**
 * Emits scripted transcript lines keyed to elapsed *audio* position rather than
 * wall-clock, so a replay produces byte-identical output every run. The audio
 * content is ignored; only its length advances the clock.
 */
export class StubTranscriber implements AudioTranscriber {
  constructor(private readonly lines: ScriptedLine[]) {}

  async *stream(chunks: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment> {
    let elapsedMs = 0;
    let next = 0;
    let meetingId = '';

    for await (const chunk of chunks) {
      meetingId = chunk.meetingId;
      elapsedMs += chunk.pcm.byteLength / BYTES_PER_MS;

      while (next < this.lines.length && this.lines[next]!.atMs <= elapsedMs) {
        yield this.toSegment(this.lines[next]!, meetingId);
        next++;
      }
    }

    // Audio ended before the script did — flush the remainder so no line is lost.
    while (next < this.lines.length) {
      yield this.toSegment(this.lines[next]!, meetingId);
      next++;
    }
  }

  private toSegment(line: ScriptedLine, meetingId: string): TranscriptSegment {
    return {
      meetingId,
      externalId: line.externalId,
      speaker: line.speaker,
      text: line.text,
      isFinal: line.isFinal,
      ts: new Date().toISOString(),
    };
  }
}

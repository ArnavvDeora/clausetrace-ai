import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { BYTES_PER_MS, type AudioSource, type PcmChunk } from '@clausetrace/shared';

export interface WavReplayOptions {
  filePath: string;
  speaker: string | null;
  /** Milliseconds of audio per emitted chunk. Default 20. */
  chunkMs?: number;
  /** When true, paces emission to wall-clock. Tests pass false. Default true. */
  realtime?: boolean;
}

interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  data: Buffer;
}

function parseWav(buf: Buffer): WavInfo {
  if (
    buf.length < 12 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('not a RIFF/WAVE file');
  }

  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let data: Buffer | null = null;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;

    if (id === 'fmt ') {
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      data = buf.subarray(body, body + size);
    }
    offset = body + size + (size % 2); // chunks are word-aligned
  }

  if (data === null) throw new Error('WAV has no data chunk');
  return { sampleRate, channels, bitsPerSample, data };
}

export class WavReplaySource implements AudioSource {
  constructor(private readonly opts: WavReplayOptions) {}

  async *subscribe(incidentId: string): AsyncIterable<PcmChunk> {
    const { sampleRate, channels, bitsPerSample, data } = parseWav(
      await readFile(this.opts.filePath),
    );

    if (sampleRate !== 16_000 || channels !== 1 || bitsPerSample !== 16) {
      throw new Error(
        `unsupported WAV format: expected 16000 Hz / 1 channel / 16-bit, ` +
          `got ${sampleRate} Hz / ${channels} channel(s) / ${bitsPerSample}-bit`,
      );
    }

    const chunkMs = this.opts.chunkMs ?? 20;
    const realtime = this.opts.realtime ?? true;
    const chunkBytes = chunkMs * BYTES_PER_MS;

    for (let off = 0; off + chunkBytes <= data.length; off += chunkBytes) {
      yield {
        incidentId,
        speaker: this.opts.speaker,
        pcm: new Uint8Array(data.subarray(off, off + chunkBytes)),
        ts: new Date().toISOString(),
      };
      if (realtime) await sleep(chunkMs);
    }
  }
}

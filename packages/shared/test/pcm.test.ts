import { describe, it, expect } from 'vitest';
import { downmixStereoToMono, decimate48kTo16k, discordPcmToPipelinePcm } from '../src/pcm.js';

/** Builds an Int16LE buffer from a sample array. */
function pcm(samples: number[]): Buffer {
  const b = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => b.writeInt16LE(s, i * 2));
  return b;
}

function samples(b: Buffer): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < b.length; i += 2) out.push(b.readInt16LE(i));
  return out;
}

describe('downmixStereoToMono', () => {
  it('averages each L/R pair', () => {
    expect(samples(downmixStereoToMono(pcm([100, 200, -100, -200])))).toEqual([150, -150]);
  });

  it('halves the byte length', () => {
    expect(downmixStereoToMono(pcm([1, 2, 3, 4, 5, 6])).length).toBe(6);
  });

  it('does not overflow on two full-scale samples', () => {
    expect(samples(downmixStereoToMono(pcm([32767, 32767])))).toEqual([32767]);
  });

  it('drops a trailing unpaired sample rather than reading past the end', () => {
    expect(samples(downmixStereoToMono(pcm([10, 20, 30])))).toEqual([15]);
  });
});

describe('decimate48kTo16k', () => {
  it('averages every three samples into one', () => {
    expect(samples(decimate48kTo16k(pcm([30, 60, 90, 300, 600, 900])))).toEqual([60, 600]);
  });

  it('produces one third of the samples', () => {
    const input = pcm(new Array(30).fill(100));
    expect(samples(decimate48kTo16k(input))).toHaveLength(10);
  });

  it('drops a trailing partial group', () => {
    expect(samples(decimate48kTo16k(pcm([3, 3, 3, 9, 9])))).toEqual([3]);
  });
});

describe('discordPcmToPipelinePcm', () => {
  it('converts 3 stereo 48k frames into 1 mono 16k sample', () => {
    const stereo = pcm([100, 100, 200, 200, 300, 300]);
    expect(samples(discordPcmToPipelinePcm(stereo))).toEqual([200]);
  });

  it('yields exactly BYTES_PER_MS bytes per millisecond of input audio', () => {
    // 10 ms @48k stereo = 480 frames * 2 ch = 960 samples = 1920 bytes
    const tenMs = pcm(new Array(960).fill(0));
    expect(discordPcmToPipelinePcm(tenMs).length).toBe(320); // 10ms * 32 B/ms
  });
});

export const DISCORD_SAMPLE_RATE = 48_000;

/** Interleaved L,R Int16LE → mono Int16LE. A trailing unpaired sample is dropped. */
export function downmixStereoToMono(stereo: Buffer): Buffer {
  const frames = Math.floor(stereo.length / 4); // 2 channels * 2 bytes
  const out = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    const l = stereo.readInt16LE(i * 4);
    const r = stereo.readInt16LE(i * 4 + 2);
    // (l + r) / 2 cannot exceed Int16 range, so no clamping is needed.
    out.writeInt16LE(Math.round((l + r) / 2), i * 2);
  }
  return out;
}

/** 48 kHz → 16 kHz, exactly 3:1, box-filtered. A trailing partial group is dropped. */
export function decimate48kTo16k(mono48: Buffer): Buffer {
  const groups = Math.floor(mono48.length / 6); // 3 samples * 2 bytes
  const out = Buffer.alloc(groups * 2);
  for (let g = 0; g < groups; g++) {
    const a = mono48.readInt16LE(g * 6);
    const b = mono48.readInt16LE(g * 6 + 2);
    const c = mono48.readInt16LE(g * 6 + 4);
    out.writeInt16LE(Math.round((a + b + c) / 3), g * 2);
  }
  return out;
}

/** Discord's 48 kHz stereo → the pipeline's 16 kHz mono. */
export function discordPcmToPipelinePcm(stereo48: Buffer): Buffer {
  return decimate48kTo16k(downmixStereoToMono(stereo48));
}

/** The pipeline's PCM format: 16 kHz, 16-bit signed LE, mono. */
const PIPELINE_SAMPLE_RATE = 16_000;
const BITS_PER_SAMPLE = 16;
const CHANNELS = 1;
const HEADER_BYTES = 44;

/**
 * Wraps raw PCM in the canonical 44-byte WAV header. A local ASR server takes a
 * file rather than a stream, and a server that trusts a wrong byte rate plays the
 * audio at the wrong speed — which reads not as a format error but as a
 * transcription that is simply bad, and is a slow thing to debug from that end.
 */
export function pcmToWav(pcm: Uint8Array, sampleRate = PIPELINE_SAMPLE_RATE): Uint8Array {
  const blockAlign = (CHANNELS * BITS_PER_SAMPLE) / 8;
  const out = Buffer.alloc(HEADER_BYTES + pcm.length);

  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + pcm.length, 4);
  out.write('WAVE', 8, 'ascii');

  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16); // fmt chunk size for PCM
  out.writeUInt16LE(1, 20); // format: PCM
  out.writeUInt16LE(CHANNELS, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * blockAlign, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(BITS_PER_SAMPLE, 34);

  out.write('data', 36, 'ascii');
  out.writeUInt32LE(pcm.length, 40);
  Buffer.from(pcm).copy(out, HEADER_BYTES);

  return out;
}

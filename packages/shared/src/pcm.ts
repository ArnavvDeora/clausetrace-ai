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

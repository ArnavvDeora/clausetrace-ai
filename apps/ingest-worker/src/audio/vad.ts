export interface VadOptions {
  /** Root-mean-square amplitude above which a chunk counts as speech. */
  thresholdRms?: number;
  /** How long to keep the gate open after the last speech chunk. */
  hangoverMs?: number;
}

export function rms(pcm: Buffer): number {
  const n = Math.floor(pcm.length / 2);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const s = pcm.readInt16LE(i * 2);
    sum += s * s;
  }
  return Math.sqrt(sum / n);
}

/**
 * Returns a stateful predicate: true when the chunk should be forwarded.
 * The hangover keeps the gate open briefly after speech so trailing consonants
 * and short pauses mid-sentence are not clipped.
 */
export function createVadGate(opts: VadOptions = {}): (chunk: Buffer, chunkMs: number) => boolean {
  const threshold = opts.thresholdRms ?? 500;
  const hangoverMs = opts.hangoverMs ?? 600;
  let remainingHangoverMs = 0;

  return (chunk, chunkMs) => {
    if (rms(chunk) >= threshold) {
      remainingHangoverMs = hangoverMs;
      return true;
    }
    if (remainingHangoverMs > 0) {
      remainingHangoverMs -= chunkMs;
      return true;
    }
    return false;
  };
}

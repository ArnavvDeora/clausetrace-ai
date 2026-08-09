/** 16 kHz, 16-bit signed LE, mono. 32 bytes per millisecond. */
export const BYTES_PER_MS = 32;

export interface PcmChunk {
  incidentId: string;
  speaker: string | null;
  pcm: Uint8Array;
  /** ISO-8601 wall-clock time at which this chunk was produced. */
  ts: string;
}

/** A transcript segment as produced by a transcriber, before it reaches the bus. */
export interface TranscriptSegment {
  incidentId: string;
  externalId: string;
  speaker: string | null;
  text: string;
  isFinal: boolean;
  ts: string;
}

export interface AudioSource {
  subscribe(incidentId: string): AsyncIterable<PcmChunk>;
}

export interface AudioTranscriber {
  stream(chunks: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment>;
}

import type { LiveEntity } from '../normalizer.js';

export interface PostmortemInput {
  title: string;
  severity: string;
  openedAt: string;
  closedAt: string;
  mttrSeconds: number;
  /** Finalised segments only, in order. */
  transcript: Array<{ speaker: string | null; text: string }>;
  entities: LiveEntity[];
  matches: Array<{ title: string; resolution: string }>;
}

export interface Postmortem {
  summary: string;
  /**
   * What was observed while the incident was live. Kept apart from the summary so
   * retrieval matches symptoms against symptoms (§4.2) rather than putting the
   * problem and the fix in one embedding.
   */
  symptoms: string;
  rootCause: string;
  resolution: string;
  timeline: Array<{ ts: string; text: string }>;
  actionItems: string[];
  affectedServices: string[];
}

export interface PostmortemGenerator {
  readonly name: 'llm' | 'template_fallback';
  generate(input: PostmortemInput): Promise<Postmortem>;
}

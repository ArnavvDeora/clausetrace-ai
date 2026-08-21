import type { LiveEntity } from '../normalizer.js';
import type { PostmortemInput } from './types.js';

export interface ClosedIncident {
  title: string;
  severity: string;
  createdAt: string;
  closedAt: string;
  mttrSeconds: number;
}

/**
 * Interim segments are excluded. They are display-only everywhere else in the
 * pipeline — half-heard and frequently wrong — and must not be quoted in a permanent
 * document that later incidents will retrieve.
 */
export function assembleInput(
  incident: ClosedIncident,
  segments: Array<{ speaker: string | null; text: string; isFinal: boolean }>,
  entities: LiveEntity[],
  matches: Array<{ title: string; resolution: string }>,
): PostmortemInput {
  return {
    title: incident.title,
    severity: incident.severity,
    openedAt: incident.createdAt,
    closedAt: incident.closedAt,
    mttrSeconds: incident.mttrSeconds,
    transcript: segments
      .filter((s) => s.isFinal)
      .map((s) => ({ speaker: s.speaker, text: s.text })),
    entities,
    matches,
  };
}

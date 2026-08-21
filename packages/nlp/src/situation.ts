import type { EntityType } from '@clausetrace/extract';
import type { LiveEntity } from './normalizer.js';

/** §4.4: the query is the last minute of talk, not the whole incident. */
export const SITUATION_WINDOW_MS = 60_000;

const CEILING_MS = 15_000;
const DEBOUNCE_MS = 2_000;

/** One of these alone is material; anything else needs a second entity (§4.4). */
const HIGH_SIGNAL: ReadonlySet<EntityType> = new Set(['ERROR_CODE', 'FILE_PATH', 'API_ENDPOINT']);

export interface TriggerInput {
  newEntities: LiveEntity[];
  msSinceLastQuery: number;
  msSinceLastTrigger: number;
}

/**
 * Pure. Retrieval is neither cheap nor free of visual cost — the rail replaces its
 * contents on every query — so this decides when the situation has actually moved.
 */
export function shouldQuery(input: TriggerInput): boolean {
  // Debounce first: a burst of entities from one segment is one situation change,
  // and it must not queue a query per entity.
  if (input.msSinceLastTrigger < DEBOUNCE_MS) return false;

  const material =
    input.newEntities.some((e) => HIGH_SIGNAL.has(e.type)) || input.newEntities.length >= 2;

  return material || input.msSinceLastQuery >= CEILING_MS;
}

/**
 * The query is a rolling situation summary, not an entity (§4.4): embedding `ERR_5011`
 * alone yields a vector with almost no semantic content, while the sentence around it
 * is something nearest-neighbour search can work with.
 */
export function situationText(
  segments: Array<{ text: string; tsMs: number }>,
  entities: LiveEntity[],
  nowMs: number,
): string {
  const recent = segments
    .filter((s) => nowMs - s.tsMs <= SITUATION_WINDOW_MS)
    .map((s) => s.text.trim())
    .filter((t) => t !== '');

  const values = entities.map((e) => e.canonicalValue);
  return [...recent, ...values].join(' ').trim();
}

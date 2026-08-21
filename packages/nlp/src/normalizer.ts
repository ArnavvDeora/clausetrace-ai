import type { EntityType } from '@clausetrace/extract';

export interface LiveMention {
  segmentId: string;
  charStart: number;
  charEnd: number;
}

export interface LiveEntity {
  type: EntityType;
  /** The comparison key: two sightings are the same entity iff these match. */
  canonicalValue: string;
  rawValue: string;
  confidence: number;
  mentions: LiveMention[];
}

const mentionKey = (m: LiveMention): string => `${m.segmentId}:${m.charStart}:${m.charEnd}`;

/**
 * Collapses repeated sightings into one entity per (type, canonical value), which is
 * the same key the database is unique on. Mentions union rather than overwrite: an
 * entity's value is that it accumulates evidence across the call.
 */
export function normalise(entities: LiveEntity[]): LiveEntity[] {
  const byKey = new Map<string, LiveEntity>();

  for (const entity of entities) {
    const key = `${entity.type}:${entity.canonicalValue}`;
    const existing = byKey.get(key);

    if (existing === undefined) {
      byKey.set(key, { ...entity, mentions: [...entity.mentions] });
      continue;
    }

    const seen = new Set(existing.mentions.map(mentionKey));
    for (const mention of entity.mentions) {
      if (!seen.has(mentionKey(mention))) existing.mentions.push(mention);
    }

    // The raw value travels with the confidence: the best sighting is the one whose
    // spelling is most likely to be what was actually said.
    if (entity.confidence > existing.confidence) {
      existing.confidence = entity.confidence;
      existing.rawValue = entity.rawValue;
    }
  }

  for (const entity of byKey.values()) {
    entity.mentions.sort((a, b) =>
      a.segmentId === b.segmentId ? a.charStart - b.charStart : a.segmentId < b.segmentId ? -1 : 1,
    );
  }

  return [...byKey.values()];
}

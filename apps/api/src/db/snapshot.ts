import type { Pool } from 'pg';
import type {
  EntityExtractedEvent,
  IncidentStateEvent,
  MatchHistoricalEvent,
} from '@clausetrace/shared';
import type { IncidentSnapshot } from '../socket/gateway.js';
import { activeEntities } from './entities.js';
import { currentState } from './state.js';

/**
 * Replayed events need a `seq`, and entities have no stream id of their own. The
 * client keeps `lastSeq` as the maximum it has seen, so a synthetic id that sorted
 * *above* a real one would poison the next resync — the server would find no segments
 * after it and replay nothing, silently. Real ids are Redis stream entries, a 13-digit
 * millisecond timestamp and a counter, so anything prefixed `0-` sorts below all of
 * them and will keep doing so.
 */
const SNAPSHOT_SEQ = (n: number): string => `0-${n}`;

/**
 * Match sets are not persisted: they are a view over the corpus at one moment, and
 * storing them would mean a second copy of retrieval output that can go stale against
 * the documents it names. `lastMatches` is what the process last broadcast, so an api
 * restart drops it and the rail fills again on the next query rather than showing
 * context that no longer holds.
 */
export async function incidentSnapshot(
  pool: Pool,
  incidentId: string,
  lastMatches: MatchHistoricalEvent | null,
): Promise<IncidentSnapshot> {
  const state = await currentState(pool, incidentId);
  if (state === null) return { state: null, entities: [], matches: null };

  const stateEvent: IncidentStateEvent = {
    type: 'incident:state',
    incidentId,
    seq: SNAPSHOT_SEQ(0),
    state: state.state,
    since: state.since,
    actor: state.actor,
  };

  const live = await activeEntities(pool, incidentId);
  const entities: EntityExtractedEvent[] = live.map((entity, index) => ({
    type: 'entity:extracted',
    incidentId,
    seq: SNAPSHOT_SEQ(index + 1),
    entityId: `${entity.type}:${entity.canonicalValue}`,
    entityType: entity.type,
    value: entity.canonicalValue,
    confidence: entity.confidence,
    mentions: entity.mentions,
  }));

  return { state: stateEvent, entities, matches: lastMatches };
}

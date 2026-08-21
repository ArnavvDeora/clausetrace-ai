import { create } from 'zustand';
import type {
  EntityExtractedEvent,
  EntityMention,
  EntityType,
  HistoricalMatch,
  IncidentState as IncidentLifecycleState,
  PipelineHealthEvent,
  ServerEvent,
  TranscriptSegmentEvent,
} from '@clausetrace/shared';

export type ConnectionStatus = 'connecting' | 'live' | 'offline';

export interface IncidentMeta {
  id: string;
  title: string;
  severity: string;
  state: IncidentLifecycleState;
  createdAt: string;
}

/** A mention carries its entity's type so the transcript never has to look it up. */
export type IndexedMention = EntityMention & { entityType: EntityType };

export interface IncidentState {
  segments: TranscriptSegmentEvent[];
  entities: EntityExtractedEvent[];
  matches: HistoricalMatch[];
  mentionsBySegment: Record<string, IndexedMention[]>;
  incident: IncidentMeta | null;
  health: PipelineHealthEvent | null;
  /** Set when closure finishes. Phase 7's viewer links to it; until then it marks
   *  that the incident is documented. */
  postmortemId: string | null;
  lastSeq: string | null;
  connection: ConnectionStatus;
}

export function emptyState(): IncidentState {
  return {
    segments: [],
    entities: [],
    matches: [],
    mentionsBySegment: {},
    incident: null,
    health: null,
    postmortemId: null,
    lastSeq: null,
    connection: 'connecting',
  };
}

function indexMentions(entities: EntityExtractedEvent[]): Record<string, IndexedMention[]> {
  const index: Record<string, IndexedMention[]> = {};
  for (const entity of entities) {
    for (const mention of entity.mentions) {
      (index[mention.segmentId] ??= []).push({ ...mention, entityType: entity.entityType });
    }
  }
  for (const mentions of Object.values(index)) mentions.sort((a, b) => a.charStart - b.charStart);
  return index;
}

/**
 * Pure reducer. The single code path for live events, replayed events, and
 * snapshots — so replay can never diverge from live rendering. Every branch is an
 * upsert or a replace, which is what makes at-least-once delivery a non-event.
 */
export function applyEvent(state: IncidentState, event: ServerEvent): IncidentState {
  const lastSeq = state.lastSeq === null || event.seq > state.lastSeq ? event.seq : state.lastSeq;

  switch (event.type) {
    case 'transcript:segment': {
      const idx = state.segments.findIndex((s) => s.segmentId === event.segmentId);
      const segments =
        idx === -1
          ? [...state.segments, event].sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0))
          : state.segments.map((s, i) => (i === idx ? event : s));
      return { ...state, segments, lastSeq };
    }

    case 'entity:extracted': {
      const idx = state.entities.findIndex((e) => e.entityId === event.entityId);
      const entities =
        idx === -1
          ? [...state.entities, event]
          : state.entities.map((e, i) => (i === idx ? event : e));
      // Rebuilt, not appended to: an upsert that appended would duplicate mentions
      // every time an entity's confidence was revised.
      return { ...state, entities, mentionsBySegment: indexMentions(entities), lastSeq };
    }

    case 'match:historical':
      // Replace semantics (§5.3): each query supersedes the previous results.
      return { ...state, matches: event.matches, lastSeq };

    case 'incident:state':
      return {
        ...state,
        incident: state.incident === null ? null : { ...state.incident, state: event.state },
        lastSeq,
      };

    case 'pipeline:health':
      return { ...state, health: event, lastSeq };

    case 'postmortem:ready':
      return { ...state, postmortemId: event.postmortemId, lastSeq };
  }
}

interface IncidentStore extends IncidentState {
  enqueue(event: ServerEvent): void;
  flush(): void;
  setConnection(status: ConnectionStatus): void;
  setIncident(meta: IncidentMeta): void;
  reset(): void;
}

/** Events accumulate here between flushes — never in React state. */
const buffer: ServerEvent[] = [];

export const useIncidentStore = create<IncidentStore>((set) => ({
  ...emptyState(),

  enqueue(event) {
    buffer.push(event);
  },

  flush() {
    if (buffer.length === 0) return;
    const pending = buffer.splice(0, buffer.length);
    set((state) => pending.reduce(applyEvent, state));
  },

  setConnection(status) {
    set({ connection: status });
  },

  setIncident(meta) {
    // A socket state event is fresher than an HTTP response that may have been in
    // flight while it arrived, so an already-known state wins over the fetched one.
    set((state) => ({
      incident: state.incident === null ? meta : { ...meta, state: state.incident.state },
    }));
  },

  reset() {
    buffer.length = 0;
    set(emptyState());
  },
}));

/** Starts the flush loop. Returns a stop function. */
export function startFlushLoop(intervalMs = 100): () => void {
  const id = setInterval(() => useIncidentStore.getState().flush(), intervalMs);
  return () => clearInterval(id);
}

import { create } from 'zustand';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';

export type ConnectionStatus = 'connecting' | 'live' | 'offline';

export interface IncidentState {
  segments: TranscriptSegmentEvent[];
  lastSeq: string | null;
  connection: ConnectionStatus;
}

export function emptyState(): IncidentState {
  return { segments: [], lastSeq: null, connection: 'connecting' };
}

/**
 * Pure reducer. The single code path for live events, replayed events, and
 * snapshots — so replay can never diverge from live rendering.
 * Upsert is keyed by segmentId, which makes duplicate delivery a no-op.
 */
export function applyEvent(
  state: IncidentState,
  event: TranscriptSegmentEvent,
): IncidentState {
  const idx = state.segments.findIndex((s) => s.segmentId === event.segmentId);

  const segments =
    idx === -1
      ? [...state.segments, event].sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0))
      : state.segments.map((s, i) => (i === idx ? event : s));

  const lastSeq = state.lastSeq === null || event.seq > state.lastSeq ? event.seq : state.lastSeq;

  return { ...state, segments, lastSeq };
}

interface IncidentStore extends IncidentState {
  enqueue(event: TranscriptSegmentEvent): void;
  flush(): void;
  setConnection(status: ConnectionStatus): void;
  reset(): void;
}

/** Events accumulate here between flushes — never in React state. */
const buffer: TranscriptSegmentEvent[] = [];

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

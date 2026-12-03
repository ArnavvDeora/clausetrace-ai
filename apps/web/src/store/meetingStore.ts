import { create } from 'zustand';
import type {
  AgendaItem,
  Brief,
  TicketFiledEvent,
  ContradictionEvent,
  EntityExtractedEvent,
  EntityMention,
  EntityType,
  HistoricalMatch,
  IncidentState as IncidentLifecycleState,
  MeetingNotes,
  PipelineHealthEvent,
  Recommendation,
  ServerEvent,
  TranscriptSegmentEvent,
} from '@clausetrace/shared';
import type { PlaybookId } from '@clausetrace/playbooks';

export interface StateSuggestion {
  state: IncidentLifecycleState;
  rationale: string;
}

export type ConnectionStatus = 'connecting' | 'live' | 'offline';

export interface MeetingMeta {
  id: string;
  /** The team whose memory this meeting draws on and adds to. */
  orgId: string;
  title: string;
  severity: string;
  state: IncidentLifecycleState;
  createdAt: string;
  /** When the meeting ended; null while it is live. The api sends it on every meeting fetch. */
  closedAt?: string | null;
}

/**
 * A mention carries its entity's type and id so the transcript never has to look
 * either up — the type to colour it, the id to tell whether it is the one being
 * followed.
 */
export type IndexedMention = EntityMention & { entityType: EntityType; entityId: string };

export interface IncidentState {
  segments: TranscriptSegmentEvent[];
  entities: EntityExtractedEvent[];
  matches: HistoricalMatch[];
  mentionsBySegment: Record<string, IndexedMention[]>;
  meeting: MeetingMeta | null;
  health: PipelineHealthEvent | null;
  /** Set when closure finishes. Phase 7's viewer links to it; until then it marks
   *  that the meeting is documented. */
  postmortemId: string | null;
  /**
   * The authoritative lifecycle state, held outside `meeting` because the socket
   * delivers it before the HTTP metadata fetch resolves — and a state dropped for
   * arriving early is the silent context loss acceptance criterion 8 is about.
   */
  lifecycleState: IncidentLifecycleState | null;
  /** Clicked, not yet acknowledged. A control that appears inert reads as broken. */
  pendingState: IncidentLifecycleState | null;
  /** Advisory (§5.3). Displayed beside the stepper; never applied on its own. */
  suggestion: StateSuggestion | null;
  /**
   * The entity the operator is following, or null. Store state rather than component
   * state because the transcript and the rail both need it and are not neighbours.
   */
  focusedEntityId: string | null;
  /** The transcript lines a pressed note cites; empty when no note is pressed. */
  highlightedSegmentIds: string[];
  /** Show only this speaker's lines, or everyone's when null. Set from the header. */
  speakerFilter: string | null;
  /** Show each entity's part of speech beside it in the transcript. */
  showPos: boolean;
  /** The latest whole notes. Replace semantics, newest version wins. */
  notes: { version: number; sections: MeetingNotes } | null;
  meetingType: {
    type: PlaybookId;
    source: 'ai' | 'user';
    confidence: number | null;
    reason: string | null;
  } | null;
  /** A non-incident meeting's summary exists; the header fetches it when this flips. */
  summaryReady: boolean;
  /** When the server closed the meeting, from the meeting:closed channel; null while live. */
  closedAt: string | null;
  /** A title the server set after the meeting began (the notes name an untitled meeting). */
  liveTitle: string | null;
  /** Decisions this meeting made that conflict with, or revise, the team's earlier ones. */
  contradictions: ContradictionEvent[];
  /** Where the team left off, written as the meeting opened. */
  brief: Brief | null;
  /** Replace semantics: each update is the whole agenda. */
  agenda: AgendaItem[];
  /** Action items filed in the tracker, by their text: the notes link them by it. */
  tickets: Record<string, TicketFiledEvent>;
  /** The copilot's current next steps. Replace semantics, like the matches. */
  recommendations: Recommendation[];
  /** Ids this reader set aside. Local, like a dismissed suggestion: nothing is sent. */
  dismissedRecommendations: string[];
  lastSeq: string | null;
  connection: ConnectionStatus;
  /** The api refused this meeting to a signed-in person: it belongs to another team, or is not there. */
  accessDenied: boolean;
}

export function emptyState(): IncidentState {
  return {
    segments: [],
    entities: [],
    matches: [],
    mentionsBySegment: {},
    meeting: null,
    health: null,
    postmortemId: null,
    lifecycleState: null,
    pendingState: null,
    suggestion: null,
    focusedEntityId: null,
    highlightedSegmentIds: [],
    speakerFilter: null,
    showPos: true,
    notes: null,
    meetingType: null,
    summaryReady: false,
    closedAt: null,
    liveTitle: null,
    contradictions: [],
    brief: null,
    agenda: [],
    tickets: {},
    recommendations: [],
    dismissedRecommendations: [],
    lastSeq: null,
    connection: 'connecting',
    accessDenied: false,
  };
}

function indexMentions(entities: EntityExtractedEvent[]): Record<string, IndexedMention[]> {
  const index: Record<string, IndexedMention[]> = {};
  for (const entity of entities) {
    for (const mention of entity.mentions) {
      (index[mention.segmentId] ??= []).push({
        ...mention,
        entityType: entity.entityType,
        entityId: entity.entityId,
      });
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

    case 'meeting:state':
      return {
        ...state,
        lifecycleState: event.state,
        meeting: state.meeting === null ? null : { ...state.meeting, state: event.state },
        // The click landed, so the pending marker has done its job.
        pendingState: state.pendingState === event.state ? null : state.pendingState,
        // A suggestion the room has acted on is no longer a suggestion.
        suggestion: state.suggestion?.state === event.state ? null : state.suggestion,
        lastSeq,
      };

    case 'state:suggested':
      return {
        ...state,
        suggestion: { state: event.suggestedState, rationale: event.rationale },
        lastSeq,
      };

    case 'pipeline:health':
      return { ...state, health: event, lastSeq };

    case 'postmortem:ready':
      return { ...state, postmortemId: event.postmortemId, lastSeq };

    case 'notes:update':
      // An update computed earlier can land later; the version, not arrival order, decides.
      return state.notes !== null && state.notes.version >= event.version
        ? { ...state, lastSeq }
        : { ...state, notes: { version: event.version, sections: event.notes }, lastSeq };

    case 'meeting:type':
      return {
        ...state,
        meetingType: {
          type: event.meetingType,
          source: event.source,
          confidence: event.confidence,
          reason: event.reason,
        },
        lastSeq,
      };

    case 'summary:ready':
      return { ...state, summaryReady: true, lastSeq };

    case 'memory:contradiction':
      // Re-sent on every resync; the pair is what identifies it.
      return state.contradictions.some(
        (c) => c.decision === event.decision && c.previous.docId === event.previous.docId,
      )
        ? { ...state, lastSeq }
        : { ...state, contradictions: [...state.contradictions, event], lastSeq };

    case 'brief:ready':
      return { ...state, brief: event.brief, lastSeq };

    case 'agenda:update':
      return { ...state, agenda: event.items, lastSeq };

    case 'ticket:filed':
      return { ...state, tickets: { ...state.tickets, [event.text]: event }, lastSeq };

    case 'recommendations:update':
      return { ...state, recommendations: event.items, lastSeq };

    // Also arrive on their own socket channels (socket/client.ts); the snapshot
    // replays meeting:closed for a closed meeting, so the reducer handles both too.
    case 'meeting:closed': {
      const closedAt =
        state.closedAt !== null && state.closedAt <= event.closedAt ? state.closedAt : event.closedAt;
      return { ...state, closedAt, lastSeq };
    }

    case 'meeting:title':
      return { ...state, liveTitle: event.title, lastSeq };
  }
}

interface MeetingStore extends IncidentState {
  enqueue(event: ServerEvent): void;
  flush(): void;
  setConnection(status: ConnectionStatus): void;
  setAccessDenied(): void;
  setMeeting(meta: MeetingMeta): void;
  /** meeting:closed — the earliest close time wins, so a replay never moves it. */
  setClosed(closedAt: string): void;
  /** meeting:title — the server's latest title for the meeting. */
  setLiveTitle(title: string): void;
  markPending(state: IncidentLifecycleState): void;
  dismissSuggestion(): void;
  focusEntity(entityId: string | null): void;
  highlightSegments(ids: string[]): void;
  /** Sets the highlight outright (no toggle), so a deep link can apply it any number of times. */
  setHighlightedSegments(ids: string[]): void;
  filterSpeaker(name: string | null): void;
  togglePos(): void;
  dismissRecommendation(id: string): void;
  reset(): void;
}

/** Events accumulate here between flushes — never in React state. */
const buffer: ServerEvent[] = [];

export const useMeetingStore = create<MeetingStore>((set) => ({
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

  setAccessDenied() {
    set({ accessDenied: true });
  },

  setClosed(closedAt) {
    set((state) => (state.closedAt !== null && state.closedAt <= closedAt ? state : { closedAt }));
  },

  setLiveTitle(title) {
    set({ liveTitle: title });
  },

  setMeeting(meta) {
    // A socket state event is fresher than an HTTP response that may have been in
    // flight while it arrived, so an already-known state wins over the fetched one.
    set((state) => ({
      meeting: { ...meta, state: state.lifecycleState ?? meta.state },
    }));
  },

  markPending(state) {
    set({ pendingState: state });
  },

  // Local and advisory: dismissing says "not now" for this reader, and nothing about
  // the meeting changed, so nothing is sent. The next suggestion still arrives.
  dismissSuggestion() {
    set({ suggestion: null });
  },

  focusEntity(entityId) {
    // The chip is the toggle: choosing the focused entity again clears it, because a
    // focus you can enter and not leave is a trap.
    set((state) => ({
      focusedEntityId: state.focusedEntityId === entityId ? null : entityId,
    }));
  },

  highlightSegments(ids) {
    // The bullet is its own toggle: pressing it again clears what it lit up.
    set((state) => ({
      highlightedSegmentIds: state.highlightedSegmentIds.join('|') === ids.join('|') ? [] : ids,
    }));
  },

  setHighlightedSegments(ids) {
    set({ highlightedSegmentIds: ids });
  },

  filterSpeaker(name) {
    // Pressing the filtered person again shows everyone, like the other toggles here.
    set((state) => ({ speakerFilter: name === null || state.speakerFilter === name ? null : name }));
  },

  togglePos() {
    set((state) => ({ showPos: !state.showPos }));
  },

  dismissRecommendation(id) {
    set((state) =>
      state.dismissedRecommendations.includes(id)
        ? state
        : { dismissedRecommendations: [...state.dismissedRecommendations, id] },
    );
  },

  reset() {
    buffer.length = 0;
    // A reader's display choice is theirs, not the meeting's: it survives a switch.
    set((state) => ({ ...emptyState(), showPos: state.showPos }));
  },
}));

/** Starts the flush loop. Returns a stop function. */
export function startFlushLoop(intervalMs = 100): () => void {
  const id = setInterval(() => useMeetingStore.getState().flush(), intervalMs);
  return () => clearInterval(id);
}

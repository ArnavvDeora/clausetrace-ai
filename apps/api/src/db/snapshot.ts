import type { MeetingClosedEvent, RecommendationsEvent } from '@clausetrace/shared';
import type { Pool } from 'pg';
import type {
  AgendaUpdateEvent,
  BriefReadyEvent,
  TicketFiledEvent,
  ContradictionEvent,
  EntityExtractedEvent,
  IncidentStateEvent,
  MatchHistoricalEvent,
  MeetingTypeEvent,
  NotesUpdateEvent,
} from '@clausetrace/shared';
import type { PlaybookId } from '@clausetrace/playbooks';
import type { MeetingSnapshot } from '../socket/gateway.js';
import { tagMentions } from '@clausetrace/nlp';
import { activeEntities } from './entities.js';
import { readNotes } from './notes.js';
import { readAgenda, readBrief } from './briefs.js';
import { meetingActionItems } from './actions.js';
import { currentState } from './state.js';
import { conflictsForMeeting } from './conflicts.js';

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
export async function meetingSnapshot(
  pool: Pool,
  meetingId: string,
  lastMatches: MatchHistoricalEvent | null,
  /** What this process has broadcast. With none, the stored conflicts are replayed. */
  contradictions: ContradictionEvent[] = [],
  /** The copilot's last advice, held by the process like the matches. */
  recommendations: RecommendationsEvent | null = null,
): Promise<MeetingSnapshot> {
  const state = await currentState(pool, meetingId);
  if (state === null) {
    return {
      state: null,
      entities: [],
      matches: null,
      notes: null,
      meetingType: null,
      contradictions: [],
    };
  }

  const stateEvent: IncidentStateEvent = {
    type: 'meeting:state',
    meetingId,
    seq: SNAPSHOT_SEQ(0),
    state: state.state,
    since: state.since,
    actor: state.actor,
  };

  const live = await activeEntities(pool, meetingId);
  // The lines the entities were named on, so each mention carries its part of speech
  // on a reconnect exactly as it did live.
  const mentioned = [...new Set(live.flatMap((e) => e.mentions.map((m) => m.segmentId)))];
  const lineText = new Map<string, string>();
  if (mentioned.length > 0) {
    const { rows: lineRows } = await pool.query<{ external_id: string; text: string }>(
      `select external_id, text from transcript_segments where meeting_id = $1 and external_id = any($2)`,
      [meetingId, mentioned],
    );
    for (const r of lineRows) lineText.set(r.external_id, r.text);
  }
  const entities: EntityExtractedEvent[] = live.map((entity, index) => ({
    type: 'entity:extracted',
    meetingId,
    seq: SNAPSHOT_SEQ(index + 1),
    entityId: `${entity.type}:${entity.canonicalValue}`,
    entityType: entity.type,
    value: entity.canonicalValue,
    confidence: entity.confidence,
    mentions: tagMentions(entity.mentions, (id) => lineText.get(id)),
  }));

  const stored = await readNotes(pool, meetingId);
  const notes: NotesUpdateEvent | null =
    stored === null
      ? null
      : {
          type: 'notes:update',
          meetingId,
          seq: SNAPSHOT_SEQ(entities.length + 1),
          version: stored.version,
          notes: stored.notes,
        };

  const { rows } = await pool.query<{
    type: PlaybookId;
    type_source: 'ai' | 'user';
    type_confidence: number | null;
  }>('select type, type_source, type_confidence from meetings where id = $1', [meetingId]);
  const row = rows[0];
  // The reason is not stored: it explains a guess to the people who watched it made.
  const meetingType: MeetingTypeEvent | null =
    row === undefined
      ? null
      : {
          type: 'meeting:type',
          meetingId,
          seq: SNAPSHOT_SEQ(entities.length + 2),
          meetingType: row.type,
          source: row.type_source,
          confidence: row.type_confidence,
          reason: null,
        };

  const items = await readAgenda(pool, meetingId);
  const agenda: AgendaUpdateEvent | null =
    items.length === 0
      ? null
      : { type: 'agenda:update', meetingId, seq: SNAPSHOT_SEQ(entities.length + 3), items };
  const storedBrief = await readBrief(pool, meetingId);
  const brief: BriefReadyEvent | null =
    storedBrief === null
      ? null
      : { type: 'brief:ready', meetingId, seq: SNAPSHOT_SEQ(entities.length + 4), brief: storedBrief };

  // Filed issues are stored against their action items, so a late joiner sees the links.
  const tickets: TicketFiledEvent[] = (await meetingActionItems(pool, meetingId))
    .filter((a) => a.issue !== null)
    .map((a, i) => ({
      type: 'ticket:filed',
      meetingId,
      seq: SNAPSHOT_SEQ(entities.length + 5 + i),
      text: a.text,
      action: 'created',
      number: a.issue!.number,
      url: a.issue!.url,
      reason: null,
    }));

  // The process's own list is the fresher one: a card is shown before it is stored.
  // Empty means this process has not seen the meeting raise any (after a restart, say),
  // so the stored ones are replayed, numbered below every live id like the rest.
  const replayed: ContradictionEvent[] =
    contradictions.length > 0
      ? contradictions
      : (await conflictsForMeeting(pool, meetingId)).map((c, i) => ({
          ...c,
          seq: SNAPSHOT_SEQ(entities.length + 5 + tickets.length + i),
        }));

  const { rows: closedRows } = await pool.query<{ closed_at: Date | null }>(
    'select closed_at from meetings where id = $1',
    [meetingId],
  );
  const closedAt = closedRows[0]?.closed_at ?? null;
  const closed: MeetingClosedEvent | null =
    closedAt === null
      ? null
      : {
          type: 'meeting:closed',
          meetingId,
          seq: SNAPSHOT_SEQ(entities.length + 5 + tickets.length + replayed.length),
          closedAt: new Date(closedAt).toISOString(),
          reason: 'closed',
        };

  return {
    closed,
    tickets,
    recommendations,
    state: stateEvent,
    entities,
    matches: lastMatches,
    notes,
    meetingType,
    contradictions: replayed,
    agenda,
    brief,
  };
}

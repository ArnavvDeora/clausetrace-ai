import { z } from 'zod';
import { PLAYBOOK_IDS } from '@clausetrace/playbooks';
import { PersonTasksSchema } from './tasks.js';
import { DocumentKindSchema } from './documents.js';

export const EntityTypeSchema = z.enum([
  'ERROR_CODE',
  'STACK_TRACE',
  'FILE_PATH',
  'API_ENDPOINT',
  'SERVICE_NAME',
  // Call 1 additions: what a planning call is made of (see db/migrations/017).
  'TECH',
  'IDENTIFIER',
  'METRIC',
  'QUANTITY',
  'VERSION',
  'INSTANCE',
  'HTTP_STATUS',
]);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const IncidentStateSchema = z.enum([
  'DETECTED',
  'INVESTIGATING',
  'MITIGATING',
  'MONITORING',
  'RESOLVED',
]);
export type IncidentState = z.infer<typeof IncidentStateSchema>;

/** `segmentId` is the ASR-provided external id: stable across interim → final. */
export const TranscriptSegmentEventSchema = z.object({
  type: z.literal('transcript:segment'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  segmentId: z.string().min(1),
  speaker: z.string().nullable(),
  text: z.string(),
  isFinal: z.boolean(),
  ts: z.string().datetime(),
});
export type TranscriptSegmentEvent = z.infer<typeof TranscriptSegmentEventSchema>;


export const EntityMentionSchema = z.object({
  segmentId: z.string().min(1),
  charStart: z.number().int().min(0),
  charEnd: z.number().int().min(0),
  /** Penn Treebank part of speech in the line it was said in (NNP, NN, CD…). Absent when untagged. */
  pos: z.string().min(1).max(8).optional(),
});
export type EntityMention = z.infer<typeof EntityMentionSchema>;

/**
 * The PRD names the entity's own type `type`, but the envelope already uses `type`
 * as the discriminator that makes ServerEventSchema a union. The envelope wins; the
 * entity's type travels as `entityType`.
 */
export const EntityExtractedEventSchema = z.object({
  type: z.literal('entity:extracted'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  entityId: z.string().min(1),
  entityType: EntityTypeSchema,
  value: z.string().min(1),
  confidence: z.number().min(0).max(1),
  mentions: z.array(EntityMentionSchema),
});
export type EntityExtractedEvent = z.infer<typeof EntityExtractedEventSchema>;

export const HistoricalMatchSchema = z.object({
  docId: z.string().min(1),
  title: z.string(),
  similarity: z.number(),
  rootCause: z.string(),
  resolution: z.string(),
  date: z.string(),
  /** Why this matched, e.g. `entity:ERR_5011`, `lexical`, `semantic`. */
  signals: z.array(z.string()),
  source: z.enum(['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED', 'MEETING', 'DECISION', 'DOCUMENT']),
  /** The meeting that wrote it, for a team's own memory. Optional: older events lack it. */
  meetingId: z.string().nullable().optional(),
});
export type HistoricalMatch = z.infer<typeof HistoricalMatchSchema>;

/** Replace semantics, not append: each query supersedes the last one's results. */
export const MatchHistoricalEventSchema = z.object({
  type: z.literal('match:historical'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  queryId: z.string().min(1),
  matches: z.array(HistoricalMatchSchema),
});
export type MatchHistoricalEvent = z.infer<typeof MatchHistoricalEventSchema>;

export const IncidentStateEventSchema = z.object({
  type: z.literal('meeting:state'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  state: IncidentStateSchema,
  since: z.string().datetime(),
  actor: z.string().nullable(),
});
export type IncidentStateEvent = z.infer<typeof IncidentStateEventSchema>;

export const PipelineHealthEventSchema = z.object({
  type: z.literal('pipeline:health'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  stage: z.enum(['asr', 'ner', 'retrieval']),
  status: z.enum(['OK', 'DEGRADED', 'DOWN']),
  degradeLevel: z.number().int().min(0),
});
export type PipelineHealthEvent = z.infer<typeof PipelineHealthEventSchema>;

export const PostmortemReadyEventSchema = z.object({
  type: z.literal('postmortem:ready'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  postmortemId: z.string().min(1),
});
export type PostmortemReadyEvent = z.infer<typeof PostmortemReadyEventSchema>;

/**
 * Advisory only (§5.3). The rationale is required: a suggestion the commander cannot
 * judge is an oracle, and Appendix A rejected auto-inferred state precisely because
 * commanders want control.
 */
export const StateSuggestedEventSchema = z.object({
  type: z.literal('state:suggested'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  suggestedState: IncidentStateSchema,
  rationale: z.string().min(1),
});
export type StateSuggestedEvent = z.infer<typeof StateSuggestedEventSchema>;

/** A bullet must name the transcript lines it rests on (spec §7): no citation, no bullet. */
export const NoteBulletSchema = z.object({
  text: z.string().min(1),
  segmentIds: z.array(z.string().min(1)).min(1),
  owner: z.string().nullable().optional(),
  /**
   * Action items: when it is due, as said ("by Friday") and resolved against the
   * meeting's start date (ISO yyyy-mm-dd), or null when the phrase cannot be resolved.
   */
  due: z
    .object({
      phrase: z.string().min(1),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable(),
    })
    .optional(),
});
export type NoteBullet = z.infer<typeof NoteBulletSchema>;

/** Keyed by the playbook's section keys. */
export const MeetingNotesSchema = z.record(z.string(), z.array(NoteBulletSchema));
export type MeetingNotes = z.infer<typeof MeetingNotesSchema>;

/** Replace semantics: each version is the whole set of notes, not a delta. */
export const NotesUpdateEventSchema = z.object({
  type: z.literal('notes:update'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  version: z.number().int().min(1),
  notes: MeetingNotesSchema,
});
export type NotesUpdateEvent = z.infer<typeof NotesUpdateEventSchema>;

export const MeetingTypeEventSchema = z.object({
  type: z.literal('meeting:type'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  meetingType: z.enum(PLAYBOOK_IDS),
  source: z.enum(['ai', 'user']),
  confidence: z.number().min(0).max(1).nullable(),
  reason: z.string().nullable(),
});
export type MeetingTypeEvent = z.infer<typeof MeetingTypeEventSchema>;

/**
 * The meeting is over, wherever the close came from (dashboard, Recall webhook, the
 * audio socket going quiet, the inactivity sweeper). Replayed on resync for a closed
 * meeting, so a reload shows the final duration rather than a running timer.
 */
export const MeetingClosedEventSchema = z.object({
  type: z.literal('meeting:closed'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  closedAt: z.string().datetime(),
  /** Why it closed, for the log and the room: 'user', 'recall:bot.done', 'socket', 'idle'… */
  reason: z.string().min(1),
});
export type MeetingClosedEvent = z.infer<typeof MeetingClosedEventSchema>;

/** The meeting got a title from its notes (it still had the platform's default one). */
export const MeetingTitleEventSchema = z.object({
  type: z.literal('meeting:title'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  title: z.string().min(1),
});
export type MeetingTitleEvent = z.infer<typeof MeetingTitleEventSchema>;

/** A non-incident meeting's summary is stored and its memory written. */
export const SummaryReadyEventSchema = z.object({
  type: z.literal('summary:ready'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
});
export type SummaryReadyEvent = z.infer<typeof SummaryReadyEventSchema>;

/**
 * A decision this meeting made that conflicts with, or revises, one the team made
 * before. Consistent pairs are never sent: a card that says "this agrees" is noise.
 */
export const ContradictionEventSchema = z.object({
  type: z.literal('memory:contradiction'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  decision: z.string().min(1),
  segmentIds: z.array(z.string().min(1)),
  relation: z.enum(['contradicts', 'updates']),
  reason: z.string().min(1),
  previous: z.object({
    docId: z.string().min(1),
    title: z.string(),
    date: z.string(),
    meetingId: z.string().nullable(),
    /** A past decision, or a passage of one of the team's documents. */
    kind: z.enum(['decision', 'document']).default('decision'),
    /** Where in the document: "p. 4 · Retention". Null for a decision. */
    locator: z.string().nullable().default(null),
    /** The passage's words, so the room reads what it is contradicting. */
    excerpt: z.string().nullable().default(null),
    /** The document's kind, for "design doc · section 3". Absent for a decision and for older events. */
    docKind: DocumentKindSchema.nullable().optional(),
  }),
});
export type ContradictionEvent = z.infer<typeof ContradictionEventSchema>;

/** One agenda item. Status only moves forward: pending → discussed → decided. */
export const AGENDA_STATUSES = ['pending', 'discussed', 'decided'] as const;
export const AgendaItemSchema = z.object({
  text: z.string().min(1),
  status: z.enum(AGENDA_STATUSES),
  /** The lines that moved it, so the room can see why it is ticked. */
  segmentIds: z.array(z.string().min(1)),
});
export type AgendaItem = z.infer<typeof AgendaItemSchema>;

export const AgendaUpdateEventSchema = z.object({
  type: z.literal('agenda:update'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  items: z.array(AgendaItemSchema),
});
export type AgendaUpdateEvent = z.infer<typeof AgendaUpdateEventSchema>;

/** What a brief may cite: numbered, so the model's citations can be checked. */
export const BriefSourceSchema = z.object({
  n: z.number().int().min(1),
  kind: z.enum(['summary', 'decision', 'action', 'question', 'agenda', 'document']),
  title: z.string(),
  date: z.string(),
  meetingId: z.string().nullable(),
  /** For kind "document": what the team says it is. */
  docKind: DocumentKindSchema.optional(),
});
export type BriefSource = z.infer<typeof BriefSourceSchema>;

export const BriefSchema = z.object({
  topic: z.string(),
  headline: z.string(),
  points: z.array(z.object({ text: z.string().min(1), sources: z.array(z.number().int()) })),
  openQuestions: z.array(z.string()),
  /** Agenda items an earlier meeting never got to. */
  notCovered: z.array(z.string()),
  suggestedAgenda: z.array(z.string()),
  sources: z.array(BriefSourceSchema),
  /** Open tasks per person (stage 2). Optional: briefs stored before it still parse. */
  openTasks: z.array(PersonTasksSchema).optional(),
  /** 'empty' when the team has no memory on this yet: said plainly, not padded. */
  generatedBy: z.enum(['llm', 'template', 'empty']),
});
export type Brief = z.infer<typeof BriefSchema>;

export const BriefReadyEventSchema = z.object({
  type: z.literal('brief:ready'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  brief: BriefSchema,
});
export type BriefReadyEvent = z.infer<typeof BriefReadyEventSchema>;

/** An action item became (or joined) an issue in the team's tracker. */
export const TicketFiledEventSchema = z.object({
  type: z.literal('ticket:filed'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  /** The action item, as the notes word it: how the room finds the bullet to link. */
  text: z.string().min(1),
  action: z.enum(['created', 'commented', 'skipped']),
  number: z.number().int().nullable(),
  url: z.string().nullable(),
  reason: z.string().nullable(),
});
export type TicketFiledEvent = z.infer<typeof TicketFiledEventSchema>;

/**
 * A next step the copilot recommends, grounded in lines that were said. Each kind
 * maps to something the dashboard can actually do: advice is read and acknowledged,
 * an agenda recommendation adds the item, a state recommendation moves the incident.
 */
export const RecommendationSchema = z.object({
  /** Stable across updates while the advice stands, so a dismissal sticks to it. */
  id: z.string().min(1),
  kind: z.enum(['advice', 'agenda', 'state']),
  text: z.string().min(1),
  segmentIds: z.array(z.string().min(1)).min(1),
  /** For kind "agenda": the item to add. */
  agendaItem: z.string().min(1).max(200).optional(),
  /** For kind "state": where to move the incident. */
  state: IncidentStateSchema.optional(),
  /** The attached-document passage this advice rests on, as the room should read it. */
  cites: z.object({ docId: z.string().min(1), label: z.string().min(1) }).optional(),
});
export type Recommendation = z.infer<typeof RecommendationSchema>;

/** Replace semantics: each update is the whole current list. */
export const RecommendationsEventSchema = z.object({
  type: z.literal('recommendations:update'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  items: z.array(RecommendationSchema).max(5),
});
export type RecommendationsEvent = z.infer<typeof RecommendationsEventSchema>;

export const ServerEventSchema = z.discriminatedUnion('type', [
  TranscriptSegmentEventSchema,
  EntityExtractedEventSchema,
  MatchHistoricalEventSchema,
  IncidentStateEventSchema,
  StateSuggestedEventSchema,
  PipelineHealthEventSchema,
  PostmortemReadyEventSchema,
  NotesUpdateEventSchema,
  MeetingTypeEventSchema,
  MeetingClosedEventSchema,
  MeetingTitleEventSchema,
  SummaryReadyEventSchema,
  ContradictionEventSchema,
  AgendaUpdateEventSchema,
  BriefReadyEventSchema,
  TicketFiledEventSchema,
  RecommendationsEventSchema,
]);
export type ServerEvent = z.infer<typeof ServerEventSchema>;

export const ResyncRequestSchema = z.object({
  meetingId: z.string().uuid(),
  lastSeq: z.string().nullable(),
});
export type ResyncRequest = z.infer<typeof ResyncRequestSchema>;

/** Client → server (§5.3). `actor` is free text until auth arrives in Phase 5b. */
export const SetStateRequestSchema = z.object({
  meetingId: z.string().uuid(),
  state: IncidentStateSchema,
  actor: z.string().min(1).nullable(),
});
export type SetStateRequest = z.infer<typeof SetStateRequestSchema>;

import { z } from 'zod';

export const EntityTypeSchema = z.enum([
  'ERROR_CODE',
  'STACK_TRACE',
  'FILE_PATH',
  'API_ENDPOINT',
  'SERVICE_NAME',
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
  incidentId: z.string().uuid(),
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
});
export type EntityMention = z.infer<typeof EntityMentionSchema>;

/**
 * The PRD names the entity's own type `type`, but the envelope already uses `type`
 * as the discriminator that makes ServerEventSchema a union. The envelope wins; the
 * entity's type travels as `entityType`.
 */
export const EntityExtractedEventSchema = z.object({
  type: z.literal('entity:extracted'),
  incidentId: z.string().uuid(),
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
  source: z.enum(['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED', 'INCIDENT']),
});
export type HistoricalMatch = z.infer<typeof HistoricalMatchSchema>;

/** Replace semantics, not append: each query supersedes the last one's results. */
export const MatchHistoricalEventSchema = z.object({
  type: z.literal('match:historical'),
  incidentId: z.string().uuid(),
  seq: z.string().min(1),
  queryId: z.string().min(1),
  matches: z.array(HistoricalMatchSchema),
});
export type MatchHistoricalEvent = z.infer<typeof MatchHistoricalEventSchema>;

export const IncidentStateEventSchema = z.object({
  type: z.literal('incident:state'),
  incidentId: z.string().uuid(),
  seq: z.string().min(1),
  state: IncidentStateSchema,
  since: z.string().datetime(),
  actor: z.string().nullable(),
});
export type IncidentStateEvent = z.infer<typeof IncidentStateEventSchema>;

export const PipelineHealthEventSchema = z.object({
  type: z.literal('pipeline:health'),
  incidentId: z.string().uuid(),
  seq: z.string().min(1),
  stage: z.enum(['asr', 'ner', 'retrieval']),
  status: z.enum(['OK', 'DEGRADED', 'DOWN']),
  degradeLevel: z.number().int().min(0),
});
export type PipelineHealthEvent = z.infer<typeof PipelineHealthEventSchema>;

export const PostmortemReadyEventSchema = z.object({
  type: z.literal('postmortem:ready'),
  incidentId: z.string().uuid(),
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
  incidentId: z.string().uuid(),
  seq: z.string().min(1),
  suggestedState: IncidentStateSchema,
  rationale: z.string().min(1),
});
export type StateSuggestedEvent = z.infer<typeof StateSuggestedEventSchema>;

export const ServerEventSchema = z.discriminatedUnion('type', [
  TranscriptSegmentEventSchema,
  EntityExtractedEventSchema,
  MatchHistoricalEventSchema,
  IncidentStateEventSchema,
  StateSuggestedEventSchema,
  PipelineHealthEventSchema,
  PostmortemReadyEventSchema,
]);
export type ServerEvent = z.infer<typeof ServerEventSchema>;

export const ResyncRequestSchema = z.object({
  incidentId: z.string().uuid(),
  lastSeq: z.string().nullable(),
});
export type ResyncRequest = z.infer<typeof ResyncRequestSchema>;

/** Client → server (§5.3). `actor` is free text until auth arrives in Phase 5b. */
export const SetStateRequestSchema = z.object({
  incidentId: z.string().uuid(),
  state: IncidentStateSchema,
  actor: z.string().min(1).nullable(),
});
export type SetStateRequest = z.infer<typeof SetStateRequestSchema>;

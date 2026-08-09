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

export const ServerEventSchema = z.discriminatedUnion('type', [TranscriptSegmentEventSchema]);
export type ServerEvent = z.infer<typeof ServerEventSchema>;

export const ResyncRequestSchema = z.object({
  incidentId: z.string().uuid(),
  lastSeq: z.string().nullable(),
});
export type ResyncRequest = z.infer<typeof ResyncRequestSchema>;

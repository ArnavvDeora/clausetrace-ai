import { z } from 'zod';

export const TASK_STATUSES = ['open', 'in_progress', 'done'] as const;
export const TaskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** One task, as /api/tasks returns it. */
export const TaskSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  assigneeUserId: z.string().uuid().nullable(),
  assigneeName: z.string().nullable(),
  /** The owner as the notes said it, kept when no member matched. */
  ownerText: z.string().nullable(),
  dueDate: IsoDate.nullable(),
  duePhrase: z.string().nullable(),
  status: TaskStatusSchema,
  meetingId: z.string().uuid().nullable(),
  meetingTitle: z.string().nullable(),
  segmentIds: z.array(z.string()),
  githubIssueNumber: z.number().int().nullable(),
  githubIssueUrl: z.string().nullable(),
  source: z.enum(['meeting', 'manual']),
  /** The notes bullet's latest wording: how the meeting page finds a bullet's task. */
  notesText: z.string().nullable(),
  editedByUser: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof TaskSchema>;

/** Sent to the team's room (and the meeting's): open pages refetch. */
export const TaskUpdateEventSchema = z.object({
  type: z.literal('task:update'),
  orgId: z.string().uuid(),
  meetingId: z.string().uuid().nullable(),
  taskIds: z.array(z.string().uuid()),
  action: z.enum(['upsert', 'delete']),
});
export type TaskUpdateEvent = z.infer<typeof TaskUpdateEventSchema>;

/** Open tasks grouped by person, for the brief. `userId: null` is the unassigned group. */
export const PersonTasksSchema = z.object({
  userId: z.string().uuid().nullable(),
  name: z.string().nullable(),
  tasks: z.array(z.object({ id: z.string(), title: z.string(), dueDate: z.string().nullable() })),
});
export type PersonTasks = z.infer<typeof PersonTasksSchema>;

import { describe, it, expect } from 'vitest';
import { BriefSchema, TaskSchema, TaskUpdateEventSchema } from '../src/index.js';

const task = {
  id: '3f8a1c2e-0000-4000-8000-000000000001',
  title: 'Fix the 502',
  assigneeUserId: null,
  assigneeName: null,
  ownerText: 'Kabir',
  dueDate: '2026-12-10',
  duePhrase: 'by Friday',
  status: 'in_progress',
  meetingId: null,
  meetingTitle: null,
  segmentIds: ['s1'],
  githubIssueNumber: null,
  githubIssueUrl: null,
  source: 'meeting',
  notesText: 'Fix the 502',
  editedByUser: false,
  createdAt: '2026-12-03T10:00:00.000Z',
  updatedAt: '2026-12-03T10:00:00.000Z',
};

describe('task types', () => {
  it('accepts a task and refuses an unknown status', () => {
    expect(TaskSchema.parse(task)).toEqual(task);
    expect(TaskSchema.safeParse({ ...task, status: 'blocked' }).success).toBe(false);
  });

  it('describes a task:update for a team', () => {
    const e = { type: 'task:update', orgId: task.id, meetingId: null, taskIds: [task.id], action: 'delete' };
    expect(TaskUpdateEventSchema.parse(e)).toEqual(e);
  });

  it('keeps old briefs valid and carries open tasks per person on new ones', () => {
    const brief = {
      topic: 't', headline: 'h', points: [], openQuestions: [], notCovered: [], suggestedAgenda: [], sources: [], generatedBy: 'empty',
    };
    expect(BriefSchema.safeParse(brief).success).toBe(true);
    const withTasks = { ...brief, openTasks: [{ userId: null, name: null, tasks: [{ id: 'a', title: 'x', dueDate: null }] }] };
    expect(BriefSchema.parse(withTasks).openTasks).toHaveLength(1);
  });
});

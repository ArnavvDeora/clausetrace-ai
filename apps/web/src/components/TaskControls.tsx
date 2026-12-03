import { useState, type JSX } from 'react';
import { TASK_STATUSES, type Task, type TaskStatus } from '@clausetrace/shared';
import { permission, useSession, type Permission, type Role, type SessionStatus } from '../session.js';

export const STATUS_LABEL: Record<TaskStatus, string> = { open: 'Open', in_progress: 'In progress', done: 'Done' };
const VIEWER_OWN_STATUS = 'Viewers can change the status of their own tasks only.';

/** Mirrors the api's rule (routes/tasks.ts): the api enforces, this only explains. */
export function taskPermission(
  task: Task,
  ctx: { status: SessionStatus; role: Role | null; userId: string | null },
): { edit: Permission; status: Permission } {
  const member = permission(ctx.status, ctx.role, 'member');
  if (member.allowed) return { edit: member, status: member };
  const own = ctx.userId !== null && task.assigneeUserId === ctx.userId;
  return {
    edit: { allowed: false, reason: VIEWER_OWN_STATUS },
    status: own ? { allowed: true, reason: '' } : { allowed: false, reason: VIEWER_OWN_STATUS },
  };
}

type Patch = { assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus };

const field =
  'rounded-full border border-edge-btn bg-ink-panel px-2 py-0.5 text-[11px] text-fg-mid disabled:cursor-not-allowed disabled:opacity-50';

/** Status, assignee and due date of one task, edited where it is shown. */
export function TaskControls({
  task,
  members,
  onChange,
}: {
  task: Task;
  /** The team; empty when it is not known (development). */
  members: Array<{ userId: string; name: string }>;
  onChange: (patch: Patch) => Promise<void>;
}): JSX.Element {
  const status = useSession((s) => s.status);
  const role = useSession((s) => s.role);
  const userId = useSession((s) => s.user?.id ?? null);
  const can = taskPermission(task, { status, role, userId });
  const [error, setError] = useState<string | null>(null);
  const send = (patch: Patch): void => {
    setError(null);
    void onChange(patch).catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not save.'));
  };
  const unassigned = task.assigneeUserId === null && task.ownerText ?`Unassigned (said: ${task.ownerText})` : 'Unassigned';
  const known = members.some((m) => m.userId === task.assigneeUserId);

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <select
        aria-label={`Status of ${task.title}`}
        className={field}
        value={task.status}
        disabled={!can.status.allowed}
        title={can.status.allowed ? undefined : can.status.reason}
        onChange={(e) => send({ status: e.target.value as TaskStatus })}
      >
        {TASK_STATUSES.map((s) => (
          <option key={s} value={s}>{STATUS_LABEL[s]}</option>
        ))}
      </select>
      <select
        aria-label={`Assignee of ${task.title}`}
        className={field}
        value={task.assigneeUserId ?? ''}
        disabled={!can.edit.allowed}
        title={can.edit.allowed ? undefined : can.edit.reason}
        onChange={(e) => send({ assigneeUserId: e.target.value === '' ? null : e.target.value })}
      >
        <option value="">{unassigned}</option>
        {!known && task.assigneeUserId !== null && <option value={task.assigneeUserId}>{task.assigneeName ?? 'Former member'}</option>}
        {members.map((m) => (
          <option key={m.userId} value={m.userId}>{m.name}</option>
        ))}
      </select>
      <input
        type="date"
        aria-label={`Due date of ${task.title}`}
        className={field}
        value={task.dueDate ?? ''}
        disabled={!can.edit.allowed}
        title={can.edit.allowed ? (task.duePhrase ?? undefined) : can.edit.reason}
        onChange={(e) => send({ dueDate: e.target.value === '' ? null : e.target.value })}
      />
      {error !== null && (
        <span role="alert" className="text-[11px] text-signal-bad">{error}</span>
      )}
    </span>
  );
}

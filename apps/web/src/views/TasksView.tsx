import { useCallback, useEffect, useState, type JSX } from 'react';
import { TASK_STATUSES, type Task, type TaskStatus } from '@clausetrace/shared';
import { TaskControls, STATUS_LABEL } from '../components/TaskControls.js';
import { connectTaskSocket } from '../socket/tasks.js';
import { createTaskApi, fetchTasks, patchTask } from '../tasksApi.js';
import { loadMembers, useCan, useSession } from '../session.js';
import { hrefFor } from '../nav.js';

type Tab = 'mine' | 'team' | 'unassigned';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'mine', label: 'My tasks' },
  { id: 'team', label: 'Team tasks' },
  { id: 'unassigned', label: 'Unassigned' },
];

/** The local calendar date: due dates are calendar days, and UTC is a day behind in the small hours of IST. */
export const today = (now: Date = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const isOverdue = (t: Task, day: string): boolean => t.status !== 'done' && t.dueDate !== null && t.dueDate < day;

/** My tasks: overdue first, then by due date, undated after, done last. */
export function sortMine(tasks: Task[], day: string): Task[] {
  const rank = (t: Task): number => (t.status === 'done' ? 3 : isOverdue(t, day) ? 0 : t.dueDate !== null ? 1 : 2);
  return [...tasks].sort((a, b) => rank(a) - rank(b) || (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
}

export function TasksView({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const status = useSession((s) => s.status);
  const members = useSession((s) => s.members) ?? [];
  const canAdd = useCan('member');
  const [tab, setTab] = useState<Tab>(status === 'user' ? 'mine' : 'team');
  const [person, setPerson] = useState('');
  const [statusFilter, setStatusFilter] = useState<TaskStatus | ''>('');
  const [meeting, setMeeting] = useState('');
  const [tasks, setTasks] = useState<Task[]>([]);
  /** The team's tasks with no filter: the meeting menu is built from these, so picking one meeting leaves the others on offer. */
  const [everyTask, setEveryTask] = useState<Task[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const load = useCallback(() => {
    const q =
      tab === 'mine'
        ? { assignee: 'me' }
        : tab === 'unassigned'
          ? { assignee: 'none' }
          : { ...(person ? { assignee: person } : {}), ...(statusFilter ? { status: statusFilter } : {}), ...(meeting ? { meeting } : {}) };
    const filtered = tab === 'team' && (person !== '' || statusFilter !== '' || meeting !== '');
    if (filtered) fetchTasks(apiUrl, { orgId }).then(setEveryTask).catch(() => undefined);
    fetchTasks(apiUrl, { orgId, ...q })
      .then((list) => {
        setTasks(list);
        if (!filtered) setEveryTask(list);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load tasks.'));
  }, [apiUrl, orgId, tab, person, statusFilter, meeting]);

  useEffect(load, [load]);
  useEffect(() => connectTaskSocket(apiUrl, () => load()), [apiUrl, load]);
  useEffect(() => {
    if (status === 'user' || status === 'link') void loadMembers().catch(() => undefined);
  }, [status]);

  const day = today();
  const shown = tab === 'mine' ? sortMine(tasks, day) : tasks;
  const meetings = [...new Map(everyTask.filter((t) => t.meetingId).map((t) => [t.meetingId!, t.meetingTitle ?? 'Meeting'])).entries()];
  const memberOptions = members.map((m) => ({ userId: m.userId, name: m.name || m.email }));

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 p-6">
      <h1 className="text-[18px] font-semibold text-fg-bright">Tasks</h1>
      <div role="tablist" className="flex gap-2">
        {TABS.filter((x) => x.id !== 'mine' || status === 'user').map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={tab === x.id}
            onClick={() => setTab(x.id)}
            className={`rounded-full px-3 py-1 text-[13px] ${tab === x.id ? 'bg-ink-chip text-fg-bright' : 'text-fg-mid hover:bg-ink-chip'}`}
          >
            {x.label}
          </button>
        ))}
      </div>

      {tab === 'team' && (
        <div className="flex flex-wrap gap-2 text-[13px]">
          <select aria-label="Filter by person" value={person} onChange={(e) => setPerson(e.target.value)} className="rounded-lg border border-edge-btn bg-ink-panel px-2 py-1">
            <option value="">Everyone</option>
            <option value="none">Unassigned</option>
            {memberOptions.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
          </select>
          <select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as TaskStatus | '')} className="rounded-lg border border-edge-btn bg-ink-panel px-2 py-1">
            <option value="">Any status</option>
            {TASK_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <select aria-label="Filter by meeting" value={meeting} onChange={(e) => setMeeting(e.target.value)} className="rounded-lg border border-edge-btn bg-ink-panel px-2 py-1">
            <option value="">Any meeting</option>
            {meetings.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
        </div>
      )}

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim() === '') return;
          const assignee = tab === 'mine' ? (useSession.getState().user?.id ?? null) : null;
          void createTaskApi(apiUrl, { title: draft.trim(), assigneeUserId: assignee, orgId })
            .then(() => {
              setDraft('');
              load();
            })
            .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not add the task.'));
        }}
      >
        <input aria-label="New task" value={draft} onChange={(e) => setDraft(e.target.value)} disabled={!canAdd.allowed} placeholder="Add a task" className="flex-1 rounded-lg border border-edge-btn bg-ink-panel px-3 py-1.5 text-[13px]" />
        <button type="submit" disabled={!canAdd.allowed} title={canAdd.allowed ? undefined : canAdd.reason} className="rounded-full border border-edge-btn px-3 py-1 text-[13px] disabled:opacity-50">
          Add task
        </button>
      </form>

      {error !== null && <p role="alert" className="text-[13px] text-signal-bad">{error}</p>}
      {shown.length === 0 && error === null && <p className="text-[13px] text-fg-faint">Nothing here.</p>}

      <ul className="flex flex-col gap-2">
        {shown.map((t) => (
          <li key={t.id} aria-label={t.title} className="flex flex-col gap-1 rounded-xl bg-ink-chip p-2.5">
            <div className="flex items-start justify-between gap-2">
              <span className={`text-[13px] ${t.status === 'done' ? 'text-fg-faint line-through' : 'text-fg-body'}`}>{t.title}</span>
              {isOverdue(t, day) && <span className="rounded-full bg-signal-bad/15 px-2 text-[11px] text-signal-bad">Overdue</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-faint">
              <TaskControls task={t} members={memberOptions} onChange={(patch) => patchTask(apiUrl, t.id, patch, orgId).then(load)} />
              {t.meetingId !== null && (
                <a
                  href={`${hrefFor({ view: 'meeting', meetingId: t.meetingId })}${t.segmentIds[0] ? `#line=${encodeURIComponent(t.segmentIds[0])}` : ''}`}
                  className="underline hover:text-fg-mid"
                >
                  {t.meetingTitle ?? 'Meeting'}
                </a>
              )}
              {t.githubIssueUrl && <a href={t.githubIssueUrl} className="underline">#{t.githubIssueNumber}</a>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

import { useState, type DragEvent, type JSX } from 'react';
import { TASK_STATUSES, type Task, type TaskStatus } from '@clausetrace/shared';
import { TaskControls, STATUS_LABEL, taskPermission } from './TaskControls.js';
import { useSession } from '../session.js';
import { hrefFor } from '../nav.js';

type Patch = { assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus };
type Member = { userId: string; name: string };

const NO_MEETING = '__none__';

/** One colour per column, on the column dot and the card's edge, so a card says its state at a glance. */
const STATUS_TONE: Record<TaskStatus, { dot: string; edge: string }> = {
  open: { dot: 'bg-fg-ghost', edge: 'border-l-fg-ghost' },
  in_progress: { dot: 'bg-signal-info', edge: 'border-l-signal-info' },
  done: { dot: 'bg-signal-ok', edge: 'border-l-signal-ok' },
};

export interface Lane {
  id: string;
  title: string;
  meetingId: string | null;
  tasks: Task[];
}

/** Rows of the board: one per meeting, in the order the tasks arrive, with tasks from no meeting last. */
export function lanesOf(tasks: Task[]): Lane[] {
  const lanes = new Map<string, Lane>();
  for (const t of tasks) {
    const id = t.meetingId ?? NO_MEETING;
    let lane = lanes.get(id);
    if (!lane) {
      lane = { id, title: t.meetingId ? (t.meetingTitle ?? 'Meeting') : 'Not from a meeting', meetingId: t.meetingId, tasks: [] };
      lanes.set(id, lane);
    }
    lane.tasks.push(t);
  }
  const all = [...lanes.values()];
  return [...all.filter((l) => l.meetingId !== null), ...all.filter((l) => l.meetingId === null)];
}

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

const shortDate = (iso: string): string => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/**
 * The team's tasks as a board: columns are states, rows are meetings. Drag a card across to
 * change its state; the status menu under "Edit" does the same from the keyboard.
 */
export function TaskBoard({
  tasks,
  members,
  day,
  onPatch,
}: {
  tasks: Task[];
  members: Member[];
  /** Today, as a local calendar date (YYYY-MM-DD): due dates before it are overdue. */
  day: string;
  onPatch: (task: Task, patch: Patch) => Promise<void>;
}): JSX.Element {
  const status = useSession((s) => s.status);
  const role = useSession((s) => s.role);
  const userId = useSession((s) => s.user?.id ?? null);
  const [dragging, setDragging] = useState<Task | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const lanes = lanesOf(tasks);
  const counts = Object.fromEntries(TASK_STATUSES.map((s) => [s, tasks.filter((t) => t.status === s).length])) as Record<TaskStatus, number>;
  const canMove = (t: Task): boolean => taskPermission(t, { status, role, userId }).status.allowed;

  const cellKey = (lane: Lane, s: TaskStatus): string => `${lane.id}:${s}`;
  /** A card moves between columns of its own meeting; its meeting is where it was said. */
  const accepts = (lane: Lane, s: TaskStatus): boolean => dragging !== null && (dragging.meetingId ?? NO_MEETING) === lane.id && dragging.status !== s;

  const drop = (lane: Lane, s: TaskStatus) => (e: DragEvent) => {
    e.preventDefault();
    const task = dragging;
    setDragging(null);
    setOver(null);
    if (task && accepts(lane, s)) void onPatch(task, { status: s }).catch(() => undefined);
  };

  return (
    <div className="overflow-x-auto rounded-xl border border-edge bg-ink-panel">
      <div className="grid min-w-[760px] grid-cols-[200px_repeat(3,minmax(0,1fr))]">
        <div className="border-b border-edge px-3 py-2.5 text-[12px] font-semibold text-fg-mid">Meeting</div>
        {TASK_STATUSES.map((s) => (
          <div key={s} className="flex items-center gap-2 border-b border-l border-edge px-3 py-2.5 text-[12px] font-semibold text-fg-bright">
            <span aria-hidden className={`h-2 w-2 rounded-full ${STATUS_TONE[s].dot}`} />
            {STATUS_LABEL[s]}
            <span className="font-normal text-fg-faint">{counts[s]}</span>
          </div>
        ))}

        {lanes.map((lane) => {
          const done = lane.tasks.filter((t) => t.status === 'done').length;
          const pct = Math.round((done / lane.tasks.length) * 100);
          return (
            <div key={lane.id} role="group" aria-label={lane.title} className="contents">
              <div className="flex flex-col gap-1.5 border-b border-edge bg-ink-head px-3 py-3">
                {lane.meetingId !== null ? (
                  <a href={hrefFor({ view: 'meeting', meetingId: lane.meetingId })} className="text-[13px] font-semibold text-fg-bright hover:underline">
                    {lane.title}
                  </a>
                ) : (
                  <span className="text-[13px] font-semibold text-fg-bright">{lane.title}</span>
                )}
                <span className="text-[11px] text-fg-faint">
                  {lane.tasks.length} {lane.tasks.length === 1 ? 'task' : 'tasks'} · {pct}% done
                </span>
                <div className="h-1 overflow-hidden rounded-full bg-edge" aria-hidden>
                  <div className="h-full rounded-full bg-signal-ok" style={{ width: `${pct}%` }} />
                </div>
              </div>

              {TASK_STATUSES.map((s) => {
                const key = cellKey(lane, s);
                const ok = accepts(lane, s);
                const cards = lane.tasks.filter((t) => t.status === s);
                return (
                  <div
                    key={s}
                    role="list"
                    aria-label={`${lane.title}: ${STATUS_LABEL[s]}`}
                    data-testid={`cell-${key}`}
                    onDragOver={(e) => {
                      if (!ok) return;
                      e.preventDefault();
                      if (over !== key) setOver(key);
                    }}
                    onDragLeave={() => over === key && setOver(null)}
                    onDrop={drop(lane, s)}
                    className={`flex min-h-[72px] flex-col gap-2 border-b border-l border-edge p-2 transition-colors ${
                      ok ? (over === key ? 'bg-ink-raised' : 'bg-ink-sunken') : ''
                    }`}
                  >
                    {cards.map((t) => (
                      <Card
                        key={t.id}
                        task={t}
                        day={day}
                        members={members}
                        movable={canMove(t)}
                        editing={open === t.id}
                        onToggle={() => setOpen(open === t.id ? null : t.id)}
                        onDragStart={() => setDragging(t)}
                        onDragEnd={() => {
                          setDragging(null);
                          setOver(null);
                        }}
                        onPatch={(p) => onPatch(t, p)}
                        dimmed={dragging?.id === t.id}
                      />
                    ))}
                    {ok && cards.length === 0 && (
                      <div className="rounded-lg border border-dashed border-edge-btn py-3 text-center text-[11px] text-fg-faint">Drop here</div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Card({
  task: t,
  day,
  members,
  movable,
  editing,
  dimmed,
  onToggle,
  onDragStart,
  onDragEnd,
  onPatch,
}: {
  task: Task;
  day: string;
  members: Member[];
  movable: boolean;
  editing: boolean;
  dimmed: boolean;
  onToggle: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onPatch: (p: Patch) => Promise<void>;
}): JSX.Element {
  const overdue = t.status !== 'done' && t.dueDate !== null && t.dueDate < day;
  const who = t.assigneeName ?? (t.ownerText ? `said: ${t.ownerText}` : null);
  return (
    <div
      role="listitem"
      aria-label={t.title}
      draggable={movable}
      onDragStart={(e) => {
        e.dataTransfer?.setData('text/plain', t.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={`flex flex-col gap-2 rounded-lg border border-l-4 border-edge bg-ink-panel p-2.5 shadow-sm ${STATUS_TONE[t.status].edge} ${
        movable ? 'cursor-grab active:cursor-grabbing' : ''
      } ${dimmed ? 'opacity-40' : 'hover:shadow-md'}`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className={`text-[13px] font-medium leading-snug ${t.status === 'done' ? 'text-fg-faint line-through' : 'text-fg-bright'}`}>{t.title}</span>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={editing}
          aria-label={`Edit ${t.title}`}
          className="shrink-0 rounded px-1 text-[11px] text-fg-faint hover:bg-ink-chip hover:text-fg-mid"
        >
          {editing ? 'Close' : 'Edit'}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {t.assigneeName ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-edge-chip bg-ink-raised px-2 py-0.5 text-fg-body">
            <span aria-hidden className="font-semibold">{initials(t.assigneeName)}</span>
            {t.assigneeName}
          </span>
        ) : (
          <span className="rounded-full border border-dashed border-edge-btn px-2 py-0.5 text-fg-faint">{who ? `Unassigned (${who})` : 'Unassigned'}</span>
        )}
        {t.dueDate !== null && (
          <span className={`rounded-full px-2 py-0.5 ${overdue ? 'bg-signal-bad/15 text-signal-bad' : 'bg-ink-chip text-fg-mid'}`} title={t.duePhrase ?? undefined}>
            {overdue ? 'Overdue' : 'Due'} {shortDate(t.dueDate)}
          </span>
        )}
        {t.githubIssueUrl && (
          <a href={t.githubIssueUrl} className="rounded-full bg-ink-chip px-2 py-0.5 text-fg-mid hover:underline">
            #{t.githubIssueNumber}
          </a>
        )}
        {t.meetingId !== null && t.segmentIds[0] && (
          <a
            href={`${hrefFor({ view: 'meeting', meetingId: t.meetingId })}#line=${encodeURIComponent(t.segmentIds[0])}`}
            className="text-fg-faint underline hover:text-fg-mid"
            aria-label={`Where it was said in ${t.meetingTitle ?? 'the meeting'}`}
          >
            where it was said
          </a>
        )}
      </div>

      {editing && (
        <div className="border-t border-edge-soft pt-2">
          <TaskControls task={t} members={members} onChange={onPatch} />
        </div>
      )}
    </div>
  );
}

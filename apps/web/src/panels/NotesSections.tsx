import { useState, type JSX } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  GitPullRequest,
  User,
} from 'lucide-react';
import type { Playbook } from '@clausetrace/playbooks';
import type { MeetingNotes, NoteBullet, Task, TaskStatus } from '@clausetrace/shared';
import { TaskControls } from '../components/TaskControls.js';
import { useMeetingStore } from '../store/meetingStore.js';

/** Outcomes first, discussion last: what a reader came for, in the order they want it. */
const ORDER = ['decisions', 'action_items', 'open_questions'];
function rank(key: string): number {
  if (key === 'discussion') return 1000;
  const i = ORDER.indexOf(key);
  return i === -1 ? 100 : i;
}

/** The action item's due date, when the notes carry one (added to the shared schema in parallel). */
type Due = { phrase: string; date: string | null };

/**
 * One rendering for notes wherever they appear — live in the panel, and frozen in a
 * closed meeting's summary — so the two never drift apart. Empty sections are left
 * out. Sections open and close, with their counts on the header; discussion starts
 * closed. A bullet lights up the transcript lines it came from, and "N cited" lists them.
 */
export function NotesSections({
  playbook,
  sections,
  fileTicket,
  tasks = [],
  members = [],
  editTask,
}: {
  playbook: Playbook;
  sections: MeetingNotes;
  /** Files an action item in the team's tracker. Absent: GitHub is not set up here. */
  fileTicket?: (bullet: NoteBullet) => Promise<void>;
  /** The meeting's tasks; an action item shows the one whose notesText is its wording. */
  tasks?: Task[];
  members?: Array<{ userId: string; name: string }>;
  /** Absent (frozen summary): the plain owner chip is shown. */
  editTask?: (task: Task, patch: { assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus }) => Promise<void>;
}): JSX.Element {
  const tickets = useMeetingStore((s) => s.tickets);
  const highlighted = useMeetingStore((s) => s.highlightedSegmentIds);
  const highlight = useMeetingStore((s) => s.highlightSegments);
  const segments = useMeetingStore((s) => s.segments);
  const pressedKey = highlighted.join('|');
  // A decision the room is about to regret is marked where it is written down too.
  const contradictions = useMeetingStore((s) => s.contradictions);
  const conflicted = new Set(contradictions.map((c) => c.decision));
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [showCited, setShowCited] = useState<Record<string, boolean>>({});
  const lineById = new Map(segments.map((seg) => [seg.segmentId, seg]));

  const taskByText = new Map(tasks.filter((t) => t.notesText !== null).map((t) => [t.notesText!, t]));
  const ordered = [...playbook.sections].sort((a, b) => rank(a.key) - rank(b.key));

  return (
    <div className="flex flex-col gap-3 px-4 pb-3">
      {ordered.map((section) => {
        const bullets = sections[section.key] ?? [];
        if (bullets.length === 0) return null;
        // Discussion is context, not outcome: it stays closed until someone wants it.
        const expanded = open[section.key] ?? section.key !== 'discussion';
        const bodyId = `notes-${section.key}`;
        return (
          <section key={section.key} data-section={section.key}>
            <h3 className="sticky top-0 z-10 -mx-4 bg-ink-panel px-4 py-1.5">
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={bodyId}
                onClick={() => setOpen((o) => ({ ...o, [section.key]: !expanded }))}
                className="flex w-full items-center gap-1.5 text-left text-[11px] font-semibold uppercase tracking-label text-fg-faint hover:text-fg-mid focus-visible:outline focus-visible:outline-2 focus-visible:outline-signal-info"
              >
                {expanded ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
                {section.title}
                <span className="rounded-full bg-ink-chip px-1.5 font-normal normal-case text-fg-mid">
                  {bullets.length}
                </span>
              </button>
            </h3>
            {expanded && (
              <ul id={bodyId} className={`mt-1 flex list-none flex-col ${carded(section.key) ? 'gap-2' : 'gap-0.5'}`}>
                {bullets.map((b) => {
                  const pressed = pressedKey !== '' && pressedKey === b.segmentIds.join('|');
                  const conflict = section.key === 'decisions' && conflicted.has(b.text);
                  const isAction = section.key === 'action_items';
                  const due = (b as { due?: Due }).due;
                  const citedKey = `${section.key}:${b.text}`;
                  const citedOpen = showCited[citedKey] === true;
                  return (
                    <li
                      key={b.text}
                      data-segment-ids={b.segmentIds.join(' ')}
                      data-conflict={conflict ? 'true' : undefined}
                      className={`flex flex-col gap-1 ${
                        carded(section.key)
                          ? `rounded-xl border p-1.5 ${
                              conflict ? 'border-signal-bad/40 bg-signal-bad/10' : 'border-transparent bg-ink-chip'
                            }`
                          : ''
                      }`}
                    >
                      <div className="flex items-start gap-1">
                        <button
                          type="button"
                          aria-pressed={pressed}
                          onClick={() => highlight(b.segmentIds)}
                          title="Show the lines this rests on"
                          className={`flex min-w-0 flex-1 gap-2 rounded-lg px-2 py-1 text-left text-[13.5px] leading-snug text-fg-body hover:bg-ink-raised/60 ${
                            pressed ? 'bg-ink-raised ring-1 ring-signal-info/50' : ''
                          }`}
                        >
                          {!carded(section.key) && (
                            <span aria-hidden="true" className="mt-[7px] size-1.5 flex-none rounded-full bg-signal-info" />
                          )}
                          <span className="min-w-0">{b.text}</span>
                          {conflict && (
                            <AlertTriangle
                              className="mt-0.5 size-4 flex-none text-signal-bad"
                              aria-label="Conflicts with team memory"
                            />
                          )}
                        </button>
                        {isAction && (
                          <IssueControl ticket={tickets[b.text]} file={fileTicket ? () => fileTicket(b) : undefined} />
                        )}
                      </div>
                      {(isAction || b.segmentIds.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5 px-2 pb-0.5">
                          {isAction && (() => {
                            const task = taskByText.get(b.text);
                            if (task !== undefined && editTask !== undefined) {
                              return <TaskControls task={task} members={members} onChange={(patch) => editTask(task, patch)} />;
                            }
                            return (
                              <>
                              <span
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-ink-panel px-2 py-0.5 text-[11px] font-medium ${
                                  b.owner ? 'text-fg-mid' : 'text-fg-faint'
                                }`}
                              >
                                <User className="size-3" aria-hidden="true" />
                                {b.owner ? b.owner : 'Unassigned'}
                              </span>
                              {due !== undefined && (
                                <span
                                  title={due.phrase}
                                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-ink-panel px-2 py-0.5 text-[11px] font-medium text-fg-mid"
                                >
                                  <CalendarClock className="size-3" aria-hidden="true" />
                                  {due.date !== null ? `${due.phrase} · ${due.date}` : due.phrase}
                                </span>
                              )}
                              </>
                            );
                          })()}
                          {b.segmentIds.length > 0 && (
                            <button
                              type="button"
                              aria-expanded={citedOpen}
                              aria-label={`${b.segmentIds.length} cited ${b.segmentIds.length === 1 ? "line" : "lines"}`}
                              onClick={() => {
                                setShowCited((c) => ({ ...c, [citedKey]: !citedOpen }));
                                if (!citedOpen) highlight(b.segmentIds);
                              }}
                              className="whitespace-nowrap rounded font-mono text-[10px] text-signal-info hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-signal-info"
                            >
                              {b.segmentIds.length} cited
                            </button>
                          )}
                        </div>
                      )}
                      {citedOpen && (
                        <ul className="mx-2 flex list-none flex-col gap-1 border-l-2 border-edge-strong pl-2 text-[12px] text-fg-mid">
                          {b.segmentIds.map((id) => {
                            const line = lineById.get(id);
                            return (
                              <li key={id}>
                                {line !== undefined ? (
                                  <>
                                    <span className="font-semibold text-fg">{line.speaker ?? 'Unknown'}: </span>
                                    {line.text}
                                  </>
                                ) : (
                                  <span className="text-fg-faint">That line is not loaded in this view.</span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** The issue an action item became, or the button that files it. */
function IssueControl({
  ticket,
  file,
}: {
  ticket: { number: number | null; url: string | null; action: string } | undefined;
  file: (() => Promise<void>) | undefined;
}): JSX.Element | null {
  const [state, setState] = useState<'idle' | 'filing' | 'failed'>('idle');
  if (ticket?.url && ticket.number !== null) {
    return (
      <a
        href={ticket.url}
        target="_blank"
        rel="noreferrer"
        title={ticket.action === 'commented' ? 'Added to an existing issue' : 'Filed as a new issue'}
        className="mt-1 inline-flex flex-none items-center gap-1 rounded-full bg-signal-ok/15 px-2 py-0.5 font-mono text-[11px] text-signal-ok hover:bg-signal-ok/25"
      >
        <GitPullRequest className="size-3" aria-hidden="true" />#{ticket.number}
      </a>
    );
  }
  if (file === undefined) return null;
  return (
    <button
      type="button"
      disabled={state === 'filing'}
      onClick={() => {
        setState('filing');
        void file().then(
          () => setState('idle'),
          () => setState('failed'),
        );
      }}
      className="mt-1 inline-flex flex-none items-center gap-1 rounded-full border border-edge-btn bg-ink-panel px-2.5 py-0.5 text-[11px] font-medium text-fg hover:border-signal-info disabled:opacity-50"
    >
      <GitPullRequest className="size-3" aria-hidden="true" />
      {state === 'filing' ? 'Filing…' : state === 'failed' ? 'Retry issue' : 'Create issue'}
    </button>
  );
}

/** Decisions and action items are things to act on, so they read as cards. */
function carded(key: string): boolean {
  return key === 'decisions' || key === 'action_items';
}

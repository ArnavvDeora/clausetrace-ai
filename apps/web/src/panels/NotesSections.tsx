import { useState, type JSX } from 'react';
import { AlertTriangle, GitPullRequest } from 'lucide-react';
import type { Playbook } from '@clausetrace/playbooks';
import type { MeetingNotes, NoteBullet } from '@clausetrace/shared';
import { useMeetingStore } from '../store/meetingStore.js';

/**
 * One rendering for notes wherever they appear — live in the panel, and frozen in a
 * closed meeting's summary — so the two never drift apart. Empty sections are left
 * out: a heading over nothing is noise, not structure. Each bullet is a button that
 * lights up the transcript lines it came from, which is how a reader checks a note.
 */
export function NotesSections({
  playbook,
  sections,
  fileTicket,
}: {
  playbook: Playbook;
  sections: MeetingNotes;
  /** Files an action item in the team's tracker. Absent: GitHub is not set up here. */
  fileTicket?: (bullet: NoteBullet) => Promise<void>;
}): JSX.Element {
  const tickets = useMeetingStore((s) => s.tickets);
  const highlighted = useMeetingStore((s) => s.highlightedSegmentIds);
  const highlight = useMeetingStore((s) => s.highlightSegments);
  const pressedKey = highlighted.join('|');
  // A decision the room is about to regret is marked where it is written down too.
  const contradictions = useMeetingStore((s) => s.contradictions);
  const conflicted = new Set(contradictions.map((c) => c.decision));

  return (
    <div className="flex flex-col gap-5 px-4 py-3">
      {playbook.sections.map((section) => {
        const bullets = sections[section.key] ?? [];
        if (bullets.length === 0) return null;
        return (
          <section key={section.key}>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-label text-fg-faint">
              {section.title} <span className="font-normal">({bullets.length})</span>
            </h3>
            <ul className={`flex list-none flex-col ${carded(section.key) ? 'gap-2' : 'gap-0.5'}`}>
              {bullets.map((b) => {
                const pressed = pressedKey !== '' && pressedKey === b.segmentIds.join('|');
                const conflict = section.key === 'decisions' && conflicted.has(b.text);
                return (
                  <li
                    key={b.text}
                    data-segment-ids={b.segmentIds.join(' ')}
                    data-conflict={conflict ? 'true' : undefined}
                    className={`flex items-start gap-1 ${
                      carded(section.key)
                        ? `rounded-xl border p-1.5 ${
                            conflict ? 'border-signal-bad/40 bg-signal-bad/10' : 'border-transparent bg-ink-chip'
                          }`
                        : ''
                    }`}
                  >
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
                      <span className="min-w-0">
                        {b.text}
                        {b.owner ? (
                          <span className="ml-2 whitespace-nowrap rounded-full bg-ink-panel px-2 py-0.5 text-[11px] font-medium text-fg-mid">
                            {b.owner}
                          </span>
                        ) : null}
                        <span className="ml-1.5 whitespace-nowrap font-mono text-[10px] text-signal-info">
                          {b.segmentIds.length > 0 ? `${b.segmentIds.length} cited` : ''}
                        </span>
                      </span>
                      {conflict && (
                        <AlertTriangle className="mt-0.5 size-4 flex-none text-signal-bad" aria-label="Conflicts with team memory" />
                      )}
                    </button>
                    {section.key === 'action_items' && (
                      <IssueControl ticket={tickets[b.text]} file={fileTicket ? () => fileTicket(b) : undefined} />
                    )}
                  </li>
                );
              })}
            </ul>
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

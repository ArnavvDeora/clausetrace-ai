import { useState, type JSX } from 'react';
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

  return (
    <div className="flex flex-col gap-4 px-4 py-3">
      {playbook.sections.map((section) => {
        const bullets = sections[section.key] ?? [];
        if (bullets.length === 0) return null;
        return (
          <section key={section.key}>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
              {section.title}
            </h3>
            <ul className="flex list-none flex-col gap-0.5">
              {bullets.map((b) => {
                const pressed = pressedKey !== '' && pressedKey === b.segmentIds.join('|');
                return (
                  <li key={b.text} data-segment-ids={b.segmentIds.join(' ')} className="flex items-start gap-1">
                    <button
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => highlight(b.segmentIds)}
                      className={`flex min-w-0 flex-1 gap-2 rounded px-2 py-1 text-left text-[14px] leading-snug text-fg-body hover:bg-ink-chip ${
                        pressed ? 'bg-signal-info/15 ring-1 ring-signal-info/50' : ''
                      }`}
                    >
                      <span aria-hidden="true" className="text-fg-faint">
                        •
                      </span>
                      <span>
                        {b.text}
                        {b.owner ? (
                          <span className="ml-2 rounded bg-ink-header px-1.5 py-0.5 text-[11px] text-fg-bright">
                            {b.owner}
                          </span>
                        ) : null}
                      </span>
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
        className="mt-1 flex-none rounded border border-signal-ok/40 px-1.5 py-0.5 font-mono text-[11px] text-signal-ok hover:bg-ink-chip"
      >
        #{ticket.number}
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
      className="mt-1 flex-none rounded border border-edge-btn px-1.5 py-0.5 text-[11px] text-fg-mid hover:bg-ink-chip disabled:opacity-50"
    >
      {state === 'filing' ? 'Filing…' : state === 'failed' ? 'Retry issue' : 'Create issue'}
    </button>
  );
}

import type { JSX } from 'react';
import type { Playbook } from '@clausetrace/playbooks';
import type { MeetingNotes } from '@clausetrace/shared';

/**
 * One rendering for notes wherever they appear — live in the panel, and frozen in a
 * closed meeting's summary — so the two never drift apart. Empty sections are left
 * out: a heading over nothing is noise, not structure.
 */
export function NotesSections({
  playbook,
  sections,
}: {
  playbook: Playbook;
  sections: MeetingNotes;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-4">
      {playbook.sections.map((section) => {
        const bullets = sections[section.key] ?? [];
        if (bullets.length === 0) return null;
        return (
          <section key={section.key}>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
              {section.title}
            </h3>
            <ul className="flex flex-col gap-1.5">
              {bullets.map((b) => (
                <li
                  key={b.text}
                  className="text-[14px] leading-snug text-fg-body"
                  data-segment-ids={b.segmentIds.join(' ')}
                >
                  {b.text}
                  {b.owner ? (
                    <span className="ml-2 rounded bg-ink-header px-1.5 py-0.5 text-[11px] text-fg-bright">
                      {b.owner}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

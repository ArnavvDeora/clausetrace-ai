import type { JSX } from 'react';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { PanelShell } from '../components/PanelShell.js';
import { useMeetingStore } from '../store/meetingStore.js';

/**
 * The sections come from the meeting's playbook, so a standup and an incident read
 * differently. Each bullet keeps the ids of the lines it rests on.
 */
export function NotesPanel(): JSX.Element {
  const notes = useMeetingStore((s) => s.notes);
  const type = useMeetingStore((s) => s.meetingType?.type ?? 'brainstorm');
  const playbook = PLAYBOOKS[type];

  return (
    <PanelShell
      title="Live notes"
      subtitle={`${playbook.label} · every line is cited`}
      status={notes === null ? 'empty' : 'ready'}
      emptyMessage="Notes appear here as the meeting talks — decisions, action items and the rest, each tied to what was said."
    >
      <div className="flex flex-col gap-4">
        {playbook.sections.map((section) => {
          const bullets = notes?.sections[section.key] ?? [];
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
    </PanelShell>
  );
}

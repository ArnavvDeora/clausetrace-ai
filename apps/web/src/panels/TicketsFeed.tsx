import type { JSX } from 'react';
import { useMeetingStore } from '../store/meetingStore.js';

/**
 * What the meeting has put in the tracker, as it happens: the moment "make a ticket for
 * that" turns into a real issue is worth the room seeing.
 */
export function TicketsFeed(): JSX.Element | null {
  const tickets = Object.values(useMeetingStore((s) => s.tickets)).filter((t) => t.action !== 'skipped');
  if (tickets.length === 0) return null;

  return (
    <section aria-label="Filed in GitHub" className="rounded border border-signal-ok/40 bg-ink-panel px-4 py-3">
      <h2 className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-faint">
        Filed in GitHub · {tickets.length}
      </h2>
      <ul className="flex flex-col gap-1.5">
        {tickets.map((t) => (
          <li key={t.text} className="flex animate-arrive items-baseline gap-2 text-[13px]">
            <span className="flex-none text-signal-ok">{t.action === 'commented' ? 'Added to existing' : 'Filed'}</span>
            {t.url ? (
              <a href={t.url} target="_blank" rel="noreferrer" className="flex-none font-mono text-signal-info hover:underline">
                #{t.number}
              </a>
            ) : null}
            <span className="min-w-0 truncate text-fg-body">{t.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

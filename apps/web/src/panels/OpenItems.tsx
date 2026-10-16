import { useState, type JSX } from 'react';
import type { OpenActionItem } from '../api.js';

/** What earlier meetings promised and nobody has closed — the first thing a team should see. */
export function OpenItems({
  items,
  onDone,
}: {
  items: OpenActionItem[];
  onDone: (id: string) => Promise<void>;
}): JSX.Element | null {
  const [done, setDone] = useState<Set<string>>(new Set());
  const open = items.filter((i) => !done.has(i.id));
  if (open.length === 0) return null;

  return (
    <section
      aria-label="Open from earlier meetings"
      className="rounded border border-signal-warn/40 bg-ink-panel px-4 py-3"
    >
      <h2 className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-faint">
        Open from earlier meetings · {open.length}
      </h2>
      <ul className="flex flex-col gap-2">
        {open.map((i) => (
          <li key={i.id} className="flex animate-arrive items-start gap-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-[14px] text-fg-body">{i.text}</span>
              <span className="text-[11px] text-fg-faint">
                {[i.owner, i.meetingTitle].filter(Boolean).join(' · ')}
              </span>
            </div>
            <button
              type="button"
              aria-label={`Mark done: ${i.text}`}
              onClick={() => void onDone(i.id).then(() => setDone((s) => new Set(s).add(i.id)))}
              className="flex-none rounded border border-edge-btn px-2 py-1 text-[11px] text-fg-mid hover:bg-ink-chip"
            >
              Mark done
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

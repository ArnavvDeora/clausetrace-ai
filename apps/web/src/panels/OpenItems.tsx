import { useState, type JSX } from 'react';
import { Circle } from 'lucide-react';
import type { OpenActionItem } from '../api.js';
import { useCan } from '../session.js';

/** What earlier meetings promised and nobody has closed — the first thing a team should see. */
export function OpenItems({
  items,
  onDone,
}: {
  items: OpenActionItem[];
  onDone: (id: string) => Promise<void>;
}): JSX.Element | null {
  const can = useCan('member');
  const [done, setDone] = useState<Set<string>>(new Set());
  const open = items.filter((i) => !done.has(i.id));
  if (open.length === 0) return null;

  return (
    <section
      aria-label="Open from earlier meetings"
      className="rounded-2xl border border-signal-warn/40 bg-ink-panel px-4 py-3"
    >
      <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-label text-fg-faint">
        Open from earlier meetings · {open.length}
      </h2>
      <ul className="flex flex-col gap-2">
        {open.map((i) => (
          <li key={i.id} className="flex animate-arrive items-start gap-2.5 rounded-xl bg-ink-chip p-2.5">
            <button
              type="button"
              aria-label={`Mark done: ${i.text}`}
              title={can.allowed ? 'Mark done' : can.reason}
              disabled={!can.allowed}
              onClick={() => void onDone(i.id).then(() => setDone((s) => new Set(s).add(i.id)))}
              className="mt-0.5 flex-none text-fg-faint hover:text-signal-ok disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Circle className="size-4" />
            </button>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-[13px] leading-snug text-fg-body">{i.text}</span>
              <span className="text-[11px] text-fg-faint">
                {[i.owner, i.meetingTitle].filter(Boolean).join(' · ')}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

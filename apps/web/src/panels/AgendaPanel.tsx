import { useState, type JSX } from 'react';
import type { AgendaItem } from '@clausetrace/shared';
import { useCan } from '../session.js';

const STATUS: Record<AgendaItem['status'], { mark: string; label: string; tone: string }> = {
  pending: { mark: '○', label: 'Not yet', tone: 'text-fg-ghost' },
  discussed: { mark: '◐', label: 'Discussed', tone: 'text-signal-warn' },
  decided: { mark: '●', label: 'Decided', tone: 'text-signal-ok' },
};

/**
 * What the meeting set out to cover, and how far each item has got. The ticks come
 * from the notes call, never from a guess: an item moves only on lines that were said,
 * and pressing it lights those lines up.
 */
export function AgendaPanel({
  items,
  onChange,
  onHighlight,
}: {
  items: AgendaItem[];
  /** The whole list of texts: the api keeps the progress of items that did not change. */
  onChange: (texts: string[]) => Promise<void>;
  onHighlight: (segmentIds: string[]) => void;
}): JSX.Element {
  const can = useCan('member');
  const [draft, setDraft] = useState('');
  const decided = items.filter((i) => i.status === 'decided').length;
  const texts = items.map((i) => i.text);

  return (
    <section aria-label="Agenda">
      <h2 className="mb-2.5 text-[11px] font-semibold uppercase tracking-label text-fg-faint">
        {items.length === 0 ? 'Agenda' : `Agenda · ${decided} of ${items.length} decided`}
      </h2>
      {items.length === 0 ? (
        <p className="mb-2 text-[12px] text-fg-dim">
          No agenda yet. Add items here, or use the brief&apos;s suggestion.
        </p>
      ) : (
        <ul className="mb-2.5 flex flex-col gap-1.5">
          {items.map((item) => {
            const s = STATUS[item.status];
            return (
              <li key={item.text} className="group flex items-center gap-2 rounded-xl bg-ink-chip px-3 py-2.5">
                <span aria-hidden className={`w-3 flex-none text-center ${s.tone}`}>
                  {s.mark}
                </span>
                <button
                  type="button"
                  onClick={() => onHighlight(item.segmentIds)}
                  disabled={item.segmentIds.length === 0}
                  className="min-w-0 flex-1 truncate text-left text-[13px] text-fg-body enabled:hover:text-fg-bright"
                >
                  {item.text}
                </button>
                <span className={`flex-none rounded-full bg-ink-panel px-2 py-0.5 text-[10px] font-semibold uppercase ${s.tone}`}>{s.label}</span>
                {can.allowed && (
                  <button
                    type="button"
                    aria-label={`Remove ${item.text}`}
                    onClick={() => void onChange(texts.filter((t) => t !== item.text))}
                    className="flex-none px-1 text-[12px] text-fg-ghost opacity-0 hover:text-fg-mid focus:opacity-100 group-hover:opacity-100"
                  >
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const text = draft.trim();
          if (text === '' || texts.includes(text)) return;
          void onChange([...texts, text]);
          setDraft('');
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add an item…"
          maxLength={200}
          disabled={!can.allowed}
          title={can.allowed ? undefined : can.reason}
          className="w-full rounded-xl border border-edge bg-ink-sunken px-3 py-2 text-[12px] text-fg placeholder:text-fg-ghost focus:border-signal-info focus:outline-none"
        />
      </form>
    </section>
  );
}

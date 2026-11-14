import type { JSX } from 'react';
import { useMeetingStore } from '../store/meetingStore.js';

/**
 * The product's sharpest moment: the room is about to decide against itself. Shown
 * above everything else in the memory column, and as an alert, because it should
 * interrupt.
 */
export function Contradictions(): JSX.Element | null {
  const items = useMeetingStore((s) => s.contradictions);
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {items.map((c) => (
        <article
          key={`${c.decision}|${c.previous.docId}`}
          role="alert"
          className={`flex animate-arrive flex-col gap-1.5 rounded border px-4 py-3 ${
            c.relation === 'contradicts'
              ? 'border-signal-bad/60 bg-signal-bad/10'
              : 'border-signal-warn/60 bg-signal-warn/10'
          }`}
        >
          <span className="font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-bright">
            ⚠ {c.relation === 'contradicts' ? 'Contradicts' : 'Updates'}{' '}
            {c.previous.kind === 'document' ? `your document ${c.previous.title}` : `a decision from ${c.previous.date}`}
          </span>
          <p className="text-[14px] text-fg-bright">{c.decision}</p>
          {c.previous.kind === 'document' ? (
            <blockquote className="border-l-2 border-edge-strong pl-2 text-[12px] text-fg-mid">
              “{c.previous.excerpt}”
            </blockquote>
          ) : (
            <p className="text-[12px] text-fg-mid">
              Earlier: <span>{c.previous.title}</span>
            </p>
          )}
          <p className="text-[12px] text-fg-faint">{c.reason}</p>
        </article>
      ))}
    </div>
  );
}

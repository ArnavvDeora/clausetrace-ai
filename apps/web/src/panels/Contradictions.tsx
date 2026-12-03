import type { JSX } from 'react';
import { ShieldAlert } from 'lucide-react';
import { citationLabel, documentKindLabel } from '@clausetrace/shared';
import { useMeetingStore } from '../store/meetingStore.js';

/**
 * The product's sharpest moment: the room is about to decide against itself. Shown
 * above everything else in the copilot, and as an alert, because it should interrupt.
 */
export function Contradictions(): JSX.Element | null {
  const items = useMeetingStore((s) => s.contradictions);
  const highlight = useMeetingStore((s) => s.highlightSegments);
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {items.map((c) => {
        const hard = c.relation === 'contradicts';
        return (
          <article
            key={`${c.decision}|${c.previous.docId}`}
            role="alert"
            className={`flex animate-arrive flex-col gap-1.5 rounded-xl border p-3 ${
              hard ? 'border-signal-bad/40 bg-signal-bad/10' : 'border-signal-warn/40 bg-signal-warn/10'
            }`}
          >
            <span
              className={`flex items-center gap-1.5 text-xs font-semibold ${hard ? 'text-signal-bad' : 'text-signal-warn'}`}
            >
              <ShieldAlert className="size-4 flex-none" aria-hidden="true" />
              <span>
                {hard ? 'Contradicts' : 'Updates'}{' '}
                {c.previous.kind === 'document'
                  ? `your ${c.previous.docKind ? documentKindLabel(c.previous.docKind) : 'document'} ${c.previous.title}`
                  : `a decision from ${c.previous.date}`}
              </span>
            </span>
            <p className="text-[13px] font-medium leading-snug text-fg-bright">{c.decision}</p>
            {c.previous.kind === 'document' ? (
              <>
                <blockquote
                  className={`border-l-2 pl-2 text-[11.5px] italic text-fg-mid ${
                    hard ? 'border-signal-bad/60' : 'border-signal-warn/60'
                  }`}
                >
                  “{c.previous.excerpt}”
                </blockquote>
                <p className="text-[11px] text-fg-faint">{citationLabel(c.previous.docKind, c.previous.locator)}</p>
              </>
            ) : (
              <p className="text-[12px] text-fg-mid">
                Earlier: <span>{c.previous.title}</span>
              </p>
            )}
            <p className="text-[11.5px] text-fg-faint">{c.reason}</p>
            {c.segmentIds.length > 0 && (
              <button
                type="button"
                onClick={() => highlight(c.segmentIds)}
                className={`self-end text-[11px] font-semibold hover:underline ${hard ? 'text-signal-bad' : 'text-signal-warn'}`}
              >
                Show where it was said →
              </button>
            )}
          </article>
        );
      })}
    </div>
  );
}

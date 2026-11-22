import { useEffect, useRef, type JSX } from 'react';
import { Sparkles, X } from 'lucide-react';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import type { StoredSummary } from '../api.js';
import { NotesSections } from '../panels/NotesSections.js';
import { provenance } from './PostmortemDialog.js';

/**
 * A closed meeting that was not an incident: the summary a teammate who missed it
 * would read, over the notes it was written from. Same modal as the post-mortem, for
 * the same reason — it is read after the meeting, not alongside it.
 */
export function SummaryDialog({
  summary,
  onClose,
}: {
  summary: StoredSummary;
  onClose: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  // Closed through the element so the browser restores focus (see PostmortemDialog).
  const dismiss = (): void => ref.current?.close();

  return (
    <dialog
      ref={ref}
      aria-modal="true"
      aria-label="Meeting summary"
      onClose={onClose}
      className="w-[min(52rem,94vw)] rounded-2xl border border-edge bg-ink-panel p-0 text-fg shadow-2xl backdrop:bg-black/50 backdrop:backdrop-blur-[2px]"
    >
      <header className="flex items-start gap-4 border-b border-edge px-6 py-5">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-signal-info">
            <Sparkles className="size-4" aria-hidden="true" />
            {PLAYBOOKS[summary.playbook].label} summary
          </span>
          <p className="text-[16px] leading-relaxed text-fg-bright">{summary.summary}</p>
          <span
            data-testid="generated-by"
            className="w-fit rounded-full bg-ink-raised px-2.5 py-0.5 text-[11px] font-medium text-signal-info"
          >
            {provenance(summary.generatedBy)}
          </span>
        </div>
        <button
          type="button"
          onClick={dismiss}
          title="Close (Esc)"
          className="inline-flex flex-none items-center gap-1.5 rounded-full border border-edge-btn bg-ink-panel px-3.5 py-2 text-xs font-medium text-fg-mid hover:bg-ink-chip"
        >
          <X className="size-3.5" aria-hidden="true" />
          Close
        </button>
      </header>
      <div className="max-h-[60vh] overflow-y-auto px-2 py-3">
        <NotesSections playbook={PLAYBOOKS[summary.playbook]} sections={summary.notes} />
      </div>
    </dialog>
  );
}

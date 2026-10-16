import { useEffect, useRef, type JSX } from 'react';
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
      className="w-[min(52rem,94vw)] rounded-lg border border-edge-strong bg-ink-panel p-0 text-fg backdrop:bg-black/70"
    >
      <header className="flex items-start gap-4 border-b border-edge px-7 py-5">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-faint">
            {PLAYBOOKS[summary.playbook].label} summary
          </span>
          <p className="text-[17px] leading-relaxed text-fg-bright">{summary.summary}</p>
          <span
            data-testid="generated-by"
            className="w-fit rounded-sm border border-signal-info/45 px-2 py-1 font-mono text-[9.5px] font-semibold uppercase tracking-label text-signal-info"
          >
            {provenance(summary.generatedBy)}
          </span>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="flex-none rounded border border-edge-btn px-3.5 py-3 text-[12.5px] font-semibold text-fg-mid hover:bg-ink-chip"
        >
          Close
        </button>
      </header>
      <div className="max-h-[60vh] overflow-y-auto px-7 py-5">
        <NotesSections playbook={PLAYBOOKS[summary.playbook]} sections={summary.notes} />
      </div>
    </dialog>
  );
}

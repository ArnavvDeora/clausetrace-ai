import { useState, type JSX } from 'react';
import { citationLabel, type Brief } from '@clausetrace/shared';

/**
 * Where the team left off, written as the meeting opened: the first thing the room
 * reads, then folded away. Every point names the meeting it came from.
 */
export function BriefCard({
  brief,
  hasAgenda,
  onUseAgenda,
}: {
  brief: Brief;
  /** An agenda the room already has is not replaced from here. */
  hasAgenda: boolean;
  onUseAgenda: (items: string[]) => Promise<void>;
}): JSX.Element {
  const [open, setOpen] = useState(true);
  const byN = new Map(brief.sources.map((s) => [s.n, s]));

  return (
    <section aria-label="Brief" className="rounded-2xl border border-signal-info/40 bg-ink-panel px-4 py-3">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-label text-fg-faint">
          Before this meeting
        </h2>
        {brief.generatedBy !== 'empty' && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="text-[11px] text-fg-dim hover:text-fg-mid"
          >
            {open ? 'Hide brief' : 'Show brief'}
          </button>
        )}
      </div>
      <p className="text-[14px] leading-snug text-fg-bright">{brief.headline}</p>

      {open && brief.generatedBy !== 'empty' && (
        <div className="mt-3 flex flex-col gap-3">
          {brief.points.length > 0 && (
            <ul className="flex flex-col gap-2">
              {brief.points.map((p) => (
                <li key={p.text} className="flex flex-col">
                  <span className="text-[13px] text-fg-body">{p.text}</span>
                  {p.sources.map((n) => {
                    const s = byN.get(n);
                    return s === undefined ? null : (
                      <span key={n} className="text-[11px] text-fg-faint">
                        {s.kind === 'document'
                          ? citationLabel(s.docKind, s.title)
                          : `${s.title} · ${s.date}`}
                      </span>
                    );
                  })}
                </li>
              ))}
            </ul>
          )}
          <List title="Still open" items={brief.openQuestions} />
          <List title="Not covered last time" items={brief.notCovered} />
          {brief.suggestedAgenda.length > 0 && (
            <div>
              <List title="Suggested agenda" items={brief.suggestedAgenda} ordered />
              {!hasAgenda && (
                <button
                  type="button"
                  onClick={() => void onUseAgenda(brief.suggestedAgenda)}
                  className="mt-2 rounded-full border border-edge-btn bg-ink-panel px-2.5 py-1 text-[11px] text-fg-mid hover:bg-ink-chip"
                >
                  Use as agenda
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {open && brief.openTasks !== undefined && brief.openTasks.length > 0 && (
        <section aria-label="Open tasks" className="mt-3">
          <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-label text-fg-faint">Open tasks</h3>
          <ul className="flex flex-col gap-1.5">
            {brief.openTasks.map((p) => (
              <li key={p.userId ?? 'unassigned'} className="text-[13px] text-fg-body">
                <span className="font-medium text-fg-bright">{p.name ?? 'Unassigned'}</span>
                <ul className="ml-3 list-disc">
                  {p.tasks.map((t) => (
                    <li key={t.id}>{t.dueDate ? `${t.title} · due ${t.dueDate}` : t.title}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

function List({
  title,
  items,
  ordered = false,
}: {
  title: string;
  items: string[];
  ordered?: boolean;
}): JSX.Element | null {
  if (items.length === 0) return null;
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <div>
      <h3 className="mb-1 text-[11px] font-semibold text-fg-label">{title}</h3>
      <Tag className={`flex flex-col gap-1 pl-4 text-[13px] text-fg-body ${ordered ? 'list-decimal' : 'list-disc'}`}>
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </Tag>
    </div>
  );
}

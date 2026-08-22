import { useState, type JSX } from 'react';
import { useIncidentStore } from '../store/incidentStore.js';
import { HighlightedText } from '../components/HighlightedText.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';

/**
 * A thirty-minute incident is roughly 400 segments. Rendering the last 300 with a
 * control to reveal the rest is enough, and a virtualiser would be real complexity
 * for a problem that is not present (§8.3).
 */
export const MAX_RENDERED_SEGMENTS = 300;

export function TranscriptPanel(): JSX.Element {
  const segments = useIncidentStore((s) => s.segments);
  const mentionsBySegment = useIncidentStore((s) => s.mentionsBySegment);
  const connection = useIncidentStore((s) => s.connection);
  const focusedEntityId = useIncidentStore((s) => s.focusedEntityId);
  const [showAll, setShowAll] = useState(false);

  const hidden = Math.max(0, segments.length - MAX_RENDERED_SEGMENTS);
  const visible = showAll || hidden === 0 ? segments : segments.slice(hidden);

  const status: PanelStatus =
    segments.length === 0 ? 'empty' : connection === 'offline' ? 'stale' : 'ready';

  return (
    <PanelShell
      title="Live transcript"
      status={status}
      emptyMessage="No transcript yet — waiting for audio."
    >
      {/* A transcript is a list that grows at the end, which is exactly what role=log
          means. Polite, because assertive would talk over the engineer mid-sentence
          every few seconds for the length of the incident. */}
      <div role="log" aria-live="polite" className="flex flex-col gap-2 p-3">
        {hidden > 0 && !showAll && (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="self-start rounded border border-slate-700 px-2 py-0.5 text-xs text-slate-400 hover:bg-slate-800"
          >
            Load earlier ({hidden})
          </button>
        )}

        {visible.map((s) => {
          const mentions = mentionsBySegment[s.segmentId] ?? [];
          // Dimmed, not filtered: an engineer looking at an error wants the sentence
          // before it, which a filter hides and a dim keeps one glance away — and
          // nothing moves, so the reader's place on screen survives the click.
          const dimmed =
            focusedEntityId !== null && !mentions.some((m) => m.entityId === focusedEntityId);

          return (
            <div
              key={s.segmentId}
              data-testid="segment-row"
              data-dimmed={String(dimmed)}
              className={`flex gap-3 text-sm ${dimmed ? 'opacity-30' : ''}`}
            >
              <span className="w-14 shrink-0 text-xs text-slate-500">{s.speaker ?? '—'}</span>
              <span
                data-testid="segment-text"
                data-interim={String(!s.isFinal)}
                className={s.isFinal ? 'text-slate-200' : 'italic text-slate-500'}
              >
                <HighlightedText
                  text={s.text}
                  mentions={mentions}
                  focusedEntityId={focusedEntityId}
                />
              </span>
            </div>
          );
        })}
      </div>
    </PanelShell>
  );
}

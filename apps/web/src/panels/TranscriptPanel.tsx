import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { useMeetingStore } from '../store/meetingStore.js';
import { HighlightedText } from '../components/HighlightedText.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';
import { speakerColour, speakerOrder } from '../speakers.js';

/**
 * A thirty-minute meeting is roughly 400 segments. Rendering the last 300 with a
 * control to reveal the rest is enough, and a virtualiser would be real complexity
 * for a problem that is not present (§8.3).
 */
export const MAX_RENDERED_SEGMENTS = 300;

export function TranscriptPanel(): JSX.Element {
  const segments = useMeetingStore((s) => s.segments);
  const mentionsBySegment = useMeetingStore((s) => s.mentionsBySegment);
  const connection = useMeetingStore((s) => s.connection);
  const focusedEntityId = useMeetingStore((s) => s.focusedEntityId);
  const health = useMeetingStore((s) => s.health);
  const highlighted = useMeetingStore((s) => s.highlightedSegmentIds);
  const [showAll, setShowAll] = useState(false);

  // A pressed note brings the first line it cites into view, so checking a note is
  // one click rather than a scroll through the whole call.
  const firstHighlighted = highlighted[0];
  useEffect(() => {
    if (firstHighlighted === undefined) return;
    document
      .querySelector(`[data-segment-id="${firstHighlighted}"]`)
      ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [firstHighlighted]);

  const order = useMemo(() => speakerOrder(segments), [segments]);

  const logRef = useRef<HTMLDivElement>(null);
  const lastId = segments.at(-1)?.segmentId;
  useEffect(() => {
    const scroller = logRef.current?.parentElement;
    if (!scroller) return;
    // Follow the conversation unless the reader has scrolled up to reread it.
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
    if (nearBottom) scroller.scrollTop = scroller.scrollHeight;
  }, [lastId, segments.length]);

  const hidden = Math.max(0, segments.length - MAX_RENDERED_SEGMENTS);
  const visible = showAll || hidden === 0 ? segments : segments.slice(hidden);

  const asrDegraded = health !== null && health.stage === 'asr' && health.status !== 'OK';
  const status: PanelStatus =
    segments.length === 0
      ? 'empty'
      : connection === 'offline'
        ? 'stale'
        : asrDegraded
          ? 'degraded'
          : 'ready';

  return (
    <PanelShell
      title="Live transcript"
      status={status}
      degradedMessage="Fallback recogniser"
      emptyMessage="No transcript yet — waiting for audio. If ClauseTrace is waiting in the call's lobby, let it in. Speech appears here as people talk."
    >
      {/* A transcript is a list that grows at the end, which is exactly what role=log
          means. Polite, because assertive would talk over the engineer mid-sentence
          every few seconds for the length of the meeting. */}
      <div ref={logRef} role="log" aria-live="polite" className="flex flex-col gap-2.5 px-4 py-3">
        {hidden > 0 && !showAll && (
          <div className="flex items-center gap-3 pb-1">
            <span className="font-mono text-[10.5px] text-fg-faint">
              {hidden} earlier segments hidden
            </span>
            <span className="h-px flex-1 bg-edge-soft" />
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="rounded-sm border border-signal-info/30 px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-signal-info hover:bg-signal-info/10"
            >
              Load earlier
            </button>
          </div>
        )}

        {visible.map((s) => {
          const mentions = mentionsBySegment[s.segmentId] ?? [];
          // Dimmed, not filtered: an engineer looking at an error wants the sentence
          // before it, which a filter hides and a dim keeps one glance away — and
          // nothing moves, so the reader's place on screen survives the click.
          const lit = highlighted.includes(s.segmentId);
          const dimmed =
            focusedEntityId !== null && !mentions.some((m) => m.entityId === focusedEntityId);

          return (
            <div
              key={s.segmentId}
              data-testid="segment-row"
              data-segment-id={s.segmentId}
              data-dimmed={String(dimmed)}
              data-highlighted={String(lit)}
              className={`grid grid-cols-[4.5rem_1fr] items-baseline gap-3 ${
                dimmed ? 'opacity-30' : ''
              } ${lit ? 'rounded bg-signal-info/10 ring-1 ring-signal-info/40' : ''}`}
            >
              <span
                className={`truncate text-right font-mono text-[10.5px] font-semibold uppercase tracking-wide ${speakerColour(s.speaker, order)}`}
              >
                {s.speaker ?? '—'}
              </span>
              <p
                data-testid="segment-text"
                data-interim={String(!s.isFinal)}
                className={`text-[15px] leading-relaxed ${
                  s.isFinal ? 'text-fg-body' : 'italic text-fg-dim/70'
                }`}
              >
                <HighlightedText
                  text={s.text}
                  mentions={mentions}
                  focusedEntityId={focusedEntityId}
                />
                {!s.isFinal && (
                  <span
                    aria-hidden="true"
                    className="ml-1.5 inline-block h-[0.9em] w-[6px] translate-y-[1px] bg-signal-info/70"
                  />
                )}
              </p>
            </div>
          );
        })}
      </div>
    </PanelShell>
  );
}

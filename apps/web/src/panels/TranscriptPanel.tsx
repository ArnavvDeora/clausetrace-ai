import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { ChevronDown, ChevronUp, Filter, X } from 'lucide-react';
import { useMeetingStore } from '../store/meetingStore.js';
import { HighlightedText } from '../components/HighlightedText.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';
import { initials, speakerAvatar, speakerColour, speakerOrder } from '../speakers.js';
import { segmentsOf } from './EntityTagBar.js';

/**
 * A thirty-minute meeting is roughly 400 segments. Rendering the last 300 with a
 * control to reveal the rest is enough, and a virtualiser would be real complexity
 * for a problem that is not present (§8.3).
 */
export const MAX_RENDERED_SEGMENTS = 300;

function scrollToSegment(id: string): void {
  document
    .querySelector(`[data-segment-id="${id}"]`)
    ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
}

function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function TranscriptPanel(): JSX.Element {
  const segments = useMeetingStore((s) => s.segments);
  const entities = useMeetingStore((s) => s.entities);
  const mentionsBySegment = useMeetingStore((s) => s.mentionsBySegment);
  const connection = useMeetingStore((s) => s.connection);
  const focusedEntityId = useMeetingStore((s) => s.focusedEntityId);
  const focusEntity = useMeetingStore((s) => s.focusEntity);
  const speakerFilter = useMeetingStore((s) => s.speakerFilter);
  const showPos = useMeetingStore((s) => s.showPos);
  const filterSpeaker = useMeetingStore((s) => s.filterSpeaker);
  const health = useMeetingStore((s) => s.health);
  const highlighted = useMeetingStore((s) => s.highlightedSegmentIds);
  const [showAll, setShowAll] = useState(false);

  // A pressed note brings the first line it cites into view, so checking a note is
  // one click rather than a scroll through the whole call.
  const firstHighlighted = highlighted[0];
  useEffect(() => {
    if (firstHighlighted !== undefined) scrollToSegment(firstHighlighted);
  }, [firstHighlighted]);

  // Following an entity steps through the lines that name it, from the first.
  const followed = entities.find((e) => e.entityId === focusedEntityId) ?? null;
  const followedLines = useMemo(() => (followed ? segmentsOf(followed) : []), [followed]);
  const [step, setStep] = useState(0);
  useEffect(() => {
    setStep(0);
    // A filtered transcript could hide the very line being jumped to.
    if (focusedEntityId !== null) filterSpeaker(null);
  }, [focusedEntityId, filterSpeaker]);
  const current = followedLines[Math.min(step, followedLines.length - 1)];
  useEffect(() => {
    if (current !== undefined) scrollToSegment(current);
  }, [current]);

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

  const shown = speakerFilter === null ? segments : segments.filter((s) => s.speaker === speakerFilter);
  const hidden = Math.max(0, shown.length - MAX_RENDERED_SEGMENTS);
  const visible = showAll || hidden === 0 ? shown : shown.slice(hidden);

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
    <div className="flex h-full min-h-0 flex-col">
      {(speakerFilter !== null || followed !== null) && (
        <div className="mb-2 flex flex-none flex-wrap items-center gap-2">
          {speakerFilter !== null && (
            <button
              type="button"
              onClick={() => filterSpeaker(null)}
              aria-label={`Show everyone, not only ${speakerFilter}`}
              className="inline-flex items-center gap-1 rounded-full bg-ink-raised px-2.5 py-1 text-[11px] font-medium text-signal-info"
            >
              <Filter className="size-3" aria-hidden="true" />
              Only {speakerFilter}
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
          {followed !== null && (
            <div
              data-testid="entity-navigator"
              className="inline-flex items-center gap-1.5 rounded-full border border-edge-strong bg-ink-panel px-2.5 py-1 text-[11px] text-fg"
            >
              <span className="font-mono font-semibold">{followed.value}</span>
              <span className="text-fg-mid">
                {followedLines.length === 0 ? '0/0' : `${Math.min(step, followedLines.length - 1) + 1}/${followedLines.length}`}
              </span>
              <button
                type="button"
                aria-label="Previous mention"
                disabled={followedLines.length < 2}
                onClick={() => setStep((i) => (i - 1 + followedLines.length) % followedLines.length)}
                className="rounded p-0.5 hover:text-signal-info disabled:opacity-40"
              >
                <ChevronUp className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Next mention"
                disabled={followedLines.length < 2}
                onClick={() => setStep((i) => (i + 1) % followedLines.length)}
                className="rounded p-0.5 hover:text-signal-info disabled:opacity-40"
              >
                <ChevronDown className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Stop following"
                onClick={() => focusEntity(focusedEntityId)}
                className="rounded p-0.5 hover:text-signal-bad"
              >
                <X className="size-3" />
              </button>
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1">
        <PanelShell
          title="Live transcript"
          status={status}
          count={segments.length === 0 ? undefined : shown.length}
          degradedMessage="Fallback recogniser"
          emptyMessage="No transcript yet — waiting for audio. If ClauseTrace is waiting in the call's lobby, let it in. Speech appears here as people talk."
        >
          {/* A transcript is a list that grows at the end, which is exactly what role=log
              means. Polite, because assertive would talk over the engineer mid-sentence
              every few seconds for the length of the meeting. */}
          <div ref={logRef} role="log" aria-live="polite" className="flex flex-col gap-1.5 p-3">
            {hidden > 0 && !showAll && (
              <div className="flex items-center gap-3 pb-1">
                <span className="text-[11px] text-fg-faint">{hidden} earlier segments hidden</span>
                <span className="h-px flex-1 bg-edge-soft" />
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  className="rounded-full border border-signal-info/30 px-2.5 py-1 text-[11px] font-medium text-signal-info hover:bg-signal-info/10"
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
              const lit = highlighted.includes(s.segmentId) || s.segmentId === current;
              const dimmed =
                focusedEntityId !== null && !mentions.some((m) => m.entityId === focusedEntityId);

              return (
                <div
                  key={s.segmentId}
                  data-testid="segment-row"
                  data-segment-id={s.segmentId}
                  data-dimmed={String(dimmed)}
                  data-highlighted={String(highlighted.includes(s.segmentId))}
                  className={`rounded-xl border p-2.5 transition-all duration-300 ${
                    dimmed ? 'opacity-30' : ''
                  } ${
                    lit
                      ? 'border-signal-info bg-ink-raised ring-2 ring-signal-info/30'
                      : 'border-transparent bg-ink-sunken/70 hover:border-edge'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={`flex size-5 flex-none items-center justify-center rounded-full text-[9px] font-semibold text-white ${speakerAvatar(s.speaker, order)}`}
                    >
                      {initials(s.speaker)}
                    </span>
                    <span className={`truncate text-xs font-semibold ${speakerColour(s.speaker, order)}`}>
                      {s.speaker ?? '—'}
                    </span>
                    <span className="font-mono text-[10.5px] text-fg-faint">{clock(s.ts)}</span>
                  </div>
                  <p
                    data-testid="segment-text"
                    data-interim={String(!s.isFinal)}
                    className={`pl-7 text-[14px] leading-relaxed ${
                      s.isFinal ? 'text-fg-body' : 'italic text-fg-dim/70'
                    }`}
                  >
                    <HighlightedText
                      text={s.text}
                      mentions={mentions}
                      focusedEntityId={focusedEntityId}
                      showPos={showPos}
                      onSelect={(id) => {
                        if (id !== focusedEntityId) focusEntity(id);
                      }}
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
      </div>
    </div>
  );
}

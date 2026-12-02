import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleHelp,
  Filter,
  ListTodo,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react';
import { useMeetingStore } from '../store/meetingStore.js';
import { HighlightedText } from '../components/HighlightedText.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';
import { SpeakerAlias } from '../components/SpeakerAlias.js';
import { initials, speakerAvatar, speakerColour, speakerOrder } from '../speakers.js';
import { segmentsOf } from './EntityTagBar.js';
import { groupSegments, showTime, tagLine, type LineTag } from '../lineTags.js';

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

/** Everything except "info", which is most lines and would only add noise as a pill. */
type ShownTag = Exclude<LineTag, 'info'>;

const TAG_STYLES: Record<
  ShownTag,
  { label: string; filterLabel: string; Icon: typeof Wrench; cls: string }
> = {
  issue: { label: 'Issue', filterLabel: 'Issues', Icon: TriangleAlert, cls: 'border-signal-bad/40 bg-signal-bad/10 text-signal-badText' },
  fix: { label: 'Fix', filterLabel: 'Fixes', Icon: Wrench, cls: 'border-signal-ok/40 bg-signal-ok/10 text-signal-ok' },
  decision: { label: 'Decision', filterLabel: 'Decisions', Icon: CircleCheck, cls: 'border-signal-info/40 bg-signal-info/10 text-signal-info' },
  action: { label: 'Action', filterLabel: 'Actions', Icon: ListTodo, cls: 'border-signal-warn/40 bg-signal-warn/10 text-signal-warn' },
  question: { label: 'Question', filterLabel: 'Questions', Icon: CircleHelp, cls: 'border-edge-strong bg-ink-chip text-fg' },
};
const SHOWN_TAGS = Object.keys(TAG_STYLES) as ShownTag[];

function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function clockFull(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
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
  const [lineFilter, setLineFilter] = useState<ShownTag | null>(null);
  const [atBottom, setAtBottom] = useState(true);

  // A pressed note brings the first line it cites into view, so checking a note is
  // one click rather than a scroll through the whole call.
  const firstHighlighted = highlighted[0];
  useEffect(() => {
    if (firstHighlighted === undefined) return;
    // A filter could hide the very line the note cites.
    setLineFilter(null);
    filterSpeaker(null);
    scrollToSegment(firstHighlighted);
  }, [firstHighlighted, filterSpeaker]);

  // Following an entity steps through the lines that name it, from the first.
  const followed = entities.find((e) => e.entityId === focusedEntityId) ?? null;
  const followedLines = useMemo(() => (followed ? segmentsOf(followed) : []), [followed]);
  const [step, setStep] = useState(0);
  useEffect(() => {
    setStep(0);
    // A filtered transcript could hide the very line being jumped to.
    if (focusedEntityId !== null) {
      filterSpeaker(null);
      setLineFilter(null);
    }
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

  const tagOf = useMemo(() => new Map(segments.map((s) => [s.segmentId, tagLine(s.text)])), [segments]);
  const tagCounts = useMemo(() => {
    const counts: Record<ShownTag, number> = { issue: 0, fix: 0, decision: 0, action: 0, question: 0 };
    // Interim lines are still being said and carry no pill, so they are not counted.
    for (const s of segments) {
      const t = tagOf.get(s.segmentId);
      if (s.isFinal && t !== undefined && t !== 'info') counts[t] += 1;
    }
    return counts;
  }, [tagOf, segments]);

  const bySpeaker = speakerFilter === null ? segments : segments.filter((s) => s.speaker === speakerFilter);
  const shown = lineFilter === null ? bySpeaker : bySpeaker.filter((s) => tagOf.get(s.segmentId) === lineFilter);
  const hidden = Math.max(0, shown.length - MAX_RENDERED_SEGMENTS);
  const visible = showAll || hidden === 0 ? shown : shown.slice(hidden);
  const groups = useMemo(() => groupSegments(visible), [visible]);
  const timeShown = useMemo(() => showTime(groups), [groups]);

  // "Jump to live" is offered once the reader has scrolled away from the newest line.
  const hasLines = segments.length > 0;
  useEffect(() => {
    const scroller = logRef.current?.parentElement;
    if (!scroller) return;
    const onScroll = (): void =>
      setAtBottom(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [hasLines]);

  const jumpToLive = (): void => {
    const scroller = logRef.current?.parentElement;
    if (!scroller) return;
    scroller.scrollTo?.({ top: scroller.scrollHeight, behavior: 'smooth' });
    if (!scroller.scrollTo) scroller.scrollTop = scroller.scrollHeight;
    setAtBottom(true);
  };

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

      {segments.length > 0 && (
        <div
          role="group"
          aria-label="Filter lines by kind"
          data-testid="line-filter"
          className="mb-2 flex flex-none flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            aria-pressed={lineFilter === null}
            onClick={() => setLineFilter(null)}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              lineFilter === null
                ? 'border-signal-info bg-ink-raised text-signal-info'
                : 'border-edge-chip bg-ink-chip text-fg-mid hover:border-edge-btn'
            }`}
          >
            All
          </button>
          {SHOWN_TAGS.map((tag) => {
            const { filterLabel, Icon, cls } = TAG_STYLES[tag];
            const active = lineFilter === tag;
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={active}
                onClick={() => setLineFilter(active ? null : tag)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                  active
                    ? cls + ' ring-1 ring-current'
                    : 'border-edge-chip bg-ink-chip text-fg-mid hover:border-edge-btn'
                }`}
              >
                <Icon className="size-3" aria-hidden="true" />
                {filterLabel}
                <span className="font-mono text-[10px] opacity-80">{tagCounts[tag]}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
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

            {groups.map((g, gi) => {
              const first = g.lines[0]!;
              return (
                <div
                  key={first.segmentId}
                  data-testid="segment-card"
                  className="rounded-xl border border-transparent bg-ink-sunken/70 p-2.5 hover:border-edge"
                >
                  <div className="mb-1 flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={`flex size-5 flex-none items-center justify-center rounded-full text-[9px] font-semibold text-white ${speakerAvatar(g.speaker, order)}`}
                    >
                      {initials(g.speaker)}
                    </span>
                    <span className={`truncate text-xs font-semibold ${speakerColour(g.speaker, order)}`}>
                      {g.speaker ?? '—'}
                    </span>
                    {g.speaker !== null && <SpeakerAlias speaker={g.speaker} />}
                    {timeShown[gi] && (
                      <time
                        dateTime={g.ts}
                        title={clockFull(g.ts)}
                        className="font-mono text-[10.5px] text-fg-faint"
                      >
                        {clock(g.ts)}
                      </time>
                    )}
                  </div>
                  <div className="flex flex-col gap-1 pl-7">
                    {g.lines.map((s) => {
                      const mentions = mentionsBySegment[s.segmentId] ?? [];
                      // Dimmed, not filtered: an engineer looking at an error wants the sentence
                      // before it, which a filter hides and a dim keeps one glance away — and
                      // nothing moves, so the reader's place on screen survives the click.
                      const lit = highlighted.includes(s.segmentId) || s.segmentId === current;
                      const dimmed =
                        focusedEntityId !== null && !mentions.some((m) => m.entityId === focusedEntityId);
                      const tag = tagOf.get(s.segmentId) ?? 'info';
                      const TagIcon = tag === 'info' ? null : TAG_STYLES[tag].Icon;

                      return (
                        <div
                          key={s.segmentId}
                          data-testid="segment-row"
                          data-segment-id={s.segmentId}
                          data-dimmed={String(dimmed)}
                          data-highlighted={String(highlighted.includes(s.segmentId))}
                          data-tag={tag}
                          title={g.lines.length > 1 ? clockFull(s.ts) : undefined}
                          className={`rounded-lg border px-1.5 py-0.5 transition-all duration-300 ${
                            dimmed ? 'opacity-30' : ''
                          } ${
                            lit
                              ? 'border-signal-info bg-ink-raised ring-2 ring-signal-info/30'
                              : 'border-transparent'
                          }`}
                        >
                          <p
                            data-testid="segment-text"
                            data-interim={String(!s.isFinal)}
                            className={`text-[14px] leading-relaxed ${
                              s.isFinal ? 'text-fg-body' : 'italic text-fg-dim/70'
                            }`}
                          >
                            {tag !== 'info' && TagIcon !== null && s.isFinal && (
                              <span
                                data-testid="line-tag"
                                data-tag={tag}
                                className={`mr-1.5 inline-flex items-center gap-1 rounded-full border px-1.5 py-px align-middle text-[10px] font-semibold ${TAG_STYLES[tag].cls}`}
                              >
                                <TagIcon className="size-2.5" aria-hidden="true" />
                                {TAG_STYLES[tag].label}
                              </span>
                            )}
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
                </div>
              );
            })}
          </div>
        </PanelShell>
        {hasLines && !atBottom && (
          <button
            type="button"
            onClick={jumpToLive}
            className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-signal-info/40 bg-ink-panel px-3 py-1.5 text-[11.5px] font-semibold text-signal-info shadow-lg hover:bg-ink-raised"
          >
            <ArrowDown className="size-3.5" aria-hidden="true" />
            Jump to live
          </button>
        )}
      </div>
    </div>
  );
}

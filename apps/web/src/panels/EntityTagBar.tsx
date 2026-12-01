import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { ChevronRight, Tag, X } from 'lucide-react';
import type { EntityExtractedEvent, EntityType } from '@clausetrace/shared';
import { useMeetingStore } from '../store/meetingStore.js';
import { ENTITY_TYPE_STYLES, styleFor } from '../entityTypes.js';

/** Plural labels for the pills; the style table's are singular because chips are. */
const PLURAL: Record<EntityType, string> = {
  ERROR_CODE: 'Errors',
  STACK_TRACE: 'Stack traces',
  FILE_PATH: 'Files',
  API_ENDPOINT: 'Endpoints',
  SERVICE_NAME: 'Services',
  TECH: 'Tech',
  IDENTIFIER: 'Identifiers',
  METRIC: 'Metrics',
  QUANTITY: 'Quantities',
  VERSION: 'Versions',
  INSTANCE: 'Instances',
  HTTP_STATUS: 'HTTP statuses',
};

/**
 * The part of speech an entity is said as most often, or null when untagged. One
 * entity can be tagged differently line to line; the list shows the usual one.
 */
export function usualPos(entity: EntityExtractedEvent): string | null {
  const counts = new Map<string, number>();
  for (const m of entity.mentions) if (m.pos) counts.set(m.pos, (counts.get(m.pos) ?? 0) + 1);
  let best: string | null = null;
  for (const [pos, n] of counts) if (best === null || n > counts.get(best)!) best = pos;
  return best;
}

/** The lines an entity was said on, once each, in the order they were said. */
export function segmentsOf(entity: EntityExtractedEvent): string[] {
  return [...new Set(entity.mentions.map((m) => m.segmentId))];
}

/**
 * What the call is made of, one pill per kind. A pill opens the list of everything of
 * that kind; choosing one follows it in the transcript, where the header steps through
 * every line that names it.
 */
export function EntityTagBar(): JSX.Element {
  const entities = useMeetingStore((s) => s.entities);
  const segments = useMeetingStore((s) => s.segments);
  const focusedEntityId = useMeetingStore((s) => s.focusedEntityId);
  const focusEntity = useMeetingStore((s) => s.focusEntity);
  const health = useMeetingStore((s) => s.health);
  const showPos = useMeetingStore((s) => s.showPos);
  const togglePos = useMeetingStore((s) => s.togglePos);
  const tagged = entities.some((e) => e.mentions.some((m) => m.pos !== undefined));
  const [open, setOpen] = useState<EntityType | null>(null);
  const ref = useRef<HTMLElement>(null);

  // A popover that only its own button can close is a trap; a click elsewhere or
  // Escape closes it too.
  useEffect(() => {
    if (open === null) return;
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const speakerOf = useMemo(
    () => new Map(segments.map((s) => [s.segmentId, s.speaker])),
    [segments],
  );

  // In the style table's order, so pills never reshuffle as entities arrive.
  const groups = (Object.keys(ENTITY_TYPE_STYLES) as EntityType[])
    .map((type) => {
      const items = entities
        .filter((e) => e.entityType === type)
        .sort((a, b) => segmentsOf(b).length - segmentsOf(a).length);
      return { type, items, mentions: items.reduce((n, e) => n + segmentsOf(e).length, 0) };
    })
    .filter((g) => g.items.length > 0);

  const nerDegraded = health !== null && health.stage === 'ner' && health.status !== 'OK';
  const openGroup = groups.find((g) => g.type === open) ?? null;

  return (
    <section
      ref={ref}
      aria-label="Entities"
      className="relative flex-none rounded-2xl border border-edge bg-ink-panel p-3 shadow-sm"
    >
      <div className="mb-2 flex items-center gap-1.5">
        <Tag className="size-3.5 text-signal-info" aria-hidden="true" />
        <h2 className="text-xs font-semibold text-fg-bright">
          {entities.length === 0 ? 'Key errors & entities' : `Key errors & entities · ${entities.length}`}
        </h2>
        {groups.length > 0 && <span className="text-[11px] text-fg-faint">(click a tag)</span>}
        {tagged && (
          <button
            type="button"
            aria-pressed={showPos}
            onClick={togglePos}
            title="Show each entity's part of speech (Penn Treebank tags) in the transcript"
            className={`ml-auto rounded-md px-2 py-0.5 text-[11px] font-medium ${
              showPos ? 'bg-ink-raised text-signal-info' : 'bg-ink-chip text-fg-mid'
            }`}
          >
            POS tags: {showPos ? 'On' : 'Off'}
          </button>
        )}
        {nerDegraded && (
          <span className="ml-auto rounded-full border border-signal-warn/40 bg-signal-warn/10 px-2 py-0.5 text-[10.5px] font-medium text-signal-warn">
            Fallback extractor
          </span>
        )}
      </div>

      {groups.length === 0 ? (
        <p className="text-[12px] text-fg-faint">
          No entities yet — error codes, services and paths appear here as they are named on the call.
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {groups.map(({ type, items, mentions }) => {
            const style = styleFor(type);
            const isOpen = open === type;
            return (
              <button
                key={type}
                type="button"
                data-testid="entity-tag"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : type)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                  isOpen ? 'border-signal-info bg-ink-raised' : 'border-edge-chip bg-ink-chip hover:border-edge-btn'
                }`}
              >
                <span aria-hidden="true" className={`font-mono font-bold ${style.color}`}>
                  {style.glyph}
                </span>
                <span className="text-fg">{PLURAL[type]}</span>
                <span className="font-mono text-[11px] text-fg-mid">
                  {items.length} ({mentions})
                </span>
              </button>
            );
          })}
        </div>
      )}

      {openGroup !== null && (
        <div
          role="dialog"
          aria-label={`${PLURAL[openGroup.type]} in this meeting`}
          className="absolute inset-x-3 top-full z-30 mt-2 rounded-2xl border border-edge bg-ink-panel p-3.5 shadow-xl"
        >
          <div className="mb-1 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-fg-bright">{PLURAL[openGroup.type]} in this meeting</h3>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setOpen(null)}
              className="rounded-lg p-1 text-fg-mid hover:bg-ink-chip"
            >
              <X className="size-3.5" />
            </button>
          </div>
          <p className="mb-2.5 text-[11px] text-fg-faint">
            Choose one to follow it through the transcript.
          </p>
          <ul className="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
            {openGroup.items.map((entity) => {
              const lines = segmentsOf(entity);
              const speakers = [
                ...new Set(lines.map((id) => speakerOf.get(id)).filter((s): s is string => !!s)),
              ];
              const focused = entity.entityId === focusedEntityId;
              const style = styleFor(entity.entityType);
              return (
                <li key={entity.entityId}>
                  <button
                    type="button"
                    data-testid="entity-chip"
                    aria-pressed={focused}
                    onClick={() => {
                      // Choosing from the list always follows; releasing is the
                      // transcript header's ×, so a second look never un-follows.
                      if (!focused) focusEntity(entity.entityId);
                      setOpen(null);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left ${
                      focused ? 'bg-ink-raised' : 'bg-ink-chip hover:bg-ink-raised'
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <span className={`truncate font-mono text-xs font-semibold ${style.color}`}>
                          {entity.value}
                        </span>
                        {usualPos(entity) !== null && (
                          <span className="flex-none rounded border border-edge bg-ink-panel px-1.5 py-0.5 font-mono text-[10px] text-fg-mid">
                            POS: {usualPos(entity)}
                          </span>
                        )}
                      </span>
                      <span className="block text-[11px] text-fg-faint">
                        {speakers.length > 0 ? `Said by ${speakers.join(', ')} · ` : ''}
                        {lines.length} {lines.length === 1 ? 'line' : 'lines'} ·{' '}
                        {Math.round(entity.confidence * 100)}% sure
                      </span>
                    </span>
                    <span className="flex flex-none items-center gap-0.5 text-[11px] font-medium text-signal-info">
                      Jump
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

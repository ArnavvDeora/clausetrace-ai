import type { JSX } from 'react';
import type { EntityType } from '@clausetrace/shared';
import { useIncidentStore } from '../store/incidentStore.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';
import { ENTITY_TYPE_STYLES, styleFor } from '../entityTypes.js';

/**
 * The legend for one type's underline. Drawn as an underline rather than a border so
 * every style renders, including wavy — which has no border equivalent.
 */
function TypeRule({ type }: { type: EntityType }): JSX.Element {
  const style = styleFor(type);
  return (
    <span
      aria-hidden="true"
      // Non-breaking spaces rather than glyphs: the swatch has to read as a rule in
      // this type's style, and any visible character reads as a mark of its own.
      className={`inline-block shrink-0 select-none text-transparent underline decoration-2 underline-offset-[-3px] ${style.underline} ${style.decoration}`}
    >
      {'    '}
    </span>
  );
}

export function EntitiesPanel(): JSX.Element {
  const entities = useIncidentStore((s) => s.entities);
  const connection = useIncidentStore((s) => s.connection);
  const focusedEntityId = useIncidentStore((s) => s.focusedEntityId);
  const focusEntity = useIncidentStore((s) => s.focusEntity);
  const health = useIncidentStore((s) => s.health);

  const nerDegraded = health !== null && health.stage === 'ner' && health.status !== 'OK';
  const status: PanelStatus =
    entities.length === 0
      ? 'empty'
      : connection === 'offline'
        ? 'stale'
        : nerDegraded
          ? 'degraded'
          : 'ready';

  // Grouped by type in the style table's declaration order, so the rail does not
  // reshuffle under the operator as entities arrive.
  const grouped = (Object.keys(ENTITY_TYPE_STYLES) as EntityType[])
    .map((type) => ({ type, items: entities.filter((e) => e.entityType === type) }))
    .filter((group) => group.items.length > 0);

  const followed = entities.find((e) => e.entityId === focusedEntityId) ?? null;

  return (
    <PanelShell
      title="Entities"
      status={status}
      count={entities.length === 0 ? undefined : entities.length}
      degradedMessage="Fallback extractor"
      emptyMessage="No entities yet — error codes, services and paths appear here as they are named on the call."
    >
      <div className="flex flex-col gap-4 px-4 py-3">
        {grouped.map(({ type, items }) => (
          <div key={type} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <TypeRule type={type} />
              <h3 className="font-mono text-[9.5px] font-semibold uppercase tracking-label text-fg-dim">
                {styleFor(type).label}
              </h3>
              <span className="h-px flex-1 bg-edge-soft" />
              <span className="font-mono text-[9.5px] text-fg-ghost">{items.length}</span>
            </div>

            <ul className="flex flex-wrap gap-1.5 pl-[1.4rem]">
              {items.map((entity) => {
                const style = styleFor(entity.entityType);
                const focused = entity.entityId === focusedEntityId;
                return (
                  <li key={entity.entityId}>
                    <button
                      type="button"
                      data-testid="entity-chip"
                      data-entity-type={entity.entityType}
                      aria-pressed={focused}
                      onClick={() => focusEntity(entity.entityId)}
                      className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs ${
                        focused
                          ? 'border-signal-info bg-signal-info/15'
                          : 'border-edge-chip bg-ink-chip hover:border-edge-btn'
                      }`}
                    >
                      <span aria-hidden="true" className={style.color}>
                        {style.glyph}
                      </span>
                      <span
                        className={`font-mono underline underline-offset-[3px] decoration-1 ${style.color} ${style.underline} ${style.decoration}`}
                      >
                        {entity.value}
                      </span>
                      <span className="font-mono text-[9px] text-fg-faint">
                        {Math.round(entity.confidence * 100)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      {/* Following is a mode, and a mode with no visible indicator is a trap. */}
      {followed !== null && (
        <div className="sticky bottom-0 flex items-center gap-2 border-t border-edge bg-ink-raised px-4 py-2.5">
          <span className="font-mono text-[9px] font-semibold uppercase tracking-label text-signal-info">
            Following
          </span>
          <span className="truncate font-mono text-[11.5px] text-fg-body">{followed.value}</span>
          <span className="ml-auto flex-none text-[10px] text-fg-faint">
            click again to release
          </span>
        </div>
      )}
    </PanelShell>
  );
}

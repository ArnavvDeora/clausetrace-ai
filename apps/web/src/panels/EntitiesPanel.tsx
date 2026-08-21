import type { JSX } from 'react';
import type { EntityType } from '@clausetrace/shared';
import { useIncidentStore } from '../store/incidentStore.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';
import { ENTITY_TYPE_STYLES, styleFor } from '../entityTypes.js';

export function EntitiesPanel(): JSX.Element {
  const entities = useIncidentStore((s) => s.entities);
  const connection = useIncidentStore((s) => s.connection);
  const focusedEntityId = useIncidentStore((s) => s.focusedEntityId);
  const focusEntity = useIncidentStore((s) => s.focusEntity);

  const status: PanelStatus =
    entities.length === 0 ? 'empty' : connection === 'offline' ? 'stale' : 'ready';

  // Grouped by type in the style table's declaration order, so the rail does not
  // reshuffle under the operator as entities arrive.
  const grouped = (Object.keys(ENTITY_TYPE_STYLES) as EntityType[])
    .map((type) => ({ type, items: entities.filter((e) => e.entityType === type) }))
    .filter((group) => group.items.length > 0);

  return (
    <PanelShell
      title="Entities"
      status={status}
      count={entities.length === 0 ? undefined : entities.length}
      emptyMessage="No entities yet — they appear as the call names errors and services."
    >
      <div className="flex flex-col gap-3 p-3">
        {grouped.map(({ type, items }) => (
          <div key={type}>
            <h3 className="mb-1 text-[10px] uppercase tracking-wide text-slate-500">
              {styleFor(type).label}
            </h3>
            <ul className="flex flex-wrap gap-1">
              {items.map((entity) => {
                const focused = entity.entityId === focusedEntityId;
                return (
                  <li key={entity.entityId}>
                    <button
                      type="button"
                      data-testid="entity-chip"
                      data-entity-type={entity.entityType}
                      aria-pressed={focused}
                      onClick={() => focusEntity(entity.entityId)}
                      className={`rounded border px-1.5 py-0.5 text-xs ${styleFor(entity.entityType).color} ${
                        focused
                          ? 'border-slate-300 bg-slate-800'
                          : 'border-slate-700 hover:bg-slate-800'
                      }`}
                    >
                      <span aria-hidden="true">{styleFor(entity.entityType).glyph}</span>{' '}
                      <span className="font-mono">{entity.value}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </PanelShell>
  );
}

import type { JSX } from 'react';
import type { PipelineHealthEvent } from '@clausetrace/shared';
import type { ConnectionStatus } from '../store/incidentStore.js';

const STYLES = {
  Live: 'bg-emerald-950 text-emerald-300',
  Degraded: 'bg-amber-950 text-amber-300',
  Offline: 'bg-rose-950 text-rose-300',
} as const;

/**
 * Socket state and pipeline health merge into one pill (§8.3). The socket wins when
 * it is down: a healthy pipeline the browser cannot reach is not Live from here.
 */
export function StatusPill({
  connection,
  health,
}: {
  connection: ConnectionStatus;
  health: PipelineHealthEvent | null;
}): JSX.Element {
  const label: keyof typeof STYLES =
    connection !== 'live'
      ? 'Offline'
      : health !== null && health.status !== 'OK'
        ? 'Degraded'
        : 'Live';

  // Level 1 is a busy queue that will clear; level 3 is the fallback extractor for
  // the rest of the incident. One pill, two situations worth telling apart.
  const title =
    label === 'Degraded' && health !== null
      ? `${health.stage}: ${health.status} (level ${health.degradeLevel})`
      : label;

  return (
    <span
      data-testid="status-pill"
      // Losing the connection is worth hearing without having to go looking for it.
      role="status"
      title={title}
      className={`rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[label]}`}
    >
      ● {label}
    </span>
  );
}

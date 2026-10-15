import type { JSX } from 'react';
import type { PipelineHealthEvent } from '@clausetrace/shared';
import type { ConnectionStatus } from '../store/incidentStore.js';

const STYLES = {
  Live: 'border-signal-ok/35 bg-signal-ok/5 text-signal-ok',
  Degraded: 'border-signal-warn/35 bg-signal-warn/5 text-signal-warn',
  Offline: 'border-signal-bad/35 bg-signal-bad/5 text-signal-bad',
} as const;

const DOTS = {
  Live: 'bg-signal-ok animate-pulse',
  Degraded: 'bg-signal-warn',
  Offline: 'bg-signal-bad',
} as const;

/** The stage the operator would name, not the enum the pipeline uses. */
const STAGE_LABELS: Record<PipelineHealthEvent['stage'], string> = {
  asr: 'Speech recognition',
  ner: 'Entity extraction',
  retrieval: 'Retrieval',
};

/**
 * The two degraded situations worth telling apart: a queue that will clear on its
 * own, and a fallback that is now in force for the rest of the incident. One pill
 * either way, but an operator should never have to guess which one they have.
 */
export function degradedDetail(health: PipelineHealthEvent): string {
  if (health.status === 'DOWN') return 'stage is down — the rest of the pipeline continues';
  return health.degradeLevel <= 1
    ? 'queue is behind · clears on its own, no loss of quality'
    : 'running on a fallback method for the rest of the incident';
}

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

  const detail =
    label === 'Offline'
      ? { stage: 'Connection', text: 'reconnecting — showing the last data received' }
      : label === 'Degraded' && health !== null
        ? { stage: STAGE_LABELS[health.stage], text: degradedDetail(health) }
        : null;

  return (
    <span
      data-testid="status-pill"
      // Losing the connection is worth hearing without having to go looking for it.
      role="status"
      title={title}
      className={`flex max-w-[16rem] flex-col gap-1 rounded border px-3 py-2 ${STYLES[label]}`}
    >
      <span className="flex items-center gap-2">
        <span aria-hidden="true" className={`size-2 flex-none rounded-full ${DOTS[label]}`} />
        <span className="font-mono text-[11px] font-semibold uppercase tracking-label">
          {label}
        </span>
      </span>

      {detail !== null && (
        <span className="hidden flex-col gap-0.5 xl:flex">
          <span className="font-mono text-[9px] font-semibold uppercase tracking-label">
            {detail.stage}
          </span>
          <span className="text-[10.5px] font-normal leading-snug text-fg-mid">{detail.text}</span>
        </span>
      )}
    </span>
  );
}

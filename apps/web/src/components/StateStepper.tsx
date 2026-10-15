import type { JSX } from 'react';
import type { IncidentState } from '@clausetrace/shared';

export const STATE_ORDER = [
  'DETECTED',
  'INVESTIGATING',
  'MITIGATING',
  'MONITORING',
  'RESOLVED',
] as const satisfies readonly IncidentState[];

const BASE =
  'inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-wider';

/**
 * Every state is reachable from every other. The order here is a narrative, not a
 * constraint: a fix that does not hold sends the room back to INVESTIGATING, and a
 * commander who has to fight the UI about it stops updating the state at all.
 *
 * Without `onSelect` this renders read-only rather than offering a click that would
 * go nowhere. The advisory suggestion is deliberately not here — it is a strip of
 * its own, because advice that sits inside the authoritative control reads as part
 * of it.
 */
export function StateStepper({
  current,
  pending,
  onSelect,
}: {
  current: IncidentState;
  pending?: IncidentState | null;
  onSelect?: (state: IncidentState) => void;
}): JSX.Element {
  return (
    <ol className="flex flex-wrap items-center gap-1" aria-label="Incident state">
      {STATE_ORDER.map((state) => {
        // The step does not move until the server says so — the authoritative
        // event is the only thing that changes state on a client.
        const isCurrent = state === current;
        const isPending = state === pending;
        const className = isCurrent
          ? `${BASE} border border-fg bg-fg text-ink`
          : isPending
            ? `${BASE} border border-dashed border-signal-warn bg-signal-warn/10 text-signal-warn`
            : `${BASE} border border-edge-chip text-fg-ghost`;

        return (
          <li
            key={state}
            data-testid="state-step"
            {...(isCurrent ? { 'aria-current': 'step' as const } : {})}
          >
            {onSelect ? (
              <button
                type="button"
                aria-busy={isPending}
                onClick={() => onSelect(state)}
                className={`${className} ${isCurrent ? '' : 'hover:border-edge-btn hover:text-fg-mid'}`}
              >
                <span>{state}</span>
                {isPending && (
                  <span
                    aria-hidden="true"
                    className="size-2.5 animate-spin rounded-full border-[1.5px] border-signal-warn border-t-transparent"
                  />
                )}
              </button>
            ) : (
              <span className={className}>{state}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

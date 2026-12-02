import type { JSX } from 'react';
import type { IncidentState } from '@clausetrace/shared';
import { useCan } from '../session.js';

export const STATE_ORDER = [
  'DETECTED',
  'INVESTIGATING',
  'MITIGATING',
  'MONITORING',
  'RESOLVED',
] as const satisfies readonly IncidentState[];

const BASE =
  'flex w-full items-center justify-between gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium';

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
  const can = useCan('member');
  const select = can.allowed ? onSelect : undefined;
  return (
    <ol
      className="flex flex-col gap-1.5"
      aria-label="Incident state"
      title={onSelect !== undefined && !can.allowed ? can.reason : undefined}
    >
      {STATE_ORDER.map((state, index) => {
        // The step does not move until the server says so — the authoritative
        // event is the only thing that changes state on a client.
        const isCurrent = state === current;
        const isPending = state === pending;
        const isDone = index < STATE_ORDER.indexOf(current as (typeof STATE_ORDER)[number]);
        const className = isCurrent
          ? `${BASE} border-signal-info bg-ink-raised text-signal-info`
          : isPending
            ? `${BASE} border-dashed border-signal-warn bg-signal-warn/10 text-signal-warn`
            : isDone
              ? `${BASE} border-signal-ok/25 bg-signal-ok/10 text-signal-ok`
              : `${BASE} border-transparent bg-ink-chip text-fg-mid`;
        const note = isCurrent ? 'Current' : isDone ? '✓' : null;

        return (
          <li
            key={state}
            data-testid="state-step"
            {...(isCurrent ? { 'aria-current': 'step' as const } : {})}
          >
            {select ? (
              <button
                type="button"
                aria-busy={isPending}
                onClick={() => select(state)}
                className={`${className} ${isCurrent ? '' : 'hover:border-edge-btn'}`}
              >
                <span>{state}</span>
                {note !== null && !isPending && (
                  <span aria-hidden="true" className="text-[10px]">
                    {note}
                  </span>
                )}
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

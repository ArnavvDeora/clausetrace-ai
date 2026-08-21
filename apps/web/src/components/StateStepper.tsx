import type { JSX } from 'react';
import type { IncidentState } from '@clausetrace/shared';
import type { StateSuggestion } from '../store/incidentStore.js';

export const STATE_ORDER = [
  'DETECTED',
  'INVESTIGATING',
  'MITIGATING',
  'MONITORING',
  'RESOLVED',
] as const satisfies readonly IncidentState[];

/**
 * Every state is reachable from every other. The order here is a narrative, not a
 * constraint: a fix that does not hold sends the room back to INVESTIGATING, and a
 * commander who has to fight the UI about it stops updating the state at all.
 *
 * Without `onSelect` this renders read-only rather than offering a click that would
 * go nowhere.
 */
export function StateStepper({
  current,
  pending,
  suggestion,
  onSelect,
}: {
  current: IncidentState;
  pending?: IncidentState | null;
  suggestion?: StateSuggestion | null;
  onSelect?: (state: IncidentState) => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ol className="flex items-center gap-1 text-xs" aria-label="Incident state">
        {STATE_ORDER.map((state) => {
          // The step does not move until the server says so — the authoritative
          // event is the only thing that changes state on a client.
          const isCurrent = state === current;
          const isPending = state === pending;
          const className = isCurrent
            ? 'rounded bg-slate-700 px-2 py-0.5 font-semibold text-slate-100'
            : isPending
              ? 'rounded px-2 py-0.5 text-slate-300 italic'
              : 'px-2 py-0.5 text-slate-500';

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
                  className={`${className} hover:bg-slate-800`}
                >
                  {state}
                </button>
              ) : (
                <span className={className}>{state}</span>
              )}
            </li>
          );
        })}
      </ol>

      {/* Advisory (§5.3). The rationale is shown because a suggestion the commander
          cannot judge is an oracle. */}
      {suggestion && (
        <span
          data-testid="state-suggestion"
          className="flex items-center gap-1 text-xs text-amber-300"
        >
          suggested: {suggestion.state} — “{suggestion.rationale}”
          {onSelect && (
            <button
              type="button"
              onClick={() => onSelect(suggestion.state)}
              className="rounded border border-amber-700 px-1.5 py-0.5 text-amber-200 hover:bg-amber-950"
            >
              Accept
            </button>
          )}
        </span>
      )}
    </div>
  );
}

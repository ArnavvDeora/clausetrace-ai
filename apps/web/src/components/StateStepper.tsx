import type { JSX } from 'react';
import type { IncidentState } from '@clausetrace/shared';

export const STATE_ORDER = [
  'DETECTED',
  'INVESTIGATING',
  'MITIGATING',
  'MONITORING',
  'RESOLVED',
] as const satisfies readonly IncidentState[];

/**
 * Display-only. The Incident Commander gets to drive this in Phase 5, when
 * `incident:setState` and its endpoint exist; until then it reports, and does not
 * offer a click that would go nowhere.
 */
export function StateStepper({ current }: { current: IncidentState }): JSX.Element {
  return (
    <ol className="flex items-center gap-1 text-xs" aria-label="Incident state">
      {STATE_ORDER.map((state) => {
        const isCurrent = state === current;
        return (
          <li
            key={state}
            data-testid="state-step"
            {...(isCurrent ? { 'aria-current': 'step' as const } : {})}
            className={
              isCurrent
                ? 'rounded bg-slate-700 px-2 py-0.5 font-semibold text-slate-100'
                : 'px-2 py-0.5 text-slate-500'
            }
          >
            {state}
          </li>
        );
      })}
    </ol>
  );
}

import type { JSX } from 'react';
import type { IncidentState } from '@clausetrace/shared';
import type { StateSuggestion } from '../store/incidentStore.js';

/**
 * Advisory only (§5.3). A strip of its own rather than a note beside the stepper:
 * advice rendered inside the authoritative control reads as part of it, and the one
 * thing this must never be mistaken for is the incident's actual state.
 *
 * The rationale is always shown, because a suggestion the commander cannot judge is
 * an oracle. Accepting it is an ordinary state change and travels the same path as
 * every other one.
 */
export function SuggestionBar({
  suggestion,
  onAccept,
  onDismiss,
}: {
  suggestion: StateSuggestion | null;
  onAccept?: (state: IncidentState) => void;
  onDismiss?: () => void;
}): JSX.Element | null {
  if (suggestion === null) return null;

  return (
    <div
      data-testid="state-suggestion"
      className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2 border-b border-l-[3px] border-edge border-l-signal-info bg-ink-suggest px-5 py-2.5"
    >
      <span className="rounded-sm border border-dashed border-signal-info/50 px-2 py-1 font-mono text-[9px] font-semibold uppercase tracking-badge text-signal-info">
        System suggests
      </span>
      <span className="font-mono text-[13px] font-semibold tracking-wider text-fg-body">
        {suggestion.state}
      </span>
      <span className="text-[13px] leading-snug text-fg-mid">{suggestion.rationale}</span>

      <span className="ml-auto flex items-center gap-2">
        <span className="hidden text-[11px] text-fg-faint sm:inline">
          advice only — not applied
        </span>
        {onAccept && (
          <button
            type="button"
            onClick={() => onAccept(suggestion.state)}
            className="rounded bg-signal-info px-3 py-2 text-[11.5px] font-semibold text-ink hover:bg-signal-info/85"
          >
            Accept
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded border border-edge-btn px-3 py-2 text-[11.5px] font-medium text-fg-dim hover:text-fg-mid"
          >
            Dismiss
          </button>
        )}
      </span>
    </div>
  );
}

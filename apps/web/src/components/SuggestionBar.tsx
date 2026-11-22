import type { JSX } from 'react';
import type { IncidentState } from '@clausetrace/shared';
import type { StateSuggestion } from '../store/meetingStore.js';

/**
 * Advisory only (§5.3). A strip of its own rather than a note beside the stepper:
 * advice rendered inside the authoritative control reads as part of it, and the one
 * thing this must never be mistaken for is the meeting's actual state.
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
      className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-edge bg-ink-suggest px-5 py-2"
    >
      <span className="rounded-full border border-dashed border-signal-info/50 px-2.5 py-0.5 text-[11px] font-medium text-signal-info">
        System suggests
      </span>
      <span className="rounded-full bg-ink-panel px-2.5 py-0.5 text-xs font-semibold text-fg-bright">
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
            className="rounded-full bg-signal-info px-3 py-1 text-xs font-medium text-ink hover:bg-signal-info/90"
          >
            Accept
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-full border border-edge-btn bg-ink-panel px-3 py-1 text-xs font-medium text-fg-mid hover:text-fg"
          >
            Dismiss
          </button>
        )}
      </span>
    </div>
  );
}

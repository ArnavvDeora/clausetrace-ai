import type { JSX } from 'react';
import { Sparkles } from 'lucide-react';
import { PLAYBOOKS, PLAYBOOK_IDS, type PlaybookId } from '@clausetrace/playbooks';

export interface TypeChipValue {
  type: PlaybookId;
  source: 'ai' | 'user';
  confidence: number | null;
  reason: string | null;
}

/** Each kind of meeting keeps one colour wherever it is named. */
export const PLAYBOOK_TONES: Record<string, string> = {
  incident: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300',
  planning: 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-300',
  standup:
    'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300',
  brainstorm:
    'border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-300',
};
export const toneFor = (type: string): string =>
  PLAYBOOK_TONES[type] ?? 'border-edge-chip bg-ink-chip text-fg-mid';

/**
 * The guess is shown as a guess: who made it and how sure, with the reason on hover.
 * The pill is the control — choosing another kind overrides the AI.
 */
export function TypeChip({
  value,
  onChange,
}: {
  value: TypeChipValue;
  onChange: (type: PlaybookId) => void;
}): JSX.Element {
  const origin =
    value.source === 'user' ? 'set by you' : `AI · ${Math.round((value.confidence ?? 0) * 100)}%`;
  return (
    <span
      title={value.reason ?? undefined}
      className={`inline-flex items-center gap-1.5 rounded-full border py-0.5 pl-2.5 pr-1 text-xs font-medium ${toneFor(value.type)}`}
    >
      <Sparkles className="size-3 flex-none" aria-hidden="true" />
      <select
        aria-label="Meeting type"
        value={value.type}
        onChange={(e) => onChange(e.target.value as PlaybookId)}
        className="cursor-pointer appearance-none bg-transparent pr-0.5 font-semibold focus:outline-none"
      >
        {PLAYBOOK_IDS.map((id) => (
          <option key={id} value={id} className="bg-ink-panel text-fg">
            {PLAYBOOKS[id].label}
          </option>
        ))}
      </select>
      <span className="pr-1.5 text-[11px] opacity-80">{origin}</span>
    </span>
  );
}

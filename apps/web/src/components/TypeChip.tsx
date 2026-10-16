import type { JSX } from 'react';
import { PLAYBOOKS, PLAYBOOK_IDS, type PlaybookId } from '@clausetrace/playbooks';

export interface TypeChipValue {
  type: PlaybookId;
  source: 'ai' | 'user';
  confidence: number | null;
  reason: string | null;
}

/** The guess is shown as a guess: who made it and how sure, with the reason on hover. */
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
    <span className="inline-flex items-center gap-2" title={value.reason ?? undefined}>
      <select
        aria-label="Meeting type"
        value={value.type}
        onChange={(e) => onChange(e.target.value as PlaybookId)}
        className="rounded border border-edge bg-ink px-2 py-1 text-xs font-semibold text-fg-bright"
      >
        {PLAYBOOK_IDS.map((id) => (
          <option key={id} value={id}>
            {PLAYBOOKS[id].label}
          </option>
        ))}
      </select>
      <span className="text-[11px] text-fg-muted">{origin}</span>
    </span>
  );
}

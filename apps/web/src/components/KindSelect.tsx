import type { JSX } from 'react';
import { DOCUMENT_KINDS, documentKindLabel, type DocumentKind } from '@clausetrace/shared';

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What the team says a document is: the brief and every citation show it. */
export function KindSelect({
  value,
  onChange,
  disabled = false,
  title,
  label,
}: {
  value: DocumentKind;
  onChange: (kind: DocumentKind) => void;
  disabled?: boolean;
  title?: string;
  label: string;
}): JSX.Element {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      title={title}
      onChange={(e) => onChange(e.target.value as DocumentKind)}
      className="rounded-lg border border-edge bg-ink-sunken px-2 py-1 text-[11px] text-fg-mid disabled:opacity-40"
    >
      {DOCUMENT_KINDS.map((k) => (
        <option key={k} value={k}>
          {capital(documentKindLabel(k))}
        </option>
      ))}
    </select>
  );
}

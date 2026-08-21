import type { JSX } from 'react';
import { styleFor } from '../entityTypes.js';
import type { IndexedMention } from '../store/incidentStore.js';

export interface TextPart {
  text: string;
  mention: IndexedMention | null;
}

/**
 * Pure, and deliberately defensive. Offsets come from the server, and a malformed
 * span must degrade to unhighlighted text rather than corrupt what the engineer
 * reads: every branch preserves the original string exactly.
 */
export function splitByMentions(text: string, mentions: IndexedMention[]): TextPart[] {
  const usable = [...mentions]
    .filter((m) => m.charStart >= 0 && m.charEnd <= text.length && m.charStart < m.charEnd)
    .sort((a, b) => a.charStart - b.charStart);

  const parts: TextPart[] = [];
  let cursor = 0;

  for (const mention of usable) {
    if (mention.charStart < cursor) continue; // overlaps a span already taken
    if (mention.charStart > cursor) {
      parts.push({ text: text.slice(cursor, mention.charStart), mention: null });
    }
    parts.push({ text: text.slice(mention.charStart, mention.charEnd), mention });
    cursor = mention.charEnd;
  }

  if (cursor < text.length) parts.push({ text: text.slice(cursor), mention: null });
  return parts.length === 0 ? [{ text, mention: null }] : parts;
}

export function HighlightedText({
  text,
  mentions,
  focusedEntityId = null,
}: {
  text: string;
  mentions: IndexedMention[];
  focusedEntityId?: string | null;
}): JSX.Element {
  return (
    <>
      {splitByMentions(text, mentions).map((part, i) =>
        part.mention === null ? (
          <span key={i}>{part.text}</span>
        ) : (
          <mark
            key={i}
            data-testid="entity-mention"
            data-entity-type={part.mention.entityType}
            data-focused={String(part.mention.entityId === focusedEntityId)}
            title={styleFor(part.mention.entityType).label}
            className={`bg-transparent font-medium ${styleFor(part.mention.entityType).color} ${
              part.mention.entityId === focusedEntityId
                ? 'rounded ring-1 ring-slate-300'
                : ''
            }`}
          >
            {part.text}
          </mark>
        ),
      )}
    </>
  );
}

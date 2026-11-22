import { Fragment, type JSX } from 'react';
import { styleFor } from '../entityTypes.js';
import type { IndexedMention } from '../store/meetingStore.js';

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
  onSelect,
  showPos = false,
}: {
  text: string;
  mentions: IndexedMention[];
  focusedEntityId?: string | null;
  /** Adds each mention's part of speech beside it, when the server tagged one. */
  showPos?: boolean;
  /** Follows the clicked entity. A pointer shortcut: the tag bar is the keyboard path. */
  onSelect?: (entityId: string) => void;
}): JSX.Element {
  return (
    <>
      {splitByMentions(text, mentions).map((part, i) => {
        if (part.mention === null) return <span key={i}>{part.text}</span>;

        const style = styleFor(part.mention.entityType);
        const focused = part.mention.entityId === focusedEntityId;

        return (
          <Fragment key={i}>
          <mark
            data-testid="entity-mention"
            data-entity-type={part.mention.entityType}
            data-focused={String(focused)}
            title={onSelect ? `${style.label} — click to follow` : style.label}
            onClick={onSelect ? () => onSelect(part.mention!.entityId) : undefined}
            // The focused treatment is a ring and a wash rather than padding: this
            // text is streaming, and anything that changes the metrics would reflow
            // the line an engineer is mid-way through reading.
            className={`bg-transparent font-mono font-medium underline underline-offset-[3px] ${
              onSelect ? 'cursor-pointer' : ''
            } ${
              style.color
            } ${style.underline} ${style.decoration} ${
              focused
                ? 'rounded-sm bg-signal-info/20 decoration-2 ring-2 ring-signal-info/20'
                : 'decoration-1'
            }`}
          >
            {part.text}
          </mark>
          {/* Beside the mark, not inside it: an underline runs through its children. */}
          {showPos && part.mention.pos !== undefined && (
            <sup
              data-testid="entity-pos"
              title={`Part of speech: ${part.mention.pos}`}
              className={`ml-0.5 font-mono text-[9px] opacity-75 ${style.color}`}
            >
              {part.mention.pos}
            </sup>
          )}
          </Fragment>
        );
      })}
    </>
  );
}

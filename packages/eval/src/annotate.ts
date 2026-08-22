import { EntityTypeSchema, type EntityType } from '@clausetrace/shared';
import type { BenchmarkSegment } from './dataset.js';

export interface Located {
  start: number;
  end: number;
}

export type LocateResult =
  | { ok: true; span: Located }
  | { ok: false; reason: 'not_found' | 'ambiguous' };

/**
 * Offsets are arithmetic, not judgement: `ERR_5011` either is or is not at character
 * 24. Hand-computing them is where the annotation minutes and the errors go, so the
 * annotator names the value and this finds it.
 *
 * A value appearing twice is refused rather than resolved to the first match —
 * `pool.ts in db/pool.ts` is exactly the case a silent first-match gets wrong, and the
 * annotator can disambiguate by including surrounding text.
 */
export function locate(text: string, value: string): LocateResult {
  if (value === '') return { ok: false, reason: 'not_found' };

  const first = text.indexOf(value);
  if (first === -1) return { ok: false, reason: 'not_found' };
  if (text.indexOf(value, first + 1) !== -1) return { ok: false, reason: 'ambiguous' };

  return { ok: true, span: { start: first, end: first + value.length } };
}

export type ParsedCommand =
  | { kind: 'mark'; type: EntityType; value: string }
  | { kind: 'done' }
  | { kind: 'none' }
  | { kind: 'undo' }
  | { kind: 'skip' }
  | { kind: 'quit' }
  | { kind: 'empty' }
  | { kind: 'error'; message: string };

const BARE = new Set(['done', 'none', 'undo', 'skip', 'quit']);

export function parseCommand(line: string): ParsedCommand {
  const trimmed = line.trim();
  if (trimmed === '') return { kind: 'empty' };

  const lowered = trimmed.toLowerCase();
  if (BARE.has(lowered)) return { kind: lowered } as ParsedCommand;

  const space = trimmed.indexOf(' ');
  if (space === -1) {
    return { kind: 'error', message: `${trimmed} needs a value: <TYPE> <value>` };
  }

  // Uppercased for the annotator's benefit: typing in caps all evening is a tax on
  // the one part of this that is meant to be fast.
  const rawType = trimmed.slice(0, space).toUpperCase();
  const value = trimmed.slice(space + 1).trim();

  const parsed = EntityTypeSchema.safeParse(rawType);
  if (!parsed.success) {
    return { kind: 'error', message: `${rawType} is not an entity type` };
  }
  if (value === '') {
    return { kind: 'error', message: `${rawType} needs a value` };
  }

  return { kind: 'mark', type: parsed.data, value };
}

export interface Mark {
  type: EntityType;
  value: string;
}

export function toSegment(input: {
  id: string;
  text: string;
  split: BenchmarkSegment['split'];
  annotator: string;
  marks: Mark[];
}): BenchmarkSegment {
  const entities = input.marks.map((mark) => {
    const found = locate(input.text, mark.value);
    if (!found.ok) {
      // Thrown rather than dropped: a record whose span does not select its own value
      // is a corrupt benchmark entry that counts against every system forever.
      throw new Error(`cannot place "${mark.value}" in the segment (${found.reason})`);
    }
    return {
      type: mark.type,
      start: found.span.start,
      end: found.span.end,
      value: mark.value,
    };
  });

  return {
    id: input.id,
    text: input.text,
    split: input.split,
    annotator: input.annotator,
    entities,
  };
}

import { describe, it, expect } from 'vitest';
import { locate, parseCommand, toSegment } from '../src/index.js';

const TEXT = 'okay checkout is down, payment-svc is throwing ERR_5011';

describe('locate', () => {
  it('finds a value and reports its span', () => {
    const found = locate(TEXT, 'payment-svc');
    expect(found).toEqual({ ok: true, span: { start: 23, end: 34 } });
  });

  it('produces a span that slices back to the value', () => {
    // The property that matters: a record whose span does not select its own value is
    // a corrupt benchmark entry that counts against every system forever.
    const found = locate(TEXT, 'ERR_5011');
    expect(found.ok && TEXT.slice(found.span.start, found.span.end)).toBe('ERR_5011');
  });

  it('handles a value at the very start', () => {
    expect(locate('ERR_5011 again', 'ERR_5011')).toEqual({
      ok: true,
      span: { start: 0, end: 8 },
    });
  });

  it('handles a value at the very end', () => {
    const found = locate(TEXT, 'ERR_5011');
    expect(found.ok && found.span.end).toBe(TEXT.length);
  });

  it('refuses a value that appears twice rather than guessing', () => {
    // `pool.ts in db/pool.ts` is exactly the case a silent first-match gets wrong.
    expect(locate('pool.ts in db/pool.ts', 'pool.ts')).toEqual({
      ok: false,
      reason: 'ambiguous',
    });
  });

  it('reports a value that is not there, which is usually a typo', () => {
    expect(locate(TEXT, 'ERR_5012')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('is case sensitive, because the transcript is what was said', () => {
    expect(locate(TEXT, 'err_5011')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('rejects an empty value instead of matching everywhere', () => {
    expect(locate(TEXT, '')).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('parseCommand', () => {
  it('reads a type and a value', () => {
    expect(parseCommand('ERROR_CODE ERR_5011')).toEqual({
      kind: 'mark',
      type: 'ERROR_CODE',
      value: 'ERR_5011',
    });
  });

  it('keeps a value that contains spaces', () => {
    expect(parseCommand('API_ENDPOINT POST /api/checkout')).toEqual({
      kind: 'mark',
      type: 'API_ENDPOINT',
      value: 'POST /api/checkout',
    });
  });

  it('accepts a lowercase type, because typing in caps all evening is a tax', () => {
    expect(parseCommand('error_code ERR_5011')).toMatchObject({ type: 'ERROR_CODE' });
  });

  it('reads the bare commands', () => {
    expect(parseCommand('done')).toEqual({ kind: 'done' });
    expect(parseCommand('none')).toEqual({ kind: 'none' });
    expect(parseCommand('undo')).toEqual({ kind: 'undo' });
    expect(parseCommand('skip')).toEqual({ kind: 'skip' });
    expect(parseCommand('quit')).toEqual({ kind: 'quit' });
  });

  it('ignores surrounding whitespace', () => {
    expect(parseCommand('  done  ')).toEqual({ kind: 'done' });
  });

  it('treats an empty line as nothing to do', () => {
    expect(parseCommand('')).toEqual({ kind: 'empty' });
  });

  it('names an unknown type rather than accepting it', () => {
    const parsed = parseCommand('HOSTNAME db-1');
    expect(parsed.kind).toBe('error');
    expect(parsed.kind === 'error' && parsed.message).toContain('HOSTNAME');
  });

  it('rejects a type with no value', () => {
    expect(parseCommand('ERROR_CODE').kind).toBe('error');
  });
});

describe('toSegment', () => {
  const marks = [
    { type: 'SERVICE_NAME' as const, value: 'payment-svc' },
    { type: 'ERROR_CODE' as const, value: 'ERR_5011' },
  ];

  it('builds a record the benchmark schema accepts', () => {
    const segment = toSegment({
      id: 'seg-0001',
      text: TEXT,
      split: 'dev',
      annotator: 'aditi',
      marks,
    });

    expect(segment.entities).toHaveLength(2);
    expect(segment.entities[0]).toMatchObject({ type: 'SERVICE_NAME', value: 'payment-svc' });
  });

  it('computes offsets that slice back to their values', () => {
    const segment = toSegment({
      id: 'seg-0001',
      text: TEXT,
      split: 'dev',
      annotator: 'aditi',
      marks,
    });

    for (const entity of segment.entities) {
      expect(TEXT.slice(entity.start, entity.end)).toBe(entity.value);
    }
  });

  it('carries the annotator and the split, which is what makes agreement measurable', () => {
    const segment = toSegment({
      id: 'seg-0001',
      text: TEXT,
      split: 'test',
      annotator: 'naman',
      marks: [],
    });

    expect(segment).toMatchObject({ annotator: 'naman', split: 'test' });
    expect(segment.entities).toEqual([]);
  });

  it('refuses to build a record around a span it cannot find', () => {
    expect(() =>
      toSegment({
        id: 'seg-0001',
        text: TEXT,
        split: 'dev',
        annotator: 'aditi',
        marks: [{ type: 'ERROR_CODE', value: 'ERR_9999' }],
      }),
    ).toThrow(/ERR_9999/);
  });
});

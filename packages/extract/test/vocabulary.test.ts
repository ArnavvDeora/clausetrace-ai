import { describe, it, expect } from 'vitest';
import { EntityTypeSchema } from '@clausetrace/shared';
import { ENTITY_TYPES, extractEntities } from '../src/index.js';

describe('the entity vocabulary', () => {
  it('is exactly the vocabulary the shared schema defines', () => {
    // packages/shared is the single source. Phase 3 declared a second, conflicting
    // list here — this test is what stops that happening again.
    expect([...ENTITY_TYPES].sort()).toEqual([...EntityTypeSchema.options].sort());
  });

  it('extracts VERSION again, as a release number said in a planning call', () => {
    const types = extractEntities('rolled back to v2.14.3').map((e) => e.type);
    expect(types).toContain('VERSION');
  });
});

describe('stack trace extraction', () => {
  it('finds a java frame', () => {
    const text = 'saw at com.stripe.Billing.charge(Billing.java:214) in the logs';
    const found = extractEntities(text).filter((e) => e.type === 'STACK_TRACE');
    expect(found).toHaveLength(1);
    expect(found[0].canonicalValue).toBe('com.stripe.Billing.charge(Billing.java:214)');
  });

  it('finds a python frame', () => {
    const text = 'File "/srv/app/pool.py", line 88, in acquire';
    const found = extractEntities(text).filter((e) => e.type === 'STACK_TRACE');
    expect(found).toHaveLength(1);
    expect(found[0].canonicalValue).toContain('pool.py');
  });

  it('finds a node frame', () => {
    const text = '    at Object.connect (/app/src/db/pool.js:42:15)';
    const found = extractEntities(text).filter((e) => e.type === 'STACK_TRACE');
    expect(found).toHaveLength(1);
  });

  it('does not treat ordinary prose as a stack trace', () => {
    const text = 'we looked at the pool and it was empty';
    expect(extractEntities(text).filter((e) => e.type === 'STACK_TRACE')).toEqual([]);
  });

  it('claims the span so the file path inside a frame is not double counted', () => {
    const text = 'at Object.connect (/app/src/db/pool.js:42:15)';
    const types = extractEntities(text).map((e) => e.type);
    expect(types).toContain('STACK_TRACE');
    expect(types).not.toContain('FILE_PATH');
  });
});

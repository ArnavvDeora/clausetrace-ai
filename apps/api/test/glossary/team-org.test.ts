import { describe, it, expect } from 'vitest';
import { createTeamOrgResolver } from '../../src/glossary/team-org.js';

const flush = () => new Promise((r) => setImmediate(r));

describe('team org resolver', () => {
  it('looks up at once and remembers the team', async () => {
    let calls = 0;
    const found: string[] = [];
    const r = createTeamOrgResolver({ lookup: async () => (calls++, 'org-1'), onFound: (o) => found.push(o) });
    await flush();
    expect(r.get()).toBe('org-1');
    r.get();
    expect(calls).toBe(1);
    expect(found).toEqual(['org-1']);
  });

  it('retries a failed lookup from a later line, at most once per interval', async () => {
    let clock = 0;
    let calls = 0;
    const errors: unknown[] = [];
    const r = createTeamOrgResolver({
      lookup: async () => {
        calls++;
        if (calls === 1) throw new Error('db blip');
        return 'org-1';
      },
      onError: (e) => errors.push(e),
      now: () => clock,
      retryMs: 5000,
    });
    await flush();
    expect(r.get()).toBeNull();
    clock = 4000;
    r.get();
    await flush();
    expect(calls).toBe(1); // too soon
    clock = 5000;
    expect(r.get()).toBeNull(); // starts the retry
    await flush();
    expect(r.get()).toBe('org-1');
    expect(calls).toBe(2);
    expect(errors).toHaveLength(1);
  });
});

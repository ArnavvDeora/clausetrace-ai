import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { ensureActionItem, setIssue, meetingActionItems } from '../../src/db/actions.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'tickets-org');
});
afterAll(async () => {
  await pool.end();
});

describe('action items as tickets', () => {
  it('saves an item once, however often it is asked for, and remembers its issue', async () => {
    const m = await createMeeting(pool, { orgId, title: 'Login rework', severity: 'SEV-3' });
    const a = await ensureActionItem(pool, m, { text: 'Build the session store', owner: 'Dev', segmentIds: ['s1'] });
    const again = await ensureActionItem(pool, m, { text: 'Build the session store', owner: 'Dev', segmentIds: ['s1'] });
    expect(again.id).toBe(a.id);
    expect(a.issue).toBeNull();

    await setIssue(pool, a.id, 42, 'https://github.com/o/r/issues/42');
    const items = await meetingActionItems(pool, m);
    expect(items).toEqual([
      expect.objectContaining({
        id: a.id,
        text: 'Build the session store',
        owner: 'Dev',
        segmentIds: ['s1'],
        issue: { number: 42, url: 'https://github.com/o/r/issues/42' },
      }),
    ]);
  });
});

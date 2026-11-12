import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { findMeetingByExternal, linkPlatform, meetingPlatform } from '../../src/db/platforms.js';

let pool: Pool;
let orgId: string;
/** Unique per run: the test database keeps earlier runs' meetings. */
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'platforms-org');
});
afterAll(async () => {
  await pool.end();
});

describe('where a meeting is held', () => {
  it('links a meeting to its call, and finds it again by the call’s id', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Zoom standup', severity: 'SEV-3' });
    expect(await meetingPlatform(pool, id)).toBeNull();

    await linkPlatform(pool, id, 'zoom', `uuid-1-${RUN}==`);

    expect(await meetingPlatform(pool, id)).toEqual({ platform: 'zoom', externalId: `uuid-1-${RUN}==` });
    expect(await findMeetingByExternal(pool, 'zoom', `uuid-1-${RUN}==`)).toBe(id);
    expect(await findMeetingByExternal(pool, 'zoom', 'nope')).toBeNull();
  });

  it('refuses to link a second meeting to the same call', async () => {
    const a = await createMeeting(pool, { orgId, title: 'A', severity: 'SEV-3' });
    const b = await createMeeting(pool, { orgId, title: 'B', severity: 'SEV-3' });
    await linkPlatform(pool, a, 'recall', `bot-1-${RUN}`);
    await expect(linkPlatform(pool, b, 'recall', `bot-1-${RUN}`)).rejects.toThrow();
  });
});

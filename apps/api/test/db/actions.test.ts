import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { saveNotes, saveOutcomes } from '../../src/db/notes.js';
import { openActionItems, setActionItemStatus } from '../../src/db/actions.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  // Its own org, so items written by other test files never appear here.
  orgId = await createOrg(pool, 'actions-org');
});
afterAll(async () => {
  await pool.end();
});

describe('action items', () => {
  it('lists open items across meetings, newest first, with the meeting they came from', async () => {
    const older = await createMeeting(pool, {
      orgId,
      title: 'Monday standup',
      severity: 'SEV-3',
      type: 'standup',
    });
    const newer = await createMeeting(pool, {
      orgId,
      title: 'Auth planning',
      severity: 'SEV-3',
      type: 'planning',
    });
    await saveNotes(pool, older, 1, {
      action_items: [{ text: 'Rotate the keys', segmentIds: ['s1'], owner: 'Arun' }],
    });
    await saveOutcomes(pool, older);
    await saveNotes(pool, newer, 1, {
      action_items: [{ text: 'Write the session store', segmentIds: ['s1'], owner: 'Dev' }],
    });
    await saveOutcomes(pool, newer);

    const items = await openActionItems(pool, orgId);
    expect(items.map((i) => [i.text, i.owner, i.meetingTitle])).toEqual([
      ['Write the session store', 'Dev', 'Auth planning'],
      ['Rotate the keys', 'Arun', 'Monday standup'],
    ]);
  });

  it('drops an item once it is done, and says when there was nothing to change', async () => {
    const [first] = await openActionItems(pool, orgId);
    expect(await setActionItemStatus(pool, first!.id, 'done')).not.toBeNull();
    expect((await openActionItems(pool, orgId)).map((i) => i.id)).not.toContain(first!.id);
    expect(
      await setActionItemStatus(pool, '3f8a1c2e-0000-4000-8000-0000000000ff', 'done'),
    ).toBeNull();
  });

  it('marks a task done through the old endpoint’s function, as a person’s edit', async () => {
    const m = await createMeeting(pool, { orgId, title: 'Done one', severity: 'SEV-3' });
    await saveNotes(pool, m, 1, { action_items: [{ text: 'Close the loop', segmentIds: ['s1'], owner: null }] });
    await saveOutcomes(pool, m);
    const { rows } = await pool.query('select id from tasks where meeting_id = $1', [m]);
    expect(await setActionItemStatus(pool, rows[0].id, 'done', undefined, orgId)).toEqual({ orgId, meetingId: m });
    const after = await pool.query('select status::text as status, edited_by_user from tasks where id = $1', [rows[0].id]);
    expect(after.rows[0]).toEqual({ status: 'done', edited_by_user: true });
    expect(await setActionItemStatus(pool, '3f8a1c2e-0000-4000-8000-0000000000ff', 'done')).toBeNull();
  });
});

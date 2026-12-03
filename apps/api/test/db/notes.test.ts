import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as tasksDb from '../../src/db/tasks.js';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { readNotes, saveLiveNotes, saveNotes, saveOutcomes } from '../../src/db/notes.js';
import { ensureActionItem, meetingActionItems, setIssue } from '../../src/db/actions.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'notes-org');
});
afterAll(async () => {
  await pool.end();
});

const notes = (decision: string) => ({
  decisions: [{ text: decision, segmentIds: ['s1'] }],
  action_items: [{ text: 'Write the migration', segmentIds: ['s2'], owner: 'Priya' }],
  topics: [{ text: 'Storage', segmentIds: ['s1'] }],
});

describe('meeting notes', () => {
  it('reads back the notes it saved', async () => {
    const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
    await saveNotes(pool, id, 1, notes('Use Postgres'));
    expect(await readNotes(pool, id)).toEqual({ version: 1, notes: notes('Use Postgres') });
  });

  it('never lets an older version overwrite a newer one', async () => {
    const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
    await saveNotes(pool, id, 2, notes('newer'));
    await saveNotes(pool, id, 1, notes('older'));
    expect((await readNotes(pool, id))!.notes.decisions![0]!.text).toBe('newer');
  });

  it('is null for a meeting with no notes yet', async () => {
    const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
    expect(await readNotes(pool, id)).toBeNull();
  });

  it('stores the final decisions and action items once, however often it runs', async () => {
    const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
    await saveNotes(pool, id, 1, notes('Use Postgres'));
    expect(await saveOutcomes(pool, id)).toMatchObject({ decisions: 1, actionItems: 1 });
    expect(await saveOutcomes(pool, id)).toMatchObject({ decisions: 0, actionItems: 0 });
    const { rows } = await pool.query(
      `select owner_text as owner, status::text as status, segment_ids from tasks where meeting_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ owner: 'Priya', status: 'open', segment_ids: ['s2'] }]);
  });

  it('says whether it stored the version, so only a stored version syncs tasks', async () => {
    const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
    expect(await saveNotes(pool, id, 2, notes('newer'))).toBe(true);
    expect(await saveNotes(pool, id, 1, notes('older'))).toBe(false);
  });

  it('writes nothing to the frozen action_items table any more', async () => {
    const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
    await saveNotes(pool, id, 1, notes('Use Postgres'));
    await saveOutcomes(pool, id);
    const { rows } = await pool.query('select count(*)::int as n from action_items where meeting_id = $1', [id]);
    expect(rows[0].n).toBe(0);
  });

  it('a failing task sync still stores the notes and does not throw out of save', async () => {
    const id = await createMeeting(pool, { orgId, title: 'sync-fails', severity: 'SEV-3' });
    const spy = vi.spyOn(tasksDb, 'syncMeetingTasks').mockRejectedValueOnce(new Error('boom'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(saveLiveNotes(pool, id, 1, notes('Use Postgres'))).resolves.toBeNull();
      expect(log).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
    expect((await readNotes(pool, id))!.version).toBe(1);
  });

  it('a live save syncs tasks, but one landing after the meeting closed does not bring back what close deleted (writer order)', async () => {
    const id = await createMeeting(pool, { orgId, title: 'late', severity: 'SEV-3' });
    const live = await saveLiveNotes(pool, id, 1, notes('Use Postgres'));
    expect(live?.created).toBe(1);
    await saveNotes(pool, id, 2, { action_items: [] });
    await saveOutcomes(pool, id);
    expect((await pool.query('select 1 from tasks where meeting_id = $1', [id])).rowCount).toBe(0);
    await pool.query('update meetings set closed_at = now() where id = $1', [id]);
    expect(await saveLiveNotes(pool, id, 3, notes('late'))).toBeNull();
    expect((await pool.query('select 1 from tasks where meeting_id = $1', [id])).rowCount).toBe(0);
    expect((await readNotes(pool, id))!.version).toBe(3);
  });
});

describe('a voice ticket and its notes bullet are one open item (I4)', () => {
  it('joins the bullet to the filed row instead of adding a second open item', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Voice ticket', severity: 'SEV-3' });
    // Filed live from "open an issue for the 502": the command's target, with the issue.
    const filed = await ensureActionItem(pool, id, { text: 'The 502 on the Razorpay webhook', owner: null, segmentIds: ['c1-35'] });
    await setIssue(pool, filed.id, 7, 'https://github.com/acme/app/issues/7');
    await saveNotes(pool, id, 1, {
      decisions: [],
      action_items: [
        { text: 'Fix the Nginx proxy timeout for the Razorpay webhook', segmentIds: ['c1-34', 'c1-35'], owner: 'Kabir' },
        { text: 'Build the refresh token flow', segmentIds: ['c1-13'], owner: 'Riya' },
      ],
    });
    await saveOutcomes(pool, id);
    await saveOutcomes(pool, id);

    const items = await meetingActionItems(pool, id);
    expect(items).toHaveLength(2);
    const nginx = items.find((i) => i.issue !== null)!;
    expect(nginx).toMatchObject({
      text: 'Fix the Nginx proxy timeout for the Razorpay webhook',
      owner: 'Kabir',
      issue: { number: 7, url: 'https://github.com/acme/app/issues/7' },
    });
    expect([...nginx.segmentIds].sort()).toEqual(['c1-34', 'c1-35']);
    expect(items.find((i) => i.issue === null)!.text).toBe('Build the refresh token flow');
  });
});

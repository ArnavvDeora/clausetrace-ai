import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { readNotes, saveNotes, saveOutcomes } from '../../src/db/notes.js';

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
    expect(await saveOutcomes(pool, id)).toEqual({ decisions: 1, actionItems: 1 });
    expect(await saveOutcomes(pool, id)).toEqual({ decisions: 0, actionItems: 0 });
    const { rows } = await pool.query(
      'select owner, status, segment_ids from action_items where meeting_id = $1',
      [id],
    );
    expect(rows).toEqual([{ owner: 'Priya', status: 'open', segment_ids: ['s2'] }]);
  });
});

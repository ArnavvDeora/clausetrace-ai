import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { makeMember } from '../helpers/accounts.js';

let pool: Pool;
let orgId: string;
let meetingId: string;
let kabir: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  // A test database that already ran 019 has the old copy function; re-run the file so the
  // current definition is what is tested (the file is idempotent).
  await pool.query(await readFile(new URL('../../../../db/migrations/019_tasks.sql', import.meta.url), 'utf8'));
  orgId = await createOrg(pool, 'tasks-migration');
  meetingId = await createMeeting(pool, { orgId, title: 'Old meeting', severity: 'SEV-3' });
  kabir = (await makeMember(pool, orgId, 'member', { name: 'Kabir Shah' })).userId;
  const riya1 = await makeMember(pool, orgId, 'member', { name: 'Riya Sen' });
  const riya2 = await makeMember(pool, orgId, 'member', { name: 'Riya Kapoor' });
  void riya1;
  void riya2;
  await pool.query(
    `insert into action_items (org_id, meeting_id, text, owner, due, status, segment_ids, issue_number, issue_url) values
       ($1, $2, 'Fix the 502', 'kabir', '2026-11-01', 'done', '{s1}', 7, 'https://github.com/a/b/issues/7'),
       ($1, $2, 'Write the runbook', 'Riya', null, 'open', '{s2}', null, null),
       ($1, $2, 'Ask legal', 'Nobody Here', null, 'open', '{s3}', null, null),
       ($1, $2, '   ', null, null, 'open', '{}', null, null)`,
    [orgId, meetingId],
  );
});
afterAll(async () => {
  await pool.end();
});

describe('019_tasks', () => {
  it('copies every action item once, matching owners like live notes do', async () => {
    await pool.query('select copy_action_items_to_tasks()');
    await pool.query('select copy_action_items_to_tasks()');
    const { rows } = await pool.query(
      `select title, owner_text, assignee_user_id, due_date::text as due_date, status::text as status,
              segment_ids, github_issue_number, github_issue_url, source::text as source, notes_text,
              notes_key like 'legacy:%' as legacy, edited_by_user
         from tasks where meeting_id = $1 order by title`,
      [meetingId],
    );
    // The blank-text action item is skipped; the rest copy.
    expect(rows).toHaveLength(3);
    expect(rows).toEqual([
      expect.objectContaining({ title: 'Ask legal', owner_text: 'Nobody Here', assignee_user_id: null, status: 'open' }),
      expect.objectContaining({
        title: 'Fix the 502',
        assignee_user_id: kabir, // first name, any case
        due_date: '2026-11-01',
        status: 'done',
        segment_ids: ['s1'],
        github_issue_number: 7,
        github_issue_url: 'https://github.com/a/b/issues/7',
        source: 'meeting',
        notes_text: 'Fix the 502',
        legacy: true,
        edited_by_user: false,
      }),
      // Two Riyas: several matches leave it unassigned.
      expect.objectContaining({ title: 'Write the runbook', owner_text: 'Riya', assignee_user_id: null }),
    ]);
  });

  it('keys a meeting task once per (meeting_id, notes_key)', async () => {
    const insert = () =>
      pool.query(
        `insert into tasks (org_id, meeting_id, title, notes_key, source) values ($1, $2, 'x', 'dup key', 'meeting')`,
        [orgId, meetingId],
      );
    await insert();
    await expect(insert()).rejects.toMatchObject({ code: '23505' });
  });

  it('isolates tasks by team under RLS', async () => {
    const { rows } = await pool.query(
      `select count(*)::int as n from pg_policies where tablename = 'tasks' and policyname = 'tasks_org_isolation'`,
    );
    expect(rows[0].n).toBe(1);
  });
});

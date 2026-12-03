// Replays stored notes versions into a new meeting of a member's team, through the same
// functions the live notes save and the close pass use (saveNotes + syncMeetingTasks,
// then closeMeeting + saveOutcomes). For the tasks e2e test and for checking a deploy.
//
//   node scripts/replay-notes.mjs --email you@company.com fixtures/tasks-replay.notes.json [--close]
//
// Imports the BUILT api: pnpm -r --filter "./packages/*" --filter "./apps/*" build.
import { readFile } from 'node:fs/promises';
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { closeMeeting, createMeeting } from '../apps/api/dist/db/meetings.js';
import { saveNotes, saveOutcomes } from '../apps/api/dist/db/notes.js';
import { syncMeetingTasks } from '../apps/api/dist/db/tasks.js';

const args = process.argv.slice(2);
const at = args.indexOf('--email');
const email = at === -1 ? undefined : args[at + 1];
const close = args.includes('--close');
const file = args.find((a, i) => !a.startsWith('--') && i !== at + 1);
if (!email || !file) {
  console.error('usage: node scripts/replay-notes.mjs --email <member email> <notes.json> [--close]');
  process.exit(1);
}

const pool = createPool();
try {
  await runMigrations(pool);
  const { rows } = await pool.query(
    'select m.org_id from memberships m join users u on u.id = m.user_id where u.email = $1 order by m.joined_at limit 1',
    [email],
  );
  if (rows.length === 0) throw new Error(`no team member with email ${email}`);
  const script = JSON.parse(await readFile(file, 'utf8'));
  const meetingId = await createMeeting(pool, { orgId: rows[0].org_id, title: script.title ?? 'Notes replay', severity: 'SEV-3' });
  for (const [i, notes] of script.versions.entries()) {
    if (await saveNotes(pool, meetingId, i + 1, notes)) {
      await syncMeetingTasks(pool, meetingId, notes.action_items ?? [], { final: false });
    }
  }
  if (close) {
    await closeMeeting(pool, meetingId);
    const saved = await saveOutcomes(pool, meetingId);
    console.log(`Closed: ${saved.tasks?.upserted.length ?? 0} tasks kept, ${saved.tasks?.deleted.length ?? 0} dropped`);
  }
  console.log(`Meeting: ${meetingId}`);
} finally {
  await pool.end();
}

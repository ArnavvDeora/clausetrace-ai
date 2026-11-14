// Seeds a demo org + meeting and prints the meeting id on stdout.
// Imports the BUILT api artifacts so the e2e run exercises the same code that
// ships, and so no TypeScript transpiler is needed in the e2e path.
// Requires: pnpm -r build
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { ensureOrg, createMeeting } from '../apps/api/dist/db/meetings.js';

const pool = createPool();
await runMigrations(pool);
const orgId = await ensureOrg(pool, 'demo-org');
if (process.argv.includes('--org-only')) {
  console.log(orgId);
  await pool.end();
  process.exit(0);
}
const meetingId = await createMeeting(pool, {
  orgId,
  title: 'Checkout failures — payment-svc',
  severity: 'SEV-1',
  type: 'incident',
});
console.log(meetingId);
await pool.end();

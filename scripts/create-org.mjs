// Prints the Discord team's org id, creating it on first run: put it in .env as ORG_ID.
// Imports the BUILT api artifacts, like seed-demo-meeting.mjs. Requires: pnpm -r build
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { ensureOrg } from '../apps/api/dist/db/meetings.js';

const pool = createPool();
await runMigrations(pool);
console.log(await ensureOrg(pool, process.argv[2] ?? 'discord-team'));
await pool.end();

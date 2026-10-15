// Creates an org for the Discord bot and prints its id: put it in .env as ORG_ID.
// Imports the BUILT api artifacts, like seed-demo-incident.mjs. Requires: pnpm -r build
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { createOrg } from '../apps/api/dist/db/incidents.js';

const pool = createPool();
await runMigrations(pool);
console.log(await createOrg(pool, process.argv[2] ?? 'discord-team'));
await pool.end();

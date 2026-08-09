// Seeds a demo org + incident and prints the incident id on stdout.
// Imports the BUILT api artifacts so the e2e run exercises the same code that
// ships, and so no TypeScript transpiler is needed in the e2e path.
// Requires: pnpm -r build
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { createOrg, createIncident } from '../apps/api/dist/db/incidents.js';

const pool = createPool();
await runMigrations(pool);
const orgId = await createOrg(pool, 'demo-org');
const incidentId = await createIncident(pool, {
  orgId,
  title: 'Checkout failures — payment-svc',
  severity: 'SEV-1',
});
console.log(incidentId);
await pool.end();

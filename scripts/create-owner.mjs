// Makes someone the Owner of a team and prints a one-time link (24 h) to set their password.
//
//   node scripts/create-owner.mjs <email> "<team name>" [--org <existing org id>]
//
// With --org the existing team keeps all its meetings, documents and memory, and its
// name (rename it in the app, on the Team page). On the server:
//
//   cd /opt/clausetrace/deploy
//   sudo docker compose run --rm -T api node scripts/create-owner.mjs you@company.com "Team" --org <id>
//
// Imports the BUILT api: pnpm -r --filter "./packages/*" --filter "./apps/*" build.
// Needs WEB_URL, PUBLIC_URL or DOMAIN (the api container has PUBLIC_URL).
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { createOwner } from '../apps/api/dist/accounts/create-owner.js';

const args = process.argv.slice(2);
const orgFlag = args.indexOf('--org');
const orgId = orgFlag === -1 ? undefined : args[orgFlag + 1];
const positional = orgFlag === -1 ? args : args.filter((_, i) => i !== orgFlag && i !== orgFlag + 1);
const [email, teamName = ''] = positional;
const strayFlag = positional.some((a) => a.startsWith('--'));
const base =
  process.env.WEB_URL ?? process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : '');

if (strayFlag || !email || (orgFlag !== -1 && !orgId) || (orgId === undefined && !teamName.trim())) {
  console.error('usage: node scripts/create-owner.mjs <email> "<team name>" [--org <existing org id>]');
  process.exit(1);
}
if (!base) {
  console.error('WEB_URL, PUBLIC_URL or DOMAIN is not set: run this inside the api container');
  process.exit(1);
}

const pool = createPool();
try {
  await runMigrations(pool);
  const r = await createOwner(pool, { email, teamName, ...(orgId ? { orgId } : {}), baseUrl: base });
  console.log(`Team:    ${r.teamName} (${r.orgId})${r.createdOrg ? ' [new]' : ''}`);
  console.log(`Owner:   ${email}${r.createdUser ? ' [new account]' : ''}`);
  if (r.link === null) {
    console.log('Link:    none. This person already belongs to another team, so a set-password link cannot work.');
    console.log('         They are now an Owner here and sign in with their existing password.');
  } else {
    console.log(`Expires: ${r.expiresAt}`);
    console.log(`Link:    ${r.link}`);
    console.log('Send the link to the owner yourself. It works once.');
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  await pool.end();
}

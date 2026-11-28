// Prints a dashboard link for a team, creating the team on first use. For testers who
// are not in the team's Discord: each name is its own team, with its own meetings,
// memory and documents. Running it again with the same name gives a fresh link to the
// same team. "discord-team" is the team the Discord bot posts to.
//
//   On the server:  cd /opt/clausetrace/deploy
//                   sudo docker compose run --rm -T api node scripts/invite-team.mjs "Team name" [days]
//
// Imports the BUILT api artifacts, like create-org.mjs. Needs AUTH_JWT_SECRET and
// PUBLIC_URL (or DOMAIN), which the api container already has.
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { ensureOrg } from '../apps/api/dist/db/meetings.js';
import { signJwt } from '../apps/api/dist/auth/jwt.js';

const [name, days = '30'] = process.argv.slice(2);
const secret = process.env.AUTH_JWT_SECRET;
const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : '');
const ttlDays = Number(days);

if (!name || !name.trim() || !Number.isFinite(ttlDays) || ttlDays <= 0) {
  console.error('usage: node scripts/invite-team.mjs "<team name>" [days, default 30]');
  process.exit(1);
}
if (!secret) {
  console.error('AUTH_JWT_SECRET is not set: run this inside the api container');
  process.exit(1);
}
if (!base) {
  console.error('PUBLIC_URL or DOMAIN is not set: run this inside the api container');
  process.exit(1);
}

const pool = createPool();
try {
  await runMigrations(pool);
  const orgId = await ensureOrg(pool, name.trim());
  const token = signJwt({ org: orgId, sub: 'link', role: 'viewer' }, secret, ttlDays * 86_400);
  const expires = new Date(Date.now() + ttlDays * 86_400_000).toISOString().slice(0, 10);
  console.log(`Team:    ${name.trim()} (${orgId})`);
  console.log(`Expires: ${expires}`);
  console.log(`Link:    ${base.replace(/\/$/, '')}/#t=${token}`);
} finally {
  await pool.end();
}

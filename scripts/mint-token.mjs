// Prints a service token for the ingest worker: put it in the worker's env as API_TOKEN.
// The worker uses it to open meetings and to mint the dashboard links it posts.
//
//   node --env-file=.env scripts/mint-token.mjs <orgId> [days]
//
// Requires AUTH_JWT_SECRET (the api's) and: pnpm -r build
import { signJwt } from '../apps/api/dist/auth/jwt.js';

const [orgId, days = '365'] = process.argv.slice(2);
const secret = process.env.AUTH_JWT_SECRET;
if (!orgId || !/^[0-9a-f-]{36}$/i.test(orgId)) {
  console.error('usage: node scripts/mint-token.mjs <orgId> [days]');
  process.exit(1);
}
if (!secret) {
  console.error('AUTH_JWT_SECRET is not set: with auth off the worker needs no token');
  process.exit(1);
}
console.log(signJwt({ org: orgId, sub: 'ingest-worker', role: 'service' }, secret, Number(days) * 86_400));

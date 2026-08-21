// Reports what the last `pnpm demo` run actually produced, so a dry run before the
// real thing can be confirmed from the terminal rather than by squinting at a screen.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool } from '../apps/api/dist/db/pool.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const id = readFileSync(join(ROOT, '.demo-incident'), 'utf8').trim();
const pool = createPool();
const q = async (sql) => (await pool.query(sql, [id])).rows;

const segments = (await q('select count(*)::int n from transcript_segments where incident_id=$1'))[0].n;
const entities = await q('select type, canonical_value v from entities where incident_id=$1 order by created_at');
const state = (await q('select state from incidents where id=$1'))[0]?.state;
const postmortem = (await q('select count(*)::int n from postmortems where incident_id=$1'))[0].n;

console.log(`incident   ${id}`);
console.log(`state      ${state}`);
console.log(`segments   ${segments}`);
console.log(`entities   ${entities.length}`);
for (const e of entities) console.log(`             ${e.type} = ${e.v}`);
console.log(`postmortem ${postmortem === 0 ? 'not written yet (close the incident)' : 'written'}`);

await pool.end();
if (segments === 0) process.exit(1);

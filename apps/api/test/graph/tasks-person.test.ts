import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { readGraphRows } from '../../src/db/graph.js';
import { buildGraph } from '../../src/graph/build.js';
import { makeMember } from '../helpers/accounts.js';

let pool: Pool;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

describe('graph person nodes from tasks', () => {
  it('keys an assigned task to the name notes and speakers use, not the account name', async () => {
    const orgId = await createOrg(pool, `graph-person-${randomUUID()}`);
    const meetingId = await createMeeting(pool, { orgId, title: 'Sync', severity: 'SEV-3' });
    const kabir = await makeMember(pool, orgId, 'member', { name: 'Kabir Shah' });
    await pool.query(
      `insert into tasks (org_id, meeting_id, title, owner_text, assignee_user_id, source, notes_key)
       values ($1, $2, 'Fix the 502', 'Kabir', $3, 'meeting', 'k1')`,
      [orgId, meetingId, kabir.userId],
    );
    await pool.query(
      `insert into transcript_segments (meeting_id, external_id, speaker, text, is_final, ts, seq)
       values ($1, 'e1', 'Kabir', 'I will look', true, now(), $2)`,
      [meetingId, `${Date.now()}-0`],
    );

    const graph = buildGraph(await readGraphRows(pool, orgId, 30));
    const people = graph.nodes.filter((n) => n.type === 'person');
    expect(people.map((p) => p.id)).toEqual(['person:kabir']);
    const edges = graph.edges.filter((e) => e.source === 'person:kabir').map((e) => e.type).sort();
    expect(edges).toEqual(['owns', 'spoke_in']);
  });
});

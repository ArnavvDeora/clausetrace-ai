import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { recordConflict, conflictsForMeeting } from '../../src/db/conflicts.js';
import { writeDecisionDocs } from '../../src/db/memory.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `conflicts-org-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from knowledge_docs where org_id = $1', [orgId]);
  await pool.end();
});

describe('memory_conflicts', () => {
  it('keeps a conflict once, however often it is reported', async () => {
    const earlier = await createMeeting(pool, { orgId, title: 'Before', severity: 'SEV-3', type: 'planning' });
    await writeDecisionDocs(pool, {
      meetingId: earlier,
      orgId,
      meetingTitle: 'Before',
      decisions: [{ text: 'Keep logs for 90 days', embedding: new Float32Array(384).fill(0.01) }],
    });
    const { rows } = await pool.query("select id from knowledge_docs where meeting_id = $1 and source = 'DECISION'", [earlier]);
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3', type: 'planning' });
    const c = {
      orgId,
      meetingId: now,
      decision: 'Delete logs after 7 days',
      segmentIds: ['s1'],
      relation: 'contradicts' as const,
      reason: 'Earlier it was 90 days.',
      againstDocId: rows[0].id as string,
    };
    await recordConflict(pool, c);
    await recordConflict(pool, c);
    expect(await conflictsForMeeting(pool, now)).toEqual([
      { decision: c.decision, relation: 'contradicts', reason: c.reason, againstDocId: c.againstDocId },
    ]);
  });
});

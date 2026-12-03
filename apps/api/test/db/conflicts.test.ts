import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { recordConflict, conflictsForMeeting } from '../../src/db/conflicts.js';
import { writeDecisionDocs } from '../../src/db/memory.js';
import { storeDocument, documentPassages, deleteDocument } from '../../src/db/documents.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `conflicts-org-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = $1', [orgId]);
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
      {
        type: 'memory:contradiction',
        meetingId: now,
        decision: c.decision,
        segmentIds: ['s1'],
        relation: 'contradicts',
        reason: c.reason,
        previous: expect.objectContaining({
          docId: c.againstDocId,
          meetingId: earlier,
          kind: 'decision',
          locator: null,
          excerpt: null,
          docKind: null,
        }),
      },
    ]);
  });

  it('rebuilds a document conflict with the passage it contradicts', async () => {
    const { document } = await storeDocument(pool, {
      orgId,
      filename: 'data-policy.md',
      mime: 'text/markdown',
      bytes: 80,
      pages: null,
      contentHash: randomUUID(),
      kind: 'incident',
      passages: [
        {
          text: 'Application logs are retained for 90 days.',
          locator: 'Retention',
          embedding: new Float32Array(384).fill(0.02),
          entities: [],
        },
      ],
    });
    const [passage] = await documentPassages(pool, document.id, 1);
    const now = await createMeeting(pool, { orgId, title: 'Policy', severity: 'SEV-3', type: 'planning' });
    await recordConflict(pool, {
      orgId,
      meetingId: now,
      decision: 'Delete logs after 7 days',
      segmentIds: ['s2'],
      relation: 'contradicts',
      reason: 'The policy says 90 days.',
      againstDocId: passage!.docId,
    });

    const [stored] = await conflictsForMeeting(pool, now);
    expect(stored!.previous).toMatchObject({
      docId: passage!.docId,
      title: 'data-policy.md · Retention',
      meetingId: null,
      kind: 'document',
      docKind: 'incident',
      locator: 'Retention',
      excerpt: 'Application logs are retained for 90 days.',
    });
    expect(stored!.previous.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // Removing the document takes its warnings with it.
    await deleteDocument(pool, orgId, document.id);
    expect(await conflictsForMeeting(pool, now)).toEqual([]);
  });
});

// apps/api/test/graph-endpoint.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { saveNotes, saveOutcomes } from '../src/db/notes.js';
import { createServer } from '../src/server.js';
import { ingestDocument } from '../src/documents/ingest.js';

let pool: Pool;
let orgId: string;
const embedder = { embed: async () => new Float32Array(384).fill(0.01) };

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `graph-endpoint-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = $1', [orgId]);
  await pool.end();
});

describe('GET /api/graph', () => {
  it('draws the team’s meetings, decisions, owners and documents', async () => {
    const meetingId = await createMeeting(pool, { orgId, title: 'Retention planning', severity: 'SEV-3', type: 'planning' });
    await saveNotes(pool, meetingId, 1, {
      decisions: [{ text: 'Keep logs for 90 days', segmentIds: ['s1'] }],
      action_items: [{ text: 'Write the retention job', owner: 'Priya', segmentIds: ['s1'] }],
    });
    await saveOutcomes(pool, meetingId);
    await ingestDocument({ pool, embedder }, {
      orgId,
      filename: 'data-policy.md',
      bytes: new TextEncoder().encode(`# Policy\n\n## Retention\nLogs are retained for ninety days and then deleted permanently from every region we operate in, and the platform team reviews that retention window once each quarter with the security group. ${randomUUID()}`),
    });

    const res = await request(createServer({ pool })).get(`/api/graph?orgId=${orgId}`);
    expect(res.status).toBe(200);
    const types = new Set(res.body.nodes.map((n: { type: string }) => n.type));
    expect([...types].sort()).toEqual(['action', 'decision', 'document', 'meeting', 'person']);
    expect(res.body.edges.some((e: { type: string }) => e.type === 'owns')).toBe(true);
    expect(res.body.truncated).toBe(false);
  });

  it('needs an org', async () => {
    expect((await request(createServer({ pool })).get('/api/graph')).status).toBe(400);
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { signJwt } from '../src/auth/jwt.js';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { saveNotes } from '../src/db/notes.js';
import { createServer } from '../src/server.js';
import type { TicketService } from '../src/pipeline/ticket-service.js';

const AUTH = 'a-test-secret-that-is-long-enough';
let pool: Pool;
let orgA: string;
let orgB: string;
const viewer = (org: string) => `Bearer ${signJwt({ org, role: 'viewer' }, AUTH, 3600)}`;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'tickets-endpoint-a');
  orgB = await createOrg(pool, 'tickets-endpoint-b');
});
afterAll(async () => {
  await pool.end();
});

function recording(): { service: TicketService; filed: Array<[string, string]> } {
  const filed: Array<[string, string]> = [];
  return {
    filed,
    service: {
      async file(meetingId, item) {
        filed.push([meetingId, item.text]);
        return { action: 'created', number: filed.length, url: `https://github.com/o/r/issues/${filed.length}`, steps: 1, decidedBy: 'llm' };
      },
    },
  };
}

describe('tickets', () => {
  it('says which integrations are on, so the page only offers what works', async () => {
    const { service } = recording();
    const on = await request(createServer({ pool, authSecret: AUTH, allowLinks: true, tickets: service })).get('/api/integrations').set('authorization', viewer(orgA)).expect(200);
    expect(on.body).toMatchObject({ github: true });
    const off = await request(createServer({ pool, authSecret: AUTH, allowLinks: true })).get('/api/integrations').set('authorization', viewer(orgA)).expect(200);
    expect(off.body).toMatchObject({ github: false });
  });

  it('files one action item from the room', async () => {
    const { service, filed } = recording();
    const m = await createMeeting(pool, { orgId: orgA, title: 'm', severity: 'SEV-3' });
    const res = await request(createServer({ pool, authSecret: AUTH, allowLinks: true, tickets: service }))
      .post(`/api/meetings/${m}/tickets`)
      .set('authorization', viewer(orgA))
      .send({ text: 'Write the docs', owner: 'Mei', segmentIds: ['s1'] })
      .expect(200);
    expect(res.body).toMatchObject({ action: 'created', number: 1 });
    expect(filed).toEqual([[m, 'Write the docs']]);
  });

  it('files every action item the notes hold, one after another', async () => {
    const { service, filed } = recording();
    const m = await createMeeting(pool, { orgId: orgA, title: 'm', severity: 'SEV-3' });
    await saveNotes(pool, m, 1, {
      action_items: [
        { text: 'First', segmentIds: ['s1'] },
        { text: 'Second', segmentIds: ['s2'], owner: 'Dev' },
      ],
      decisions: [{ text: 'Not a ticket', segmentIds: ['s3'] }],
    });
    const res = await request(createServer({ pool, authSecret: AUTH, allowLinks: true, tickets: service }))
      .post(`/api/meetings/${m}/tickets/all`)
      .set('authorization', viewer(orgA))
      .expect(200);
    expect(filed.map(([, t]) => t)).toEqual(['First', 'Second']);
    expect(res.body.results).toHaveLength(2);
  });

  it('hides another team’s meeting, and is 501 with GitHub off', async () => {
    const { service, filed } = recording();
    const m = await createMeeting(pool, { orgId: orgA, title: 'm', severity: 'SEV-3' });
    await request(createServer({ pool, authSecret: AUTH, allowLinks: true, tickets: service }))
      .post(`/api/meetings/${m}/tickets`)
      .set('authorization', viewer(orgB))
      .send({ text: 'Sneaky', segmentIds: [] })
      .expect(404);
    expect(filed).toEqual([]);
    await request(createServer({ pool, authSecret: AUTH, allowLinks: true }))
      .post(`/api/meetings/${m}/tickets`)
      .set('authorization', viewer(orgA))
      .send({ text: 'x', segmentIds: [] })
      .expect(501);
  });
});

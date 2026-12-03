import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import type { AgendaItem, Brief } from '@clausetrace/shared';
import { signJwt } from '../src/auth/jwt.js';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { readAgenda, saveAgenda, saveBrief } from '../src/db/briefs.js';
import { createServer, type ServerDeps } from '../src/server.js';

const SECRET = 'a-test-secret-that-is-long-enough';
let pool: Pool;
let orgA: string;
let orgB: string;

const viewer = (org: string) => `Bearer ${signJwt({ org, role: 'viewer' }, SECRET, 3600)}`;
const service = (org: string) => `Bearer ${signJwt({ org }, SECRET, 3600)}`;

const brief = (topic: string): Brief => ({
  topic,
  headline: `About ${topic}`,
  points: [],
  openQuestions: [],
  notCovered: [],
  suggestedAgenda: ['One', 'Two'],
  sources: [],
  generatedBy: 'empty',
});

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'brief-endpoint-a');
  orgB = await createOrg(pool, 'brief-endpoint-b');
});
afterAll(async () => {
  await pool.end();
});

function app(over: Partial<ServerDeps> = {}) {
  return createServer({ pool, authSecret: SECRET, allowLinks: true, ...over });
}

describe('POST /api/brief', () => {
  it('briefs the caller’s own team, whatever org the body names', async () => {
    const asked: Array<{ orgId: string; topic: string }> = [];
    const res = await request(
      app({
        brief: async (q) => {
          asked.push(q);
          return brief(q.topic);
        },
      }),
    )
      .post('/api/brief')
      .set('authorization', viewer(orgA))
      .send({ topic: 'Login rework', orgId: orgB })
      .expect(200);

    expect(res.body.headline).toBe('About Login rework');
    expect(asked).toEqual([{ orgId: orgA, topic: 'Login rework' }]);
  });

  it('is 501 with no briefer, and 400 with no topic', async () => {
    await request(app()).post('/api/brief').set('authorization', viewer(orgA)).send({ topic: 'x' }).expect(501);
    await request(app({ brief: async () => brief('x') }))
      .post('/api/brief')
      .set('authorization', viewer(orgA))
      .send({ topic: '  ' })
      .expect(400);
  });
});

describe('GET /api/meetings/:id/brief', () => {
  it('reads a meeting’s brief, and hides another team’s', async () => {
    const id = await createMeeting(pool, { orgId: orgA, title: 'Briefed', severity: 'SEV-3' });
    await saveBrief(pool, id, brief('Briefed'));
    const ok = await request(app()).get(`/api/meetings/${id}/brief`).set('authorization', viewer(orgA));
    expect(ok.status).toBe(200);
    expect(ok.body.topic).toBe('Briefed');
    await request(app()).get(`/api/meetings/${id}/brief`).set('authorization', viewer(orgB)).expect(404);
  });
});

describe('PUT /api/meetings/:id/agenda', () => {
  it('sets the agenda, keeping the progress of items that did not change', async () => {
    const id = await createMeeting(pool, { orgId: orgA, title: 'Agenda', severity: 'SEV-3' });
    await saveAgenda(pool, id, [{ text: 'Session store', status: 'decided', segmentIds: ['s1'] }]);
    const changed: Array<[string, AgendaItem[]]> = [];

    const res = await request(app({ onAgendaChanged: (m, items) => changed.push([m, items]) }))
      .put(`/api/meetings/${id}/agenda`)
      .set('authorization', viewer(orgA))
      .send({ items: ['Session store', ' Refresh tokens '] })
      .expect(200);

    const expected = [
      { text: 'Session store', status: 'decided', segmentIds: ['s1'] },
      { text: 'Refresh tokens', status: 'pending', segmentIds: [] },
    ];
    expect(res.body.items).toEqual(expected);
    expect(await readAgenda(pool, id)).toEqual(expected);
    expect(changed).toEqual([[id, expected]]);
  });

  it('refuses another team’s meeting', async () => {
    const id = await createMeeting(pool, { orgId: orgA, title: 'Not yours', severity: 'SEV-3' });
    await request(app())
      .put(`/api/meetings/${id}/agenda`)
      .set('authorization', viewer(orgB))
      .send({ items: ['Sneaky'] })
      .expect(404);
    expect(await readAgenda(pool, id)).toEqual([]);
  });
});

describe('POST /api/meetings with an agenda', () => {
  it('opens the meeting with its agenda already set', async () => {
    const res = await request(app())
      .post('/api/meetings')
      .set('authorization', service(orgA))
      .send({ orgId: orgA, title: 'With agenda', agenda: ['Session store', 'Rollout'] })
      .expect(201);
    expect((await readAgenda(pool, res.body.id)).map((a) => [a.text, a.status])).toEqual([
      ['Session store', 'pending'],
      ['Rollout', 'pending'],
    ]);
  });
});

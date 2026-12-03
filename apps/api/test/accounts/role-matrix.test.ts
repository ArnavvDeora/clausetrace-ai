import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { signJwt } from '../../src/auth/jwt.js';
import { roleAtLeast, type Role } from '../../src/auth/roles.js';
import { createServer } from '../../src/server.js';
import { makeMember, userToken, TEST_SECRET } from '../helpers/accounts.js';

// scrypt is slow on purpose; a busy machine must not turn that into a timeout.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const ROLES: Role[] = ['viewer', 'member', 'admin', 'owner'];
const tokens = {} as Record<Role, string>;
let pool: Pool;
let orgA: string;
let orgB: string;
let meeting: string;
let app: Express;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'matrix-a');
  orgB = await createOrg(pool, 'matrix-b');
  meeting = await createMeeting(pool, { orgId: orgA, title: 'Matrix', severity: 'SEV-3' });
  for (const role of ROLES) tokens[role] = (await makeMember(pool, orgA, role)).token;
  app = createServer({
    pool,
    authSecret: TEST_SECRET,
    allowLinks: false,
    onConsume: () => undefined,
    closer: async () => null,
    ask: async () => ({ answer: 'a', citations: [], answeredBy: 'retrieval' }),
    brief: async () => ({ topic: 't' }) as never,
    search: async () => [],
  });
});
afterAll(async () => {
  await pool.end();
});

interface Row {
  action: string;
  min: Role;
  call: () => request.Test;
}

const rows: Row[] = [
  { action: 'read a meeting', min: 'viewer', call: () => request(app).get(`/api/meetings/${meeting}`) },
  { action: 'ask memory', min: 'viewer', call: () => request(app).post('/api/ask').send({ orgId: orgA, question: 'why?' }) },
  { action: 'brief', min: 'viewer', call: () => request(app).post('/api/brief').send({ topic: 'auth' }) },
  { action: 'search', min: 'viewer', call: () => request(app).post('/api/search').send({ situationText: 'redis' }) },
  {
    action: 'add the bot to a call',
    min: 'member',
    call: () => request(app).post('/api/meetings').send({ orgId: orgA, title: 'Call', meetingUrl: 'https://meet.google.com/abc-defg-hij' }),
  },
  { action: 'end a meeting', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/close`) },
  { action: 'edit the agenda', min: 'member', call: () => request(app).put(`/api/meetings/${meeting}/agenda`).send({ items: ['Auth'] }) },
  { action: 'set the meeting type', min: 'member', call: () => request(app).patch(`/api/meetings/${meeting}/type`).send({ type: 'planning' }) },
  {
    action: 'mark an action item done',
    min: 'member',
    call: () => request(app).patch('/api/action-items/3f8a1c2e-0000-4000-8000-0000000000cc').send({ status: 'done' }),
  },
  { action: 'create a GitHub issue', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/tickets`).send({ text: 'Ship it' }) },
  { action: 'file every action item', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/tickets/all`) },
  { action: 'record consent', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/consent`).send({ messageId: 'm1' }) },
  { action: 'start the consumer', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/consume`) },
  {
    action: 'upload a document',
    min: 'member',
    call: () => request(app).post('/api/documents?name=a.txt').set('content-type', 'application/octet-stream').send(Buffer.from('hello')),
  },
  { action: 'delete a document', min: 'member', call: () => request(app).delete('/api/documents/3f8a1c2e-0000-4000-8000-0000000000dd') },
  { action: 'read the glossary', min: 'viewer', call: () => request(app).get('/api/glossary') },
  { action: 'add a glossary term', min: 'member', call: () => request(app).post('/api/glossary').send({ term: `Matrix ${Date.now()}` }) },
  {
    action: 'edit a glossary term',
    min: 'member',
    call: () => request(app).patch('/api/glossary/3f8a1c2e-0000-4000-8000-0000000000ee').send({ status: 'dismissed' }),
  },
  { action: 'read a meeting’s documents', min: 'viewer', call: () => request(app).get(`/api/meetings/${meeting}/documents`) },
  {
    action: 'attach a document',
    min: 'member',
    call: () => request(app).post(`/api/meetings/${meeting}/documents`).send({ documentId: '3f8a1c2e-0000-4000-8000-0000000000ee' }),
  },
  {
    action: 'detach a document',
    min: 'member',
    call: () => request(app).delete(`/api/meetings/${meeting}/documents/3f8a1c2e-0000-4000-8000-0000000000ee`),
  },
  {
    action: 'change a document’s kind',
    min: 'member',
    call: () => request(app).patch('/api/documents/3f8a1c2e-0000-4000-8000-0000000000dd').send({ kind: 'design' }),
  },
];

describe('the role matrix (meetings, notes, documents)', () => {
  for (const row of rows) {
    for (const role of ROLES) {
      const allowed = roleAtLeast(role, row.min);
      it(`${row.action}: ${role} is ${allowed ? 'allowed' : 'refused'}`, async () => {
        const res = await row.call().set('authorization', `Bearer ${tokens[role]}`);
        if (allowed) {
          expect(res.status).not.toBe(403);
          expect(res.status).not.toBe(401);
        } else {
          expect(res.status).toBe(403);
          expect(res.body).toEqual({ error: 'forbidden', reason: 'This needs the Member role or higher.' });
        }
      });
    }
  }

  it('keeps opening a meeting with no call to join the bot’s alone', async () => {
    const res = await request(app).post('/api/meetings').set('authorization', `Bearer ${tokens.owner}`).send({ orgId: orgA, title: 'Bare' });
    expect(res.status).toBe(403);
  });
});

describe('cross-team isolation over HTTP', () => {
  it('hides team A’s meeting from team B’s Owner behind a 404', async () => {
    const outsider = await makeMember(pool, orgB, 'owner');
    await request(app).get(`/api/meetings/${meeting}`).set('authorization', `Bearer ${outsider.token}`).expect(404);
    await request(app).put(`/api/meetings/${meeting}/agenda`).set('authorization', `Bearer ${outsider.token}`).send({ items: ['x'] }).expect(404);
  });

  it('hides team A’s meeting documents from team B behind a 404', async () => {
    const outsider = await makeMember(pool, orgB, 'owner');
    await request(app).get(`/api/meetings/${meeting}/documents`).set('authorization', `Bearer ${outsider.token}`).expect(404);
    await request(app)
      .post(`/api/meetings/${meeting}/documents`)
      .set('authorization', `Bearer ${outsider.token}`)
      .send({ documentId: '3f8a1c2e-0000-4000-8000-0000000000ee' })
      .expect(404);
    await request(app)
      .delete(`/api/meetings/${meeting}/documents/3f8a1c2e-0000-4000-8000-0000000000ee`)
      .set('authorization', `Bearer ${outsider.token}`)
      .expect(404);
  });

  it('refuses an account token for a team the person is not in', async () => {
    const m = await makeMember(pool, orgB, 'member');
    await request(app).get(`/api/meetings/${meeting}`).set('authorization', `Bearer ${userToken(orgA, m.userId, 'member')}`).expect(401);
  });
});

describe('legacy links and service tokens', () => {
  const link = () => signJwt({ org: orgA, sub: 'link', role: 'viewer' }, TEST_SECRET, 3600);
  const service = () => signJwt({ org: orgA, sub: 'ingest-worker', role: 'service' }, TEST_SECRET, 3600);

  it('refuses a legacy link while AUTH_ALLOW_LINKS is off', async () => {
    await request(app).get(`/api/meetings/${meeting}`).set('authorization', `Bearer ${link()}`).expect(401);
  });

  it('accepts a legacy link, as a Member, while AUTH_ALLOW_LINKS is on', async () => {
    const on = createServer({ pool, authSecret: TEST_SECRET, allowLinks: true });
    await request(on).get(`/api/meetings/${meeting}`).set('authorization', `Bearer ${link()}`).expect(200);
    await request(on).put(`/api/meetings/${meeting}/agenda`).set('authorization', `Bearer ${link()}`).send({ items: ['Links'] }).expect(200);
  });

  it('stops minting links while AUTH_ALLOW_LINKS is off, and mints them while on', async () => {
    const off = await request(app).post('/api/links').set('authorization', `Bearer ${service()}`);
    expect(off.status).toBe(403);
    expect(off.body).toEqual({ error: 'links_disabled' });
    const on = createServer({ pool, authSecret: TEST_SECRET, allowLinks: true });
    await request(on).post('/api/links').set('authorization', `Bearer ${service()}`).expect(201);
  });

  it('keeps the worker’s service token working on the routes it uses', async () => {
    await request(app).post('/api/meetings').set('authorization', `Bearer ${service()}`).send({ orgId: orgA, title: 'From Discord' }).expect(201);
    await request(app).post(`/api/meetings/${meeting}/consent`).set('authorization', `Bearer ${service()}`).send({ messageId: 'm2' }).expect(204);
  });
});

describe('an authenticator that fails', () => {
  it('answers 503, not 401, when the check itself breaks, and does not leak the token', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = createServer({
      pool,
      authSecret: TEST_SECRET,
      authenticator: { authenticate: async () => Promise.reject(new Error('db down')), invalidateUser: () => undefined },
    });
    const res = await request(broken).get(`/api/meetings/${meeting}`).set('authorization', 'Bearer secret-token-value');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'auth_unavailable' });
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret-token-value');
    spy.mockRestore();
  });
});

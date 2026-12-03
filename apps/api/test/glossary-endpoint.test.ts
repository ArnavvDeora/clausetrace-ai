import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg } from '../src/db/meetings.js';
import { addTerm, suggestTerms } from '../src/db/glossary-terms.js';
import { createServer } from '../src/server.js';
import { makeMember, TEST_SECRET } from './helpers/accounts.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let pool: Pool;
let orgId: string;
const changed: string[] = [];
const app = () => createServer({ pool, onGlossaryChanged: (org) => changed.push(org) });

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `glossary-endpoint-${randomUUID()}`);
});
afterAll(async () => {
  await pool.end();
});

describe('/api/glossary', () => {
  it('lists suggested and accepted terms with the cap', async () => {
    await suggestTerms(pool, orgId, ['Project Falcon'], 'document');
    const res = await request(app()).get(`/api/glossary?orgId=${orgId}`);
    expect(res.status).toBe(200);
    expect(res.body.cap).toEqual({ terms: 50, tokens: 300 });
    expect(res.body.suggested.map((t: { term: string }) => t.term)).toContain('Project Falcon');
  });

  it('accepts a suggestion with an edit, edits its spellings, and dismisses another', async () => {
    await suggestTerms(pool, orgId, ['Razor Pay', 'Noise Words'], 'meeting');
    const { body } = await request(app()).get(`/api/glossary?orgId=${orgId}`);
    const razor = body.suggested.find((t: { term: string }) => t.term === 'Razor Pay');
    const noise = body.suggested.find((t: { term: string }) => t.term === 'Noise Words');

    const accepted = await request(app()).patch(`/api/glossary/${razor.id}?orgId=${orgId}`).send({ term: 'Razorpay', status: 'accepted' });
    expect(accepted.status).toBe(200);
    expect(accepted.body.term).toMatchObject({ term: 'Razorpay', status: 'accepted' });

    const spelled = await request(app()).patch(`/api/glossary/${razor.id}?orgId=${orgId}`).send({ soundsLike: ['razor pay', 'x'] });
    expect(spelled.body.term.soundsLike).toEqual(['razor pay']);

    await request(app()).patch(`/api/glossary/${noise.id}?orgId=${orgId}`).send({ status: 'dismissed' }).expect(200);
    const after = await request(app()).get(`/api/glossary?orgId=${orgId}`);
    expect(after.body.suggested.map((t: { term: string }) => t.term)).not.toContain('Noise Words');
    expect(after.body.accepted.map((t: { term: string }) => t.term)).toContain('Razorpay');
    expect(changed.filter((o) => o === orgId).length).toBeGreaterThanOrEqual(3);
  });

  it('adds a term by hand, accepted', async () => {
    const res = await request(app()).post(`/api/glossary?orgId=${orgId}`).send({ term: '  Sentry ', soundsLike: ['century'] });
    expect(res.status).toBe(201);
    expect(res.body.term).toMatchObject({ term: 'Sentry', status: 'accepted', source: 'manual', soundsLike: ['century'] });
  });

  it('says why a term was refused', async () => {
    const bad = await request(app()).post(`/api/glossary?orgId=${orgId}`).send({ term: 'x' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'invalid_term', message: 'A term is 2 to 40 characters.' });
    const t = (await addTerm(pool, orgId, { term: 'Kafka', soundsLike: [], createdBy: null })).term;
    await addTerm(pool, orgId, { term: 'Kafka Streams', soundsLike: [], createdBy: null });
    const dup = await request(app()).patch(`/api/glossary/${t.id}?orgId=${orgId}`).send({ term: 'kafka streams' });
    expect(dup.status).toBe(409);
    expect(dup.body).toEqual({ error: 'duplicate', message: 'That term is already in the glossary.' });
    await request(app()).patch(`/api/glossary/${t.id}?orgId=${orgId}`).send({}).expect(400);
  });

  it('marks accepted terms past the cap as not sent', async () => {
    const org = await createOrg(pool, `glossary-cap-${randomUUID()}`);
    for (let i = 0; i < 55; i++) await addTerm(pool, org, { term: `Term${String(i).padStart(2, '0')}`, soundsLike: [], createdBy: null });
    const res = await request(app()).get(`/api/glossary?orgId=${org}`);
    expect(res.body.accepted.filter((t: { sent: boolean }) => !t.sent)).toHaveLength(5);
  });

  it('hides another teamâ€™s term behind a 404', async () => {
    const authed = createServer({ pool, authSecret: TEST_SECRET, allowLinks: false });
    const t = (await addTerm(pool, orgId, { term: 'Private Term', soundsLike: [], createdBy: null })).term;
    const outsider = await makeMember(pool, await createOrg(pool, `glossary-outsider-${randomUUID()}`), 'owner');
    await request(authed).patch(`/api/glossary/${t.id}`).set('authorization', `Bearer ${outsider.token}`).send({ status: 'dismissed' }).expect(404);
    const list = await request(authed).get('/api/glossary').set('authorization', `Bearer ${outsider.token}`);
    expect(list.body.accepted.map((x: { term: string }) => x.term)).not.toContain('Private Term');
  });

  it('tells the changed callback about the writing team only, once per write, and not on a refusal', async () => {
    const mine = await createOrg(pool, `glossary-notify-${randomUUID()}`);
    const other = await createOrg(pool, `glossary-notify-other-${randomUUID()}`);
    const seen: string[] = [];
    const a = createServer({ pool, onGlossaryChanged: (o) => seen.push(o) });
    const post = await request(a).post(`/api/glossary?orgId=${mine}`).send({ term: 'Notify Me' }).expect(201);
    expect(seen).toEqual([mine]);
    await request(a).patch(`/api/glossary/${post.body.term.id}?orgId=${mine}`).send({ status: 'dismissed' }).expect(200);
    expect(seen).toEqual([mine, mine]);
    // a refusal and another team's id notify nobody
    await request(a).post(`/api/glossary?orgId=${mine}`).send({ term: 'x' }).expect(400);
    await request(a).patch(`/api/glossary/${post.body.term.id}?orgId=${other}`).send({ status: 'accepted' }).expect(404);
    expect(seen).toEqual([mine, mine]);
  });

  it('turns a refused term into a 400 with a reason, never a 500', async () => {
    const mine = await createOrg(pool, `glossary-invalid-${randomUUID()}`);
    const t = (await addTerm(pool, mine, { term: 'Valid Term', soundsLike: [], createdBy: null })).term;
    for (const term of ['   ', 'a'.repeat(41), 'x']) {
      const p = await request(app()).patch(`/api/glossary/${t.id}?orgId=${mine}`).send({ term });
      expect(p.status).toBe(400);
      expect(p.body.error).toBe('invalid_term');
      expect(typeof p.body.message).toBe('string');
      const q = await request(app()).post(`/api/glossary?orgId=${mine}`).send({ term });
      expect(q.status).toBe(400);
      expect(q.body.error).toBe('invalid_term');
    }
  });
  it('ignores another team’s ?orgId from a signed-in caller: reads and writes stay in their own team', async () => {
    const authed = createServer({ pool, authSecret: TEST_SECRET, allowLinks: false });
    const victim = await createOrg(pool, `glossary-victim-${randomUUID()}`);
    const mine = await createOrg(pool, `glossary-mine-${randomUUID()}`);
    const secret = (await addTerm(pool, victim, { term: 'Victim Secret', soundsLike: [], createdBy: null })).term;
    await addTerm(pool, mine, { term: 'My Own Term', soundsLike: [], createdBy: null });
    const me = await makeMember(pool, mine, 'member');
    const auth = { authorization: `Bearer ${me.token}` };

    const list = await request(authed).get(`/api/glossary?orgId=${victim}`).set(auth);
    const names = list.body.accepted.map((x: { term: string }) => x.term);
    expect(names).toContain('My Own Term');
    expect(names).not.toContain('Victim Secret');
    await request(authed).patch(`/api/glossary/${secret.id}?orgId=${victim}`).set(auth).send({ status: 'dismissed' }).expect(404);
    const written = await request(authed).post(`/api/glossary?orgId=${victim}`).set(auth).send({ term: 'Planted' }).expect(201);
    const theirs = await request(app()).get(`/api/glossary?orgId=${victim}`);
    expect(theirs.body.accepted.map((x: { term: string }) => x.term)).not.toContain(written.body.term.term);
  });

  it('logs a failed read with its route and answers 500', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const broken = { query: () => Promise.reject(new Error('db down')) } as unknown as Pool;
      const res = await request(createServer({ pool: broken })).get(`/api/glossary?orgId=${orgId}`);
      expect(res.status).toBe(500);
      expect(spy.mock.calls.some(([m]) => typeof m === 'string' && m.includes('GET /api/glossary'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

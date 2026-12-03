import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';
import {
  acceptedTerms, addTerm, cleanSoundsLike, cleanTerm, listGlossary, markSent, suggestTerms, updateTerm,
} from '../../src/db/glossary-terms.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `glossary-terms-${randomUUID()}`);
  otherOrg = await createOrg(pool, `glossary-terms-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from glossary_terms where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

describe('020_glossary', () => {
  it('keeps one row per team per term, whatever the case', async () => {
    await pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'Razorpay', 'manual')`, [orgId]);
    await expect(
      pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'razorpay', 'meeting')`, [orgId]),
    ).rejects.toMatchObject({ code: '23505' });
    // Another team may have the same word.
    await pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'razorpay', 'meeting')`, [otherOrg]);
  });

  it('defaults to a suggested term seen once, with no spellings', async () => {
    const { rows } = await pool.query(
      `insert into glossary_terms (org_id, term, source) values ($1, 'pgbouncer', 'document')
       returning status::text, uses, sounds_like, created_by`,
      [orgId],
    );
    expect(rows[0]).toEqual({ status: 'suggested', uses: 1, sounds_like: [], created_by: null });
  });

  it('refuses a status or source outside the enums', async () => {
    await expect(
      pool.query(`insert into glossary_terms (org_id, term, source, status) values ($1, 'x1', 'manual', 'maybe')`, [orgId]),
    ).rejects.toThrow();
    await expect(pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'x2', 'email')`, [orgId])).rejects.toThrow();
  });

  it('has row-level security on, like every team table', async () => {
    const { rows } = await pool.query(`select relrowsecurity from pg_class where relname = 'glossary_terms'`);
    expect(rows[0].relrowsecurity).toBe(true);
  });
});

describe('glossary terms', () => {
  it('suggests new terms once, counts repeats as uses, and never accepts them', async () => {
    const org = await createOrg(pool, `suggest-${randomUUID()}`);
    expect(await suggestTerms(pool, org, ['Project Falcon', 'project falcon', 'Redis'], 'document')).toBe(2);
    expect(await suggestTerms(pool, org, ['Redis', 'Sentry'], 'meeting')).toBe(1);
    const g = await listGlossary(pool, org);
    expect(g.accepted).toEqual([]);
    expect(g.suggested.map((t) => [t.term, t.uses, t.source])).toEqual([
      ['Redis', 2, 'document'],
      ['Project Falcon', 1, 'document'],
      ['Sentry', 1, 'meeting'],
    ]);
  });

  it('never brings a dismissed term back, and never demotes an accepted one', async () => {
    const org = await createOrg(pool, `dismissed-${randomUUID()}`);
    await suggestTerms(pool, org, ['Kafka', 'Vault'], 'meeting');
    const { suggested } = await listGlossary(pool, org);
    await updateTerm(pool, org, suggested.find((t) => t.term === 'Kafka')!.id, { status: 'dismissed' });
    await updateTerm(pool, org, suggested.find((t) => t.term === 'Vault')!.id, { status: 'accepted' });
    expect(await suggestTerms(pool, org, ['kafka', 'vault'], 'meeting')).toBe(0);
    const g = await listGlossary(pool, org);
    expect(g.suggested).toEqual([]);
    expect(g.accepted.map((t) => [t.term, t.uses])).toEqual([['Vault', 2]]);
  });

  it('returns accepted terms by uses, capped, and only this team’s', async () => {
    const org = await createOrg(pool, `accepted-${randomUUID()}`);
    const other = await createOrg(pool, `accepted-other-${randomUUID()}`);
    await addTerm(pool, org, { term: 'Razorpay', soundsLike: ['razor pay'], createdBy: null });
    await addTerm(pool, org, { term: 'Nginx', soundsLike: [], createdBy: null });
    await suggestTerms(pool, org, ['Nginx'], 'meeting'); // Nginx now has 2 uses
    await addTerm(pool, other, { term: 'Secret Project', soundsLike: [], createdBy: null });
    expect(await acceptedTerms(pool, org)).toEqual([
      { term: 'Nginx', soundsLike: [], uses: 2 },
      { term: 'Razorpay', soundsLike: ['razor pay'], uses: 1 },
    ]);
    expect(await acceptedTerms(pool, org, 1)).toHaveLength(1);
  });

  it('adding an existing term by hand accepts it, keeping its spellings unless new ones are given', async () => {
    const org = await createOrg(pool, `add-${randomUUID()}`);
    await suggestTerms(pool, org, ['Postgres'], 'meeting');
    const first = await addTerm(pool, org, { term: 'postgres', soundsLike: ['post gress'], createdBy: null });
    expect(first.created).toBe(false);
    expect(first.term).toMatchObject({ term: 'Postgres', status: 'accepted', soundsLike: ['post gress'] });
    const again = await addTerm(pool, org, { term: 'Postgres', soundsLike: [], createdBy: null });
    expect(again.term.soundsLike).toEqual(['post gress']);
  });

  it('edits a term, refuses a rename onto another term, and hides other teams’ rows', async () => {
    const org = await createOrg(pool, `edit-${randomUUID()}`);
    const other = await createOrg(pool, `edit-other-${randomUUID()}`);
    const a = (await addTerm(pool, org, { term: 'Mongo', soundsLike: [], createdBy: null })).term;
    await addTerm(pool, org, { term: 'MongoDB', soundsLike: [], createdBy: null });
    expect(await updateTerm(pool, org, a.id, { term: 'MongoDB' })).toBe('duplicate');
    const edited = await updateTerm(pool, org, a.id, { term: 'Mongo Atlas', soundsLike: ['mongo at last'] });
    expect(edited).toMatchObject({ term: 'Mongo Atlas', soundsLike: ['mongo at last'], status: 'accepted' });
    expect(await updateTerm(pool, other, a.id, { status: 'dismissed' })).toBeNull();
  });

  it('trims every write path, so " Razorpay" and "Razorpay" are one term', async () => {
    const org = await createOrg(pool, `trim-${randomUUID()}`);
    const first = await addTerm(pool, org, { term: ' Razorpay ', soundsLike: [' razor  pay '], createdBy: null });
    expect(first.term).toMatchObject({ term: 'Razorpay', soundsLike: ['razor pay'] });
    const second = await addTerm(pool, org, { term: 'Razorpay', soundsLike: [], createdBy: null });
    expect(second.created).toBe(false);
    expect(await suggestTerms(pool, org, ['  razorpay'], 'meeting')).toBe(0);
    const other = (await addTerm(pool, org, { term: 'Stripe', soundsLike: [], createdBy: null })).term;
    expect(await updateTerm(pool, org, other.id, { term: '  Razorpay ' })).toBe('duplicate');
    const renamed = await updateTerm(pool, org, other.id, { term: ' Stripe  Inc ', soundsLike: [' stripe  ink '] });
    expect(renamed).toMatchObject({ term: 'Stripe Inc', soundsLike: ['stripe ink'] });
    const g = await listGlossary(pool, org);
    expect(g.accepted.map((t) => t.term).sort()).toEqual(['Razorpay', 'Stripe Inc']);
  });

  it('refuses a term that cannot be a term', async () => {
    const org = await createOrg(pool, `bad-${randomUUID()}`);
    await expect(addTerm(pool, org, { term: ' x ', soundsLike: [], createdBy: null })).rejects.toThrow('invalid glossary term');
    const t = (await addTerm(pool, org, { term: 'Valid', soundsLike: [], createdBy: null })).term;
    await expect(updateTerm(pool, org, t.id, { term: 'y' })).rejects.toThrow('invalid glossary term');
  });

  it('cleans terms and spellings', () => {
    expect(cleanTerm('  Project   Falcon ')).toBe('Project Falcon');
    expect(cleanTerm('x')).toBeNull();
    expect(cleanTerm('a'.repeat(41))).toBeNull();
    expect(cleanSoundsLike([' razor  pay ', 'Razor Pay', 'rp', '42', 'r'.repeat(61), 'razer pay'])).toEqual(['razor pay', 'razer pay']);
    // any script's letters count, so a Hinglish team can spell a term in Devanagari
    expect(cleanSoundsLike(['रेजर पे', '१२३'])).toEqual(['रेजर पे']);
  });
});

describe('markSent', () => {
  it('marks the terms past the cap as not sent, in uses order', () => {
    const accepted = Array.from({ length: 55 }, (_, i) => ({ term: `T${i}` }));
    const marked = markSent(accepted);
    expect(marked.filter((t) => t.sent)).toHaveLength(50);
    expect(marked.slice(50).every((t) => !t.sent)).toBe(true);
  });
});

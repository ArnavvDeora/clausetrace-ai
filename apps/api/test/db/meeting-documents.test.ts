import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { storeDocument } from '../../src/db/documents.js';
import { attachedDocumentTerms } from '../../src/db/glossary.js';
import {
  MAX_ATTACHED,
  attachDocument,
  attachedDocuments,
  detachDocument,
  documentsInOrg,
  nearestAttachedPassages,
} from '../../src/db/meeting-documents.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;
const vec = (x: number) => {
  const v = new Float32Array(384).fill(0);
  v[0] = 1;
  v[1] = x;
  return v;
};
const doc = async (filename: string, kind: 'design' | 'incident' | 'policy' | 'other' = 'other', org = orgId) =>
  (
    await storeDocument(pool, {
      orgId: org,
      filename,
      mime: 'text/markdown',
      bytes: 100,
      pages: null,
      contentHash: `${filename}-${randomUUID()}`,
      kind,
      passages: [{ text: `${filename} opens with this sentence about tokens.`, locator: 'Intro', embedding: vec(0), entities: [] }],
    })
  ).document.id;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `md-${randomUUID()}`);
  otherOrg = await createOrg(pool, `md-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

describe('attaching documents to a meeting', () => {
  it('attaches once, says so the second time, and lists incident and design first', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Auth review', severity: 'SEV-3' });
    const policy = await doc('policy.md', 'policy');
    const design = await doc('design.md', 'design');
    const incident = await doc('incident.md', 'incident');
    for (const id of [policy, design, incident]) {
      expect(await attachDocument(pool, { orgId, meetingId: meeting, documentId: id, attachedBy: null })).toBe('attached');
    }
    expect(await attachDocument(pool, { orgId, meetingId: meeting, documentId: policy, attachedBy: null })).toBe('already');
    const list = await attachedDocuments(pool, meeting);
    expect(list.map((d) => d.kind)).toEqual(['incident', 'design', 'policy']);
    expect(list[0]).toMatchObject({ filename: 'incident.md', summary: null, attachedBy: null });
    expect(list[0]!.excerpt).toContain('opens with this sentence');
  }, 30_000);

  it('refuses another team’s document or meeting as not found', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Mine', severity: 'SEV-3' });
    const theirs = await doc('theirs.md', 'other', otherOrg);
    expect(await attachDocument(pool, { orgId, meetingId: meeting, documentId: theirs, attachedBy: null })).toBe('not_found');
    const mine = await doc('mine.md');
    expect(await attachDocument(pool, { orgId: otherOrg, meetingId: meeting, documentId: mine, attachedBy: null })).toBe('not_found');
    expect(await attachedDocuments(pool, meeting)).toEqual([]);
  });

  it(`stops at ${MAX_ATTACHED} documents`, async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Many', severity: 'SEV-3' });
    for (let i = 0; i < MAX_ATTACHED; i++) {
      await attachDocument(pool, { orgId, meetingId: meeting, documentId: await doc(`d${i}.md`), attachedBy: null });
    }
    expect(await attachDocument(pool, { orgId, meetingId: meeting, documentId: await doc('one-more.md'), attachedBy: null })).toBe('too_many');
    expect(await attachedDocuments(pool, meeting)).toHaveLength(MAX_ATTACHED);
  });

  it('never exceeds the cap under concurrent attaches', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Race', severity: 'SEV-3' });
    for (let i = 0; i < MAX_ATTACHED - 1; i++) {
      await attachDocument(pool, { orgId, meetingId: meeting, documentId: await doc(`r${i}.md`), attachedBy: null });
    }
    const extra = await Promise.all([doc('x1.md'), doc('x2.md'), doc('x3.md')]);
    const results = await Promise.all(extra.map((id) => attachDocument(pool, { orgId, meetingId: meeting, documentId: id, attachedBy: null })));
    expect(results.filter((r) => r === 'attached')).toHaveLength(1);
    expect(results.filter((r) => r === 'too_many')).toHaveLength(2);
    expect(await attachedDocuments(pool, meeting)).toHaveLength(MAX_ATTACHED);
  }, 30_000);

  it('answers "already" for the same document attached concurrently', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Twice', severity: 'SEV-3' });
    const id = await doc('twice.md');
    const results = await Promise.all([1, 2].map(() => attachDocument(pool, { orgId, meetingId: meeting, documentId: id, attachedBy: null })));
    expect(results.sort()).toEqual(['already', 'attached']);
  });

  it('detaches in its own team only', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Detach', severity: 'SEV-3' });
    const id = await doc('detach.md');
    await attachDocument(pool, { orgId, meetingId: meeting, documentId: id, attachedBy: null });
    expect(await detachDocument(pool, otherOrg, meeting, id)).toBe(false);
    expect(await detachDocument(pool, orgId, meeting, id)).toBe(true);
    expect(await attachedDocuments(pool, meeting)).toEqual([]);
  });

  it('says which ids are the team’s documents', async () => {
    const mine = await doc('ok.md');
    const theirs = await doc('no.md', 'other', otherOrg);
    expect(await documentsInOrg(pool, orgId, [mine, theirs])).toEqual([mine]);
  });
});

describe("nearestAttachedPassages", () => {
  it("scans only this meeting’s attached passages, nearest first, with kind and locator", async () => {
    const meeting = await createMeeting(pool, { orgId, title: "Scan", severity: "SEV-3" });
    const attached = await doc("scan-design.md", "design");
    await doc("scan-unattached.md", "other");
    await attachDocument(pool, { orgId, meetingId: meeting, documentId: attached, attachedBy: null });
    const out = await nearestAttachedPassages(pool, meeting, vec(0), 3);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ documentId: attached, filename: "scan-design.md", kind: "design", locator: "Intro" });
    expect(out[0]!.score).toBeCloseTo(1, 5);
  });
});

describe('another team’s document is never read through a meeting', () => {
  it('returns nothing for a link row that crosses teams (defence in depth, not reachable through attach)', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Mine', severity: 'SEV-3' });
    const theirs = (
      await storeDocument(pool, {
        orgId: otherOrg,
        filename: 'theirs.md',
        mime: 'text/markdown',
        bytes: 10,
        pages: null,
        contentHash: randomUUID(),
        kind: 'design',
        passages: [{ text: 'Their secret plan.', locator: 'Plan', embedding: vec(0), entities: [{ type: 'TECH', canonicalValue: 'Nginx' }] }],
      })
    ).document.id;
    // attachDocument refuses this; the row is forged to prove the reads do not rely on that alone.
    await pool.query('insert into meeting_documents (meeting_id, document_id, org_id) values ($1, $2, $3)', [meeting, theirs, orgId]);
    expect(await attachedDocuments(pool, meeting)).toEqual([]);
    expect(await nearestAttachedPassages(pool, meeting, vec(0), 5)).toEqual([]);
    expect(await attachedDocumentTerms(pool, meeting)).toEqual([]);
  });

  it('still reads the meeting’s own documents the same way', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Own', severity: 'SEV-3' });
    const mine = await doc('mine.md', 'design');
    await attachDocument(pool, { orgId, meetingId: meeting, documentId: mine, attachedBy: null });
    expect((await attachedDocuments(pool, meeting)).map((d) => d.id)).toEqual([mine]);
    expect((await nearestAttachedPassages(pool, meeting, vec(0), 5)).map((p) => p.documentId)).toEqual([mine]);
  });
});

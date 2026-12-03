import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { attachDocument } from '../../src/db/meeting-documents.js';
import {
  storeDocument,
  listDocuments,
  deleteDocument,
  documentPassages,
  passageTitle,
  nearestPassages,
  setDocumentKind,
  saveSummaryIfMissing,
  readDocument,
} from '../../src/db/documents.js';
import { search } from '../../src/retrieval/search.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;
const vec = (x: number) => {
  const v = new Float32Array(384).fill(0);
  v[0] = 1;
  v[1] = x;
  return v;
};
const embedder = { embed: async () => vec(0) };

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `documents-org-${randomUUID()}`);
  otherOrg = await createOrg(pool, `documents-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

const write = (hash: string, org = orgId) => ({
  orgId: org,
  filename: 'data-policy.md',
  mime: 'text/markdown',
  bytes: 120,
  pages: null,
  contentHash: hash,
  passages: [
    {
      text: 'Application logs are retained for 90 days and then deleted.',
      locator: 'Retention',
      embedding: vec(0),
      entities: [{ type: 'SERVICE_NAME' as const, canonicalValue: 'log-shipper' }],
    },
    { text: 'Backups are kept for one year.', locator: 'Backups', embedding: vec(0.5), entities: [] },
  ],
});

describe('passageTitle', () => {
  it('names the file and, when there is one, where in it', () => {
    expect(passageTitle('data-policy.md', 'Retention')).toBe('data-policy.md · Retention');
    expect(passageTitle('notes.txt', '')).toBe('notes.txt');
  });
});

describe('storeDocument', () => {
  it('stores each passage as a memory of the team, findable by retrieval', async () => {
    const { document, created } = await storeDocument(pool, write(randomUUID()));
    expect(created).toBe(true);
    expect(document).toMatchObject({ filename: 'data-policy.md', passages: 2, pages: null });

    const matches = await search(
      { pool, embedder },
      { situationText: 'how long are logs retained', entities: [], limit: 5, scope: { orgId, sources: ['DOCUMENT'] } },
    );
    expect(matches.map((m) => m.title)).toContain('data-policy.md · Retention');
    const retention = matches.find((m) => m.title === 'data-policy.md · Retention')!;
    expect(retention.source).toBe('DOCUMENT');
    expect(retention.context).toContain('90 days');
  });

  it('returns the existing document when the same file is uploaded again', async () => {
    const hash = randomUUID();
    const first = await storeDocument(pool, write(hash));
    const again = await storeDocument(pool, write(hash));
    expect(again.created).toBe(false);
    expect(again.document.id).toBe(first.document.id);
  });

  it('keeps one team’s documents out of another’s list and search', async () => {
    await storeDocument(pool, write(randomUUID(), otherOrg));
    const mine = await listDocuments(pool, orgId);
    const theirs = await listDocuments(pool, otherOrg);
    expect(theirs).toHaveLength(1);
    // The list says what each file is about, from its first passage.
    expect(typeof theirs[0]!.excerpt).toBe('string');
    expect(mine.every((d) => !theirs.some((t) => t.id === d.id))).toBe(true);
  });
});

describe('deleteDocument', () => {
  it('forgets the document and every passage, only for its own team', async () => {
    const { document } = await storeDocument(pool, write(randomUUID()));
    expect(await deleteDocument(pool, otherOrg, document.id)).toBe(false);
    expect(await documentPassages(pool, document.id, 10)).toHaveLength(2);
    expect(await deleteDocument(pool, orgId, document.id)).toBe(true);
    expect(await documentPassages(pool, document.id, 10)).toHaveLength(0);
    const { rows } = await pool.query('select count(*)::int as n from knowledge_docs where document_id = $1', [document.id]);
    expect(rows[0].n).toBe(0);
  });
});

describe('documentPassages', () => {
  it('returns passages in document order with their locators', async () => {
    const { document } = await storeDocument(pool, write(randomUUID()));
    const passages = await documentPassages(pool, document.id, 1);
    expect(passages).toEqual([
      { docId: expect.any(String), locator: 'Retention', text: expect.stringContaining('90 days') },
    ]);
  });
});

describe('nearestPassages', () => {
  it("returns only the team's passages, nearest first, with cosine scores", async () => {
    const own = await createOrg(pool, `documents-nearest-${randomUUID()}`);
    const stranger = await createOrg(pool, `documents-nearest-other-${randomUUID()}`);
    try {
      await storeDocument(pool, write(randomUUID(), own));
      await storeDocument(pool, write(randomUUID(), stranger));
      const out = await nearestPassages(pool, own, vec(0.5), 5);
      expect(out.map((m) => m.title)).toEqual(['data-policy.md · Backups', 'data-policy.md · Retention']);
      expect(out.every((m) => m.source === 'DOCUMENT')).toBe(true);
      expect(out[0]!.score).toBeCloseTo(1, 5);
      // cos(vec(0), vec(0.5)) = 1 / sqrt(1.25)
      expect(out[1]!.score).toBeCloseTo(1 / Math.sqrt(1.25), 5);
      expect(out[1]!.signals.semantic).toBe(out[1]!.score);
      expect(out[1]!.context).toContain('90 days');
      expect(await nearestPassages(pool, own, vec(0.5), 1)).toHaveLength(1);
    } finally {
      await pool.query('delete from documents where org_id = any($1::uuid[])', [[own, stranger]]);
    }
  });

  it('returns nothing for a team with no documents', async () => {
    const empty = await createOrg(pool, `documents-nearest-empty-${randomUUID()}`);
    await storeDocument(pool, write(randomUUID(), orgId));
    expect(await nearestPassages(pool, empty, vec(0), 5)).toEqual([]);
  });
});

describe('document kind and summary', () => {
  it('stores a kind given on upload, "other" otherwise, and no summary yet', async () => {
    const plain = await storeDocument(pool, write(`kind-a-${randomUUID()}`));
    expect(plain.document).toMatchObject({ kind: 'other', summary: null });
    const design = await storeDocument(pool, { ...write(`kind-b-${randomUUID()}`), kind: 'design' });
    expect(design.document.kind).toBe('design');
  });

  it('keeps an existing document’s kind when the same file is uploaded again', async () => {
    const hash = `kind-c-${randomUUID()}`;
    await storeDocument(pool, { ...write(hash), kind: 'runbook' });
    const again = await storeDocument(pool, { ...write(hash), kind: 'policy' });
    expect(again).toMatchObject({ created: false, document: { kind: 'runbook' } });
  });

  it('changes a kind in its own team only', async () => {
    const { document } = await storeDocument(pool, write(`kind-d-${randomUUID()}`));
    expect(await setDocumentKind(pool, otherOrg, document.id, 'incident')).toBeNull();
    expect((await setDocumentKind(pool, orgId, document.id, 'incident'))?.kind).toBe('incident');
  });

  it('refuses to cache an empty summary', async () => {
    const { document } = await storeDocument(pool, write(`sum-empty-${randomUUID()}`));
    expect(await saveSummaryIfMissing(pool, document.id, '  \n ')).toBe(false);
    expect((await readDocument(pool, document.id))?.summary).toBeNull();
    expect(await saveSummaryIfMissing(pool, document.id, 'Real.')).toBe(true);
  });

  it('caches a summary once and never overwrites it', async () => {
    const { document } = await storeDocument(pool, write(`sum-${randomUUID()}`));
    expect(await saveSummaryIfMissing(pool, document.id, 'First.')).toBe(true);
    expect(await saveSummaryIfMissing(pool, document.id, 'Second.')).toBe(false);
    expect((await readDocument(pool, document.id))?.summary).toBe('First.');
  });
});

describe('nearestPassages with a meeting: attached documents first', () => {
  it('puts an attached passage above a closer unattached one, keeps order without a meeting, and drops weak rows first', async () => {
    const org = await createOrg(pool, `attached-first-${randomUUID()}`);
    const rival = await createOrg(pool, `attached-rival-${randomUUID()}`);
    const one = (orgId: string, hash: string, x: number, kind: 'design' | 'other') =>
      storeDocument(pool, {
        orgId,
        filename: `${hash}.md`,
        mime: 'text/markdown',
        bytes: 10,
        pages: null,
        contentHash: `${hash}-${randomUUID()}`,
        kind,
        passages: [{ text: hash, locator: 'Tokens', embedding: vec(x), entities: [] }],
      });
    const close = await one(org, 'close', 0, 'other'); // cosine 1.0 to vec(0)
    const attached = await one(org, 'attached', 0.6, 'design'); // cosine ~ 0.86
    const weak = await one(org, 'weak', 40, 'design'); // cosine ~ 0.02
    await one(rival, 'rival', 0, 'design'); // another team's, closest of all
    const meeting = await createMeeting(pool, { orgId: org, title: 'Auth', severity: 'SEV-3' });
    await attachDocument(pool, { orgId: org, meetingId: meeting, documentId: attached.document.id, attachedBy: null });
    await attachDocument(pool, { orgId: org, meetingId: meeting, documentId: weak.document.id, attachedBy: null });
    expect(close.document.id).toBeTruthy();

    const plain = await nearestPassages(pool, org, vec(0), 2);
    expect(plain.map((m) => m.context)).toEqual(['close', 'attached']);

    const first = await nearestPassages(pool, org, vec(0), 2, { meetingId: meeting, minSimilarity: 0.55 });
    expect(first.map((m) => m.context)).toEqual(['attached', 'close']);
    expect(first[0]!.documentKind).toBe('design');
    expect(first[1]!.documentKind).toBe('other');

    const all = await nearestPassages(pool, org, vec(0), 10, { meetingId: meeting });
    expect(all.map((m) => m.context)).toEqual(['attached', 'weak', 'close']);
    await pool.query('delete from documents where org_id = any($1)', [[org, rival]]);
  });
});

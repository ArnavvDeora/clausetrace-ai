import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { insertSegment } from '../../src/db/segments.js';
import { storeDocument } from '../../src/db/documents.js';
import type { DocumentRow } from '../../src/db/documents.js';
import { listGlossary } from '../../src/db/glossary-terms.js';
import { suggestFromDocument, suggestFromMeeting, withSuggestions } from '../../src/glossary/suggest.js';

let pool: Pool;
beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

describe('suggestion', () => {
  it('suggests a document’s terms as `document`, never accepted', async () => {
    const orgId = await createOrg(pool, `suggest-doc-${randomUUID()}`);
    const { document } = await storeDocument(pool, {
      orgId,
      filename: 'design.md',
      mime: 'text/markdown',
      bytes: 100,
      pages: null,
      contentHash: randomUUID(),
      passages: [
        { text: 'Project Falcon moves payments to Razorpay.', locator: 'Intro', embedding: new Float32Array(384).fill(0.01), entities: [] },
        { text: 'Project Falcon keeps sessions in Redis.', locator: 'Design', embedding: new Float32Array(384).fill(0.01), entities: [] },
      ],
    });
    expect(await suggestFromDocument(pool, orgId, document.id)).toBeGreaterThanOrEqual(3);
    const g = await listGlossary(pool, orgId);
    expect(g.accepted).toEqual([]);
    expect(g.suggested.map((t) => t.term)).toEqual(expect.arrayContaining(['Project Falcon', 'Razorpay', 'Redis']));
    expect(g.suggested.every((t) => t.source === 'document')).toBe(true);
  });

  it('suggests a closed meeting’s terms from its final lines only', async () => {
    const orgId = await createOrg(pool, `suggest-meeting-${randomUUID()}`);
    const meetingId = await createMeeting(pool, { orgId, title: 'Call', severity: 'SEV-3' });
    const line = async (n: number, text: string, isFinal = true) =>
      insertSegment(pool, { meetingId, externalId: `s${n}`, speaker: 'A', text, isFinal, ts: '2026-12-03T10:00:00.000Z', seq: `${n}-0` });
    await line(1, 'The Checkout Service is slow, Sentry shows it.');
    await line(2, 'Checkout Service again, on the t3.medium.');
    await line(3, 'Interim Only Words Interim Only Words', false);
    await suggestFromMeeting(pool, meetingId);
    const terms = (await listGlossary(pool, orgId)).suggested.map((t) => t.term);
    expect(terms).toEqual(expect.arrayContaining(['Checkout Service', 't3.medium']));
    expect(terms).not.toContain('Interim Only Words');
  });

  it('does nothing for a meeting that is not there', async () => {
    expect(await suggestFromMeeting(pool, randomUUID())).toBe(0);
  });
});

describe('withSuggestions', () => {
  const doc = { id: 'd1' } as DocumentRow;

  it('answers the upload without waiting for suggestions', async () => {
    let called: [string, string] | null = null;
    const ingest = withSuggestions(
      { ingest: async () => ({ document: doc, created: true }) },
      (orgId, documentId) => {
        called = [orgId, documentId];
        return new Promise(() => undefined); // never settles
      },
      () => undefined,
    );
    await expect(ingest.ingest('org-1', 'a.md', new Uint8Array())).resolves.toEqual({ document: doc, created: true });
    expect(called).toEqual(['org-1', 'd1']);
  });

  it('reports a failed suggestion without failing the upload', async () => {
    const errors: unknown[] = [];
    const ingest = withSuggestions(
      { ingest: async () => ({ document: doc, created: true }) },
      async () => {
        throw new Error('db down');
      },
      (err) => errors.push(err),
    );
    await ingest.ingest('org-1', 'a.md', new Uint8Array());
    await new Promise((r) => setImmediate(r));
    expect(errors).toHaveLength(1);
  });

  it('skips a re-upload of a document the team already has', async () => {
    let calls = 0;
    const ingest = withSuggestions(
      { ingest: async () => ({ document: doc, created: false }) },
      async () => void calls++,
      () => undefined,
    );
    await ingest.ingest('org-1', 'a.md', new Uint8Array());
    expect(calls).toBe(0);
  });
});

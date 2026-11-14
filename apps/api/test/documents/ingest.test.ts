import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';
import { ingestDocument, DocumentError, MAX_BYTES } from '../../src/documents/ingest.js';
import { documentPassages } from '../../src/db/documents.js';
import { minimalPdf } from './pdf-fixture.js';

let pool: Pool;
let orgId: string;
let embeds = 0;
const embedder = {
  embed: async () => {
    embeds += 1;
    return new Float32Array(384).fill(0.01);
  },
};
const enc = (s: string) => new TextEncoder().encode(s);

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `ingest-org-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = $1', [orgId]);
  await pool.end();
});

const policy = `# Data policy\n\n## Retention\nApplication logs from checkout-api are retained for 90 days, then deleted. Backups follow the same rule and are purged within thirty days of that date. ${randomUUID()}\n`;

describe('ingestDocument', () => {
  it('stores a Markdown file as passages, one embedding each, with entities', async () => {
    embeds = 0;
    const { document, created } = await ingestDocument({ pool, embedder }, { orgId, filename: 'data-policy.md', bytes: enc(policy) });
    expect(created).toBe(true);
    expect(document.passages).toBe(1);
    expect(embeds).toBe(1);
    const [p] = await documentPassages(pool, document.id, 5);
    expect(p!.locator).toBe('Retention');
    const { rows } = await pool.query(
      `select de.canonical_value from doc_entities de where de.doc_id = $1`,
      [p!.docId],
    );
    expect(rows.map((r) => r.canonical_value)).toContain('checkout-api');
  });

  it('records page numbers for a PDF', async () => {
    const pdf = minimalPdf([
      [`Incident runbook ${randomUUID()}`, 'Page the on-call engineer within five minutes of an alert firing.'],
      ['Escalate to the incident commander after fifteen minutes without progress.'],
    ]);
    const { document } = await ingestDocument({ pool, embedder }, { orgId, filename: 'runbook.pdf', bytes: pdf });
    expect(document.pages).toBe(2);
    const passages = await documentPassages(pool, document.id, 5);
    expect(passages.map((x) => x.locator)).toEqual(['p. 1', 'p. 2']);
  });

  it('refuses an unsupported type with 415', async () => {
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'sheet.xlsx', bytes: enc('x') })).rejects.toMatchObject({
      status: 415,
      code: 'unsupported_type',
    });
  });

  it('refuses a file over the size limit with 413', async () => {
    const big = new Uint8Array(MAX_BYTES + 1);
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'big.txt', bytes: big })).rejects.toBeInstanceOf(DocumentError);
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'big.txt', bytes: big })).rejects.toMatchObject({ status: 413 });
  });

  it('refuses a document with almost no text with 422', async () => {
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'empty.md', bytes: enc('# Title\n\nToo short.') })).rejects.toMatchObject({
      status: 422,
      code: 'no_text',
      message: 'No text found. Is it a scanned PDF?',
    });
  });

  it('refuses a damaged file with 422 instead of failing', async () => {
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'broken.pdf', bytes: enc('not a pdf') })).rejects.toMatchObject({
      status: 422,
      code: 'no_text',
    });
  });
});

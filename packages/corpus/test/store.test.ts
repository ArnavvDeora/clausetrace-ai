import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  CorpusDocSchema,
  contentHash,
  docFileName,
  writeDoc,
  readDocs,
  hasDoc,
} from '../src/index.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'corpus-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const doc = {
  source: 'MINED_PUBLIC' as const,
  title: 'Connection pool exhaustion in checkout',
  symptoms: 'Checkout requests began returning 503 and latency climbed to 30 s.',
  rootCause: 'A deploy halved the pool size while traffic was at peak.',
  resolution: 'Raised the pool ceiling and rolled the deploy back.',
  sourceUrl: 'https://example.test/postmortems/checkout',
};

describe('CorpusDocSchema', () => {
  it('accepts a document with only the required fields', () => {
    const parsed = CorpusDocSchema.parse({ ...doc, contentHash: contentHash(doc) });
    expect(parsed.title).toBe(doc.title);
    expect(parsed.timeline).toBeUndefined();
  });

  it('rejects a document with an empty resolution', () => {
    expect(() =>
      CorpusDocSchema.parse({ ...doc, resolution: '', contentHash: contentHash(doc) }),
    ).toThrow();
  });

  it('rejects a source url that is not a url', () => {
    expect(() =>
      CorpusDocSchema.parse({ ...doc, sourceUrl: 'not-a-url', contentHash: contentHash(doc) }),
    ).toThrow();
  });
});

describe('contentHash', () => {
  it('is stable for the same content', () => {
    expect(contentHash(doc)).toBe(contentHash(doc));
  });

  it('changes when the structured content changes', () => {
    expect(contentHash({ ...doc, resolution: 'something else' })).not.toBe(contentHash(doc));
  });
});

describe('docFileName', () => {
  it('derives a stable, filesystem-safe name from the url', () => {
    const name = docFileName(doc.sourceUrl);
    expect(name).toMatch(/^[a-z0-9]+\.json$/);
    expect(docFileName(doc.sourceUrl)).toBe(name);
  });
});

describe('the store', () => {
  it('round-trips a document', async () => {
    const full = { ...doc, contentHash: contentHash(doc) };
    await writeDoc(dir, full);
    expect(await readDocs(dir)).toEqual([full]);
  });

  it('reports whether a url has already been mined', async () => {
    expect(await hasDoc(dir, doc.sourceUrl)).toBe(false);
    await writeDoc(dir, { ...doc, contentHash: contentHash(doc) });
    expect(await hasDoc(dir, doc.sourceUrl)).toBe(true);
  });

  it('rejects a corrupt file rather than seeding malformed data', async () => {
    await writeFile(join(dir, 'broken.json'), '{"title":"no other fields"}');
    await expect(readDocs(dir)).rejects.toThrow(/broken\.json/);
  });

  it('returns an empty list for a directory with no documents', async () => {
    expect(await readDocs(dir)).toEqual([]);
  });
});

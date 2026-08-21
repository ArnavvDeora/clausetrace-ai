import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadSegments, loadQueries, bySplit } from '../src/index.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bench-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const segment = {
  id: 's-1',
  text: 'payment-svc is throwing ERR_5011',
  split: 'dev',
  annotator: 'aditi',
  entities: [{ type: 'ERROR_CODE', start: 24, end: 32, value: 'ERR_5011' }],
};

const query = {
  id: 'q-1',
  split: 'dev',
  situationText: 'checkout returning 503 after a deploy',
  entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
  relevant: ['https://example.test/pm/pool'],
};

async function writeJsonl(name: string, records: unknown[]): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return path;
}

describe('loadSegments', () => {
  it('loads annotated segments', async () => {
    const loaded = await loadSegments(await writeJsonl('segments.jsonl', [segment]));
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.entities[0]?.value).toBe('ERR_5011');
  });

  it('ignores blank lines, which hand-edited files collect', async () => {
    const path = join(dir, 'segments.jsonl');
    await writeFile(path, `${JSON.stringify(segment)}\n\n\n`, 'utf8');
    expect(await loadSegments(path)).toHaveLength(1);
  });

  it('fails on a malformed record rather than skipping it', async () => {
    // A benchmark quietly short two segments produces a number nobody can reproduce.
    const path = join(dir, 'segments.jsonl');
    await writeFile(path, `${JSON.stringify(segment)}\n{"id":"s-2"}\n`, 'utf8');
    await expect(loadSegments(path)).rejects.toThrow(/line 2/);
  });

  it('fails on a span whose end precedes its start', async () => {
    const path = await writeJsonl('segments.jsonl', [
      { ...segment, entities: [{ type: 'ERROR_CODE', start: 30, end: 20, value: 'x' }] },
    ]);
    await expect(loadSegments(path)).rejects.toThrow();
  });

  it('fails on an unknown entity type', async () => {
    const path = await writeJsonl('segments.jsonl', [
      { ...segment, entities: [{ type: 'VIBE', start: 0, end: 3, value: 'x' }] },
    ]);
    await expect(loadSegments(path)).rejects.toThrow();
  });

  it('returns an empty list for an empty benchmark, so the harness runs before annotation', async () => {
    const path = join(dir, 'segments.jsonl');
    await writeFile(path, '', 'utf8');
    expect(await loadSegments(path)).toEqual([]);
  });

  it('returns an empty list when the file does not exist yet', async () => {
    expect(await loadSegments(join(dir, 'missing.jsonl'))).toEqual([]);
  });
});

describe('loadQueries', () => {
  it('loads labelled queries', async () => {
    const loaded = await loadQueries(await writeJsonl('queries.jsonl', [query]));
    expect(loaded[0]?.relevant).toEqual(['https://example.test/pm/pool']);
  });

  it('fails on a query with no relevant documents, which cannot be scored', async () => {
    const path = await writeJsonl('queries.jsonl', [{ ...query, relevant: [] }]);
    await expect(loadQueries(path)).rejects.toThrow();
  });
});

describe('bySplit', () => {
  it('separates dev from test', () => {
    const items = [
      { split: 'dev', id: 'a' },
      { split: 'test', id: 'b' },
    ];
    expect(bySplit(items, 'dev').map((i) => i.id)).toEqual(['a']);
    expect(bySplit(items, 'test').map((i) => i.id)).toEqual(['b']);
  });
});

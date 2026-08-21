# ClauseTrace AI — Phase 6a: Evaluation Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the project's claims into measurements — entity F1 against a frozen split with the regex baseline beside the LLM, the four-configuration retrieval ablation, inter-annotator agreement, and p50/p95 latency per pipeline stage.

**Architecture:** Scoring lives in `packages/eval` as pure functions over labelled JSONL, each tested against a hand-computed answer, because a scoring bug silently invalidates every number in the report. The ablation drives the existing `search()` through `RetrievalConfig`, so the thing measured is the thing that ships. The dev/test discipline of §7.7 is enforced by the harness rather than trusted to memory.

**Tech Stack:** TypeScript 5.5, Node 20, Zod, Vitest 2, the existing `packages/extract`, `packages/nlp`, `packages/embed` and `apps/api` retrieval. No new dependencies.

**Source spec:** `docs/superpowers/specs/2026-08-09-clausetrace-design.md` (§2.4, §7.1–7.3, §7.5, §7.7)
**Design addendum:** `docs/superpowers/specs/2026-08-21-phase6a-evaluation-design.md`

## Global Constraints

- **Every metric is tested against a hand-computed example**, never against its own output. A wrong metric produces confident numbers and no error.
- **The test split is refused unless `--final` is passed**, and every final run is logged with a date. §7.7's freeze rule is mechanical, not remembered.
- **The ablation uses the shipped `search()`** through `RetrievalConfig`. No retrieval logic is written for evaluation.
- **A malformed benchmark record fails the load.** A benchmark quietly short two segments produces a number nobody can reproduce.
- **The harness ships empty.** Benchmark content is the team's to write; this plan builds the thing that scores it.
- TypeScript `strict: true`, no `any`. Zod parse at every boundary.
- Commit after every task. Each task ends green.

## File Structure

| File | Responsibility |
|---|---|
| `packages/eval/src/dataset.ts` | Create: JSONL schemas, loading, split filtering |
| `packages/eval/src/entities.ts` | Create: span matching, precision, recall, F1, IoU |
| `packages/eval/src/retrieval.ts` | Create: Recall@k, MRR |
| `packages/eval/src/agreement.ts` | Create: label pairing and Cohen's κ |
| `packages/shared/src/stage.ts` | Create: `timeStage`, the one structured line per stage |
| `apps/api/src/pipeline/enrich.ts` | Modify: time extraction and retrieval |
| `scripts/eval-entities.mjs` | Create: F1 per type, regex baseline beside the LLM |
| `scripts/eval-retrieval.mjs` | Create: the §7.3 ablation table |
| `scripts/latency-report.mjs` | Create: p50/p95 per stage from a log |
| `fixtures/benchmark/segments.jsonl` | Create: seeded with a worked example |
| `fixtures/benchmark/queries.jsonl` | Create: seeded with a worked example |
| `docs/benchmark-annotation.md` | Create: the protocol, so annotation can start |

---

### Task 1: The benchmark dataset

**Files:**
- Create: `packages/eval/package.json`, `packages/eval/tsconfig.json`, `packages/eval/src/index.ts`, `packages/eval/src/dataset.ts`
- Test: `packages/eval/test/dataset.test.ts`

**Interfaces:**
- Consumes: `EntityTypeSchema` from `@clausetrace/shared`
- Produces:
  - `interface AnnotatedSpan { type: EntityType; start: number; end: number; value: string }`
  - `interface BenchmarkSegment { id: string; text: string; split: 'dev' | 'test'; annotator: string; entities: AnnotatedSpan[] }`
  - `interface BenchmarkQuery { id: string; split: 'dev' | 'test'; situationText: string; entities: Array<{ type: EntityType; canonicalValue: string }>; relevant: string[] }`
  - `async function loadSegments(path: string): Promise<BenchmarkSegment[]>`
  - `async function loadQueries(path: string): Promise<BenchmarkQuery[]>`
  - `function bySplit<T extends { split: string }>(items: T[], split: 'dev' | 'test'): T[]`

- [ ] **Step 1: Write the failing test**

`packages/eval/test/dataset.test.ts`:
```typescript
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
```

- [ ] **Step 2: Create the package and run the test to verify it fails**

`packages/eval/package.json`:
```json
{
  "name": "@clausetrace/eval",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  },
  "dependencies": {
    "@clausetrace/shared": "workspace:*",
    "zod": "3.23.8"
  }
}
```

`packages/eval/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

```bash
pnpm install
npx vitest run packages/eval/test/dataset.test.ts
```
Expected: FAIL — `Failed to load url ../src/index.js`.

- [ ] **Step 3: Write the dataset module**

`packages/eval/src/dataset.ts`:
```typescript
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { EntityTypeSchema } from '@clausetrace/shared';

export const AnnotatedSpanSchema = z
  .object({
    type: EntityTypeSchema,
    start: z.number().int().min(0),
    end: z.number().int().min(0),
    value: z.string(),
  })
  .refine((s) => s.end > s.start, { message: 'span end must follow its start' });
export type AnnotatedSpan = z.infer<typeof AnnotatedSpanSchema>;

export const BenchmarkSegmentSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  split: z.enum(['dev', 'test']),
  /** Who annotated it. Without this, Cohen's κ cannot be computed at all. */
  annotator: z.string().min(1),
  entities: z.array(AnnotatedSpanSchema),
});
export type BenchmarkSegment = z.infer<typeof BenchmarkSegmentSchema>;

export const BenchmarkQuerySchema = z.object({
  id: z.string().min(1),
  split: z.enum(['dev', 'test']),
  situationText: z.string().min(1),
  entities: z.array(z.object({ type: EntityTypeSchema, canonicalValue: z.string().min(1) })),
  /** knowledge_docs.source_url values. A query with none cannot be scored. */
  relevant: z.array(z.string().min(1)).min(1),
});
export type BenchmarkQuery = z.infer<typeof BenchmarkQuerySchema>;

async function loadJsonl<T>(path: string, schema: z.ZodType<T>): Promise<T[]> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    // The harness must run before the benchmark exists, so annotation can start
    // against real output rather than a promise.
    return [];
  }

  const records: T[] = [];
  const lines = raw.split(/\r?\n/);

  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const parsed = schema.safeParse(JSON.parse(line));
    if (!parsed.success) {
      throw new Error(`invalid benchmark record at line ${index + 1}: ${parsed.error.message}`);
    }
    records.push(parsed.data);
  }

  return records;
}

export function loadSegments(path: string): Promise<BenchmarkSegment[]> {
  return loadJsonl(path, BenchmarkSegmentSchema);
}

export function loadQueries(path: string): Promise<BenchmarkQuery[]> {
  return loadJsonl(path, BenchmarkQuerySchema);
}

export function bySplit<T extends { split: string }>(items: T[], split: 'dev' | 'test'): T[] {
  return items.filter((item) => item.split === split);
}
```

`packages/eval/src/index.ts`:
```typescript
export {
  loadSegments,
  loadQueries,
  bySplit,
  AnnotatedSpanSchema,
  BenchmarkSegmentSchema,
  BenchmarkQuerySchema,
} from './dataset.js';
export type { AnnotatedSpan, BenchmarkSegment, BenchmarkQuery } from './dataset.js';
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/eval/test/dataset.test.ts
```
Expected: PASS — 10 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/eval
git commit -m "feat: benchmark dataset schemas that fail loudly on a bad record"
```

---

### Task 2: Entity scoring

**Files:**
- Create: `packages/eval/src/entities.ts`
- Modify: `packages/eval/src/index.ts`
- Test: `packages/eval/test/entities.test.ts`

**Interfaces:**
- Consumes: `AnnotatedSpan` (Task 1), `EntityType`
- Produces:
  - `interface Score { truePositives: number; falsePositives: number; falseNegatives: number; precision: number; recall: number; f1: number }`
  - `function scoreEntities(pairs: Array<{ gold: AnnotatedSpan[]; predicted: AnnotatedSpan[] }>): { byType: Partial<Record<EntityType, Score>>; micro: Score }`
  - `function iou(a: AnnotatedSpan, b: AnnotatedSpan): number`

- [ ] **Step 1: Write the failing test**

`packages/eval/test/entities.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { scoreEntities, iou, type AnnotatedSpan } from '../src/index.js';

const span = (type: AnnotatedSpan['type'], start: number, end: number): AnnotatedSpan => ({
  type,
  start,
  end,
  value: 'x',
});

describe('iou', () => {
  it('is one for identical spans', () => {
    expect(iou(span('STACK_TRACE', 0, 10), span('STACK_TRACE', 0, 10))).toBe(1);
  });

  it('is zero for disjoint spans', () => {
    expect(iou(span('STACK_TRACE', 0, 5), span('STACK_TRACE', 5, 10))).toBe(0);
  });

  it('is the ratio of overlap to union', () => {
    // overlap 5..10 = 5; union 0..15 = 15; 5/15 = 0.333…
    expect(iou(span('STACK_TRACE', 0, 10), span('STACK_TRACE', 5, 15))).toBeCloseTo(1 / 3, 5);
  });
});

describe('scoreEntities — exact span types', () => {
  it('scores a perfect prediction as one', () => {
    const result = scoreEntities([
      { gold: [span('ERROR_CODE', 4, 12)], predicted: [span('ERROR_CODE', 4, 12)] },
    ]);
    expect(result.byType.ERROR_CODE).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      f1: 1,
    });
  });

  it('counts an off-by-one span as both a miss and a false alarm', () => {
    // Exact-span scoring, per §7.2. A near miss is not a hit.
    const result = scoreEntities([
      { gold: [span('ERROR_CODE', 4, 12)], predicted: [span('ERROR_CODE', 4, 11)] },
    ]);
    expect(result.byType.ERROR_CODE).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });

  it('counts a right span with the wrong type as both', () => {
    const result = scoreEntities([
      { gold: [span('ERROR_CODE', 0, 5)], predicted: [span('SERVICE_NAME', 0, 5)] },
    ]);
    expect(result.byType.ERROR_CODE?.falseNegatives).toBe(1);
    expect(result.byType.SERVICE_NAME?.falsePositives).toBe(1);
  });

  it('computes precision, recall and f1 from a hand-worked example', () => {
    // Three gold, two predicted, one of them correct.
    // precision = 1/2 = 0.5, recall = 1/3 = 0.333…, f1 = 2·0.5·0.333/(0.833) = 0.4
    const result = scoreEntities([
      {
        gold: [span('ERROR_CODE', 0, 5), span('ERROR_CODE', 10, 15), span('ERROR_CODE', 20, 25)],
        predicted: [span('ERROR_CODE', 0, 5), span('ERROR_CODE', 30, 35)],
      },
    ]);
    const score = result.byType.ERROR_CODE;
    expect(score?.precision).toBeCloseTo(0.5, 5);
    expect(score?.recall).toBeCloseTo(1 / 3, 5);
    expect(score?.f1).toBeCloseTo(0.4, 5);
  });

  it('does not let one prediction satisfy two gold spans', () => {
    const result = scoreEntities([
      {
        gold: [span('ERROR_CODE', 0, 5), span('ERROR_CODE', 0, 5)],
        predicted: [span('ERROR_CODE', 0, 5)],
      },
    ]);
    expect(result.byType.ERROR_CODE?.truePositives).toBe(1);
    expect(result.byType.ERROR_CODE?.falseNegatives).toBe(1);
  });

  it('aggregates across segments', () => {
    const result = scoreEntities([
      { gold: [span('ERROR_CODE', 0, 5)], predicted: [span('ERROR_CODE', 0, 5)] },
      { gold: [span('ERROR_CODE', 0, 5)], predicted: [] },
    ]);
    expect(result.byType.ERROR_CODE).toMatchObject({ truePositives: 1, falseNegatives: 1 });
    expect(result.byType.ERROR_CODE?.recall).toBeCloseTo(0.5, 5);
  });
});

describe('scoreEntities — stack traces', () => {
  it('accepts an overlapping stack trace at iou above a half', () => {
    // §7.2: STACK_TRACE is scored by overlap, because frame boundaries are arbitrary.
    const result = scoreEntities([
      { gold: [span('STACK_TRACE', 0, 100)], predicted: [span('STACK_TRACE', 10, 100)] },
    ]);
    expect(result.byType.STACK_TRACE?.truePositives).toBe(1);
  });

  it('rejects an overlapping stack trace below a half', () => {
    const result = scoreEntities([
      { gold: [span('STACK_TRACE', 0, 100)], predicted: [span('STACK_TRACE', 60, 100)] },
    ]);
    expect(result.byType.STACK_TRACE?.truePositives).toBe(0);
  });
});

describe('scoreEntities — degenerate cases', () => {
  it('reports zeroes rather than NaN when nothing was predicted', () => {
    const result = scoreEntities([{ gold: [span('ERROR_CODE', 0, 5)], predicted: [] }]);
    expect(result.byType.ERROR_CODE?.precision).toBe(0);
    expect(result.byType.ERROR_CODE?.f1).toBe(0);
  });

  it('reports zeroes rather than NaN when there was nothing to find', () => {
    const result = scoreEntities([{ gold: [], predicted: [span('ERROR_CODE', 0, 5)] }]);
    expect(result.byType.ERROR_CODE?.recall).toBe(0);
    expect(result.byType.ERROR_CODE?.f1).toBe(0);
  });

  it('handles an empty benchmark', () => {
    const result = scoreEntities([]);
    expect(result.micro).toMatchObject({ truePositives: 0, precision: 0, recall: 0, f1: 0 });
  });

  it('reports a micro average over every type', () => {
    const result = scoreEntities([
      {
        gold: [span('ERROR_CODE', 0, 5), span('SERVICE_NAME', 10, 15)],
        predicted: [span('ERROR_CODE', 0, 5), span('SERVICE_NAME', 10, 15)],
      },
    ]);
    expect(result.micro).toMatchObject({ truePositives: 2, precision: 1, recall: 1, f1: 1 });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/eval/test/entities.test.ts
```
Expected: FAIL — `scoreEntities is not exported`.

- [ ] **Step 3: Write the scorer**

`packages/eval/src/entities.ts`:
```typescript
import type { EntityType } from '@clausetrace/shared';
import type { AnnotatedSpan } from './dataset.js';

export interface Score {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
}

/** §7.2 scores stack traces by overlap: frame boundaries are a judgement call. */
const OVERLAP_TYPES: ReadonlySet<EntityType> = new Set(['STACK_TRACE']);
const MIN_IOU = 0.5;

export function iou(a: AnnotatedSpan, b: AnnotatedSpan): number {
  const overlap = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const union = Math.max(a.end, b.end) - Math.min(a.start, b.start);
  return union === 0 ? 0 : overlap / union;
}

function matches(gold: AnnotatedSpan, predicted: AnnotatedSpan): boolean {
  if (gold.type !== predicted.type) return false;
  return OVERLAP_TYPES.has(gold.type)
    ? iou(gold, predicted) >= MIN_IOU
    : gold.start === predicted.start && gold.end === predicted.end;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function finalise(counts: { tp: number; fp: number; fn: number }): Score {
  const precision = ratio(counts.tp, counts.tp + counts.fp);
  const recall = ratio(counts.tp, counts.tp + counts.fn);
  return {
    truePositives: counts.tp,
    falsePositives: counts.fp,
    falseNegatives: counts.fn,
    precision,
    recall,
    f1: ratio(2 * precision * recall, precision + recall),
  };
}

/**
 * Greedy one-to-one matching: a prediction is consumed when it matches, so one
 * prediction cannot satisfy two gold spans. Anything unmatched on either side is
 * counted against the appropriate type.
 */
export function scoreEntities(
  pairs: Array<{ gold: AnnotatedSpan[]; predicted: AnnotatedSpan[] }>,
): { byType: Partial<Record<EntityType, Score>>; micro: Score } {
  const counts = new Map<EntityType, { tp: number; fp: number; fn: number }>();
  const bump = (type: EntityType, key: 'tp' | 'fp' | 'fn'): void => {
    const entry = counts.get(type) ?? { tp: 0, fp: 0, fn: 0 };
    entry[key] += 1;
    counts.set(type, entry);
  };

  for (const pair of pairs) {
    const unused = [...pair.predicted];

    for (const gold of pair.gold) {
      const index = unused.findIndex((p) => matches(gold, p));
      if (index === -1) {
        bump(gold.type, 'fn');
        continue;
      }
      unused.splice(index, 1);
      bump(gold.type, 'tp');
    }

    for (const spurious of unused) bump(spurious.type, 'fp');
  }

  const byType: Partial<Record<EntityType, Score>> = {};
  const total = { tp: 0, fp: 0, fn: 0 };

  for (const [type, entry] of counts) {
    byType[type] = finalise(entry);
    total.tp += entry.tp;
    total.fp += entry.fp;
    total.fn += entry.fn;
  }

  return { byType, micro: finalise(total) };
}
```

Add to `packages/eval/src/index.ts`:
```typescript
export { scoreEntities, iou } from './entities.js';
export type { Score } from './entities.js';
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/eval/test/entities.test.ts
```
Expected: PASS — 15 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/eval
git commit -m "feat: entity scoring with exact spans and iou for stack traces"
```

---

### Task 3: Retrieval scoring

**Files:**
- Create: `packages/eval/src/retrieval.ts`
- Modify: `packages/eval/src/index.ts`
- Test: `packages/eval/test/retrieval.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `function recallAtK(ranked: string[], relevant: string[], k: number): number`
  - `function reciprocalRank(ranked: string[], relevant: string[]): number`
  - `function summariseRetrieval(results: Array<{ ranked: string[]; relevant: string[] }>, k: number): { recallAtK: number; mrr: number; queries: number }`

- [ ] **Step 1: Write the failing test**

`packages/eval/test/retrieval.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { recallAtK, reciprocalRank, summariseRetrieval } from '../src/index.js';

describe('recallAtK', () => {
  it('is one when every relevant document is in the top k', () => {
    expect(recallAtK(['a', 'b', 'c'], ['a', 'b'], 5)).toBe(1);
  });

  it('is a half when one of two relevant documents is in the top k', () => {
    expect(recallAtK(['a', 'x', 'y', 'z', 'w', 'b'], ['a', 'b'], 5)).toBe(0.5);
  });

  it('is zero when none are', () => {
    expect(recallAtK(['x', 'y'], ['a'], 5)).toBe(0);
  });

  it('respects k, so a hit at rank six does not count at five', () => {
    expect(recallAtK(['x', 'x', 'x', 'x', 'x', 'a'], ['a'], 5)).toBe(0);
  });

  it('is zero rather than NaN when nothing is relevant', () => {
    expect(recallAtK(['a'], [], 5)).toBe(0);
  });
});

describe('reciprocalRank', () => {
  it('is one when the first result is relevant', () => {
    expect(reciprocalRank(['a', 'b'], ['a'])).toBe(1);
  });

  it('is a third when the first relevant result is at rank three', () => {
    expect(reciprocalRank(['x', 'y', 'a'], ['a'])).toBeCloseTo(1 / 3, 5);
  });

  it('uses the first relevant result, not the best one', () => {
    expect(reciprocalRank(['b', 'a'], ['a', 'b'])).toBe(1);
  });

  it('is zero when nothing relevant was returned', () => {
    expect(reciprocalRank(['x', 'y'], ['a'])).toBe(0);
  });
});

describe('summariseRetrieval', () => {
  it('averages across queries, from a hand-worked example', () => {
    // Query one: relevant at rank 1 → recall 1, rr 1.
    // Query two: relevant at rank 3 → recall 1, rr 1/3.
    // mean recall = 1, mrr = (1 + 1/3) / 2 = 0.666…
    const summary = summariseRetrieval(
      [
        { ranked: ['a', 'x'], relevant: ['a'] },
        { ranked: ['x', 'y', 'b'], relevant: ['b'] },
      ],
      5,
    );
    expect(summary.recallAtK).toBeCloseTo(1, 5);
    expect(summary.mrr).toBeCloseTo(2 / 3, 5);
    expect(summary.queries).toBe(2);
  });

  it('reports zeroes for an empty benchmark rather than NaN', () => {
    expect(summariseRetrieval([], 5)).toEqual({ recallAtK: 0, mrr: 0, queries: 0 });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/eval/test/retrieval.test.ts
```
Expected: FAIL — `recallAtK is not exported`.

- [ ] **Step 3: Write the scorer**

`packages/eval/src/retrieval.ts`:
```typescript
export function recallAtK(ranked: string[], relevant: string[], k: number): number {
  if (relevant.length === 0) return 0;
  const top = new Set(ranked.slice(0, k));
  const found = relevant.filter((r) => top.has(r)).length;
  return found / relevant.length;
}

/** The rank of the first relevant result, reciprocated. Zero when there is none. */
export function reciprocalRank(ranked: string[], relevant: string[]): number {
  const wanted = new Set(relevant);
  const index = ranked.findIndex((r) => wanted.has(r));
  return index === -1 ? 0 : 1 / (index + 1);
}

export function summariseRetrieval(
  results: Array<{ ranked: string[]; relevant: string[] }>,
  k: number,
): { recallAtK: number; mrr: number; queries: number } {
  if (results.length === 0) return { recallAtK: 0, mrr: 0, queries: 0 };

  const recall = results.reduce((sum, r) => sum + recallAtK(r.ranked, r.relevant, k), 0);
  const rr = results.reduce((sum, r) => sum + reciprocalRank(r.ranked, r.relevant), 0);

  return {
    recallAtK: recall / results.length,
    mrr: rr / results.length,
    queries: results.length,
  };
}
```

Add to `packages/eval/src/index.ts`:
```typescript
export { recallAtK, reciprocalRank, summariseRetrieval } from './retrieval.js';
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/eval/test/retrieval.test.ts
```
Expected: PASS — 11 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/eval
git commit -m "feat: recall@k and mrr for the retrieval ablation"
```

---

### Task 4: Inter-annotator agreement

**Files:**
- Create: `packages/eval/src/agreement.ts`
- Modify: `packages/eval/src/index.ts`
- Test: `packages/eval/test/agreement.test.ts`

**Interfaces:**
- Consumes: `BenchmarkSegment`, `AnnotatedSpan` (Task 1)
- Produces:
  - `function labelPairs(a: BenchmarkSegment, b: BenchmarkSegment): Array<[string, string]>`
  - `function cohensKappa(pairs: Array<[string, string]>): number`
  - `function agreementOverOverlap(segments: BenchmarkSegment[]): { kappa: number; overlapping: number; annotators: string[] }`

- [ ] **Step 1: Write the failing test**

`packages/eval/test/agreement.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { cohensKappa, labelPairs, agreementOverOverlap, type BenchmarkSegment } from '../src/index.js';

const segment = (
  annotator: string,
  entities: BenchmarkSegment['entities'],
  id = 's-1',
): BenchmarkSegment => ({
  id,
  text: 'payment-svc is throwing ERR_5011',
  split: 'dev',
  annotator,
  entities,
});

const span = (type: BenchmarkSegment['entities'][number]['type'], start: number, end: number) => ({
  type,
  start,
  end,
  value: 'x',
});

describe('cohensKappa', () => {
  it('is one for perfect agreement', () => {
    expect(cohensKappa([['A', 'A'], ['B', 'B'], ['A', 'A']])).toBeCloseTo(1, 5);
  });

  it('is zero when agreement is exactly what chance predicts', () => {
    // Both annotators say A half the time and B half the time, agreeing on half:
    // observed 0.5, expected 0.5·0.5 + 0.5·0.5 = 0.5, so κ = 0.
    expect(
      cohensKappa([
        ['A', 'A'],
        ['A', 'B'],
        ['B', 'A'],
        ['B', 'B'],
      ]),
    ).toBeCloseTo(0, 5);
  });

  it('is negative when agreement is worse than chance', () => {
    expect(
      cohensKappa([
        ['A', 'B'],
        ['B', 'A'],
        ['A', 'B'],
        ['B', 'A'],
      ]),
    ).toBeLessThan(0);
  });

  it('matches a hand-computed example', () => {
    // Ten items. Agree on 8 (6 A/A, 2 B/B); disagree on 2 (1 A/B, 1 B/A).
    // po = 0.8. Annotator one: A 7/10, B 3/10. Annotator two: A 7/10, B 3/10.
    // pe = 0.49 + 0.09 = 0.58. κ = (0.8 − 0.58) / (1 − 0.58) = 0.5238…
    const pairs: Array<[string, string]> = [
      ...Array.from({ length: 6 }, () => ['A', 'A'] as [string, string]),
      ...Array.from({ length: 2 }, () => ['B', 'B'] as [string, string]),
      ['A', 'B'],
      ['B', 'A'],
    ];
    expect(cohensKappa(pairs)).toBeCloseTo(0.5238, 3);
  });

  it('is zero for an empty comparison rather than NaN', () => {
    expect(cohensKappa([])).toBe(0);
  });

  it('is one when both annotators only ever use one label', () => {
    // Expected agreement is also one here, which makes κ undefined by formula;
    // reporting 1 is the honest reading — they never disagreed.
    expect(cohensKappa([['A', 'A'], ['A', 'A']])).toBe(1);
  });
});

describe('labelPairs', () => {
  it('labels a span both annotators marked the same way', () => {
    const pairs = labelPairs(
      segment('aditi', [span('ERROR_CODE', 24, 32)]),
      segment('naman', [span('ERROR_CODE', 24, 32)]),
    );
    expect(pairs).toEqual([['ERROR_CODE', 'ERROR_CODE']]);
  });

  it('labels a span only one annotator marked as NONE for the other', () => {
    const pairs = labelPairs(
      segment('aditi', [span('ERROR_CODE', 24, 32)]),
      segment('naman', []),
    );
    expect(pairs).toEqual([['ERROR_CODE', 'NONE']]);
  });

  it('captures a disagreement about type on the same span', () => {
    const pairs = labelPairs(
      segment('aditi', [span('ERROR_CODE', 0, 11)]),
      segment('naman', [span('SERVICE_NAME', 0, 11)]),
    );
    expect(pairs).toEqual([['ERROR_CODE', 'SERVICE_NAME']]);
  });

  it('considers every span either annotator marked', () => {
    const pairs = labelPairs(
      segment('aditi', [span('ERROR_CODE', 24, 32)]),
      segment('naman', [span('SERVICE_NAME', 0, 11)]),
    );
    expect(pairs).toHaveLength(2);
  });
});

describe('agreementOverOverlap', () => {
  it('scores only the segments both annotators covered', () => {
    const segments = [
      segment('aditi', [span('ERROR_CODE', 24, 32)], 's-1'),
      segment('naman', [span('ERROR_CODE', 24, 32)], 's-1'),
      segment('aditi', [span('ERROR_CODE', 24, 32)], 's-2'),
    ];
    const result = agreementOverOverlap(segments);
    expect(result.overlapping).toBe(1);
    expect(result.kappa).toBeCloseTo(1, 5);
  });

  it('reports zero overlap when no segment was double-annotated', () => {
    const result = agreementOverOverlap([segment('aditi', [], 's-1')]);
    expect(result.overlapping).toBe(0);
    expect(result.kappa).toBe(0);
  });

  it('names the annotators it compared, so the report can say who', () => {
    const segments = [
      segment('aditi', [], 's-1'),
      segment('naman', [], 's-1'),
    ];
    expect(agreementOverOverlap(segments).annotators.sort()).toEqual(['aditi', 'naman']);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/eval/test/agreement.test.ts
```
Expected: FAIL — `cohensKappa is not exported`.

- [ ] **Step 3: Write the agreement module**

`packages/eval/src/agreement.ts`:
```typescript
import type { BenchmarkSegment } from './dataset.js';

const NONE = 'NONE';

/**
 * Every span either annotator marked becomes one comparison, labelled with its type
 * or NONE for the annotator who did not mark it. Agreement over marked spans alone
 * would score only the cases they already agreed existed.
 */
export function labelPairs(
  a: BenchmarkSegment,
  b: BenchmarkSegment,
): Array<[string, string]> {
  const key = (s: { start: number; end: number }): string => `${s.start}:${s.end}`;
  const left = new Map(a.entities.map((e) => [key(e), e.type as string]));
  const right = new Map(b.entities.map((e) => [key(e), e.type as string]));

  const spans = [...new Set([...left.keys(), ...right.keys()])].sort();
  return spans.map((span) => [left.get(span) ?? NONE, right.get(span) ?? NONE]);
}

/**
 * Cohen's κ: agreement above what chance would produce, given each annotator's own
 * label distribution. Raw agreement flatters annotators who both mostly say NONE.
 */
export function cohensKappa(pairs: Array<[string, string]>): number {
  if (pairs.length === 0) return 0;

  const total = pairs.length;
  const agreed = pairs.filter(([a, b]) => a === b).length;
  const observed = agreed / total;

  const leftCounts = new Map<string, number>();
  const rightCounts = new Map<string, number>();
  for (const [a, b] of pairs) {
    leftCounts.set(a, (leftCounts.get(a) ?? 0) + 1);
    rightCounts.set(b, (rightCounts.get(b) ?? 0) + 1);
  }

  let expected = 0;
  for (const [label, count] of leftCounts) {
    expected += (count / total) * ((rightCounts.get(label) ?? 0) / total);
  }

  // Both annotators used one label throughout: they never disagreed, and reporting
  // perfect agreement is the honest reading of an otherwise undefined formula.
  if (expected === 1) return observed === 1 ? 1 : 0;

  return (observed - expected) / (1 - expected);
}

export function agreementOverOverlap(segments: BenchmarkSegment[]): {
  kappa: number;
  overlapping: number;
  annotators: string[];
} {
  const byId = new Map<string, BenchmarkSegment[]>();
  for (const segment of segments) {
    byId.set(segment.id, [...(byId.get(segment.id) ?? []), segment]);
  }

  const pairs: Array<[string, string]> = [];
  const annotators = new Set<string>();
  let overlapping = 0;

  for (const group of byId.values()) {
    const [first, second] = group;
    if (first === undefined || second === undefined) continue;
    overlapping += 1;
    annotators.add(first.annotator);
    annotators.add(second.annotator);
    pairs.push(...labelPairs(first, second));
  }

  return { kappa: overlapping === 0 ? 0 : cohensKappa(pairs), overlapping, annotators: [...annotators] };
}
```

Add to `packages/eval/src/index.ts`:
```typescript
export { cohensKappa, labelPairs, agreementOverOverlap } from './agreement.js';
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/eval/test/agreement.test.ts
```
Expected: PASS — 13 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/eval
git commit -m "feat: cohen's kappa over the double-annotated overlap"
```

---

### Task 5: Stage instrumentation

**Files:**
- Create: `packages/shared/src/stage.ts`
- Modify: `packages/shared/src/index.ts`, `apps/api/src/pipeline/enrich.ts`
- Create: `scripts/latency-report.mjs`
- Test: `packages/shared/test/stage.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `interface StageLine { msg: 'stage'; incidentId: string; stage: string; durationMs: number; degradeLevel: number }`
  - `async function timeStage<T>(opts: { stage: string; incidentId: string; degradeLevel?: number; log?: (line: StageLine) => void }, fn: () => Promise<T>): Promise<T>`

- [ ] **Step 1: Write the failing test**

`packages/shared/test/stage.test.ts`:
```typescript
import { describe, it, expect, vi } from 'vitest';
import { timeStage, type StageLine } from '../src/index.js';

describe('timeStage', () => {
  it('returns what the stage returned', async () => {
    const lines: StageLine[] = [];
    const result = await timeStage(
      { stage: 'ner', incidentId: 'i-1', log: (l) => lines.push(l) },
      async () => 42,
    );
    expect(result).toBe(42);
  });

  it('emits one line naming the stage and incident', async () => {
    const lines: StageLine[] = [];
    await timeStage({ stage: 'ner', incidentId: 'i-1', log: (l) => lines.push(l) }, async () => 1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ msg: 'stage', stage: 'ner', incidentId: 'i-1' });
  });

  it('measures a duration', async () => {
    const lines: StageLine[] = [];
    await timeStage({ stage: 'ner', incidentId: 'i-1', log: (l) => lines.push(l) }, async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(lines[0]?.durationMs).toBeGreaterThanOrEqual(15);
  });

  it('records the degrade level, which is how the report explains a slow stage', async () => {
    const lines: StageLine[] = [];
    await timeStage(
      { stage: 'ner', incidentId: 'i-1', degradeLevel: 1, log: (l) => lines.push(l) },
      async () => 1,
    );
    expect(lines[0]?.degradeLevel).toBe(1);
  });

  it('still emits when the stage throws, then propagates', async () => {
    // A stage that fails is exactly the one worth seeing in the latency report.
    const lines: StageLine[] = [];
    await expect(
      timeStage({ stage: 'ner', incidentId: 'i-1', log: (l) => lines.push(l) }, async () => {
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');
    expect(lines).toHaveLength(1);
  });

  it('logs to stdout as json when no logger is given', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await timeStage({ stage: 'ner', incidentId: 'i-1' }, async () => 1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]?.[0])).toContain('"msg":"stage"');
    spy.mockRestore();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/shared/test/stage.test.ts
```
Expected: FAIL — `timeStage is not exported`.

- [ ] **Step 3: Write the timer**

`packages/shared/src/stage.ts`:
```typescript
export interface StageLine {
  msg: 'stage';
  incidentId: string;
  stage: string;
  durationMs: number;
  degradeLevel: number;
}

export interface StageOptions {
  stage: string;
  incidentId: string;
  degradeLevel?: number;
  log?: (line: StageLine) => void;
}

/**
 * One structured line per stage (§7.5). This is the only evidence that the §2.4
 * latency budget holds, and the aggregate is a primary figure in the report.
 *
 * A failing stage emits before the error propagates: a stage that threw after four
 * seconds is exactly the one worth seeing in the latency report, and swallowing its
 * timing would hide the case that matters most.
 */
export async function timeStage<T>(opts: StageOptions, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const emit = (): void => {
    const line: StageLine = {
      msg: 'stage',
      incidentId: opts.incidentId,
      stage: opts.stage,
      durationMs: Date.now() - started,
      degradeLevel: opts.degradeLevel ?? 0,
    };
    if (opts.log) opts.log(line);
    else console.log(JSON.stringify(line));
  };

  try {
    const result = await fn();
    emit();
    return result;
  } catch (err) {
    emit();
    throw err;
  }
}
```

Add to `packages/shared/src/index.ts`:
```typescript
export * from './stage.js';
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/shared/test/stage.test.ts
```
Expected: PASS — 6 tests.

- [ ] **Step 5: Time the stages that the budget names**

In `apps/api/src/pipeline/enrich.ts`, import `timeStage` from `@clausetrace/shared` and
wrap the two stages §2.4 budgets inside `enrich`:

```typescript
        const found = await timeStage(
          {
            stage: 'ner',
            incidentId: deps.incidentId,
            degradeLevel: deps.extractor.degraded ? 1 : 0,
          },
          () => deps.extractor.extract([{ segmentId: segment.segmentId, text: segment.text }]),
        );
```

and, around the retrieval call:

```typescript
        const matches = await timeStage({ stage: 'retrieval', incidentId: deps.incidentId }, () =>
          runSearch(active, nowMs),
        );
```

where `runSearch` is the existing local helper. Run the api tests to confirm nothing
changed behaviourally:

```bash
npx vitest run apps/api/test/pipeline/enrich.test.ts
```
Expected: PASS — 10 tests.

- [ ] **Step 6: Write the report script**

`scripts/latency-report.mjs`:
```javascript
// Aggregates stage lines to p50/p95, which is the only evidence that the §2.4 budget
// holds. Usage: node scripts/latency-report.mjs path/to/api.log
import { readFile } from 'node:fs/promises';

const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/latency-report.mjs <log-file>');
  process.exit(2);
}

const lines = (await readFile(path, 'utf8')).split(/\r?\n/);
const byStage = new Map();

for (const line of lines) {
  const start = line.indexOf('{');
  if (start === -1) continue;
  let parsed;
  try {
    parsed = JSON.parse(line.slice(start));
  } catch {
    continue;
  }
  if (parsed?.msg !== 'stage') continue;
  byStage.set(parsed.stage, [...(byStage.get(parsed.stage) ?? []), parsed.durationMs]);
}

if (byStage.size === 0) {
  console.error('no stage lines found — was the api run with the pipeline active?');
  process.exit(1);
}

/** Nearest-rank percentile: with few samples, interpolation invents precision. */
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

console.log('stage'.padEnd(14), 'n'.padStart(6), 'p50 ms'.padStart(9), 'p95 ms'.padStart(9));
for (const [stage, durations] of [...byStage].sort()) {
  const sorted = [...durations].sort((a, b) => a - b);
  console.log(
    stage.padEnd(14),
    String(sorted.length).padStart(6),
    String(percentile(sorted, 50)).padStart(9),
    String(percentile(sorted, 95)).padStart(9),
  );
}
```

- [ ] **Step 7: Verify the script against a captured log**

```bash
printf '{"msg":"stage","incidentId":"i","stage":"ner","durationMs":10,"degradeLevel":0}\n{"msg":"stage","incidentId":"i","stage":"ner","durationMs":30,"degradeLevel":0}\n' > /tmp/stage.log
node scripts/latency-report.mjs /tmp/stage.log
```
Expected: one `ner` row, n=2, p50 10, p95 30.

- [ ] **Step 8: Commit**

```bash
git add packages/shared apps/api scripts/latency-report.mjs
git commit -m "feat: per-stage timing and the p50/p95 report"
```

---

### Task 6: The harness entrypoints and the annotation guide

**Files:**
- Create: `scripts/eval-entities.mjs`, `scripts/eval-retrieval.mjs`
- Create: `fixtures/benchmark/segments.jsonl`, `fixtures/benchmark/queries.jsonl`
- Create: `docs/benchmark-annotation.md`
- Modify: root `package.json`
- Test: `packages/eval/test/split-guard.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–4; `extractEntities` from `@clausetrace/extract`; `search` and `RetrievalConfig` from the built api; `loadEmbedder`
- Produces:
  - `function requireFinalForTest(split: string, argv: string[]): void` — throws unless `--final` accompanies the test split
  - `pnpm eval:entities`, `pnpm eval:retrieval`, `pnpm latency:report`

- [ ] **Step 1: Write the failing guard test**

`packages/eval/test/split-guard.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { requireFinalForTest } from '../src/index.js';

describe('requireFinalForTest', () => {
  it('allows the dev split freely', () => {
    expect(() => requireFinalForTest('dev', [])).not.toThrow();
  });

  it('refuses the test split without --final', () => {
    // §7.7: the test split is touched once, at the end. A rule that depends on
    // remembering is a rule that lapses under deadline.
    expect(() => requireFinalForTest('test', [])).toThrow(/--final/);
  });

  it('allows the test split with --final', () => {
    expect(() => requireFinalForTest('test', ['--final'])).not.toThrow();
  });

  it('ignores --final on the dev split', () => {
    expect(() => requireFinalForTest('dev', ['--final'])).not.toThrow();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/eval/test/split-guard.test.ts
```
Expected: FAIL — `requireFinalForTest is not exported`.

- [ ] **Step 3: Write the guard**

Append to `packages/eval/src/dataset.ts`:
```typescript
/**
 * §7.7 requires the test split be touched once, at the end. Enforced rather than
 * trusted: a discipline that depends on remembering quietly lapses under deadline,
 * and this one decides whether the headline numbers mean anything.
 */
export function requireFinalForTest(split: string, argv: string[]): void {
  if (split !== 'test') return;
  if (argv.includes('--final')) return;
  throw new Error(
    'refusing to score the test split without --final. The test split is touched once, at the end (§7.7).',
  );
}
```

Add to `packages/eval/src/index.ts`:
```typescript
export { requireFinalForTest } from './dataset.js';
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/eval/test/split-guard.test.ts
```
Expected: PASS — 4 tests.

- [ ] **Step 5: Seed the benchmark with one worked example each**

`fixtures/benchmark/segments.jsonl` — a single line, so the format is unambiguous and
`pnpm eval:entities` prints a table on day one:
```json
{"id":"seg-0001","text":"okay checkout is down, payment-svc is throwing ERR_5011","split":"dev","annotator":"example","entities":[{"type":"SERVICE_NAME","start":23,"end":34,"value":"payment-svc"},{"type":"ERROR_CODE","start":47,"end":55,"value":"ERR_5011"}]}
```

`fixtures/benchmark/queries.jsonl`:
```json
{"id":"q-0001","split":"dev","situationText":"checkout is returning errors and the connection pool looks exhausted after a deploy","entities":[{"type":"ERROR_CODE","canonicalValue":"ERR_5011"}],"relevant":["https://blog.cloudflare.com/cloudflare-outage-on-june-21-2022/"]}
```

The offsets in that segment are real — verify with:
```bash
node -e "const t='okay checkout is down, payment-svc is throwing ERR_5011'; console.log(JSON.stringify(t.slice(23,34)), JSON.stringify(t.slice(47,55)))"
```
Expected: `"payment-svc" "ERR_5011"`. A guide whose own example has wrong offsets teaches
the wrong thing.

- [ ] **Step 6: Write the entity harness**

`scripts/eval-entities.mjs`:
```javascript
// Scores the extractors against the frozen benchmark (§7.2). The regex baseline is
// always reported beside the LLM, because the comparison is what demonstrates the
// LLM's contribution — a single number would not.
//
// Usage: node scripts/eval-entities.mjs [--split dev|test] [--final]
// Requires: pnpm -r build
import { appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSegments, bySplit, scoreEntities, agreementOverOverlap, requireFinalForTest } from '../packages/eval/dist/index.js';
import { extractEntities } from '../packages/extract/dist/index.js';
import { GroqEntityExtractor } from '../packages/nlp/dist/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const splitIndex = argv.indexOf('--split');
const split = splitIndex === -1 ? 'dev' : (argv[splitIndex + 1] ?? 'dev');

requireFinalForTest(split, argv);

const all = await loadSegments(join(root, 'fixtures', 'benchmark', 'segments.jsonl'));
const segments = bySplit(all, split);

if (segments.length === 0) {
  console.error(`no segments in the ${split} split yet — see docs/benchmark-annotation.md`);
  process.exit(2);
}

/** Gold spans are per (segment, annotator); score against the first annotation of each. */
const seen = new Set();
const gold = segments.filter((s) => (seen.has(s.id) ? false : seen.add(s.id)));

const rows = [];

// Baseline: the regex extractor, scored directly on spans.
rows.push([
  'regex baseline',
  scoreEntities(
    gold.map((s) => ({
      gold: s.entities,
      predicted: extractEntities(s.text).map((e) => ({
        type: e.type,
        start: e.start,
        end: e.end,
        value: e.canonicalValue,
      })),
    })),
  ),
]);

// The LLM extractor, only when a key exists. Its absence is reported, not hidden.
const key = process.env.GROQ_API_KEY;
if (key) {
  const extractor = new GroqEntityExtractor({ apiKey: key });
  const pairs = [];
  for (const s of gold) {
    const found = await extractor.extract([{ segmentId: s.id, text: s.text }]);
    pairs.push({
      gold: s.entities,
      predicted: found.flatMap((e) =>
        e.mentions.map((m) => ({
          type: e.type,
          start: m.charStart,
          end: m.charEnd,
          value: e.canonicalValue,
        })),
      ),
    });
  }
  rows.push(['groq extractor', scoreEntities(pairs)]);
} else {
  console.error('GROQ_API_KEY not set — reporting the regex baseline only.');
}

console.log(`\nEntity extraction — ${split} split, ${gold.length} segments\n`);
console.log('system'.padEnd(16), 'type'.padEnd(14), 'P'.padStart(6), 'R'.padStart(6), 'F1'.padStart(6));
for (const [name, result] of rows) {
  for (const [type, score] of Object.entries(result.byType)) {
    console.log(
      name.padEnd(16),
      type.padEnd(14),
      score.precision.toFixed(3).padStart(6),
      score.recall.toFixed(3).padStart(6),
      score.f1.toFixed(3).padStart(6),
    );
  }
  console.log(
    name.padEnd(16),
    'MICRO'.padEnd(14),
    result.micro.precision.toFixed(3).padStart(6),
    result.micro.recall.toFixed(3).padStart(6),
    result.micro.f1.toFixed(3).padStart(6),
  );
}

const agreement = agreementOverOverlap(segments);
console.log(
  `\nInter-annotator agreement: κ = ${agreement.kappa.toFixed(3)} over ${agreement.overlapping} doubly-annotated segments` +
    (agreement.annotators.length > 0 ? ` (${agreement.annotators.join(', ')})` : ''),
);

if (split === 'test') {
  await appendFile(
    join(root, 'fixtures', 'benchmark', 'test-runs.log'),
    `${new Date().toISOString()} eval-entities --final\n`,
    'utf8',
  );
  console.log('\nRecorded this run in fixtures/benchmark/test-runs.log (§7.7).');
}
```

- [ ] **Step 7: Write the retrieval harness**

`scripts/eval-retrieval.mjs`:
```javascript
// The §7.3 ablation. Each configuration runs through the shipped search(), so what is
// measured is what ships — no evaluation-only retrieval path exists to drift from it.
//
// Usage: node scripts/eval-retrieval.mjs [--split dev|test] [--final]
// Requires: pnpm -r build && pnpm models && pnpm db:up && pnpm seed:corpus
import { appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadQueries, bySplit, summariseRetrieval, requireFinalForTest } from '../packages/eval/dist/index.js';
import { loadEmbedder } from '../packages/embed/dist/index.js';
import { createPool } from '../apps/api/dist/db/pool.js';
import { search } from '../apps/api/dist/retrieval/search.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const splitIndex = argv.indexOf('--split');
const split = splitIndex === -1 ? 'dev' : (argv[splitIndex + 1] ?? 'dev');

requireFinalForTest(split, argv);

const queries = bySplit(await loadQueries(join(root, 'fixtures', 'benchmark', 'queries.jsonl')), split);
if (queries.length === 0) {
  console.error(`no queries in the ${split} split yet — see docs/benchmark-annotation.md`);
  process.exit(2);
}

const CONFIGURATIONS = [
  ['vector only', { entity: false, lexical: false, semantic: true }],
  ['lexical only', { entity: false, lexical: true, semantic: false }],
  ['entity only', { entity: true, lexical: false, semantic: false }],
  ['full hybrid', { entity: true, lexical: true, semantic: true }],
];

const pool = createPool();
const embedder = await loadEmbedder();
const K = 5;

console.log(`\nRetrieval ablation — ${split} split, ${queries.length} queries\n`);
console.log('configuration'.padEnd(16), `Recall@${K}`.padStart(10), 'MRR'.padStart(8), 'p95 ms'.padStart(8));

for (const [name, config] of CONFIGURATIONS) {
  const results = [];
  const latencies = [];

  for (const query of queries) {
    const started = Date.now();
    const matches = await search(
      { pool, embedder, config },
      { situationText: query.situationText, entities: query.entities, limit: K },
    );
    latencies.push(Date.now() - started);
    results.push({ ranked: matches.map((m) => m.sourceUrl ?? ''), relevant: query.relevant });
  }

  const summary = summariseRetrieval(results, K);
  const sorted = latencies.sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)];

  console.log(
    name.padEnd(16),
    summary.recallAtK.toFixed(3).padStart(10),
    summary.mrr.toFixed(3).padStart(8),
    String(p95).padStart(8),
  );
}

await pool.end();

if (split === 'test') {
  await appendFile(
    join(root, 'fixtures', 'benchmark', 'test-runs.log'),
    `${new Date().toISOString()} eval-retrieval --final\n`,
    'utf8',
  );
  console.log('\nRecorded this run in fixtures/benchmark/test-runs.log (§7.7).');
}
```

- [ ] **Step 8: Add the scripts**

In the root `package.json`, after `"seed:corpus"`:
```json
    "eval:entities": "node --env-file-if-exists=.env scripts/eval-entities.mjs",
    "eval:retrieval": "node --env-file-if-exists=.env scripts/eval-retrieval.mjs",
    "latency:report": "node scripts/latency-report.mjs",
```

- [ ] **Step 9: Verify both harnesses run against the seed benchmark**

```bash
pnpm db:up
pnpm -r build
pnpm models
pnpm eval:entities
```
Expected: a table with a `regex baseline` row per type and a MICRO row, plus a κ line
reading `κ = 0.000 over 0 doubly-annotated segments` until the overlap set exists.

```bash
pnpm seed:corpus
pnpm eval:retrieval
```
Expected: four rows, one per configuration, with Recall@5, MRR and p95.

```bash
pnpm eval:entities --split test
```
Expected: exits non-zero, refusing without `--final`.

- [ ] **Step 10: Write the annotation guide**

`docs/benchmark-annotation.md`:
```markdown
# Benchmark annotation

The harness is built and empty. This is how to fill it.

## What we are measuring

Two things, and they need different data:

- **Entity extraction** (§7.2) — `fixtures/benchmark/segments.jsonl`. Target: F1 ≥ 0.90
  for `ERROR_CODE`, `SERVICE_NAME`, `FILE_PATH` and `API_ENDPOINT`. `STACK_TRACE` is
  reported by overlap, with no target.
- **Retrieval** (§7.3) — `fixtures/benchmark/queries.jsonl`. Reported as a
  four-configuration ablation.

## Where segments come from

We have no recordings of real war rooms, so **we write them**: plausible incident
dialogue, seeded by the post-mortems in `fixtures/corpus/`. Read a real one, imagine
the call that produced it, and write what people would have said.

This is synthetic data and the report says so. Write speech, not prose — false starts,
half-sentences, people talking over the fix. A benchmark of tidy written English would
flatter the extractor and tell us nothing about a live call.

Target: ~200 segments, ~40 each across five people.

## Segment format

One JSON object per line:

```json
{"id":"seg-0001","text":"okay checkout is down, payment-svc is throwing ERR_5011","split":"dev","annotator":"example","entities":[{"type":"SERVICE_NAME","start":23,"end":34,"value":"payment-svc"},{"type":"ERROR_CODE","start":47,"end":55,"value":"ERR_5011"}]}
```

- `start` and `end` are character offsets into `text`, end-exclusive. Check them:
  `node -e "const t='...'; console.log(t.slice(START, END))"` must print exactly the value.
- `split` is `dev` or `test`. Aim for roughly 70/30. **Decide the split when you write
  the segment**, not after seeing a score.
- `annotator` is your name, and it is what makes agreement measurable.

## What counts as a span

- **ERROR_CODE** — `ERR_5011`, `SQLSTATE-53300`, `HTTP 503`. The code only, not the
  words around it.
- **SERVICE_NAME** — `payment-svc`, `pg-primary`, `checkout-api`. A named component,
  not a description: "the payment service" is not a span.
- **FILE_PATH** — `src/db/pool.ts`. Needs a real extension.
- **API_ENDPOINT** — `POST /api/checkout`. Verb and path together.
- **STACK_TRACE** — the frame, e.g. `at Object.connect (/app/pool.js:42:15)`.

Mark what was *said*. If someone says "err five oh one one", that is not an
`ERROR_CODE` span — and the fact that ASR mangles it is exactly what §7.4 measures.

## The overlap set, and why it exists

**Thirty segments must be annotated by two people, under the same id.** That set is
the only reason we can report Cohen's κ, and a benchmark without an agreement figure
is one reviewer's opinion rather than a measurement.

Annotate independently. Do not compare first.

## Queries

```json
{"id":"q-0001","split":"dev","situationText":"checkout is returning errors and the connection pool looks exhausted after a deploy","entities":[{"type":"ERROR_CODE","canonicalValue":"ERR_5011"}],"relevant":["https://blog.cloudflare.com/cloudflare-outage-on-june-21-2022/"]}
```

`relevant` holds `source_url` values from `fixtures/corpus/`. Pick a real incident from
the corpus, then write the situation an engineer would be describing when that document
would help them. Target: ~60 queries.

## Running it

```bash
pnpm eval:entities      # dev split, regex baseline plus the LLM if a key is set
pnpm eval:retrieval     # the four-configuration ablation
```

The test split is refused unless you pass `--final`, and every final run is dated in
`fixtures/benchmark/test-runs.log`. That is deliberate: §7.7 says the test split is
touched once, at the end, and the log is what makes the claim checkable.

## The rule that matters

Freeze the benchmark before tuning anything. Tune on dev. Touch test once. Report what
you measured, including the numbers you did not like — the contribution is the method
and the honest measurement, not the number.
```

- [ ] **Step 11: Verify the whole suite**

```bash
pnpm -r build
pnpm typecheck
pnpm test
```
Expected: PASS — every package.

- [ ] **Step 12: Commit**

```bash
git add packages/eval scripts fixtures/benchmark docs/benchmark-annotation.md package.json
git commit -m "feat: evaluation harness entrypoints and the annotation protocol"
```

---

## Phase 6a Definition of Done

- [ ] `pnpm eval:entities` prints precision, recall and F1 per type, with the regex
      baseline and the LLM extractor side by side
- [ ] `pnpm eval:retrieval` prints the §7.3 ablation across all four configurations
- [ ] Both refuse the test split unless `--final` is passed, and log when it is used
- [ ] Cohen's κ is reported over the overlap set
- [ ] `pnpm latency:report` prints p50/p95 per stage from a captured log
- [ ] `docs/benchmark-annotation.md` is complete enough for annotation to start without
      asking a question
- [ ] `pnpm test` green; no test requires a credential

---

## Subsequent Plans

| Plan | Scope |
|---|---|
| **6b — ASR evaluation** | ~20 clips with reference transcripts, word error rate and technical-term recall (§7.4) |
| **6c — Post-mortem judging** | Schema-validity rate and an LLM-as-judge rubric, validated against ~10 human-rated samples with agreement reported |
| **5b / 5c / 5d** | Auth and tenancy; the degradation ladder with local providers; state transitions |
| **Phase 7** | The MTTR study, pre-registered; entity-click filtering; the post-mortem viewer; export |

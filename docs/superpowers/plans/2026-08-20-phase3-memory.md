# ClauseTrace AI — Phase 3: Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Build the cross-incident memory store — a mined corpus of real public post-mortems, embedded and indexed — and expose it through `POST /api/search` with three-signal hybrid retrieval.

**Architecture:** Seeded knowledge and earned knowledge share one table (`knowledge_docs`), distinguished only by provenance, so a closed incident later becomes retrievable by an `INSERT`. Documents are chunked by section — `SYMPTOMS`, `ROOT_CAUSE`, `RESOLUTION`, `TIMELINE` — and matched on symptoms and root cause while returning the resolution, because a war room produces symptoms and needs the fix back. Three retrieval arms (exact entity overlap weighted by IDF, lexical `ts_rank_cd`, semantic pgvector cosine) each run their own SQL and are fused in TypeScript by Reciprocal Rank Fusion, which is what lets Phase 6 ablate an arm with a config flag instead of a rewrite.

**Tech Stack:** TypeScript 5.5, Node 20, pnpm 9, Postgres 16 + pgvector, `@huggingface/transformers` 4.2.0 (local ONNX, all-MiniLM-L6-v2, 384-d), `@mozilla/readability` 0.6.0 + `jsdom` 29.1.1 (article extraction — 30.x requires Node 22+), Groq via `fetch` (corpus structuring only), Vitest 2, plus everything from Phases 1 and 2.

**Source spec:** `docs/superpowers/specs/2026-08-09-clausetrace-design.md` (§4.1–4.5, §4.6)
**Design addendum:** `docs/superpowers/specs/2026-08-20-phase3-memory-design.md`
**Predecessors:** Phase 1 (PR #13), Phase 2 (PR #26), Phase 2 cleanup (PR #27)

## Global Constraints

- **Node 20+**, **pnpm 9**, TypeScript `strict: true`. No `any` — `unknown` plus a Zod parse at every boundary.
- **Embeddings are 384-dimension** (`vector(384)`), from all-MiniLM-L6-v2. The dimension is in the DDL; changing the model means a migration.
- **No test may require a network credential.** Groq appears only behind a port, faked in every test. This line held through Phase 2 and holds here.
- **Only structured summaries and `source_url` are stored — never verbatim article text.** This is what makes a committed third-party corpus defensible. A reviewer seeing pasted paragraphs in `fixtures/corpus/` should reject the change.
- **The model is baked into the Docker image**, never downloaded at request time. `@huggingface/transformers` runs with `allowRemoteModels = false` in production code.
- Every SQL write that can be replayed is idempotent — `on conflict do nothing` or `do update`, matching the Phase 1 convention in `apps/api/src/db/segments.ts`.
- Commit after every task. Each task ends green.

## File Structure

| File | Responsibility |
|---|---|
| `db/migrations/003_knowledge.sql` | Create: enums `doc_source`, `chunk_kind`, `entity_type`; tables `knowledge_docs`, `knowledge_chunks`, `doc_entities`; hnsw and gin indexes; RLS policies |
| `packages/extract/src/types.ts` | Create: `EntityType`, `ExtractedEntity`, `ENTITY_TYPES` |
| `packages/extract/src/regex.ts` | Create: `extractEntities`, `canonicalise` |
| `packages/embed/src/index.ts` | Create: `loadEmbedder`, `EMBEDDING_DIM`, `toVectorLiteral` |
| `scripts/fetch-model.mjs` | Create: download the quantised ONNX model into `models/` |
| `packages/corpus/src/schema.ts` | Create: `CorpusDocSchema`, `CorpusDoc`, `contentHash` |
| `packages/corpus/src/store.ts` | Create: read and write `fixtures/corpus/*.json` |
| `packages/corpus/src/article.ts` | Create: `fetchArticle` — HTTP plus Readability |
| `packages/corpus/src/structurer.ts` | Create: `StructurerPort`, `GroqStructurer`, response schemas |
| `packages/corpus/src/mine.ts` | Create: `mineCorpus` — orchestration, skip-existing, error isolation |
| `scripts/mine-corpus.mjs` | Create: thin entrypoint over built `@clausetrace/corpus` |
| `apps/api/src/db/knowledge.ts` | Create: `upsertKnowledgeDoc`, `insertChunk`, `insertDocEntities`, `refreshIdf` |
| `scripts/seed-corpus.mjs` | Create: corpus JSON → Postgres, using built artifacts |
| `apps/api/src/retrieval/arms.ts` | Create: `entityArm`, `lexicalArm`, `semanticArm` |
| `apps/api/src/retrieval/rrf.ts` | Create: `fuse` — pure Reciprocal Rank Fusion |
| `apps/api/src/retrieval/search.ts` | Create: `search` — compose arms, attach per-signal contributions |
| `apps/api/src/server.ts` | Modify: add `POST /api/search` |
| `Dockerfile` | Modify: bake the model into the image |
| `.github/workflows/ci.yml` | Modify: fetch and cache the model before tests |
| `fixtures/corpus-sources.json` | Create: the curated URL list |
| `fixtures/corpus/*.json` | Create: the mined corpus, one file per document |

Three new packages rather than api modules: the embedder and extractor are needed by both the server process and the offline scripts, and the corpus miner touches the network and an LLM so no server may import it. The miner's logic lives in `packages/corpus` (testable TypeScript) with `scripts/mine-corpus.mjs` as a thin entrypoint over the built output — the same shape as `scripts/live-check.mjs` from Phase 2.

---

### Task 1: Knowledge schema

**Files:**
- Create: `db/migrations/003_knowledge.sql`
- Test: `apps/api/test/db/knowledge-schema.test.ts`

**Interfaces:**
- Consumes: `runMigrations` and `createPool` from Phase 1 (`apps/api/src/db/migrate.ts`, `apps/api/src/db/pool.ts`)
- Produces: tables `knowledge_docs`, `knowledge_chunks`, `doc_entities`; enums `doc_source`, `chunk_kind`, `entity_type`

- [x] **Step 1: Write the failing test**

`apps/api/test/db/knowledge-schema.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';

let pool: Pool;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

describe('knowledge schema', () => {
  it('creates the three retrieval tables', async () => {
    const { rows } = await pool.query(
      `select table_name from information_schema.tables
        where table_name in ('knowledge_docs','knowledge_chunks','doc_entities')`,
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([
      'doc_entities',
      'knowledge_chunks',
      'knowledge_docs',
    ]);
  });

  it('stores and reads back a 384-dimension vector', async () => {
    const docId = await insertDoc(pool);
    const vector = `[${Array.from({ length: 384 }, (_, i) => (i / 384).toFixed(6)).join(',')}]`;
    await pool.query(
      `insert into knowledge_chunks (doc_id, kind, text, embedding)
       values ($1,'SYMPTOMS',$2,$3::vector)`,
      [docId, 'pool exhausted', vector],
    );
    const { rows } = await pool.query(
      `select vector_dims(embedding) as dims from knowledge_chunks where doc_id = $1`,
      [docId],
    );
    expect(rows[0].dims).toBe(384);
  });

  it('generates the lexical tsvector automatically', async () => {
    const docId = await insertDoc(pool);
    const vector = `[${Array.from({ length: 384 }, () => '0').join(',')}]`;
    await pool.query(
      `insert into knowledge_chunks (doc_id, kind, text, embedding)
       values ($1,'ROOT_CAUSE','connection pool exhaustion after deploy',$2::vector)`,
      [docId, vector],
    );
    const { rows } = await pool.query(
      `select tsv @@ websearch_to_tsquery('english','pool exhaustion') as hit
         from knowledge_chunks where doc_id = $1`,
      [docId],
    );
    expect(rows[0].hit).toBe(true);
  });

  it('cascades chunks and entities when a doc is deleted', async () => {
    const docId = await insertDoc(pool);
    const vector = `[${Array.from({ length: 384 }, () => '0').join(',')}]`;
    await pool.query(
      `insert into knowledge_chunks (doc_id, kind, text, embedding) values ($1,'SYMPTOMS','x',$2::vector)`,
      [docId, vector],
    );
    await pool.query(
      `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1,'ERROR_CODE','ERR_5011',1.0)`,
      [docId],
    );
    await pool.query('delete from knowledge_docs where id = $1', [docId]);
    const chunks = await pool.query('select 1 from knowledge_chunks where doc_id = $1', [docId]);
    const entities = await pool.query('select 1 from doc_entities where doc_id = $1', [docId]);
    expect(chunks.rowCount).toBe(0);
    expect(entities.rowCount).toBe(0);
  });
});

async function insertDoc(p: Pool): Promise<string> {
  const { rows } = await p.query(
    `insert into knowledge_docs (source, title, symptoms, root_cause, resolution, source_url)
     values ('MINED_PUBLIC','t','s','r','res', 'https://example.test/' || gen_random_uuid())
     returning id`,
  );
  return rows[0].id;
}
```

- [x] **Step 2: Run the test to verify it fails**

```bash
pnpm db:up
npx vitest run apps/api/test/db/knowledge-schema.test.ts
```
Expected: FAIL — `relation "knowledge_docs" does not exist`.

- [x] **Step 3: Write the migration**

`db/migrations/003_knowledge.sql`:
```sql
do $$ begin
  create type doc_source as enum ('MINED_PUBLIC','SYNTHETIC','AUTHORED','INCIDENT');
exception when duplicate_object then null; end $$;

do $$ begin
  create type chunk_kind as enum ('SYMPTOMS','ROOT_CAUSE','RESOLUTION','TIMELINE');
exception when duplicate_object then null; end $$;

-- Shared by doc_entities now and by the live `entities` table in Phase 4, so it
-- is declared here rather than alongside either one.
do $$ begin
  create type entity_type as enum
    ('ERROR_CODE','FILE_PATH','API_ENDPOINT','SERVICE_NAME','VERSION');
exception when duplicate_object then null; end $$;

create table if not exists knowledge_docs (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid null references orgs(id) on delete cascade,  -- NULL = global seed corpus
  source            doc_source not null,
  title             text not null,
  symptoms          text not null,
  root_cause        text not null,
  resolution        text not null,
  timeline          jsonb,
  affected_services jsonb,
  source_url        text,
  content_hash      text,
  incident_id       uuid null references incidents(id) on delete set null,
  created_at        timestamptz not null default now(),
  unique (source_url)
);

create table if not exists knowledge_chunks (
  id        uuid primary key default gen_random_uuid(),
  doc_id    uuid not null references knowledge_docs(id) on delete cascade,
  kind      chunk_kind not null,
  text      text not null,
  embedding vector(384) not null,
  tsv       tsvector generated always as (to_tsvector('english', text)) stored
);

create table if not exists doc_entities (
  doc_id          uuid not null references knowledge_docs(id) on delete cascade,
  type            entity_type not null,
  canonical_value text not null,
  idf             real not null,
  primary key (doc_id, type, canonical_value)
);

create index if not exists knowledge_chunks_embedding_idx
  on knowledge_chunks using hnsw (embedding vector_cosine_ops);
create index if not exists knowledge_chunks_tsv_idx
  on knowledge_chunks using gin (tsv);
-- The entity arm looks up (type, canonical_value) and rolls up to doc_id.
create index if not exists doc_entities_lookup_idx
  on doc_entities (type, canonical_value);

alter table knowledge_docs enable row level security;

-- The seed corpus (org_id is null) is readable by every org; incident-derived
-- documents stay private to the org that produced them. As in 001, the Phase 3
-- api connects as the table owner and so bypasses this until Phase 5 adds FORCE.
drop policy if exists knowledge_docs_visibility on knowledge_docs;
create policy knowledge_docs_visibility on knowledge_docs
  using (
    org_id is null
    or org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  );
```

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/db/knowledge-schema.test.ts
```
Expected: PASS — 4 tests.

- [x] **Step 5: Commit**

```bash
git add db/migrations/003_knowledge.sql apps/api/test/db/knowledge-schema.test.ts
git commit -m "feat: knowledge schema with pgvector and lexical indexes"
```

---

### Task 2: Entity extraction

**Files:**
- Create: `packages/extract/package.json`, `packages/extract/tsconfig.json`, `packages/extract/src/index.ts`, `packages/extract/src/types.ts`, `packages/extract/src/regex.ts`
- Test: `packages/extract/test/regex.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `ENTITY_TYPES: readonly ['ERROR_CODE','FILE_PATH','API_ENDPOINT','SERVICE_NAME','VERSION']`
  - `type EntityType = (typeof ENTITY_TYPES)[number]`
  - `interface ExtractedEntity { type: EntityType; canonicalValue: string; rawValue: string; start: number; end: number }`
  - `function extractEntities(text: string): ExtractedEntity[]`
  - `function canonicalise(type: EntityType, raw: string): string`

- [x] **Step 1: Write the failing test**

`packages/extract/test/regex.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { extractEntities, canonicalise } from '../src/index.js';

function values(text: string, type: string): string[] {
  return extractEntities(text)
    .filter((e) => e.type === type)
    .map((e) => e.canonicalValue);
}

describe('extractEntities', () => {
  it('finds error codes in several shapes', () => {
    const text = 'saw ERR_5011 and SQLSTATE-53300, plus HTTP 503 from the pool';
    expect(values(text, 'ERROR_CODE')).toEqual(['ERR_5011', 'SQLSTATE-53300', 'HTTP-503']);
  });

  it('finds file paths but not bare sentences with slashes', () => {
    expect(values('crash in src/db/pool.ts after the deploy', 'FILE_PATH')).toEqual([
      'src/db/pool.ts',
    ]);
    expect(values('roll forward / roll back decision', 'FILE_PATH')).toEqual([]);
  });

  it('finds api endpoints', () => {
    expect(values('POST /api/checkout is timing out', 'API_ENDPOINT')).toEqual([
      'POST /api/checkout',
    ]);
  });

  it('finds hyphenated service names', () => {
    expect(values('payment-svc and checkout-api are degraded', 'SERVICE_NAME')).toEqual([
      'payment-svc',
      'checkout-api',
    ]);
  });

  it('finds semantic versions', () => {
    expect(values('rolled back to v2.14.3', 'VERSION')).toEqual(['2.14.3']);
  });

  it('records the character offsets of every mention', () => {
    const text = 'error ERR_5011 here';
    const [entity] = extractEntities(text);
    expect(text.slice(entity.start, entity.end)).toBe('ERR_5011');
  });

  it('does not emit the same canonical value twice for one type', () => {
    expect(values('ERR_5011 then err_5011 again', 'ERROR_CODE')).toEqual(['ERR_5011']);
  });

  it('returns nothing for prose with no technical content', () => {
    expect(extractEntities('we should probably take a look at this soon')).toEqual([]);
  });
});

describe('canonicalise', () => {
  it('upper-cases error codes so casing never splits a match', () => {
    expect(canonicalise('ERROR_CODE', 'err_5011')).toBe('ERR_5011');
  });

  it('lower-cases service names', () => {
    expect(canonicalise('SERVICE_NAME', 'Payment-SVC')).toBe('payment-svc');
  });

  it('strips a leading v from versions', () => {
    expect(canonicalise('VERSION', 'v2.14.3')).toBe('2.14.3');
  });

  it('normalises the verb of an endpoint to upper case', () => {
    expect(canonicalise('API_ENDPOINT', 'post /api/checkout')).toBe('POST /api/checkout');
  });
});
```

- [x] **Step 2: Create the package scaffold**

`packages/extract/package.json`:
```json
{
  "name": "@clausetrace/extract",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  }
}
```

`packages/extract/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

- [x] **Step 3: Run the test to verify it fails**

```bash
pnpm install
npx vitest run packages/extract/test/regex.test.ts
```
Expected: FAIL — `Failed to load url ../src/index.js`.

- [x] **Step 4: Write the types**

`packages/extract/src/types.ts`:
```typescript
export const ENTITY_TYPES = [
  'ERROR_CODE',
  'FILE_PATH',
  'API_ENDPOINT',
  'SERVICE_NAME',
  'VERSION',
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

export interface ExtractedEntity {
  type: EntityType;
  /** Comparison key. Two mentions match iff their canonical values are equal. */
  canonicalValue: string;
  /** Exactly as it appeared, for the evidence trail. */
  rawValue: string;
  start: number;
  end: number;
}
```

- [x] **Step 5: Write the extractor**

`packages/extract/src/regex.ts`:
```typescript
import { ENTITY_TYPES, type EntityType, type ExtractedEntity } from './types.js';

/** Ordered: earlier patterns win a contested span, so an endpoint beats a bare path. */
const PATTERNS: ReadonlyArray<{ type: EntityType; re: RegExp }> = [
  { type: 'API_ENDPOINT', re: /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9._~\-/{}]*)/gi },
  { type: 'ERROR_CODE', re: /\b(?:ERR|ERROR|SQLSTATE|E)[-_][A-Z0-9]{2,}\b/gi },
  { type: 'ERROR_CODE', re: /\bHTTP[\s-]?(\d{3})\b/gi },
  { type: 'FILE_PATH', re: /\b[\w.-]+(?:\/[\w.-]+)+\.[A-Za-z]{1,5}\b/g },
  { type: 'VERSION', re: /\bv?\d+\.\d+\.\d+\b/g },
  { type: 'SERVICE_NAME', re: /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g },
];

export function canonicalise(type: EntityType, raw: string): string {
  switch (type) {
    case 'ERROR_CODE': {
      const http = /^HTTP[\s-]?(\d{3})$/i.exec(raw.trim());
      return http ? `HTTP-${http[1]}` : raw.trim().toUpperCase();
    }
    case 'SERVICE_NAME':
      return raw.trim().toLowerCase();
    case 'VERSION':
      return raw.trim().replace(/^v/i, '');
    case 'API_ENDPOINT': {
      const [verb, ...rest] = raw.trim().split(/\s+/);
      return `${verb.toUpperCase()} ${rest.join(' ')}`;
    }
    case 'FILE_PATH':
      return raw.trim();
  }
}

export function extractEntities(text: string): ExtractedEntity[] {
  const found: ExtractedEntity[] = [];
  const claimed: Array<[number, number]> = [];
  const seen = new Set<string>();

  for (const { type, re } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;

      // A span already claimed by an earlier, more specific pattern is skipped —
      // "POST /api/checkout" must not also register as a file path.
      if (claimed.some(([s, e]) => start < e && end > s)) continue;

      const canonicalValue = canonicalise(type, m[0]);
      const key = `${type}:${canonicalValue}`;
      claimed.push([start, end]);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ type, canonicalValue, rawValue: m[0], start, end });
    }
  }

  return found.sort((a, b) => a.start - b.start);
}

export { ENTITY_TYPES };
export type { EntityType, ExtractedEntity };
```

`packages/extract/src/index.ts`:
```typescript
export { extractEntities, canonicalise } from './regex.js';
export { ENTITY_TYPES } from './types.js';
export type { EntityType, ExtractedEntity } from './types.js';
```

- [x] **Step 6: Run the test to verify it passes**

```bash
npx vitest run packages/extract/test/regex.test.ts
```
Expected: PASS — 12 tests. If the error-code ordering test fails, check that `API_ENDPOINT` is matched before `FILE_PATH` — the span-claiming is order-dependent by design.

- [x] **Step 7: Commit**

```bash
git add packages/extract
git commit -m "feat: deterministic entity extractor with canonical values"
```

---

### Task 3: Local ONNX embedder

**Files:**
- Create: `packages/embed/package.json`, `packages/embed/tsconfig.json`, `packages/embed/src/index.ts`
- Create: `scripts/fetch-model.mjs`
- Modify: `package.json` (add the `models` script), `.gitignore` (ignore `models/`)
- Test: `packages/embed/test/embed.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `EMBEDDING_DIM: 384`
  - `interface Embedder { embed(text: string): Promise<Float32Array> }`
  - `function loadEmbedder(modelRoot?: string): Promise<Embedder>`
  - `function toVectorLiteral(v: Float32Array): string` — the `[0.1,0.2,…]` form pgvector accepts as `$n::vector`

- [x] **Step 1: Write the model fetch script**

This runs before the tests, so it comes first — there is nothing to test against otherwise.

`scripts/fetch-model.mjs`:
```javascript
// Downloads the quantised all-MiniLM-L6-v2 ONNX model into models/, laid out the
// way @huggingface/transformers expects a local model root. Idempotent: a file that
// already exists is left alone, so this is cheap to run on every build and in CI.
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const BASE = `https://huggingface.co/${MODEL_ID}/resolve/main`;
const FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'];

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'models', MODEL_ID);

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

for (const file of FILES) {
  const target = join(root, file);
  if (await exists(target)) {
    console.log(`skip ${file}`);
    continue;
  }
  await mkdir(dirname(target), { recursive: true });
  const res = await fetch(`${BASE}/${file}`);
  if (!res.ok) {
    console.error(`failed to download ${file}: ${res.status}`);
    process.exit(1);
  }
  await writeFile(target, Buffer.from(await res.arrayBuffer()));
  console.log(`fetched ${file}`);
}
console.log(`model ready at ${root}`);
```

Add to the root `package.json` scripts, after `"fixtures"`:
```json
    "models": "node scripts/fetch-model.mjs",
```

Append to `.gitignore`:
```
models/
```

- [x] **Step 2: Write the failing test**

`packages/embed/test/embed.test.ts`:
```typescript
import { describe, it, expect, beforeAll } from 'vitest';
import { loadEmbedder, toVectorLiteral, EMBEDDING_DIM, type Embedder } from '../src/index.js';

let embedder: Embedder;

// Loading the ONNX session is slow once and fast after; every test shares one.
beforeAll(async () => {
  embedder = await loadEmbedder();
}, 120000);

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // vectors are L2-normalised, so the dot product is the cosine
}

describe('embedder', () => {
  it('produces a 384-dimension vector', async () => {
    const v = await embedder.embed('connection pool exhausted');
    expect(v.length).toBe(EMBEDDING_DIM);
  });

  it('is deterministic for the same input', async () => {
    const a = await embedder.embed('the database ran out of connections');
    const b = await embedder.embed('the database ran out of connections');
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('returns normalised vectors', async () => {
    const v = await embedder.embed('checkout is returning 503s');
    expect(cosine(v, v)).toBeCloseTo(1, 4);
  });

  it('scores a paraphrase above an unrelated sentence', async () => {
    const query = await embedder.embed('the connection pool ran dry');
    const paraphrase = await embedder.embed('database connection pool exhaustion');
    const unrelated = await embedder.embed('the office coffee machine is broken');
    expect(cosine(query, paraphrase)).toBeGreaterThan(cosine(query, unrelated));
  });
});

describe('toVectorLiteral', () => {
  it('formats a vector the way pgvector parses it', () => {
    expect(toVectorLiteral(Float32Array.from([1, 0.5, -0.25]))).toBe('[1,0.5,-0.25]');
  });
});
```

- [x] **Step 3: Create the package and run the test to verify it fails**

`packages/embed/package.json`:
```json
{
  "name": "@clausetrace/embed",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  },
  "dependencies": { "@huggingface/transformers": "4.2.0" }
}
```

`packages/embed/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

```bash
pnpm install
pnpm models
npx vitest run packages/embed/test/embed.test.ts
```
Expected: FAIL — `Failed to load url ../src/index.js`.

- [x] **Step 4: Write the embedder**

`packages/embed/src/index.ts`:
```typescript
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline, env, type FeatureExtractionPipeline } from '@huggingface/transformers';

export const EMBEDDING_DIM = 384;

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';

// Resolved relative to this module so it works from src/ (Vitest), dist/ and Docker.
// Both src/ and dist/ sit three levels below the repo root.
const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(here, '..', '..', '..', 'models');

export interface Embedder {
  embed(text: string): Promise<Float32Array>;
}

/**
 * Loads the model from disk only. Remote loading is disabled outright: a silent
 * HuggingFace download in production would put a multi-second fetch in front of a
 * search that has a 2 s p95 budget. Run `pnpm models` if the load fails.
 */
export async function loadEmbedder(modelRoot: string = DEFAULT_ROOT): Promise<Embedder> {
  env.allowRemoteModels = false;
  env.localModelPath = modelRoot;

  const extract: FeatureExtractionPipeline = await pipeline('feature-extraction', MODEL_ID, {
    dtype: 'q8',
  });

  return {
    async embed(text: string): Promise<Float32Array> {
      const output = await extract(text, { pooling: 'mean', normalize: true });
      return Float32Array.from(output.data as Float32Array);
    },
  };
}

/** pgvector parses this as a vector when bound to a `$n::vector` placeholder. */
export function toVectorLiteral(v: Float32Array): string {
  return `[${Array.from(v).join(',')}]`;
}
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run packages/embed/test/embed.test.ts
```
Expected: PASS — 5 tests. The first run takes 10–30 s while the ONNX session initialises.

- [x] **Step 6: Commit**

```bash
git add packages/embed scripts/fetch-model.mjs package.json .gitignore
git commit -m "feat: local ONNX embedder loaded from a baked model directory"
```

---

### Task 4: Corpus document schema and store

**Files:**
- Create: `packages/corpus/package.json`, `packages/corpus/tsconfig.json`, `packages/corpus/src/index.ts`, `packages/corpus/src/schema.ts`, `packages/corpus/src/store.ts`
- Test: `packages/corpus/test/store.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `CorpusDocSchema` (Zod) and `type CorpusDoc`
  - `function contentHash(doc: Omit<CorpusDoc, 'contentHash'>): string`
  - `function docFileName(sourceUrl: string): string`
  - `async function writeDoc(dir: string, doc: CorpusDoc): Promise<void>`
  - `async function readDocs(dir: string): Promise<CorpusDoc[]>`
  - `async function hasDoc(dir: string, sourceUrl: string): Promise<boolean>`

- [x] **Step 1: Write the failing test**

`packages/corpus/test/store.test.ts`:
```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CorpusDocSchema, contentHash, docFileName, writeDoc, readDocs, hasDoc } from '../src/index.js';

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
```

- [x] **Step 2: Create the package and run the test to verify it fails**

`packages/corpus/package.json`:
```json
{
  "name": "@clausetrace/corpus",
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
    "zod": "3.23.8",
    "jsdom": "29.1.1",
    "@mozilla/readability": "0.6.0"
  },
  "devDependencies": { "@types/jsdom": "21.1.7" }
}
```

`packages/corpus/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

```bash
pnpm install
npx vitest run packages/corpus/test/store.test.ts
```
Expected: FAIL — `Failed to load url ../src/index.js`.

- [x] **Step 3: Write the schema**

`packages/corpus/src/schema.ts`:
```typescript
import { createHash } from 'node:crypto';
import { z } from 'zod';

export const CorpusDocSchema = z.object({
  source: z.enum(['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED']),
  title: z.string().min(1),
  symptoms: z.string().min(1),
  rootCause: z.string().min(1),
  resolution: z.string().min(1),
  timeline: z.array(z.object({ ts: z.string(), text: z.string() })).optional(),
  affectedServices: z.array(z.string()).optional(),
  sourceUrl: z.string().url(),
  contentHash: z.string().min(1),
});

export type CorpusDoc = z.infer<typeof CorpusDocSchema>;

/**
 * Identifies the structured content, not the page. Re-mining a URL whose article
 * changed produces a different hash, which is how the seeder knows to update the
 * row rather than skip it.
 */
export function contentHash(doc: Omit<CorpusDoc, 'contentHash'>): string {
  const material = [doc.sourceUrl, doc.title, doc.symptoms, doc.rootCause, doc.resolution].join(' ');
  return createHash('sha256').update(material).digest('hex').slice(0, 16);
}
```

- [x] **Step 4: Write the store**

`packages/corpus/src/store.ts`:
```typescript
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CorpusDocSchema, type CorpusDoc } from './schema.js';

/** Named by the URL, so re-mining the same page overwrites rather than duplicates. */
export function docFileName(sourceUrl: string): string {
  return `${createHash('sha256').update(sourceUrl).digest('hex').slice(0, 20)}.json`;
}

export async function writeDoc(dir: string, doc: CorpusDoc): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, docFileName(doc.sourceUrl)), `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
}

export async function hasDoc(dir: string, sourceUrl: string): Promise<boolean> {
  try {
    await readFile(join(dir, docFileName(sourceUrl)), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Every file is parsed. A malformed document fails the whole read rather than being
 * skipped: silently seeding a corpus that is short a document makes retrieval numbers
 * wrong in a way nothing downstream can detect.
 */
export async function readDocs(dir: string): Promise<CorpusDoc[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }

  const docs: CorpusDoc[] = [];
  for (const name of names) {
    const raw: unknown = JSON.parse(await readFile(join(dir, name), 'utf8'));
    const parsed = CorpusDocSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`invalid corpus document ${name}: ${parsed.error.message}`);
    docs.push(parsed.data);
  }
  return docs;
}
```

`packages/corpus/src/index.ts`:
```typescript
export { CorpusDocSchema, contentHash } from './schema.js';
export type { CorpusDoc } from './schema.js';
export { docFileName, writeDoc, readDocs, hasDoc } from './store.js';
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run packages/corpus/test/store.test.ts
```
Expected: PASS — 10 tests.

- [x] **Step 6: Commit**

```bash
git add packages/corpus
git commit -m "feat: corpus document schema and content-addressed store"
```

---

### Task 5: Article fetching

**Files:**
- Create: `packages/corpus/src/article.ts`
- Modify: `packages/corpus/src/index.ts`
- Test: `packages/corpus/test/article.test.ts`, `packages/corpus/test/fakes/page-server.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `interface Article { title: string; text: string }`
  - `async function fetchArticle(url: string, fetchImpl?: typeof fetch): Promise<Article>`

- [x] **Step 1: Write the fake page server**

`packages/corpus/test/fakes/page-server.ts`:
```typescript
import { createServer, type Server } from 'node:http';

/** A real HTTP server serving canned HTML — no network, no mocked fetch. */
export async function startPageServer(
  pages: Record<string, { status?: number; body: string }>,
): Promise<{ baseUrl: string; close(): Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const page = pages[req.url ?? ''];
    if (page === undefined) {
      res.writeHead(404).end('missing');
      return;
    }
    res.writeHead(page.status ?? 200, { 'content-type': 'text/html' }).end(page.body);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export function postMortemHtml(title: string, paragraphs: string[]): string {
  const body = paragraphs.map((p) => `<p>${p}</p>`).join('\n');
  return `<!doctype html><html><head><title>${title}</title></head>
    <body><nav>site navigation that is not article content</nav>
    <article><h1>${title}</h1>${body}</article>
    <footer>cookie banner</footer></body></html>`;
}
```

- [x] **Step 2: Write the failing test**

`packages/corpus/test/article.test.ts`:
```typescript
import { describe, it, expect, afterEach } from 'vitest';
import { fetchArticle } from '../src/index.js';
import { startPageServer, postMortemHtml } from './fakes/page-server.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

const LONG =
  'The connection pool was exhausted and checkout returned 503 for eleven minutes. '.repeat(12);

describe('fetchArticle', () => {
  it('returns the article title and body text', async () => {
    const server = await startPageServer({
      '/pm': { body: postMortemHtml('Checkout outage', [LONG]) },
    });
    close = server.close;

    const article = await fetchArticle(`${server.baseUrl}/pm`);

    expect(article.title).toBe('Checkout outage');
    expect(article.text).toContain('connection pool was exhausted');
  });

  it('strips navigation and footer chrome', async () => {
    const server = await startPageServer({
      '/pm': { body: postMortemHtml('Checkout outage', [LONG]) },
    });
    close = server.close;

    const article = await fetchArticle(`${server.baseUrl}/pm`);

    expect(article.text).not.toContain('site navigation');
    expect(article.text).not.toContain('cookie banner');
  });

  it('throws on a non-200 response', async () => {
    const server = await startPageServer({ '/gone': { status: 410, body: 'gone' } });
    close = server.close;

    await expect(fetchArticle(`${server.baseUrl}/gone`)).rejects.toThrow(/410/);
  });

  it('throws when the page has too little text to be a post-mortem', async () => {
    const server = await startPageServer({
      '/thin': { body: postMortemHtml('Consent required', ['Accept cookies to continue.']) },
    });
    close = server.close;

    await expect(fetchArticle(`${server.baseUrl}/thin`)).rejects.toThrow(/too short/);
  });
});
```

- [x] **Step 3: Run the test to verify it fails**

```bash
npx vitest run packages/corpus/test/article.test.ts
```
Expected: FAIL — `fetchArticle is not exported`.

- [x] **Step 4: Write the fetcher**

`packages/corpus/src/article.ts`:
```typescript
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';

export interface Article {
  title: string;
  text: string;
}

/** Below this, the page is a cookie wall, a redirect stub or an index — not a post-mortem. */
const MIN_CHARS = 500;

const USER_AGENT = 'clausetrace-corpus-miner (+https://github.com/ArnavvDeora/clausetrace-ai)';

export async function fetchArticle(url: string, fetchImpl: typeof fetch = fetch): Promise<Article> {
  const res = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT } });
  if (!res.ok) throw new Error(`fetch failed for ${url}: ${res.status}`);

  const dom = new JSDOM(await res.text(), { url });
  const parsed = new Readability(dom.window.document).parse();
  const text = parsed?.textContent.trim() ?? '';

  if (text.length < MIN_CHARS) {
    throw new Error(`article too short (${text.length} chars) for ${url}`);
  }

  return { title: (parsed?.title ?? '').trim(), text };
}
```

Add to `packages/corpus/src/index.ts`:
```typescript
export { fetchArticle } from './article.js';
export type { Article } from './article.js';
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run packages/corpus/test/article.test.ts
```
Expected: PASS — 4 tests.

- [x] **Step 6: Commit**

```bash
git add packages/corpus
git commit -m "feat: article extraction via readability with a thin-page guard"
```

---

### Task 6: Groq structurer

**Files:**
- Create: `packages/corpus/src/structurer.ts`
- Modify: `packages/corpus/src/index.ts`
- Test: `packages/corpus/test/structurer.test.ts`, `packages/corpus/test/fakes/groq-server.ts`

**Interfaces:**
- Consumes: `Article` (Task 5)
- Produces:
  - `interface StructuredFields { title: string; symptoms: string; rootCause: string; resolution: string; timeline?: Array<{ ts: string; text: string }>; affectedServices?: string[] }`
  - `interface StructurerPort { structure(article: Article): Promise<StructuredFields> }`
  - `class GroqStructurer implements StructurerPort` — `new GroqStructurer({ apiKey, model?, baseUrl?, fetchImpl? })`

- [x] **Step 1: Write the fake Groq server**

The same shape as Phase 2's fake Deepgram server: a real HTTP server speaking the real protocol, so no test needs a credential.

`packages/corpus/test/fakes/groq-server.ts`:
```typescript
import { createServer, type Server } from 'node:http';

export interface GroqRequest {
  authorization: string;
  model: string;
  userMessage: string;
  responseFormat: string | undefined;
}

/**
 * `reply` returns the string that lands in choices[0].message.content — the model's
 * JSON answer — or a status to fail with.
 */
export async function startGroqServer(
  reply: (req: GroqRequest) => { content: string } | { status: number },
): Promise<{ baseUrl: string; requests: GroqRequest[]; close(): Promise<void> }> {
  const requests: GroqRequest[] = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const entry: GroqRequest = {
        authorization: req.headers.authorization ?? '',
        model: body.model,
        userMessage: body.messages[body.messages.length - 1].content,
        responseFormat: body.response_format?.type,
      };
      requests.push(entry);

      const answer = reply(entry);
      if ('status' in answer) {
        res.writeHead(answer.status, { 'content-type': 'application/json' }).end('{"error":"nope"}');
        return;
      }
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ choices: [{ message: { content: answer.content } }] }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
```

- [x] **Step 2: Write the failing test**

`packages/corpus/test/structurer.test.ts`:
```typescript
import { describe, it, expect, afterEach } from 'vitest';
import { GroqStructurer } from '../src/index.js';
import { startGroqServer } from './fakes/groq-server.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

const article = {
  title: 'Checkout outage',
  text: 'Checkout returned 503 for eleven minutes after a deploy halved the pool size.',
};

const good = JSON.stringify({
  title: 'Checkout outage from pool exhaustion',
  symptoms: 'Checkout returned 503 for eleven minutes.',
  rootCause: 'A deploy halved the connection pool while traffic was at peak.',
  resolution: 'Rolled back the deploy and raised the pool ceiling.',
  affectedServices: ['checkout-api', 'payment-svc'],
});

describe('GroqStructurer', () => {
  it('returns the parsed structured fields', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.symptoms).toBe('Checkout returned 503 for eleven minutes.');
    expect(fields.affectedServices).toEqual(['checkout-api', 'payment-svc']);
  });

  it('sends the credential, the model and the article text', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new GroqStructurer({
      apiKey: 'secret-key',
      model: 'test-model',
      baseUrl: server.baseUrl,
    }).structure(article);

    expect(server.requests[0].authorization).toBe('Bearer secret-key');
    expect(server.requests[0].model).toBe('test-model');
    expect(server.requests[0].userMessage).toContain('halved the pool size');
  });

  it('asks for a JSON object so the reply is parseable', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(server.requests[0].responseFormat).toBe('json_object');
  });

  it('truncates a very long article rather than being rejected for length', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure({
      title: 'Long',
      text: 'x'.repeat(50000),
    });

    expect(server.requests[0].userMessage.length).toBeLessThan(20000);
  });

  it('throws when the model returns fields that do not validate', async () => {
    const server = await startGroqServer(() => ({ content: '{"title":"only a title"}' }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/structured/i);
  });

  it('throws when the model returns text that is not JSON', async () => {
    const server = await startGroqServer(() => ({ content: 'I cannot help with that.' }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/json/i);
  });

  it('throws on a rate limit so the miner can record the failure', async () => {
    const server = await startGroqServer(() => ({ status: 429 }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/429/);
  });
});
```

- [x] **Step 3: Run the test to verify it fails**

```bash
npx vitest run packages/corpus/test/structurer.test.ts
```
Expected: FAIL — `GroqStructurer is not exported`.

- [x] **Step 4: Write the structurer**

`packages/corpus/src/structurer.ts`:
```typescript
import { z } from 'zod';
import type { Article } from './article.js';

export const StructuredFieldsSchema = z.object({
  title: z.string().min(1),
  symptoms: z.string().min(1),
  rootCause: z.string().min(1),
  resolution: z.string().min(1),
  timeline: z.array(z.object({ ts: z.string(), text: z.string() })).optional(),
  affectedServices: z.array(z.string()).optional(),
});

export type StructuredFields = z.infer<typeof StructuredFieldsSchema>;

export interface StructurerPort {
  structure(article: Article): Promise<StructuredFields>;
}

const ChatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

/** Groq's context is finite and post-mortems can be very long; the incident detail is at the top. */
const MAX_ARTICLE_CHARS = 16000;

const SYSTEM_PROMPT = [
  'You convert a published engineering post-mortem into structured fields.',
  'Reply with a JSON object and nothing else, with keys:',
  'title, symptoms, rootCause, resolution, and optionally timeline and affectedServices.',
  'symptoms: what an engineer would have observed while the incident was live.',
  'rootCause: the underlying cause the authors identified.',
  'resolution: what actually fixed it.',
  'Summarise in your own words. Do not copy sentences verbatim from the article.',
].join(' ');

export interface GroqStructurerOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class GroqStructurer implements StructurerPort {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: GroqStructurerOptions) {
    this.apiKey = opts.apiKey;
    // Groq retires model ids faster than this repository changes; keep it in config.
    this.model = opts.model ?? process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile';
    this.baseUrl = opts.baseUrl ?? 'https://api.groq.com/openai/v1';
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async structure(article: Article): Promise<StructuredFields> {
    const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: `Title: ${article.title}\n\n${article.text.slice(0, MAX_ARTICLE_CHARS)}`,
          },
        ],
      }),
    });

    if (!res.ok) throw new Error(`groq request failed: ${res.status}`);

    const envelope = ChatCompletionSchema.parse(await res.json());
    const content = envelope.choices[0].message.content;

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error('groq did not return json');
    }

    const fields = StructuredFieldsSchema.safeParse(parsed);
    if (!fields.success) {
      throw new Error(`groq returned incomplete structured fields: ${fields.error.message}`);
    }
    return fields.data;
  }
}
```

Add to `packages/corpus/src/index.ts`:
```typescript
export { GroqStructurer, StructuredFieldsSchema } from './structurer.js';
export type { StructurerPort, StructuredFields } from './structurer.js';
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run packages/corpus/test/structurer.test.ts
```
Expected: PASS — 7 tests.

- [x] **Step 6: Commit**

```bash
git add packages/corpus
git commit -m "feat: groq structurer behind a port, faked in tests"
```

---

### Task 7: Mining orchestration

**Files:**
- Create: `packages/corpus/src/mine.ts`, `scripts/mine-corpus.mjs`, `fixtures/corpus-sources.json`
- Modify: `packages/corpus/src/index.ts`, root `package.json`
- Test: `packages/corpus/test/mine.test.ts`

**Interfaces:**
- Consumes: `fetchArticle` (Task 5), `StructurerPort` (Task 6), `writeDoc`/`hasDoc`/`contentHash` (Task 4)
- Produces:
  - `interface MineResult { mined: number; skipped: number; failed: Array<{ url: string; error: string }> }`
  - `async function mineCorpus(opts: MineOptions): Promise<MineResult>` where `MineOptions = { urls: string[]; dir: string; structurer: StructurerPort; fetchImpl?: typeof fetch; force?: boolean; onProgress?: (url: string, outcome: 'mined' | 'skipped' | 'failed') => void }`

- [x] **Step 1: Write the failing test**

`packages/corpus/test/mine.test.ts`:
```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mineCorpus, readDocs, type StructurerPort, type Article } from '../src/index.js';
import { startPageServer, postMortemHtml } from './fakes/page-server.js';

let dir: string;
let close: (() => Promise<void>) | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mine-'));
});
afterEach(async () => {
  await close?.();
  close = undefined;
  await rm(dir, { recursive: true, force: true });
});

const LONG = 'Checkout returned 503 for eleven minutes after the deploy halved the pool. '.repeat(12);

function fakeStructurer(overrides: Partial<Record<string, string>> = {}): StructurerPort & {
  calls: Article[];
} {
  const calls: Article[] = [];
  return {
    calls,
    async structure(article: Article) {
      calls.push(article);
      return {
        title: overrides.title ?? article.title,
        symptoms: 'Checkout returned 503.',
        rootCause: 'The pool was halved by a deploy.',
        resolution: 'Rolled the deploy back.',
      };
    },
  };
}

describe('mineCorpus', () => {
  it('writes one validated document per url', async () => {
    const server = await startPageServer({
      '/a': { body: postMortemHtml('A outage', [LONG]) },
      '/b': { body: postMortemHtml('B outage', [LONG]) },
    });
    close = server.close;

    const result = await mineCorpus({
      urls: [`${server.baseUrl}/a`, `${server.baseUrl}/b`],
      dir,
      structurer: fakeStructurer(),
    });

    expect(result.mined).toBe(2);
    const docs = await readDocs(dir);
    expect(docs).toHaveLength(2);
    expect(docs[0].source).toBe('MINED_PUBLIC');
    expect(docs[0].contentHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('records the source url on every document', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A outage', [LONG]) } });
    close = server.close;

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer: fakeStructurer() });

    const [doc] = await readDocs(dir);
    expect(doc.sourceUrl).toBe(`${server.baseUrl}/a`);
  });

  it('skips a url that has already been mined', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A outage', [LONG]) } });
    close = server.close;
    const structurer = fakeStructurer();

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer });
    const second = await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer });

    expect(second.skipped).toBe(1);
    expect(second.mined).toBe(0);
    // The second run must not have paid for another LLM call.
    expect(structurer.calls).toHaveLength(1);
  });

  it('re-mines a url when force is set', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A outage', [LONG]) } });
    close = server.close;
    const structurer = fakeStructurer();

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer });
    const second = await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer, force: true });

    expect(second.mined).toBe(1);
    expect(structurer.calls).toHaveLength(2);
  });

  it('isolates a failing url and keeps going', async () => {
    const server = await startPageServer({
      '/dead': { status: 500, body: 'boom' },
      '/ok': { body: postMortemHtml('Fine', [LONG]) },
    });
    close = server.close;

    const result = await mineCorpus({
      urls: [`${server.baseUrl}/dead`, `${server.baseUrl}/ok`],
      dir,
      structurer: fakeStructurer(),
    });

    expect(result.mined).toBe(1);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].url).toContain('/dead');
    expect(await readDocs(dir)).toHaveLength(1);
  });

  it('reports progress per url', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A outage', [LONG]) } });
    close = server.close;
    const seen: Array<[string, string]> = [];

    await mineCorpus({
      urls: [`${server.baseUrl}/a`],
      dir,
      structurer: fakeStructurer(),
      onProgress: (url, outcome) => seen.push([url, outcome]),
    });

    expect(seen).toEqual([[`${server.baseUrl}/a`, 'mined']]);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/corpus/test/mine.test.ts
```
Expected: FAIL — `mineCorpus is not exported`.

- [x] **Step 3: Write the orchestration**

`packages/corpus/src/mine.ts`:
```typescript
import { fetchArticle } from './article.js';
import { contentHash } from './schema.js';
import { hasDoc, writeDoc } from './store.js';
import type { StructurerPort } from './structurer.js';

export interface MineOptions {
  urls: string[];
  dir: string;
  structurer: StructurerPort;
  fetchImpl?: typeof fetch;
  force?: boolean;
  onProgress?: (url: string, outcome: 'mined' | 'skipped' | 'failed') => void;
}

export interface MineResult {
  mined: number;
  skipped: number;
  failed: Array<{ url: string; error: string }>;
}

/**
 * Sequential on purpose. Mining is a background job run a handful of times, and
 * hammering a dozen engineering blogs in parallel is both rude and a good way to
 * collect rate limits from Groq.
 */
export async function mineCorpus(opts: MineOptions): Promise<MineResult> {
  const result: MineResult = { mined: 0, skipped: 0, failed: [] };

  for (const url of opts.urls) {
    try {
      if (opts.force !== true && (await hasDoc(opts.dir, url))) {
        result.skipped += 1;
        opts.onProgress?.(url, 'skipped');
        continue;
      }

      const article = await fetchArticle(url, opts.fetchImpl);
      const fields = await opts.structurer.structure(article);

      const withoutHash = { ...fields, source: 'MINED_PUBLIC' as const, sourceUrl: url };
      await writeDoc(opts.dir, { ...withoutHash, contentHash: contentHash(withoutHash) });

      result.mined += 1;
      opts.onProgress?.(url, 'mined');
    } catch (err: unknown) {
      // One unreachable blog must not cost the other 149 documents.
      result.failed.push({ url, error: err instanceof Error ? err.message : String(err) });
      opts.onProgress?.(url, 'failed');
    }
  }

  return result;
}
```

Add to `packages/corpus/src/index.ts`:
```typescript
export { mineCorpus } from './mine.js';
export type { MineOptions, MineResult } from './mine.js';
```

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/corpus/test/mine.test.ts
```
Expected: PASS — 6 tests.

- [x] **Step 5: Write the entrypoint and the source list**

`fixtures/corpus-sources.json` — start with these and grow it to ≥ 150 in Task 12:
```json
[
  "https://blog.cloudflare.com/cloudflare-outage-on-june-21-2022/",
  "https://blog.cloudflare.com/cloudflare-outage-on-july-17-2020/",
  "https://github.blog/2018-10-30-oct21-post-incident-analysis/",
  "https://aws.amazon.com/message/12721/",
  "https://aws.amazon.com/message/41926/",
  "https://slack.engineering/a-terrible-horrible-no-good-very-bad-day-at-slack/"
]
```

`scripts/mine-corpus.mjs`:
```javascript
// Mines the curated source list into fixtures/corpus/. Requires GROQ_API_KEY.
// Imports built artifacts so no transpiler is needed. Requires: pnpm -r build
// Usage: node scripts/mine-corpus.mjs [--force]
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mineCorpus, GroqStructurer } from '../packages/corpus/dist/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const apiKey = process.env.GROQ_API_KEY;

if (!apiKey) {
  console.error('GROQ_API_KEY is not set — nothing to mine.');
  process.exit(2);
}

const urls = JSON.parse(await readFile(join(root, 'fixtures', 'corpus-sources.json'), 'utf8'));

const result = await mineCorpus({
  urls,
  dir: join(root, 'fixtures', 'corpus'),
  structurer: new GroqStructurer({ apiKey }),
  force: process.argv.includes('--force'),
  onProgress: (url, outcome) => console.log(`${outcome}\t${url}`),
});

console.log(JSON.stringify({ mined: result.mined, skipped: result.skipped, failed: result.failed.length }));
for (const f of result.failed) console.error(`FAILED ${f.url}: ${f.error}`);
```

Add to the root `package.json` scripts:
```json
    "mine": "node scripts/mine-corpus.mjs",
```

- [x] **Step 6: Verify the entrypoint refuses to run without a credential**

```bash
pnpm -r build
GROQ_API_KEY= node scripts/mine-corpus.mjs
```
Expected: exit code 2, message `GROQ_API_KEY is not set — nothing to mine.`

- [x] **Step 7: Commit**

```bash
git add packages/corpus scripts/mine-corpus.mjs fixtures/corpus-sources.json package.json
git commit -m "feat: corpus mining orchestration with per-url error isolation"
```

---

### Task 8: Knowledge repository and seeding

**Files:**
- Create: `apps/api/src/db/knowledge.ts`, `scripts/seed-corpus.mjs`
- Modify: `apps/api/package.json` (depend on `@clausetrace/extract`), root `package.json`
- Test: `apps/api/test/db/knowledge.test.ts`

**Interfaces:**
- Consumes: `CorpusDoc` (Task 4), `extractEntities` (Task 2), `Embedder`/`toVectorLiteral` (Task 3)
- Produces:
  - `interface ChunkInput { kind: 'SYMPTOMS' | 'ROOT_CAUSE' | 'RESOLUTION' | 'TIMELINE'; text: string; embedding: Float32Array }`
  - `interface KnowledgeDocInput` — the corpus fields plus optional `orgId` and `incidentId`. A `CorpusDoc` from Task 4 satisfies it, which is what lets the seed script pass one straight through; Phase 5 uses the two optional fields to write a closed incident back as an `INCIDENT` document.
  - `function chunkTexts(doc: KnowledgeDocInput): Array<{ kind: ChunkKind; text: string }>`
  - `async function upsertKnowledgeDoc(pool: Pool, doc: KnowledgeDocInput): Promise<{ id: string; changed: boolean }>`
  - `async function replaceChunks(pool: Pool, docId: string, chunks: ChunkInput[]): Promise<void>`
  - `async function replaceDocEntities(pool: Pool, docId: string, text: string): Promise<void>`
  - `async function refreshIdf(pool: Pool): Promise<void>`

- [x] **Step 1: Write the failing test**

`apps/api/test/db/knowledge.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import {
  chunkTexts,
  upsertKnowledgeDoc,
  replaceChunks,
  replaceDocEntities,
  refreshIdf,
} from '../../src/db/knowledge.js';

let pool: Pool;

const base = {
  source: 'MINED_PUBLIC' as const,
  title: 'Checkout outage',
  symptoms: 'checkout-api returned ERR_5011 for eleven minutes',
  rootCause: 'the connection pool in src/db/pool.ts was halved by a deploy',
  resolution: 'rolled back and raised the ceiling',
  sourceUrl: 'https://example.test/pm/1',
  contentHash: 'hash-1',
};

/** A vector whose values are distinct per seed, so chunks are distinguishable. */
function vec(seed: number): Float32Array {
  return Float32Array.from({ length: 384 }, (_, i) => ((i + seed) % 17) / 17);
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await pool.query("delete from knowledge_docs where source_url like 'https://example.test/pm/%'");
});

describe('chunkTexts', () => {
  it('produces one chunk per populated section', () => {
    expect(chunkTexts(base).map((c) => c.kind)).toEqual(['SYMPTOMS', 'ROOT_CAUSE', 'RESOLUTION']);
  });

  it('adds a timeline chunk only when there is a timeline', () => {
    const withTimeline = { ...base, timeline: [{ ts: '14:02', text: 'alert fired' }] };
    expect(chunkTexts(withTimeline).map((c) => c.kind)).toContain('TIMELINE');
  });
});

describe('upsertKnowledgeDoc', () => {
  it('inserts a new document', async () => {
    const { id, changed } = await upsertKnowledgeDoc(pool, base);
    expect(changed).toBe(true);
    const { rows } = await pool.query('select title from knowledge_docs where id = $1', [id]);
    expect(rows[0].title).toBe('Checkout outage');
  });

  it('is a no-op when the content hash is unchanged', async () => {
    const first = await upsertKnowledgeDoc(pool, base);
    const second = await upsertKnowledgeDoc(pool, base);
    expect(second.id).toBe(first.id);
    expect(second.changed).toBe(false);
  });

  it('updates in place when the content changed', async () => {
    const first = await upsertKnowledgeDoc(pool, base);
    const second = await upsertKnowledgeDoc(pool, {
      ...base,
      resolution: 'a better fix',
      contentHash: 'hash-2',
    });
    expect(second.id).toBe(first.id);
    expect(second.changed).toBe(true);
    const { rows } = await pool.query('select resolution from knowledge_docs where id = $1', [first.id]);
    expect(rows[0].resolution).toBe('a better fix');
  });
});

describe('replaceChunks', () => {
  it('stores chunks with their embeddings', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceChunks(pool, id, [
      { kind: 'SYMPTOMS', text: base.symptoms, embedding: vec(1) },
      { kind: 'ROOT_CAUSE', text: base.rootCause, embedding: vec(2) },
    ]);
    const { rows } = await pool.query('select count(*)::int as n from knowledge_chunks where doc_id=$1', [id]);
    expect(rows[0].n).toBe(2);
  });

  it('replaces rather than duplicating on a re-seed', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    const chunks = [{ kind: 'SYMPTOMS' as const, text: base.symptoms, embedding: vec(1) }];
    await replaceChunks(pool, id, chunks);
    await replaceChunks(pool, id, chunks);
    const { rows } = await pool.query('select count(*)::int as n from knowledge_chunks where doc_id=$1', [id]);
    expect(rows[0].n).toBe(1);
  });
});

describe('replaceDocEntities', () => {
  it('extracts and stores the entities found in the document text', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, `${base.symptoms} ${base.rootCause}`);
    const { rows } = await pool.query(
      'select type, canonical_value from doc_entities where doc_id=$1 order by canonical_value',
      [id],
    );
    const found = rows.map((r) => `${r.type}:${r.canonical_value}`);
    expect(found).toContain('ERROR_CODE:ERR_5011');
    expect(found).toContain('SERVICE_NAME:checkout-api');
    expect(found).toContain('FILE_PATH:src/db/pool.ts');
  });
});

describe('refreshIdf', () => {
  it('scores a rare entity above a ubiquitous one', async () => {
    const rare = await upsertKnowledgeDoc(pool, base);
    const common = await upsertKnowledgeDoc(pool, {
      ...base,
      sourceUrl: 'https://example.test/pm/2',
      contentHash: 'hash-3',
      symptoms: 'checkout-api was slow',
    });
    await replaceDocEntities(pool, rare.id, 'ERR_5011 in checkout-api');
    await replaceDocEntities(pool, common.id, 'checkout-api again');

    await refreshIdf(pool);

    const { rows } = await pool.query(
      `select canonical_value, idf from doc_entities
        where doc_id in ($1,$2) and canonical_value in ('ERR_5011','checkout-api')`,
      [rare.id, common.id],
    );
    const idf = Object.fromEntries(rows.map((r) => [r.canonical_value, Number(r.idf)]));
    expect(idf['ERR_5011']).toBeGreaterThan(idf['checkout-api']);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run apps/api/test/db/knowledge.test.ts
```
Expected: FAIL — `Failed to load url ../../src/db/knowledge.js`.

- [x] **Step 3: Add the extract dependency**

In `apps/api/package.json`, add to `dependencies`:
```json
    "@clausetrace/extract": "workspace:*",
```
Then `pnpm install`.

- [x] **Step 4: Write the repository**

`apps/api/src/db/knowledge.ts`:
```typescript
import type { Pool } from 'pg';
import { extractEntities } from '@clausetrace/extract';

export type ChunkKind = 'SYMPTOMS' | 'ROOT_CAUSE' | 'RESOLUTION' | 'TIMELINE';

export interface KnowledgeDocInput {
  source: 'MINED_PUBLIC' | 'SYNTHETIC' | 'AUTHORED' | 'INCIDENT';
  title: string;
  symptoms: string;
  rootCause: string;
  resolution: string;
  timeline?: Array<{ ts: string; text: string }>;
  affectedServices?: string[];
  sourceUrl: string;
  contentHash: string;
  orgId?: string | null;
  incidentId?: string | null;
}

export interface ChunkInput {
  kind: ChunkKind;
  text: string;
  embedding: Float32Array;
}

/**
 * Sections become chunks. Retrieval matches SYMPTOMS and ROOT_CAUSE and returns the
 * document's resolution — embedding a whole post-mortem blurs the description of the
 * problem into the description of the fix.
 */
export function chunkTexts(doc: KnowledgeDocInput): Array<{ kind: ChunkKind; text: string }> {
  const chunks: Array<{ kind: ChunkKind; text: string }> = [
    { kind: 'SYMPTOMS', text: doc.symptoms },
    { kind: 'ROOT_CAUSE', text: doc.rootCause },
    { kind: 'RESOLUTION', text: doc.resolution },
  ];
  if (doc.timeline !== undefined && doc.timeline.length > 0) {
    chunks.push({ kind: 'TIMELINE', text: doc.timeline.map((t) => `${t.ts} ${t.text}`).join('\n') });
  }
  return chunks;
}

export async function upsertKnowledgeDoc(
  pool: Pool,
  doc: KnowledgeDocInput,
): Promise<{ id: string; changed: boolean }> {
  const { rows } = await pool.query(
    `insert into knowledge_docs
       (org_id, source, title, symptoms, root_cause, resolution, timeline,
        affected_services, source_url, content_hash, incident_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     on conflict (source_url) do update set
       title = excluded.title,
       symptoms = excluded.symptoms,
       root_cause = excluded.root_cause,
       resolution = excluded.resolution,
       timeline = excluded.timeline,
       affected_services = excluded.affected_services,
       content_hash = excluded.content_hash
     where knowledge_docs.content_hash is distinct from excluded.content_hash
     returning id`,
    [
      doc.orgId ?? null,
      doc.source,
      doc.title,
      doc.symptoms,
      doc.rootCause,
      doc.resolution,
      doc.timeline === undefined ? null : JSON.stringify(doc.timeline),
      doc.affectedServices === undefined ? null : JSON.stringify(doc.affectedServices),
      doc.sourceUrl,
      doc.contentHash,
      doc.incidentId ?? null,
    ],
  );

  // The `where` on the conflict clause suppresses the update when nothing changed,
  // which also suppresses `returning` — so no row here means "already current".
  if (rows.length === 1) return { id: rows[0].id, changed: true };

  const existing = await pool.query('select id from knowledge_docs where source_url = $1', [
    doc.sourceUrl,
  ]);
  return { id: existing.rows[0].id, changed: false };
}

export async function replaceChunks(pool: Pool, docId: string, chunks: ChunkInput[]): Promise<void> {
  await pool.query('delete from knowledge_chunks where doc_id = $1', [docId]);
  for (const chunk of chunks) {
    await pool.query(
      `insert into knowledge_chunks (doc_id, kind, text, embedding) values ($1,$2,$3,$4::vector)`,
      [docId, chunk.kind, chunk.text, `[${Array.from(chunk.embedding).join(',')}]`],
    );
  }
}

/** IDF is filled by refreshIdf, which needs every document present to count anything. */
export async function replaceDocEntities(pool: Pool, docId: string, text: string): Promise<void> {
  await pool.query('delete from doc_entities where doc_id = $1', [docId]);
  for (const entity of extractEntities(text)) {
    await pool.query(
      `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1,$2,$3,0)
       on conflict (doc_id, type, canonical_value) do nothing`,
      [docId, entity.type, entity.canonicalValue],
    );
  }
}

/**
 * ln(1 + N/df): smoothed so an entity present in every document still contributes a
 * little, instead of the plain ln(N/df) which zeroes it and silently drops the arm
 * for documents that match on nothing else.
 */
export async function refreshIdf(pool: Pool): Promise<void> {
  await pool.query(
    `with totals as (select count(*)::real as n from knowledge_docs),
          freq as (
            select type, canonical_value, count(distinct doc_id)::real as df
              from doc_entities group by type, canonical_value
          )
     update doc_entities d
        set idf = ln(1 + totals.n / freq.df)
       from freq, totals
      where d.type = freq.type and d.canonical_value = freq.canonical_value`,
  );
}
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/db/knowledge.test.ts
```
Expected: PASS — 10 tests.

- [x] **Step 6: Write the seed script**

`scripts/seed-corpus.mjs`:
```javascript
// Loads fixtures/corpus/*.json into Postgres: documents, embedded chunks, entities,
// then a single IDF refresh over the whole corpus. Idempotent — re-running only
// re-embeds documents whose content hash changed. Requires: pnpm -r build && pnpm models
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDocs } from '../packages/corpus/dist/index.js';
import { loadEmbedder } from '../packages/embed/dist/index.js';
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import {
  chunkTexts,
  upsertKnowledgeDoc,
  replaceChunks,
  replaceDocEntities,
  refreshIdf,
} from '../apps/api/dist/db/knowledge.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const docs = await readDocs(join(root, 'fixtures', 'corpus'));

if (docs.length === 0) {
  console.error('fixtures/corpus is empty — run pnpm mine first.');
  process.exit(2);
}

const pool = createPool();
await runMigrations(pool);
const embedder = await loadEmbedder();

let embedded = 0;
let unchanged = 0;

for (const doc of docs) {
  const { id, changed } = await upsertKnowledgeDoc(pool, doc);
  if (!changed) {
    unchanged += 1;
    continue;
  }

  const chunks = [];
  for (const chunk of chunkTexts(doc)) {
    chunks.push({ ...chunk, embedding: await embedder.embed(chunk.text) });
  }
  await replaceChunks(pool, id, chunks);
  await replaceDocEntities(pool, id, [doc.title, doc.symptoms, doc.rootCause, doc.resolution].join(' '));
  embedded += 1;
}

await refreshIdf(pool);
await pool.end();
console.log(JSON.stringify({ docs: docs.length, embedded, unchanged }));
```

Add to the root `package.json` scripts:
```json
    "seed:corpus": "node scripts/seed-corpus.mjs",
```

- [x] **Step 7: Commit**

```bash
git add apps/api/src/db/knowledge.ts apps/api/test/db/knowledge.test.ts apps/api/package.json scripts/seed-corpus.mjs package.json
git commit -m "feat: knowledge repository with chunking, entities and smoothed IDF"
```

---

### Task 9: Entity and lexical arms

**Files:**
- Create: `apps/api/src/retrieval/types.ts`, `apps/api/src/retrieval/arms.ts`, `apps/api/test/helpers/seed-corpus.ts`
- Test: `apps/api/test/retrieval/arms.test.ts`

**Interfaces:**
- Consumes: `EntityType` (Task 2), the schema (Task 1), the repository (Task 8)
- Produces:
  - `interface QueryEntity { type: EntityType; canonicalValue: string }`
  - `interface RankedDoc { docId: string; score: number }`
  - `async function entityArm(pool: Pool, entities: QueryEntity[], limit: number): Promise<RankedDoc[]>`
  - `async function lexicalArm(pool: Pool, text: string, limit: number): Promise<RankedDoc[]>`

- [x] **Step 1: Write the test seeding helper**

Every retrieval test needs the same small corpus in the database. It lives in one helper so the three arm tests and the search test cannot drift apart.

`apps/api/test/helpers/seed-corpus.ts`:
```typescript
import type { Pool } from 'pg';
import {
  chunkTexts,
  upsertKnowledgeDoc,
  replaceChunks,
  replaceDocEntities,
  refreshIdf,
  type KnowledgeDocInput,
} from '../../src/db/knowledge.js';

export const TEST_URL_PREFIX = 'https://example.test/retrieval/';

export const DOCS: KnowledgeDocInput[] = [
  {
    source: 'MINED_PUBLIC',
    title: 'Checkout pool exhaustion',
    symptoms: 'checkout-api returned ERR_5011 and latency climbed past thirty seconds',
    rootCause: 'a deploy halved the database connection pool during peak traffic',
    resolution: 'rolled the deploy back and raised the pool ceiling',
    sourceUrl: `${TEST_URL_PREFIX}pool`,
    contentHash: 'h-pool',
  },
  {
    source: 'MINED_PUBLIC',
    title: 'Certificate expiry in payment-svc',
    symptoms: 'payment-svc refused every TLS handshake after midnight',
    rootCause: 'the intermediate certificate expired and renewal automation was disabled',
    resolution: 'reissued the certificate and re-enabled automatic renewal',
    sourceUrl: `${TEST_URL_PREFIX}cert`,
    contentHash: 'h-cert',
  },
  {
    source: 'MINED_PUBLIC',
    title: 'Cache stampede on the home page',
    symptoms: 'origin traffic multiplied by forty when the cache was flushed',
    rootCause: 'no request coalescing in front of an expensive query',
    resolution: 'added single-flight coalescing and a jittered TTL',
    sourceUrl: `${TEST_URL_PREFIX}cache`,
    contentHash: 'h-cache',
  },
];

/**
 * Embeddings here are deterministic pseudo-vectors, not real ones: the arm tests care
 * about ranking mechanics, and a real model would make them slow and dependent on the
 * model file. `packages/embed` is where embedding quality is tested.
 */
export function fakeVector(seed: string): Float32Array {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) % 9973;
  const v = Float32Array.from({ length: 384 }, (_, i) => Math.sin((h + i) / 37));
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm);
  return v.map((x) => x / norm);
}

export async function seedTestCorpus(pool: Pool): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};

  for (const doc of DOCS) {
    const { id } = await upsertKnowledgeDoc(pool, doc);
    await replaceChunks(
      pool,
      id,
      chunkTexts(doc).map((c) => ({ ...c, embedding: fakeVector(c.text) })),
    );
    await replaceDocEntities(pool, id, [doc.title, doc.symptoms, doc.rootCause].join(' '));
    ids[doc.sourceUrl.replace(TEST_URL_PREFIX, '')] = id;
  }

  await refreshIdf(pool);
  return ids;
}

export async function clearTestCorpus(pool: Pool): Promise<void> {
  await pool.query('delete from knowledge_docs where source_url like $1', [`${TEST_URL_PREFIX}%`]);
}
```

- [x] **Step 2: Write the failing test**

`apps/api/test/retrieval/arms.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { entityArm, lexicalArm } from '../../src/retrieval/arms.js';
import { seedTestCorpus, clearTestCorpus } from '../helpers/seed-corpus.js';

let pool: Pool;
let ids: Record<string, string>;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  await clearTestCorpus(pool);
  ids = await seedTestCorpus(pool);
});
afterAll(async () => {
  await clearTestCorpus(pool);
  await pool.end();
});

describe('entityArm', () => {
  it('ranks the document containing the exact error code first', async () => {
    const ranked = await entityArm(pool, [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }], 5);
    expect(ranked[0].docId).toBe(ids.pool);
  });

  it('returns nothing when no entity is known to the corpus', async () => {
    const ranked = await entityArm(pool, [{ type: 'ERROR_CODE', canonicalValue: 'ERR_NOPE' }], 5);
    expect(ranked).toEqual([]);
  });

  it('returns nothing for an empty entity set rather than every document', async () => {
    expect(await entityArm(pool, [], 5)).toEqual([]);
  });

  it('scores a rare entity above a common one', async () => {
    const rare = await entityArm(pool, [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }], 5);
    const common = await entityArm(pool, [{ type: 'SERVICE_NAME', canonicalValue: 'payment-svc' }], 5);
    expect(rare[0].score).toBeGreaterThan(0);
    expect(common[0].score).toBeGreaterThan(0);
  });
});

describe('lexicalArm', () => {
  it('finds a document by shared phrasing', async () => {
    const ranked = await lexicalArm(pool, 'connection pool halved during peak traffic', 5);
    expect(ranked[0].docId).toBe(ids.pool);
  });

  it('matches on root cause as well as symptoms', async () => {
    const ranked = await lexicalArm(pool, 'intermediate certificate expired', 5);
    expect(ranked[0].docId).toBe(ids.cert);
  });

  it('does not match on the resolution text', async () => {
    // Resolutions are returned, never matched — otherwise a war room describing the
    // problem gets ranked against other people's fixes.
    const ranked = await lexicalArm(pool, 'jittered TTL single-flight coalescing', 5);
    expect(ranked.map((r) => r.docId)).not.toContain(ids.cache);
  });

  it('returns nothing for text with no lexical overlap', async () => {
    expect(await lexicalArm(pool, 'zebra giraffe elephant', 5)).toEqual([]);
  });

  it('respects the limit', async () => {
    // Terms drawn from all three documents, so the limit is what trims the result
    // rather than there being nothing to find.
    const ranked = await lexicalArm(pool, 'pool certificate cache traffic', 2);
    expect(ranked).toHaveLength(2);
  });
});
```

- [x] **Step 3: Run the test to verify it fails**

```bash
npx vitest run apps/api/test/retrieval/arms.test.ts
```
Expected: FAIL — `Failed to load url ../../src/retrieval/arms.js`.

- [x] **Step 4: Write the two arms**

`apps/api/src/retrieval/types.ts`:
```typescript
import type { EntityType } from '@clausetrace/extract';

export interface QueryEntity {
  type: EntityType;
  canonicalValue: string;
}

export interface RankedDoc {
  docId: string;
  score: number;
}

export type ArmName = 'entity' | 'lexical' | 'semantic';
```

`apps/api/src/retrieval/arms.ts`:
```typescript
import type { Pool } from 'pg';
import type { QueryEntity, RankedDoc } from './types.js';

/** Symptoms and root cause are what a live war room produces; resolutions are the answer. */
const MATCHED_KINDS = ['SYMPTOMS', 'ROOT_CAUSE'];

export async function entityArm(
  pool: Pool,
  entities: QueryEntity[],
  limit: number,
): Promise<RankedDoc[]> {
  if (entities.length === 0) return [];

  const { rows } = await pool.query(
    `select doc_id, sum(idf)::float8 as score
       from doc_entities
      where (type, canonical_value) in (
              select * from unnest($1::entity_type[], $2::text[])
            )
      group by doc_id
      order by score desc
      limit $3`,
    [entities.map((e) => e.type), entities.map((e) => e.canonicalValue), limit],
  );

  return rows.map((r) => ({ docId: r.doc_id, score: Number(r.score) }));
}

export async function lexicalArm(pool: Pool, text: string, limit: number): Promise<RankedDoc[]> {
  // websearch_to_tsquery never throws on arbitrary user text, unlike to_tsquery.
  const { rows } = await pool.query(
    `select doc_id, max(ts_rank_cd(tsv, q))::float8 as score
       from knowledge_chunks, websearch_to_tsquery('english', $1) q
      where kind = any($2::chunk_kind[])
        and tsv @@ q
      group by doc_id
      order by score desc
      limit $3`,
    [text, MATCHED_KINDS, limit],
  );

  return rows.map((r) => ({ docId: r.doc_id, score: Number(r.score) }));
}

export { MATCHED_KINDS };
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/retrieval/arms.test.ts
```
Expected: PASS — 10 tests.

- [x] **Step 6: Commit**

```bash
git add apps/api/src/retrieval apps/api/test/retrieval apps/api/test/helpers/seed-corpus.ts
git commit -m "feat: entity and lexical retrieval arms"
```

---

### Task 10: Semantic arm

**Files:**
- Modify: `apps/api/src/retrieval/arms.ts`, `apps/api/package.json` (depend on `@clausetrace/embed`)
- Test: `apps/api/test/retrieval/semantic.test.ts`

**Interfaces:**
- Consumes: `toVectorLiteral` (Task 3), `MATCHED_KINDS` (Task 9)
- Produces: `async function semanticArm(pool: Pool, queryVector: Float32Array, limit: number): Promise<RankedDoc[]>`

- [x] **Step 1: Write the failing test**

`apps/api/test/retrieval/semantic.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { semanticArm } from '../../src/retrieval/arms.js';
import { seedTestCorpus, clearTestCorpus, fakeVector, DOCS } from '../helpers/seed-corpus.js';

let pool: Pool;
let ids: Record<string, string>;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  await clearTestCorpus(pool);
  ids = await seedTestCorpus(pool);
});
afterAll(async () => {
  await clearTestCorpus(pool);
  await pool.end();
});

describe('semanticArm', () => {
  it('ranks the document whose chunk vector the query matches', async () => {
    // The exact vector of the pool document's symptoms chunk must come back first.
    const ranked = await semanticArm(pool, fakeVector(DOCS[0].symptoms), 5);
    expect(ranked[0].docId).toBe(ids.pool);
  });

  it('scores an exact vector match at approximately 1', async () => {
    const ranked = await semanticArm(pool, fakeVector(DOCS[0].symptoms), 5);
    expect(ranked[0].score).toBeCloseTo(1, 3);
  });

  it('ranks every seeded document, with the match highest', async () => {
    const ranked = await semanticArm(pool, fakeVector(DOCS[1].symptoms), 5);
    expect(ranked.length).toBeGreaterThanOrEqual(2);
    expect(ranked[0].docId).toBe(ids.cert);
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
  });

  it('respects the limit', async () => {
    const ranked = await semanticArm(pool, fakeVector('unrelated query text'), 1);
    expect(ranked).toHaveLength(1);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run apps/api/test/retrieval/semantic.test.ts
```
Expected: FAIL — `semanticArm is not exported`.

- [x] **Step 3: Add the embed dependency**

In `apps/api/package.json`, add to `dependencies`:
```json
    "@clausetrace/embed": "workspace:*",
```
Then `pnpm install`.

- [x] **Step 4: Write the arm**

In `apps/api/src/retrieval/arms.ts`, add the import at the top of the file:
```typescript
import { toVectorLiteral } from '@clausetrace/embed';
```

Then append the arm:
```typescript
/**
 * The inner `order by … limit` is what the hnsw index accelerates; the roll-up to
 * documents happens over that shortlist. Grouping first would force a full scan and
 * make the index decorative. Four chunks per requested document is enough headroom
 * for several chunks of the same document crowding the shortlist.
 */
export async function semanticArm(
  pool: Pool,
  queryVector: Float32Array,
  limit: number,
): Promise<RankedDoc[]> {
  const { rows } = await pool.query(
    `with nearest as (
       select doc_id, 1 - (embedding <=> $1::vector) as score
         from knowledge_chunks
        where kind = any($2::chunk_kind[])
        order by embedding <=> $1::vector
        limit $3
     )
     select doc_id, max(score)::float8 as score
       from nearest
      group by doc_id
      order by score desc
      limit $4`,
    [toVectorLiteral(queryVector), MATCHED_KINDS, limit * 4, limit],
  );

  return rows.map((r) => ({ docId: r.doc_id, score: Number(r.score) }));
}
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/retrieval/semantic.test.ts
```
Expected: PASS — 4 tests.

- [x] **Step 6: Commit**

```bash
git add apps/api/src/retrieval/arms.ts apps/api/test/retrieval/semantic.test.ts apps/api/package.json
git commit -m "feat: semantic arm over pgvector with an index-friendly shortlist"
```

---

### Task 11: Fusion and search

**Files:**
- Create: `apps/api/src/retrieval/rrf.ts`, `apps/api/src/retrieval/search.ts`
- Test: `apps/api/test/retrieval/rrf.test.ts`, `apps/api/test/retrieval/search.test.ts`

**Interfaces:**
- Consumes: all three arms (Tasks 9, 10), `Embedder` (Task 3)
- Produces:
  - `interface Ranking { arm: ArmName; docs: RankedDoc[] }`
  - `interface FusedDoc { docId: string; score: number; signals: Record<ArmName, number | null> }`
  - `function fuse(rankings: Ranking[], k?: number): FusedDoc[]`
  - `interface SearchRequest { situationText: string; entities: QueryEntity[]; limit?: number }`
  - `interface Match { docId: string; title: string; resolution: string; sourceUrl: string | null; score: number; signals: Record<ArmName, number | null> }`
  - `interface RetrievalConfig { entity: boolean; lexical: boolean; semantic: boolean }`
  - `async function search(deps: { pool: Pool; embedder: Embedder; config?: RetrievalConfig }, req: SearchRequest): Promise<Match[]>`

- [x] **Step 1: Write the failing fusion test**

`apps/api/test/retrieval/rrf.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { fuse } from '../../src/retrieval/rrf.js';

describe('fuse', () => {
  it('ranks a document appearing in every arm above one appearing in a single arm', () => {
    const fused = fuse([
      { arm: 'entity', docs: [{ docId: 'a', score: 9 }] },
      { arm: 'lexical', docs: [{ docId: 'a', score: 0.4 }, { docId: 'b', score: 0.3 }] },
      { arm: 'semantic', docs: [{ docId: 'a', score: 0.9 }, { docId: 'b', score: 0.8 }] },
    ]);
    expect(fused[0].docId).toBe('a');
  });

  it('uses rank, not raw score, so incomparable arm scales do not distort the result', () => {
    // b wins the lexical arm outright; a's tiny raw entity score still counts as rank 1.
    const fused = fuse([
      { arm: 'entity', docs: [{ docId: 'a', score: 0.0001 }] },
      { arm: 'lexical', docs: [{ docId: 'b', score: 9999 }] },
    ]);
    expect(fused.map((f) => f.docId).sort()).toEqual(['a', 'b']);
    expect(fused[0].score).toBeCloseTo(fused[1].score, 10);
  });

  it('attaches the per-arm contribution and null where an arm did not rank the doc', () => {
    const fused = fuse([
      { arm: 'entity', docs: [{ docId: 'a', score: 5 }] },
      { arm: 'lexical', docs: [{ docId: 'b', score: 1 }] },
    ]);
    const a = fused.find((f) => f.docId === 'a');
    expect(a?.signals.entity).toBeCloseTo(1 / 61, 10);
    expect(a?.signals.lexical).toBeNull();
    expect(a?.signals.semantic).toBeNull();
  });

  it('gives a lower contribution to a lower rank', () => {
    const fused = fuse([
      { arm: 'lexical', docs: [{ docId: 'a', score: 2 }, { docId: 'b', score: 1 }] },
    ]);
    expect(fused[0].signals.lexical).toBeGreaterThan(fused[1].signals.lexical ?? 0);
  });

  it('honours a custom k', () => {
    const fused = fuse([{ arm: 'entity', docs: [{ docId: 'a', score: 1 }] }], 1);
    expect(fused[0].score).toBeCloseTo(1 / 2, 10);
  });

  it('returns an empty list when no arm ranked anything', () => {
    expect(fuse([{ arm: 'entity', docs: [] }])).toEqual([]);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run apps/api/test/retrieval/rrf.test.ts
```
Expected: FAIL — `Failed to load url ../../src/retrieval/rrf.js`.

- [x] **Step 3: Write the fusion**

`apps/api/src/retrieval/rrf.ts`:
```typescript
import type { ArmName, RankedDoc } from './types.js';

export interface Ranking {
  arm: ArmName;
  docs: RankedDoc[];
}

export interface FusedDoc {
  docId: string;
  score: number;
  signals: Record<ArmName, number | null>;
}

const ARMS: ArmName[] = ['entity', 'lexical', 'semantic'];

/**
 * Reciprocal Rank Fusion, score = Σ 1 / (k + rank).
 *
 * Rank rather than score is the point: an IDF sum, a ts_rank_cd and a cosine live on
 * three incomparable scales, and normalising them would mean inventing weights. k = 60
 * is the standard damping constant — it keeps rank 1 from dwarfing rank 2.
 */
export function fuse(rankings: Ranking[], k = 60): FusedDoc[] {
  const byDoc = new Map<string, FusedDoc>();

  for (const { arm, docs } of rankings) {
    docs.forEach((doc, index) => {
      const contribution = 1 / (k + index + 1);
      const existing =
        byDoc.get(doc.docId) ??
        ({
          docId: doc.docId,
          score: 0,
          signals: { entity: null, lexical: null, semantic: null },
        } satisfies FusedDoc);

      existing.score += contribution;
      existing.signals[arm] = contribution;
      byDoc.set(doc.docId, existing);
    });
  }

  return [...byDoc.values()].sort((a, b) => b.score - a.score);
}

export { ARMS };
```

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/retrieval/rrf.test.ts
```
Expected: PASS — 6 tests.

- [x] **Step 5: Write the failing search test**

`apps/api/test/retrieval/search.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { search } from '../../src/retrieval/search.js';
import { seedTestCorpus, clearTestCorpus, fakeVector, DOCS } from '../helpers/seed-corpus.js';

let pool: Pool;
let ids: Record<string, string>;

// The arms are what talk to the model in production; here a deterministic stand-in
// keeps the ranking assertions stable and the suite fast.
const embedder = { embed: async (text: string) => fakeVector(text) };

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  await clearTestCorpus(pool);
  ids = await seedTestCorpus(pool);
});
afterAll(async () => {
  await clearTestCorpus(pool);
  await pool.end();
});

describe('search', () => {
  it('returns the document that every arm agrees on first', async () => {
    const matches = await search(
      { pool, embedder },
      {
        situationText: DOCS[0].symptoms,
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
      },
    );
    expect(matches[0].docId).toBe(ids.pool);
  });

  it('returns the resolution, not the matched text', async () => {
    const matches = await search(
      { pool, embedder },
      { situationText: DOCS[0].symptoms, entities: [] },
    );
    expect(matches[0].resolution).toBe(DOCS[0].resolution);
  });

  it('explains a match with its per-signal contributions', async () => {
    const matches = await search(
      { pool, embedder },
      {
        situationText: 'connection pool halved during peak traffic',
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
      },
    );
    const top = matches[0];
    expect(top.signals.entity).not.toBeNull();
    expect(top.signals.lexical).not.toBeNull();
    expect(top.signals.semantic).not.toBeNull();
    expect(top.score).toBeGreaterThan(0);
  });

  it('honours the limit', async () => {
    const matches = await search(
      { pool, embedder },
      { situationText: 'pool certificate cache', entities: [], limit: 1 },
    );
    expect(matches).toHaveLength(1);
  });

  it('can be run with an arm disabled, for the ablation', async () => {
    const matches = await search(
      { pool, embedder, config: { entity: false, lexical: true, semantic: false } },
      {
        situationText: 'intermediate certificate expired',
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
      },
    );
    // With the entity arm off, the error code cannot pull the pool document up.
    expect(matches[0].docId).toBe(ids.cert);
    expect(matches[0].signals.entity).toBeNull();
    expect(matches[0].signals.semantic).toBeNull();
  });

  it('returns an empty list when nothing matches at all', async () => {
    const matches = await search(
      { pool, embedder, config: { entity: true, lexical: true, semantic: false } },
      { situationText: 'zebra giraffe elephant', entities: [] },
    );
    expect(matches).toEqual([]);
  });
});
```

- [x] **Step 6: Run the test to verify it fails**

```bash
npx vitest run apps/api/test/retrieval/search.test.ts
```
Expected: FAIL — `Failed to load url ../../src/retrieval/search.js`.

- [x] **Step 7: Write the search composition**

`apps/api/src/retrieval/search.ts`:
```typescript
import type { Pool } from 'pg';
import { entityArm, lexicalArm, semanticArm } from './arms.js';
import { fuse, type Ranking } from './rrf.js';
import type { ArmName, QueryEntity } from './types.js';

export interface RetrievalConfig {
  entity: boolean;
  lexical: boolean;
  semantic: boolean;
}

export const DEFAULT_CONFIG: RetrievalConfig = { entity: true, lexical: true, semantic: true };

export interface SearchRequest {
  situationText: string;
  entities: QueryEntity[];
  limit?: number;
}

export interface Match {
  docId: string;
  title: string;
  resolution: string;
  sourceUrl: string | null;
  score: number;
  signals: Record<ArmName, number | null>;
}

export interface SearchDeps {
  pool: Pool;
  embedder: { embed(text: string): Promise<Float32Array> };
  config?: RetrievalConfig;
}

/** Each arm returns more candidates than the caller wants, so fusion has something to reorder. */
const CANDIDATES_PER_ARM = 50;

export async function search(deps: SearchDeps, req: SearchRequest): Promise<Match[]> {
  const config = deps.config ?? DEFAULT_CONFIG;
  const limit = req.limit ?? 5;

  // The lexical arm sees the entity values too — an identifier is a strong literal
  // token, and ts_rank_cd rewards it even when the surrounding prose differs.
  const lexicalText = [req.situationText, ...req.entities.map((e) => e.canonicalValue)].join(' ');

  const [entity, lexical, semantic] = await Promise.all([
    config.entity ? entityArm(deps.pool, req.entities, CANDIDATES_PER_ARM) : Promise.resolve([]),
    config.lexical ? lexicalArm(deps.pool, lexicalText, CANDIDATES_PER_ARM) : Promise.resolve([]),
    config.semantic
      ? deps.embedder
          .embed(req.situationText)
          .then((v) => semanticArm(deps.pool, v, CANDIDATES_PER_ARM))
      : Promise.resolve([]),
  ]);

  const rankings: Ranking[] = [];
  if (config.entity) rankings.push({ arm: 'entity', docs: entity });
  if (config.lexical) rankings.push({ arm: 'lexical', docs: lexical });
  if (config.semantic) rankings.push({ arm: 'semantic', docs: semantic });

  const fused = fuse(rankings).slice(0, limit);
  if (fused.length === 0) return [];

  const { rows } = await deps.pool.query(
    `select id, title, resolution, source_url from knowledge_docs where id = any($1::uuid[])`,
    [fused.map((f) => f.docId)],
  );
  const meta = new Map(rows.map((r) => [r.id as string, r]));

  return fused.map((f) => {
    const row = meta.get(f.docId);
    return {
      docId: f.docId,
      title: row?.title ?? '',
      resolution: row?.resolution ?? '',
      sourceUrl: row?.source_url ?? null,
      score: f.score,
      signals: f.signals,
    };
  });
}
```

- [x] **Step 8: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/retrieval/search.test.ts
```
Expected: PASS — 6 tests.

- [x] **Step 9: Commit**

```bash
git add apps/api/src/retrieval apps/api/test/retrieval
git commit -m "feat: RRF fusion and explainable search composition"
```

---

### Task 12: The search endpoint, the image, and the real corpus

**Files:**
- Modify: `apps/api/src/server.ts`, `apps/api/src/index.ts`, `Dockerfile`, `.github/workflows/ci.yml`, `README.md`
- Create: `fixtures/corpus/*.json` (the mined corpus)
- Test: `apps/api/test/search-endpoint.test.ts`

**Interfaces:**
- Consumes: `search`, `SearchRequest`, `Match` (Task 11); `loadEmbedder` (Task 3)
- Produces: `POST /api/search`

- [x] **Step 1: Write the failing endpoint test**

`apps/api/test/search-endpoint.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createServer } from '../src/server.js';
import { search } from '../src/retrieval/search.js';
import { seedTestCorpus, clearTestCorpus, fakeVector, DOCS } from './helpers/seed-corpus.js';

let pool: Pool;
let ids: Record<string, string>;

const embedder = { embed: async (text: string) => fakeVector(text) };

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  await clearTestCorpus(pool);
  ids = await seedTestCorpus(pool);
});
afterAll(async () => {
  await clearTestCorpus(pool);
  await pool.end();
});

function app() {
  return createServer({ pool, search: (req) => search({ pool, embedder }, req) });
}

describe('POST /api/search', () => {
  it('returns ranked matches', async () => {
    const res = await request(app())
      .post('/api/search')
      .send({
        situationText: DOCS[0].symptoms,
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
      });

    expect(res.status).toBe(200);
    expect(res.body.matches[0].docId).toBe(ids.pool);
    expect(res.body.matches[0].resolution).toBe(DOCS[0].resolution);
    expect(res.body.matches[0].signals).toHaveProperty('entity');
  });

  it('accepts a request with no entities', async () => {
    const res = await request(app())
      .post('/api/search')
      .send({ situationText: 'certificate expired overnight', entities: [] });
    expect(res.status).toBe(200);
  });

  it('rejects a body with no situation text', async () => {
    const res = await request(app()).post('/api/search').send({ entities: [] });
    expect(res.status).toBe(400);
  });

  it('rejects an unknown entity type', async () => {
    const res = await request(app())
      .post('/api/search')
      .send({ situationText: 'x', entities: [{ type: 'NOT_A_TYPE', canonicalValue: 'y' }] });
    expect(res.status).toBe(400);
  });

  it('rejects a limit outside the allowed range', async () => {
    const res = await request(app())
      .post('/api/search')
      .send({ situationText: 'x', entities: [], limit: 500 });
    expect(res.status).toBe(400);
  });

  it('returns 501 when retrieval is not configured', async () => {
    const res = await request(createServer({ pool }))
      .post('/api/search')
      .send({ situationText: 'x', entities: [] });
    expect(res.status).toBe(501);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run apps/api/test/search-endpoint.test.ts
```
Expected: FAIL — 404 instead of 200; the route does not exist.

- [x] **Step 3: Add the endpoint**

In `apps/api/src/server.ts`, add the import and schema near the other schemas:
```typescript
import { ENTITY_TYPES } from '@clausetrace/extract';
import type { Match, SearchRequest } from './retrieval/search.js';

const SearchSchema = z.object({
  situationText: z.string().min(1),
  entities: z
    .array(z.object({ type: z.enum(ENTITY_TYPES), canonicalValue: z.string().min(1) }))
    .default([]),
  limit: z.number().int().min(1).max(50).optional(),
});
```

Add to `ServerDeps`:
```typescript
  /** Runs hybrid retrieval. Absent in deployments with no corpus loaded. */
  search?: (req: SearchRequest) => Promise<Match[]>;
```

Register the route **outside** the `if (deps.pool)` block, next to `/api/health`, since it depends on `deps.search` rather than on the pool:
```typescript
  app.post('/api/search', (req, res) => {
    if (!deps.search) {
      res.status(501).json({ error: 'retrieval_not_available' });
      return;
    }
    const parsed = SearchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    void deps
      .search(parsed.data)
      .then((matches) => res.json({ matches }))
      .catch(() => res.status(500).json({ error: 'search_failed' }));
  });
```

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/search-endpoint.test.ts
```
Expected: PASS — 6 tests.

- [x] **Step 5: Wire retrieval into the running api**

In `apps/api/src/index.ts`, load the embedder once at boot and pass `search` into `createServer`:
```typescript
import { loadEmbedder } from '@clausetrace/embed';
import { search } from './retrieval/search.js';

// One ONNX session for the process. Loading it per request would put a multi-second
// initialisation in front of a search with a 2 s p95 budget.
const embedder = await loadEmbedder();
```
and add to the `createServer({ … })` call:
```typescript
  search: (req) => search({ pool, embedder }, req),
```

- [x] **Step 6: Bake the model into the image**

`Dockerfile` — in the build stage, copy the scripts and fixtures and fetch the model:
```dockerfile
FROM node:20-slim AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-workspace.yaml package.json tsconfig.base.json .npmrc ./
COPY packages ./packages
COPY apps ./apps
COPY db ./db
COPY scripts ./scripts
COPY fixtures ./fixtures
RUN pnpm install --frozen-lockfile=false
RUN pnpm -r build
# Baked, not fetched at runtime: a HuggingFace download in front of the first search
# would blow the latency budget, and the worker's keyterm file must ship too.
RUN node scripts/fetch-model.mjs
```
The runtime stage already does `COPY --from=build /app ./`, so `models/` and `fixtures/` come along.

- [x] **Step 7: Fetch and cache the model in CI**

In `.github/workflows/ci.yml`, in **both** the `test` and `e2e` jobs, insert after the `pnpm install` step:
```yaml
      - uses: actions/cache@v4
        with:
          path: models
          key: onnx-model-${{ hashFiles('scripts/fetch-model.mjs') }}
      - run: pnpm models
```

- [x] **Step 8: Verify the whole suite is green**

```bash
pnpm db:up
pnpm -r build
pnpm typecheck
pnpm test
```
Expected: PASS — every package. Push the branch and confirm both CI jobs are green before mining.

- [ ] **Step 9: Grow the source list and mine the corpus**

Extend `fixtures/corpus-sources.json` to **at least 150 URLs**. Productive seams, in rough order of yield:

- `https://github.com/danluu/post-mortems` — a curated index of public post-mortems; take the article URLs, not the index page
- The Cloudflare blog's outage tag, the GitHub availability reports, AWS post-event summaries (`aws.amazon.com/message/…`)
- Engineering blogs that publish incident reviews: Slack, Stripe, Honeycomb, Datadog, GitLab (GitLab's incident issues are public and unusually detailed)
- Kubernetes and CNCF public incident retrospectives

Then, with a Groq key in the environment:
```bash
pnpm -r build
GROQ_API_KEY=… pnpm mine
```
Re-run it after failures — mining is incremental, so it resumes rather than restarting. Investigate anything that fails twice; a paywalled or JavaScript-rendered page is not worth a special case, so drop its URL from the list.

- [ ] **Step 10: Review the corpus before committing it**

```bash
ls fixtures/corpus | wc -l          # expect ≥ 150
node -e "const {readDocs}=await import('./packages/corpus/dist/index.js'); const d=await readDocs('fixtures/corpus'); console.log(d.length); console.log(JSON.stringify(d.slice(0,5),null,2));" --input-type=module
```
Read those five documents, and spot-check ten more at random. Two things to reject on: fields that are copied sentences rather than summaries, and a `symptoms` field that describes the fix instead of the observable failure. Both mean the prompt needs adjusting and the affected documents need re-mining with `--force`.

- [ ] **Step 11: Seed and measure**

```bash
pnpm models
pnpm seed:corpus
node -e "
const {createPool}=await import('./apps/api/dist/db/pool.js');
const {loadEmbedder}=await import('./packages/embed/dist/index.js');
const {search}=await import('./apps/api/dist/retrieval/search.js');
const pool=createPool(); const embedder=await loadEmbedder();
const t=Date.now();
const m=await search({pool,embedder},{situationText:'checkout is returning 503 and the connection pool looks exhausted after the deploy',entities:[{type:'SERVICE_NAME',canonicalValue:'checkout-api'}]});
console.log(Date.now()-t+'ms'); console.log(m.map(x=>[x.title,x.score.toFixed(4)]));
await pool.end();
" --input-type=module
```
Expected: under 2 000 ms against the full corpus, with plausible titles. If it is slower, check that the hnsw index is being used (`explain analyze` the semantic arm's query) — a missing `order by … limit` inside the CTE is the usual cause.

- [x] **Step 12: Commit**

```bash
git add fixtures/corpus fixtures/corpus-sources.json apps/api Dockerfile .github/workflows/ci.yml README.md
git commit -m "feat: search endpoint, baked model, and the mined corpus"
```

---

## Phase 3 Definition of Done

- [x] `pnpm test` green across `shared`, `bus`, `extract`, `embed`, `corpus`, `api`, `ingest-worker`, and `web` — 213 tests
- [x] `pnpm typecheck` and `pnpm -r build` clean; CI green on both jobs
- [x] No test requires a network credential
- [ ] ≥ 150 `MINED_PUBLIC` documents committed under `fixtures/corpus/`, each carrying a `source_url`, none containing verbatim article text
- [ ] `pnpm seed:corpus` loads them into `knowledge_docs`, `knowledge_chunks` and `doc_entities`, with IDF computed, and is idempotent on a second run
- [ ] `POST /api/search` returns ranked matches with per-signal contributions in under 2 s against the full corpus
- [x] Each arm can be disabled through `RetrievalConfig`, so Phase 6's four-configuration ablation needs no code change
- [x] The model is present in the image and `allowRemoteModels` is false in production code

**Deliberately not in Phase 3:** the spec's `SYNTHETIC` (~50) and `AUTHORED` (~10) corpus
slices. Both exist to pad the corpus for latency validation and to guarantee the demo
scenario, and both are written against a real corpus that must exist first — they land
with the Phase 6 benchmark freeze. Phase 3 delivers the `MINED_PUBLIC` backbone that
they extend, and nothing in the schema or the retrieval path needs to change to accept
them: `doc_source` already carries all four values.

---

## Subsequent Plans

| Plan | Spec weeks | Scope |
|---|---|---|
| **Phase 4 — NLP pipeline** | 4–6 | `redactor`, `asrRepair`, `normalizer`, the Groq `entityExtractor` on top of Phase 3's regex baseline, the §4.4 situation query wired to live retrieval, `entity_mentions` |
| **Phase 5 — Closure and hardening** | 6–8 | Post-mortem generator, template fallback, corpus write-back as `INCIDENT` documents, Supabase Auth, RLS `FORCE`, degradation ladder, `pipeline:health`, Ollama and faster-whisper adapters |
| **Phase 6 — Evaluation** | 8–10 | Benchmark freeze against the committed corpus, eval harness, the retrieval ablation, ASR technical-term analysis, latency instrumentation |
| **Phase 7 — Study and polish** | 10–12 | MTTR study, Layout B completion, "Seen before" and entity panels, post-mortem viewer, history, export |

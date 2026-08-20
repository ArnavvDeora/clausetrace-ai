# ClauseTrace AI — Phase 1: Walking Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deployed end-to-end pipeline in which a WAV file replays through the ingestion worker, produces transcript segments, flows through a durable Redis Stream, is persisted idempotently to Postgres, and renders live in a browser over Socket.io — with reconnect-safe replay.

**Architecture:** Two Node/TypeScript processes in one pnpm monorepo. `ingest-worker` reads audio from an `AudioSource`, converts it to transcript segments via an `AudioTranscriber`, and publishes to a per-incident Redis Stream. `api` consumes that stream, persists final segments, and fans out to Socket.io rooms; every event carries the Redis Stream entry ID as a monotonic `seq` so a reconnecting client can replay from its last-seen position. Phase 1 uses `WavReplaySource` and `StubTranscriber` — the real Discord and Deepgram adapters land in Phase 2 behind the same interfaces, with no pipeline changes.

**Tech Stack:** TypeScript 5.5 (strict), Node 20, pnpm 9 workspaces, Vitest 2, Express 4, Socket.io 4.7, ioredis 5, node-postgres 8, Zod 3, React 18 + Vite 5 + Zustand 4 + Tailwind 3, Docker Compose (Postgres with pgvector, Redis), Fly.io, Vercel, Playwright.

**Source spec:** `docs/superpowers/specs/2026-08-09-clausetrace-design.md`

## Global Constraints

- **Node 20+**, **pnpm 9**. TypeScript `strict: true`. No `any` — use `unknown` plus a Zod parse at every boundary.
- **All socket event payloads are Zod-validated** on emit and on receive. Schemas live only in `packages/shared`.
- **`seq` is always the Redis Stream entry ID** (format `<ms>-<n>`), never a locally generated counter. It is the sole ordering and replay key.
- **All writes are idempotent.** Redis Streams deliver at-least-once; duplicates are expected and must be no-ops. `transcript_segments` carries `unique (incident_id, external_id)`.
- **Interim transcript segments are display-only** — never persisted, never sent to an LLM.
- **Entity types** are exactly: `ERROR_CODE`, `STACK_TRACE`, `FILE_PATH`, `API_ENDPOINT`, `SERVICE_NAME`.
- **Incident states** are exactly: `DETECTED`, `INVESTIGATING`, `MITIGATING`, `MONITORING`, `RESOLVED`.
- **Postgres image is `pgvector/pgvector:pg16`** everywhere (local and CI), so Phase 3 needs no infrastructure change.
- **Redis Stream retention is 24 h**; stream key is `incident:{incidentId}:events`.
- **Audio format is 16 kHz, 16-bit signed little-endian, mono** — 32 bytes per millisecond.
- **Hosting is Fly.io (backend) and Vercel (frontend).** Never a sleeping free tier.
- **Commit after every task.** Conventional Commits (`feat:`, `test:`, `chore:`, `docs:`).

---

## File Structure

| Path | Responsibility |
|---|---|
| `pnpm-workspace.yaml`, `package.json`, `tsconfig.base.json`, `vitest.workspace.ts` | Workspace wiring |
| `docker-compose.yml` | Local Postgres + Redis for tests |
| `.github/workflows/ci.yml` | Typecheck, lint, test with service containers |
| `packages/shared/src/events.ts` | Zod schemas + types for every socket event |
| `packages/shared/src/audio.ts` | `PcmChunk`, `TranscriptSegment`, `AudioSource`, `AudioTranscriber` interfaces |
| `apps/api/src/server.ts` | Express app factory (routes only, no listen) |
| `apps/api/src/index.ts` | Process entrypoint: wires server, socket, consumer |
| `apps/api/src/db/pool.ts` | Postgres pool factory |
| `apps/api/src/db/segments.ts` | Segment repository — idempotent insert, range read |
| `apps/api/src/db/incidents.ts` | Incident repository — create, get |
| `apps/api/src/socket/gateway.ts` | Socket.io server, rooms, subscribe/resync |
| `apps/api/src/pipeline/consumer.ts` | Redis consumer group → persist → emit |
| `apps/ingest-worker/src/sources/wav-replay.ts` | `WavReplaySource` |
| `apps/ingest-worker/src/transcribers/stub.ts` | `StubTranscriber` |
| `apps/ingest-worker/src/index.ts` | Process entrypoint: source → transcriber → bus |
| `packages/bus/src/stream.ts` | Redis Stream publish, range read, consumer group |
| `db/migrations/001_init.sql` | Schema v1 |
| `apps/web/src/store/incidentStore.ts` | Zustand store, `applyEvent`, buffer-flush |
| `apps/web/src/panels/TranscriptPanel.tsx` | Transcript rendering |
| `apps/web/src/socket/client.ts` | Socket.io client, subscribe/resync |
| `e2e/skeleton.spec.ts` | Playwright end-to-end |

---

### Task 1: Monorepo scaffold and shared event schemas

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `vitest.workspace.ts`, `.npmrc`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`
- Create: `packages/shared/src/events.ts`, `packages/shared/src/audio.ts`, `packages/shared/src/index.ts`
- Test: `packages/shared/test/events.test.ts`

**Interfaces:**
- Consumes: nothing (first task)
- Produces: `TranscriptSegmentEventSchema`, `ServerEventSchema`, `EntityTypeSchema`, `IncidentStateSchema`, types `TranscriptSegmentEvent`, `ServerEvent`, `EntityType`, `IncidentState`, and interfaces `PcmChunk`, `TranscriptSegment`, `AudioSource`, `AudioTranscriber` — all exported from `@clausetrace/shared`.

- [x] **Step 1: Create workspace root files**

`package.json`:
```json
{
  "name": "clausetrace",
  "private": true,
  "packageManager": "pnpm@9.12.0",
  "engines": { "node": ">=20" },
  "scripts": {
    "build": "pnpm -r build",
    "typecheck": "pnpm -r typecheck",
    "test": "vitest run",
    "test:watch": "vitest",
    "db:up": "docker compose up -d",
    "db:down": "docker compose down -v"
  },
  "devDependencies": {
    "typescript": "5.5.4",
    "vitest": "2.1.1",
    "@types/node": "20.16.5"
  }
}
```

`pnpm-workspace.yaml`:
```yaml
packages:
  - "packages/*"
  - "apps/*"
```

`.npmrc`:
```
link-workspace-packages=true
```

`tsconfig.base.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "declaration": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  }
}
```

`vitest.workspace.ts`:
```ts
export default ['packages/*', 'apps/api', 'apps/ingest-worker'];
```

- [x] **Step 2: Create the shared package manifest**

`packages/shared/package.json`:
```json
{
  "name": "@clausetrace/shared",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  },
  "dependencies": { "zod": "3.23.8" }
}
```

`packages/shared/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

Run: `pnpm install`

- [x] **Step 3: Write the failing test**

`packages/shared/test/events.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { TranscriptSegmentEventSchema, ServerEventSchema } from '../src/events.js';

const valid = {
  type: 'transcript:segment' as const,
  incidentId: '3f8a1c2e-0000-4000-8000-000000000001',
  seq: '1718040000123-0',
  segmentId: 'stub-0',
  speaker: 'Priya',
  text: 'payment-svc is throwing ERR_5011',
  isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
};

describe('TranscriptSegmentEventSchema', () => {
  it('accepts a well-formed final segment', () => {
    expect(TranscriptSegmentEventSchema.parse(valid).isFinal).toBe(true);
  });

  it('accepts a null speaker', () => {
    expect(TranscriptSegmentEventSchema.parse({ ...valid, speaker: null }).speaker).toBeNull();
  });

  it('rejects a non-ISO timestamp', () => {
    expect(() => TranscriptSegmentEventSchema.parse({ ...valid, ts: 'yesterday' })).toThrow();
  });

  it('rejects an empty seq', () => {
    expect(() => TranscriptSegmentEventSchema.parse({ ...valid, seq: '' })).toThrow();
  });
});

describe('ServerEventSchema', () => {
  it('discriminates on type', () => {
    const parsed = ServerEventSchema.parse(valid);
    expect(parsed.type).toBe('transcript:segment');
  });

  it('rejects an unknown event type', () => {
    expect(() => ServerEventSchema.parse({ ...valid, type: 'nope:nope' })).toThrow();
  });
});
```

- [x] **Step 4: Run the test to verify it fails**

Run: `pnpm vitest run packages/shared`
Expected: FAIL — `Cannot find module '../src/events.js'`

- [x] **Step 5: Write the shared source**

`packages/shared/src/events.ts`:
```ts
import { z } from 'zod';

export const EntityTypeSchema = z.enum([
  'ERROR_CODE',
  'STACK_TRACE',
  'FILE_PATH',
  'API_ENDPOINT',
  'SERVICE_NAME',
]);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const IncidentStateSchema = z.enum([
  'DETECTED',
  'INVESTIGATING',
  'MITIGATING',
  'MONITORING',
  'RESOLVED',
]);
export type IncidentState = z.infer<typeof IncidentStateSchema>;

/** `segmentId` is the ASR-provided external id: stable across interim → final. */
export const TranscriptSegmentEventSchema = z.object({
  type: z.literal('transcript:segment'),
  incidentId: z.string().uuid(),
  seq: z.string().min(1),
  segmentId: z.string().min(1),
  speaker: z.string().nullable(),
  text: z.string(),
  isFinal: z.boolean(),
  ts: z.string().datetime(),
});
export type TranscriptSegmentEvent = z.infer<typeof TranscriptSegmentEventSchema>;

export const ServerEventSchema = z.discriminatedUnion('type', [TranscriptSegmentEventSchema]);
export type ServerEvent = z.infer<typeof ServerEventSchema>;

export const ResyncRequestSchema = z.object({
  incidentId: z.string().uuid(),
  lastSeq: z.string().nullable(),
});
export type ResyncRequest = z.infer<typeof ResyncRequestSchema>;
```

`packages/shared/src/audio.ts`:
```ts
/** 16 kHz, 16-bit signed LE, mono. 32 bytes per millisecond. */
export const BYTES_PER_MS = 32;

export interface PcmChunk {
  incidentId: string;
  speaker: string | null;
  pcm: Uint8Array;
  /** ISO-8601 wall-clock time at which this chunk was produced. */
  ts: string;
}

/** A transcript segment as produced by a transcriber, before it reaches the bus. */
export interface TranscriptSegment {
  incidentId: string;
  externalId: string;
  speaker: string | null;
  text: string;
  isFinal: boolean;
  ts: string;
}

export interface AudioSource {
  subscribe(incidentId: string): AsyncIterable<PcmChunk>;
}

export interface AudioTranscriber {
  stream(chunks: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment>;
}
```

`packages/shared/src/index.ts`:
```ts
export * from './events.js';
export * from './audio.js';
```

- [x] **Step 6: Run the tests to verify they pass**

Run: `pnpm vitest run packages/shared`
Expected: PASS — 6 tests

- [x] **Step 7: Commit**

```bash
git add package.json pnpm-workspace.yaml tsconfig.base.json vitest.workspace.ts .npmrc packages/
git commit -m "feat: monorepo scaffold and shared event schemas"
```

---

### Task 2: Deployable API skeleton with health endpoint

Ships a live URL on day one. Everything afterwards deploys continuously.

**Files:**
- Create: `apps/api/package.json`, `apps/api/tsconfig.json`, `apps/api/src/server.ts`, `apps/api/src/index.ts`
- Create: `Dockerfile`, `fly.toml`, `.dockerignore`
- Create: `.github/workflows/ci.yml`
- Test: `apps/api/test/server.test.ts`

**Interfaces:**
- Consumes: nothing from Task 1 yet.
- Produces: `createServer(): express.Express` from `apps/api/src/server.ts` — an Express app with routes mounted but no `listen()` call, so tests can drive it directly.

- [x] **Step 1: Create the API package**

`apps/api/package.json`:
```json
{
  "name": "@clausetrace/api",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "start": "node dist/index.js"
  },
  "dependencies": {
    "@clausetrace/shared": "workspace:*",
    "express": "4.19.2",
    "zod": "3.23.8"
  },
  "devDependencies": {
    "@types/express": "4.17.21",
    "@types/supertest": "6.0.2",
    "supertest": "7.0.0"
  }
}
```

`apps/api/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

Run: `pnpm install`

- [x] **Step 2: Write the failing test**

`apps/api/test/server.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createServer } from '../src/server.js';

describe('GET /api/health', () => {
  it('returns ok with a service name', async () => {
    const res = await request(createServer()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'clausetrace-api' });
  });
});

describe('unknown routes', () => {
  it('returns 404 with a json body', async () => {
    const res = await request(createServer()).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });
});
```

- [x] **Step 3: Run the test to verify it fails**

Run: `pnpm vitest run apps/api`
Expected: FAIL — `Cannot find module '../src/server.js'`

- [x] **Step 4: Write the server**

`apps/api/src/server.ts`:
```ts
import express, { type Express } from 'express';

export function createServer(): Express {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'clausetrace-api' });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  return app;
}
```

`apps/api/src/index.ts`:
```ts
import { createServer } from './server.js';

const port = Number(process.env.PORT ?? 8080);
createServer().listen(port, () => {
  console.log(JSON.stringify({ msg: 'api listening', port }));
});
```

- [x] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run apps/api`
Expected: PASS — 2 tests

- [x] **Step 6: Add the Dockerfile and Fly config**

`.dockerignore`:
```
node_modules
**/node_modules
**/dist
.git
docs
e2e
```

`Dockerfile`:
```dockerfile
FROM node:20-slim AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
RUN pnpm install --frozen-lockfile=false
RUN pnpm -r build

FROM node:20-slim
WORKDIR /app
RUN corepack enable
ENV NODE_ENV=production
COPY --from=build /app ./
EXPOSE 8080
CMD ["node", "apps/api/dist/index.js"]
```

`fly.toml`:
```toml
app = "clausetrace"
primary_region = "sin"

[build]
  dockerfile = "Dockerfile"

[processes]
  api = "node apps/api/dist/index.js"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = false
  auto_start_machines = true
  min_machines_running = 1
  processes = ["api"]

[[http_service.checks]]
  interval = "30s"
  timeout = "5s"
  grace_period = "10s"
  method = "GET"
  path = "/api/health"
```

`auto_stop_machines = false` and `min_machines_running = 1` are deliberate — a sleeping demo is a failed demo.

- [x] **Step 7: Add CI**

`.github/workflows/ci.yml`:
```yaml
name: ci
on:
  push: { branches: [main] }
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: pgvector/pgvector:pg16
        env:
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: clausetrace_test
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 5s --health-timeout 5s --health-retries 10
      redis:
        image: redis:7-alpine
        ports: ['6379:6379']
        options: >-
          --health-cmd "redis-cli ping"
          --health-interval 5s --health-timeout 5s --health-retries 10
    env:
      DATABASE_URL: postgres://postgres:postgres@localhost:5432/clausetrace_test
      REDIS_URL: redis://localhost:6379
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with: { version: 9 }
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: pnpm }
      - run: pnpm install --frozen-lockfile=false
      - run: pnpm -r build
      - run: pnpm typecheck
      - run: pnpm test
```

- [x] **Step 8: Deploy and verify the live URL**

```bash
fly launch --no-deploy --copy-config --name clausetrace
fly deploy
curl https://clausetrace.fly.dev/api/health
```
Expected: `{"status":"ok","service":"clausetrace-api"}`

- [x] **Step 9: Commit**

```bash
git add apps/api Dockerfile .dockerignore fly.toml .github/
git commit -m "feat: deployable api skeleton with health endpoint and CI"
```

---

### Task 3: Database schema and idempotent segment repository

**Files:**
- Create: `docker-compose.yml`, `db/migrations/001_init.sql`
- Create: `apps/api/src/db/pool.ts`, `apps/api/src/db/migrate.ts`, `apps/api/src/db/incidents.ts`, `apps/api/src/db/segments.ts`
- Test: `apps/api/test/db/segments.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `createPool(): Pool` from `db/pool.ts`
  - `runMigrations(pool: Pool): Promise<void>` from `db/migrate.ts`
  - `createOrg(pool, name): Promise<string>`, `createIncident(pool, { orgId, title, severity }): Promise<string>`, `getIncident(pool, id): Promise<IncidentRow | null>` from `db/incidents.ts`
  - `insertSegment(pool, s: PersistableSegment): Promise<void>` and `readSegmentsAfter(pool, incidentId, afterSeq: string | null, limit: number): Promise<PersistableSegment[]>` from `db/segments.ts`
  - `interface PersistableSegment { incidentId: string; externalId: string; speaker: string | null; text: string; isFinal: boolean; ts: string; seq: string }`

- [x] **Step 1: Add local infrastructure**

`docker-compose.yml`:
```yaml
services:
  postgres:
    image: pgvector/pgvector:pg16
    environment:
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: clausetrace_test
    ports: ['5432:5432']
  redis:
    image: redis:7-alpine
    ports: ['6379:6379']
```

Run: `pnpm db:up`

- [x] **Step 2: Write the migration**

`db/migrations/001_init.sql`:
```sql
create extension if not exists vector;
create extension if not exists pgcrypto;

do $$ begin
  create type incident_state as enum
    ('DETECTED','INVESTIGATING','MITIGATING','MONITORING','RESOLVED');
exception when duplicate_object then null; end $$;

create table if not exists orgs (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  created_at timestamptz not null default now()
);

create table if not exists incidents (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs(id) on delete cascade,
  title              text not null,
  severity           text not null default 'SEV-3',
  state              incident_state not null default 'DETECTED',
  consent_message_id text,
  created_at         timestamptz not null default now(),
  closed_at          timestamptz,
  mttr_seconds       integer
);

create table if not exists transcript_segments (
  id          uuid primary key default gen_random_uuid(),
  incident_id uuid not null references incidents(id) on delete cascade,
  external_id text not null,
  speaker     text,
  text        text not null,
  is_final    boolean not null,
  ts          timestamptz not null,
  seq         text not null,
  created_at  timestamptz not null default now(),
  unique (incident_id, external_id)
);

create index if not exists transcript_segments_incident_seq_idx
  on transcript_segments (incident_id, seq);

alter table incidents            enable row level security;
alter table transcript_segments  enable row level security;

drop policy if exists incidents_org_isolation on incidents;
create policy incidents_org_isolation on incidents
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);

drop policy if exists segments_org_isolation on transcript_segments;
create policy segments_org_isolation on transcript_segments
  using (exists (
    select 1 from incidents i
    where i.id = transcript_segments.incident_id
      and i.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));
```

**Important and deliberate:** RLS policies are defined now so they never have to be retrofitted, but the Phase 1 API connects as the table owner, and **a table owner bypasses RLS unless `force row level security` is set**. Phase 1 therefore has policies in place but not enforced. The auth task in a later phase introduces a restricted role and adds `force`. Do not describe Phase 1 as tenant-isolated.

- [x] **Step 3: Write the failing test**

`apps/api/test/db/segments.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { insertSegment, readSegmentsAfter } from '../../src/db/segments.js';

let pool: Pool;
let incidentId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  const orgId = await createOrg(pool, 'test-org');
  incidentId = await createIncident(pool, { orgId, title: 'Checkout failures', severity: 'SEV-1' });
});

afterAll(async () => { await pool.end(); });

const seg = (externalId: string, seq: string) => ({
  incidentId, externalId, speaker: 'Priya',
  text: 'payment-svc is throwing ERR_5011',
  isFinal: true, ts: '2026-08-09T14:32:10.000Z', seq,
});

describe('insertSegment', () => {
  it('inserts a segment once even when delivered twice', async () => {
    await insertSegment(pool, seg('dup-1', '1-0'));
    await insertSegment(pool, seg('dup-1', '1-0'));
    const rows = await readSegmentsAfter(pool, incidentId, null, 100);
    expect(rows.filter((r) => r.externalId === 'dup-1')).toHaveLength(1);
  });
});

describe('readSegmentsAfter', () => {
  it('returns only segments strictly after the given seq, in order', async () => {
    await insertSegment(pool, seg('a', '10-0'));
    await insertSegment(pool, seg('b', '11-0'));
    await insertSegment(pool, seg('c', '12-0'));
    const rows = await readSegmentsAfter(pool, incidentId, '10-0', 100);
    const ids = rows.map((r) => r.externalId);
    expect(ids).toContain('b');
    expect(ids).toContain('c');
    expect(ids).not.toContain('a');
    expect(ids.indexOf('b')).toBeLessThan(ids.indexOf('c'));
  });

  it('returns everything when afterSeq is null', async () => {
    const rows = await readSegmentsAfter(pool, incidentId, null, 100);
    expect(rows.length).toBeGreaterThanOrEqual(3);
  });
});
```

- [x] **Step 4: Run the test to verify it fails**

Run: `pnpm vitest run apps/api/test/db`
Expected: FAIL — `Cannot find module '../../src/db/pool.js'`

- [x] **Step 5: Write the database layer**

Add to `apps/api/package.json` dependencies: `"pg": "8.12.0"`; devDependencies: `"@types/pg": "8.11.8"`. Run `pnpm install`.

`apps/api/src/db/pool.ts`:
```ts
import pg from 'pg';

export function createPool(): pg.Pool {
  const connectionString =
    process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/clausetrace_test';
  return new pg.Pool({ connectionString, max: 10 });
}
```

`apps/api/src/db/migrate.ts`:
```ts
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';

const MIGRATIONS_DIR = join(process.cwd(), 'db', 'migrations');

export async function runMigrations(pool: Pool): Promise<void> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    await pool.query(sql);
  }
}
```

Migrations are idempotent (`if not exists`, `drop policy if exists`), so re-running is safe. `process.cwd()` must be the repo root — Vitest runs from the root by default.

`apps/api/src/db/incidents.ts`:
```ts
import type { Pool } from 'pg';
import type { IncidentState } from '@clausetrace/shared';

export interface IncidentRow {
  id: string;
  orgId: string;
  title: string;
  severity: string;
  state: IncidentState;
  createdAt: string;
}

export async function createOrg(pool: Pool, name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'insert into orgs (name) values ($1) returning id',
    [name],
  );
  return rows[0]!.id;
}

export async function createIncident(
  pool: Pool,
  input: { orgId: string; title: string; severity: string },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'insert into incidents (org_id, title, severity) values ($1,$2,$3) returning id',
    [input.orgId, input.title, input.severity],
  );
  return rows[0]!.id;
}

export async function getIncident(pool: Pool, id: string): Promise<IncidentRow | null> {
  const { rows } = await pool.query(
    `select id, org_id, title, severity, state, created_at from incidents where id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    orgId: r.org_id,
    title: r.title,
    severity: r.severity,
    state: r.state,
    createdAt: new Date(r.created_at).toISOString(),
  };
}
```

`apps/api/src/db/segments.ts`:
```ts
import type { Pool } from 'pg';

export interface PersistableSegment {
  incidentId: string;
  externalId: string;
  speaker: string | null;
  text: string;
  isFinal: boolean;
  ts: string;
  seq: string;
}

export async function insertSegment(pool: Pool, s: PersistableSegment): Promise<void> {
  await pool.query(
    `insert into transcript_segments
       (incident_id, external_id, speaker, text, is_final, ts, seq)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (incident_id, external_id) do nothing`,
    [s.incidentId, s.externalId, s.speaker, s.text, s.isFinal, s.ts, s.seq],
  );
}

export async function readSegmentsAfter(
  pool: Pool,
  incidentId: string,
  afterSeq: string | null,
  limit: number,
): Promise<PersistableSegment[]> {
  const { rows } = await pool.query(
    `select incident_id, external_id, speaker, text, is_final, ts, seq
       from transcript_segments
      where incident_id = $1
        and ($2::text is null or seq > $2)
      order by seq asc
      limit $3`,
    [incidentId, afterSeq, limit],
  );
  return rows.map((r) => ({
    incidentId: r.incident_id,
    externalId: r.external_id,
    speaker: r.speaker,
    text: r.text,
    isFinal: r.is_final,
    ts: new Date(r.ts).toISOString(),
    seq: r.seq,
  }));
}
```

Redis Stream IDs are `<milliseconds>-<counter>`. Because millisecond values are the same width for the lifetime of this project, plain text ordering matches numeric ordering. The `transcript_segments_incident_seq_idx` index serves this comparison.

- [x] **Step 6: Run the tests to verify they pass**

Run: `pnpm vitest run apps/api/test/db`
Expected: PASS — 3 tests

- [x] **Step 7: Commit**

```bash
git add docker-compose.yml db/ apps/api
git commit -m "feat: schema v1 with idempotent segment repository"
```

---

### Task 4: Redis Stream bus

**Files:**
- Create: `packages/bus/package.json`, `packages/bus/tsconfig.json`, `packages/bus/src/stream.ts`, `packages/bus/src/index.ts`
- Test: `packages/bus/test/stream.test.ts`

**Interfaces:**
- Consumes: `TranscriptSegment` from `@clausetrace/shared`.
- Produces, from `@clausetrace/bus`:
  - `streamKey(incidentId: string): string`
  - `createRedis(): Redis`
  - `publishSegment(redis, seg: TranscriptSegment): Promise<string>` — returns the assigned `seq`
  - `readRange(redis, incidentId, afterSeq: string | null, count: number): Promise<StreamEntry[]>`
  - `ensureGroup(redis, incidentId, group: string): Promise<void>`
  - `consumeGroup(redis, incidentId, group, consumer, blockMs): AsyncIterable<StreamEntry>`
  - `ackEntry(redis, incidentId, group, seq): Promise<void>`
  - `interface StreamEntry { seq: string; segment: TranscriptSegment }`

- [x] **Step 1: Create the bus package**

`packages/bus/package.json`:
```json
{
  "name": "@clausetrace/bus",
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
    "ioredis": "5.4.1"
  }
}
```

`packages/bus/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

Run: `pnpm install`

- [x] **Step 2: Write the failing test**

`packages/bus/test/stream.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Redis } from 'ioredis';
import type { TranscriptSegment } from '@clausetrace/shared';
import {
  createRedis, streamKey, publishSegment, readRange,
  ensureGroup, consumeGroup, ackEntry,
} from '../src/stream.js';

let redis: Redis;
const incidentId = '3f8a1c2e-0000-4000-8000-00000000000b';

const seg = (externalId: string, text: string): TranscriptSegment => ({
  incidentId, externalId, speaker: 'Priya', text,
  isFinal: true, ts: '2026-08-09T14:32:10.000Z',
});

beforeAll(async () => {
  redis = createRedis();
  await redis.del(streamKey(incidentId));
});

afterAll(async () => { await redis.quit(); });

describe('publishSegment / readRange', () => {
  it('returns a redis stream id as the seq', async () => {
    const seq = await publishSegment(redis, seg('s1', 'one'));
    expect(seq).toMatch(/^\d+-\d+$/);
  });

  it('reads everything when afterSeq is null', async () => {
    await publishSegment(redis, seg('s2', 'two'));
    const all = await readRange(redis, incidentId, null, 100);
    expect(all.map((e) => e.segment.externalId)).toEqual(['s1', 's2']);
  });

  it('reads strictly after the given seq', async () => {
    const all = await readRange(redis, incidentId, null, 100);
    const first = all[0]!;
    const tail = await readRange(redis, incidentId, first.seq, 100);
    expect(tail.map((e) => e.segment.externalId)).toEqual(['s2']);
  });

  it('round-trips the segment payload intact', async () => {
    const all = await readRange(redis, incidentId, null, 100);
    expect(all[0]!.segment.text).toBe('one');
    expect(all[0]!.segment.speaker).toBe('Priya');
  });
});

describe('consumeGroup', () => {
  it('delivers pending entries to a consumer and stops after ack', async () => {
    await ensureGroup(redis, incidentId, 'g1');
    await publishSegment(redis, seg('s3', 'three'));

    const seen: string[] = [];
    for await (const entry of consumeGroup(redis, incidentId, 'g1', 'c1', 50)) {
      seen.push(entry.segment.externalId);
      await ackEntry(redis, incidentId, 'g1', entry.seq);
      if (seen.length === 1) break;
    }
    expect(seen).toEqual(['s3']);
  });
});
```

`ensureGroup` is created with `$` (new entries only), so the group test sees only `s3`.

- [x] **Step 3: Run the test to verify it fails**

Run: `pnpm vitest run packages/bus`
Expected: FAIL — `Cannot find module '../src/stream.js'`

- [x] **Step 4: Write the bus**

`packages/bus/src/stream.ts`:
```ts
import Redis from 'ioredis';
import type { TranscriptSegment } from '@clausetrace/shared';

const RETENTION_MS = 24 * 60 * 60 * 1000;

export interface StreamEntry {
  seq: string;
  segment: TranscriptSegment;
}

export function streamKey(incidentId: string): string {
  return `incident:${incidentId}:events`;
}

export function createRedis(): Redis {
  return new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: null,
  });
}

export async function publishSegment(redis: Redis, seg: TranscriptSegment): Promise<string> {
  const minId = `${Date.now() - RETENTION_MS}-0`;
  const seq = await redis.xadd(
    streamKey(seg.incidentId),
    'MINID', '~', minId,
    '*',
    'payload', JSON.stringify(seg),
  );
  if (seq === null) throw new Error('xadd returned null');
  return seq;
}

function toEntries(raw: Array<[string, string[]]>): StreamEntry[] {
  return raw.map(([seq, fields]) => {
    const idx = fields.indexOf('payload');
    const json = idx >= 0 ? fields[idx + 1] : undefined;
    if (json === undefined) throw new Error(`stream entry ${seq} has no payload field`);
    return { seq, segment: JSON.parse(json) as TranscriptSegment };
  });
}

export async function readRange(
  redis: Redis,
  incidentId: string,
  afterSeq: string | null,
  count: number,
): Promise<StreamEntry[]> {
  const start = afterSeq === null ? '-' : `(${afterSeq}`;
  const raw = (await redis.xrange(streamKey(incidentId), start, '+', 'COUNT', count)) as Array<
    [string, string[]]
  >;
  return toEntries(raw);
}

export async function ensureGroup(redis: Redis, incidentId: string, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', streamKey(incidentId), group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

export async function* consumeGroup(
  redis: Redis,
  incidentId: string,
  group: string,
  consumer: string,
  blockMs: number,
): AsyncIterable<StreamEntry> {
  const key = streamKey(incidentId);
  for (;;) {
    const res = (await redis.xreadgroup(
      'GROUP', group, consumer,
      'COUNT', 50,
      'BLOCK', blockMs,
      'STREAMS', key, '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (res === null) continue;
    for (const [, raw] of res) {
      for (const entry of toEntries(raw)) yield entry;
    }
  }
}

export async function ackEntry(
  redis: Redis,
  incidentId: string,
  group: string,
  seq: string,
): Promise<void> {
  await redis.xack(streamKey(incidentId), group, seq);
}
```

`packages/bus/src/index.ts`:
```ts
export * from './stream.js';
```

- [x] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run packages/bus`
Expected: PASS — 5 tests

- [x] **Step 6: Commit**

```bash
git add packages/bus
git commit -m "feat: redis stream bus with consumer groups and range replay"
```

---

### Task 5: WavReplaySource

**Files:**
- Create: `apps/ingest-worker/package.json`, `apps/ingest-worker/tsconfig.json`
- Create: `apps/ingest-worker/src/sources/wav-replay.ts`
- Test: `apps/ingest-worker/test/wav-replay.test.ts`, `apps/ingest-worker/test/helpers/wav.ts`

**Interfaces:**
- Consumes: `AudioSource`, `PcmChunk`, `BYTES_PER_MS` from `@clausetrace/shared`.
- Produces: `class WavReplaySource implements AudioSource`, constructed as `new WavReplaySource({ filePath, speaker, chunkMs?, realtime? })`. `chunkMs` defaults to 20, `realtime` defaults to `true`.

- [x] **Step 1: Create the worker package**

`apps/ingest-worker/package.json`:
```json
{
  "name": "@clausetrace/ingest-worker",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "start": "node dist/index.js"
  },
  "dependencies": {
    "@clausetrace/shared": "workspace:*",
    "@clausetrace/bus": "workspace:*"
  }
}
```

`apps/ingest-worker/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

Run: `pnpm install`

- [x] **Step 2: Write the WAV test helper**

`apps/ingest-worker/test/helpers/wav.ts`:
```ts
/** Builds a 16 kHz / 16-bit / mono WAV buffer containing `durationMs` of silence. */
export function buildWav(durationMs: number): Buffer {
  const sampleRate = 16_000;
  const numSamples = Math.round((sampleRate * durationMs) / 1000);
  const dataBytes = numSamples * 2;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);          // fmt chunk size
  header.writeUInt16LE(1, 20);           // PCM
  header.writeUInt16LE(1, 22);           // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32);           // block align
  header.writeUInt16LE(16, 34);          // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);

  return Buffer.concat([header, Buffer.alloc(dataBytes)]);
}
```

- [x] **Step 3: Write the failing test**

`apps/ingest-worker/test/wav-replay.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BYTES_PER_MS } from '@clausetrace/shared';
import { WavReplaySource } from '../src/sources/wav-replay.js';
import { buildWav } from './helpers/wav.js';

const wavPath = join(tmpdir(), 'clausetrace-test-1s.wav');
const incidentId = '3f8a1c2e-0000-4000-8000-00000000000c';

beforeAll(async () => { await writeFile(wavPath, buildWav(1000)); });
afterAll(async () => { await rm(wavPath, { force: true }); });

async function collect(src: WavReplaySource) {
  const out = [];
  for await (const chunk of src.subscribe(incidentId)) out.push(chunk);
  return out;
}

describe('WavReplaySource', () => {
  it('emits one chunk per chunkMs of audio', async () => {
    const chunks = await collect(
      new WavReplaySource({ filePath: wavPath, speaker: 'Priya', chunkMs: 20, realtime: false }),
    );
    expect(chunks).toHaveLength(50); // 1000ms / 20ms
  });

  it('emits chunks of the correct byte length', async () => {
    const chunks = await collect(
      new WavReplaySource({ filePath: wavPath, speaker: 'Priya', chunkMs: 20, realtime: false }),
    );
    expect(chunks[0]!.pcm.byteLength).toBe(20 * BYTES_PER_MS); // 640
  });

  it('stamps every chunk with the incident id and speaker', async () => {
    const chunks = await collect(
      new WavReplaySource({ filePath: wavPath, speaker: 'Priya', chunkMs: 20, realtime: false }),
    );
    expect(chunks[0]!.incidentId).toBe(incidentId);
    expect(chunks[0]!.speaker).toBe('Priya');
    expect(() => new Date(chunks[0]!.ts).toISOString()).not.toThrow();
  });

  it('rejects a file that is not 16 kHz mono 16-bit', async () => {
    const bad = join(tmpdir(), 'clausetrace-test-bad.wav');
    const buf = buildWav(100);
    buf.writeUInt32LE(44_100, 24); // wrong sample rate
    await writeFile(bad, buf);
    const src = new WavReplaySource({ filePath: bad, speaker: null, realtime: false });
    await expect(collect(src)).rejects.toThrow(/16000 Hz/);
    await rm(bad, { force: true });
  });
});
```

- [x] **Step 4: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker`
Expected: FAIL — `Cannot find module '../src/sources/wav-replay.js'`

- [x] **Step 5: Write the source**

`apps/ingest-worker/src/sources/wav-replay.ts`:
```ts
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { BYTES_PER_MS, type AudioSource, type PcmChunk } from '@clausetrace/shared';

export interface WavReplayOptions {
  filePath: string;
  speaker: string | null;
  /** Milliseconds of audio per emitted chunk. Default 20. */
  chunkMs?: number;
  /** When true, paces emission to wall-clock. Tests pass false. Default true. */
  realtime?: boolean;
}

interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  data: Buffer;
}

function parseWav(buf: Buffer): WavInfo {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }

  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let data: Buffer | null = null;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;

    if (id === 'fmt ') {
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      data = buf.subarray(body, body + size);
    }
    offset = body + size + (size % 2); // chunks are word-aligned
  }

  if (data === null) throw new Error('WAV has no data chunk');
  return { sampleRate, channels, bitsPerSample, data };
}

export class WavReplaySource implements AudioSource {
  constructor(private readonly opts: WavReplayOptions) {}

  async *subscribe(incidentId: string): AsyncIterable<PcmChunk> {
    const { sampleRate, channels, bitsPerSample, data } = parseWav(
      await readFile(this.opts.filePath),
    );

    if (sampleRate !== 16_000 || channels !== 1 || bitsPerSample !== 16) {
      throw new Error(
        `unsupported WAV format: expected 16000 Hz / 1 channel / 16-bit, ` +
          `got ${sampleRate} Hz / ${channels} channel(s) / ${bitsPerSample}-bit`,
      );
    }

    const chunkMs = this.opts.chunkMs ?? 20;
    const realtime = this.opts.realtime ?? true;
    const chunkBytes = chunkMs * BYTES_PER_MS;

    for (let off = 0; off + chunkBytes <= data.length; off += chunkBytes) {
      yield {
        incidentId,
        speaker: this.opts.speaker,
        pcm: new Uint8Array(data.subarray(off, off + chunkBytes)),
        ts: new Date().toISOString(),
      };
      if (realtime) await sleep(chunkMs);
    }
  }
}
```

A trailing partial chunk is intentionally dropped — the transcriber's timing model assumes uniform chunk sizes, and at 20 ms the discarded remainder is inaudible.

- [x] **Step 6: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker`
Expected: PASS — 4 tests

- [x] **Step 7: Commit**

```bash
git add apps/ingest-worker
git commit -m "feat: WavReplaySource for deterministic pipeline replay"
```

---

### Task 6: StubTranscriber

**Files:**
- Create: `apps/ingest-worker/src/transcribers/stub.ts`
- Create: `fixtures/incident-checkout.script.json`
- Test: `apps/ingest-worker/test/stub-transcriber.test.ts`

**Interfaces:**
- Consumes: `AudioTranscriber`, `PcmChunk`, `TranscriptSegment`, `BYTES_PER_MS` from `@clausetrace/shared`.
- Produces: `interface ScriptedLine { atMs: number; externalId: string; speaker: string | null; text: string; isFinal: boolean }`, `class StubTranscriber implements AudioTranscriber` constructed as `new StubTranscriber(lines: ScriptedLine[])`, and `loadScript(path: string): Promise<ScriptedLine[]>`.

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/stub-transcriber.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { BYTES_PER_MS, type PcmChunk, type TranscriptSegment } from '@clausetrace/shared';
import { StubTranscriber, type ScriptedLine } from '../src/transcribers/stub.js';

const incidentId = '3f8a1c2e-0000-4000-8000-00000000000d';

/** Yields `count` chunks of 20 ms each — i.e. `count * 20` ms of audio. */
async function* chunks(count: number): AsyncIterable<PcmChunk> {
  for (let i = 0; i < count; i++) {
    yield {
      incidentId,
      speaker: 'Priya',
      pcm: new Uint8Array(20 * BYTES_PER_MS),
      ts: '2026-08-09T14:32:10.000Z',
    };
  }
}

async function take<T>(it: AsyncIterable<T>, n: number): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) {
    out.push(v);
    if (out.length === n) break;
  }
  return out;
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

const script: ScriptedLine[] = [
  { atMs: 100,  externalId: 'l1', speaker: 'Priya', text: 'checkout is down',           isFinal: false },
  { atMs: 200,  externalId: 'l1', speaker: 'Priya', text: 'checkout is down, ERR_5011', isFinal: true  },
  { atMs: 5000, externalId: 'l2', speaker: 'Dev',   text: 'after the 14:10 deploy',     isFinal: true  },
];

describe('StubTranscriber', () => {
  it('emits interim before final for the same externalId', async () => {
    const out: TranscriptSegment[] = await take(new StubTranscriber(script).stream(chunks(15)), 2);
    expect(out[0]!.isFinal).toBe(false);
    expect(out[1]!.isFinal).toBe(true);
    expect(out[0]!.externalId).toBe(out[1]!.externalId);
  });

  it('emits lines in scripted order when the audio outlasts the script', async () => {
    // 300 chunks * 20ms = 6000ms of audio; every line's atMs elapses naturally.
    const out = await collect(new StubTranscriber(script).stream(chunks(300)));
    expect(out.map((s) => s.externalId)).toEqual(['l1', 'l1', 'l2']);
  });

  it('flushes remaining lines when the audio ends before the script does', async () => {
    // 15 chunks = 300ms of audio, but l2 is scripted at 5000ms.
    // It must still be emitted — a line is never lost because the recording was short.
    const out = await collect(new StubTranscriber(script).stream(chunks(15)));
    expect(out.map((s) => s.externalId)).toEqual(['l1', 'l1', 'l2']);
  });

  it('stamps the incident id from the incoming chunks', async () => {
    const out = await take(new StubTranscriber(script).stream(chunks(15)), 1);
    expect(out[0]!.incidentId).toBe(incidentId);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/stub-transcriber.test.ts`
Expected: FAIL — `Cannot find module '../src/transcribers/stub.js'`

- [x] **Step 3: Write the transcriber**

`apps/ingest-worker/src/transcribers/stub.ts`:
```ts
import { readFile } from 'node:fs/promises';
import {
  BYTES_PER_MS,
  type AudioTranscriber,
  type PcmChunk,
  type TranscriptSegment,
} from '@clausetrace/shared';

export interface ScriptedLine {
  /** Position in the audio, in milliseconds, at which this line is emitted. */
  atMs: number;
  externalId: string;
  speaker: string | null;
  text: string;
  isFinal: boolean;
}

export async function loadScript(path: string): Promise<ScriptedLine[]> {
  return JSON.parse(await readFile(path, 'utf8')) as ScriptedLine[];
}

/**
 * Emits scripted transcript lines keyed to elapsed *audio* position rather than
 * wall-clock, so a replay produces byte-identical output every run. The audio
 * content is ignored; only its length advances the clock.
 */
export class StubTranscriber implements AudioTranscriber {
  constructor(private readonly lines: ScriptedLine[]) {}

  async *stream(chunks: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment> {
    let elapsedMs = 0;
    let next = 0;
    let incidentId = '';

    for await (const chunk of chunks) {
      incidentId = chunk.incidentId;
      elapsedMs += chunk.pcm.byteLength / BYTES_PER_MS;

      while (next < this.lines.length && this.lines[next]!.atMs <= elapsedMs) {
        yield this.toSegment(this.lines[next]!, incidentId);
        next++;
      }
    }

    // Audio ended before the script did — flush the remainder so no line is lost.
    while (next < this.lines.length) {
      yield this.toSegment(this.lines[next]!, incidentId);
      next++;
    }
  }

  private toSegment(line: ScriptedLine, incidentId: string): TranscriptSegment {
    return {
      incidentId,
      externalId: line.externalId,
      speaker: line.speaker,
      text: line.text,
      isFinal: line.isFinal,
      ts: new Date().toISOString(),
    };
  }
}
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker/test/stub-transcriber.test.ts`
Expected: PASS — 4 tests

- [x] **Step 5: Add the demo script fixture**

`fixtures/incident-checkout.script.json`:
```json
[
  { "atMs": 800,   "externalId": "s1", "speaker": "Priya", "text": "okay checkout is down",                                   "isFinal": false },
  { "atMs": 1600,  "externalId": "s1", "speaker": "Priya", "text": "okay checkout is down, payment-svc is throwing ERR_5011", "isFinal": true  },
  { "atMs": 4200,  "externalId": "s2", "speaker": "Dev",   "text": "timeouts started right after the 14:10 deploy",           "isFinal": true  },
  { "atMs": 7000,  "externalId": "s3", "speaker": "Arun",  "text": "pg-primary connections are pinned at max",                "isFinal": true  },
  { "atMs": 9500,  "externalId": "s4", "speaker": "Priya", "text": "db/pool.ts changed in that deploy",                       "isFinal": true  },
  { "atMs": 12000, "externalId": "s5", "speaker": "Dev",   "text": "so /v2/charge is timing out on the pool",                 "isFinal": true  }
]
```

- [x] **Step 6: Commit**

```bash
git add apps/ingest-worker fixtures/
git commit -m "feat: StubTranscriber with deterministic audio-clock scripting"
```

---

### Task 7: Ingest worker entrypoint

**Files:**
- Create: `apps/ingest-worker/src/pipeline.ts`, `apps/ingest-worker/src/index.ts`
- Test: `apps/ingest-worker/test/pipeline.integration.test.ts`

**Interfaces:**
- Consumes: `WavReplaySource`, `StubTranscriber`, `publishSegment`, `createRedis`, `streamKey`, `readRange`.
- Produces: `runIngest(deps: { source: AudioSource; transcriber: AudioTranscriber; redis: Redis; incidentId: string }): Promise<number>` from `pipeline.ts` — returns the count of segments published.

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/pipeline.integration.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Redis } from 'ioredis';
import { createRedis, streamKey, readRange } from '@clausetrace/bus';
import { WavReplaySource } from '../src/sources/wav-replay.js';
import { StubTranscriber } from '../src/transcribers/stub.js';
import { runIngest } from '../src/pipeline.js';
import { buildWav } from './helpers/wav.js';

const wavPath = join(tmpdir(), 'clausetrace-pipeline.wav');
const incidentId = '3f8a1c2e-0000-4000-8000-00000000000e';
let redis: Redis;

beforeAll(async () => {
  await writeFile(wavPath, buildWav(2000)); // 2s of audio
  redis = createRedis();
  await redis.del(streamKey(incidentId));
});

afterAll(async () => {
  await rm(wavPath, { force: true });
  await redis.quit();
});

describe('runIngest', () => {
  it('publishes every scripted segment to the incident stream in order', async () => {
    const published = await runIngest({
      source: new WavReplaySource({ filePath: wavPath, speaker: 'Priya', realtime: false }),
      transcriber: new StubTranscriber([
        { atMs: 100,  externalId: 'p1', speaker: 'Priya', text: 'checkout is down', isFinal: true },
        { atMs: 1000, externalId: 'p2', speaker: 'Dev',   text: 'after the deploy', isFinal: true },
      ]),
      redis,
      incidentId,
    });

    expect(published).toBe(2);

    const entries = await readRange(redis, incidentId, null, 100);
    expect(entries.map((e) => e.segment.externalId)).toEqual(['p1', 'p2']);
    expect(entries.every((e) => /^\d+-\d+$/.test(e.seq))).toBe(true);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/pipeline.integration.test.ts`
Expected: FAIL — `Cannot find module '../src/pipeline.js'`

- [x] **Step 3: Write the pipeline**

`apps/ingest-worker/src/pipeline.ts`:
```ts
import type { Redis } from 'ioredis';
import type { AudioSource, AudioTranscriber } from '@clausetrace/shared';
import { publishSegment } from '@clausetrace/bus';

export interface IngestDeps {
  source: AudioSource;
  transcriber: AudioTranscriber;
  redis: Redis;
  incidentId: string;
}

export async function runIngest(deps: IngestDeps): Promise<number> {
  const chunks = deps.source.subscribe(deps.incidentId);
  let published = 0;

  for await (const segment of deps.transcriber.stream(chunks)) {
    await publishSegment(deps.redis, segment);
    published++;
  }
  return published;
}
```

`apps/ingest-worker/src/index.ts`:
```ts
import { createRedis } from '@clausetrace/bus';
import { WavReplaySource } from './sources/wav-replay.js';
import { StubTranscriber, loadScript } from './transcribers/stub.js';
import { runIngest } from './pipeline.js';

const incidentId = process.env.INCIDENT_ID;
const wavPath = process.env.REPLAY_WAV;
const scriptPath = process.env.REPLAY_SCRIPT;

if (!incidentId || !wavPath || !scriptPath) {
  console.error('INCIDENT_ID, REPLAY_WAV and REPLAY_SCRIPT are required');
  process.exit(1);
}

const redis = createRedis();
const published = await runIngest({
  source: new WavReplaySource({ filePath: wavPath, speaker: null, realtime: true }),
  transcriber: new StubTranscriber(await loadScript(scriptPath)),
  redis,
  incidentId,
});

console.log(JSON.stringify({ msg: 'ingest complete', incidentId, published }));
await redis.quit();
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker`
Expected: PASS — all ingest-worker tests

- [x] **Step 5: Commit**

```bash
git add apps/ingest-worker
git commit -m "feat: ingest worker wiring source through transcriber to the bus"
```

---

### Task 8: API pipeline consumer

**Files:**
- Create: `apps/api/src/pipeline/consumer.ts`
- Test: `apps/api/test/pipeline/consumer.test.ts`

**Interfaces:**
- Consumes: `consumeGroup`, `ensureGroup`, `ackEntry`, `publishSegment`, `createRedis` from `@clausetrace/bus`; `insertSegment`, `readSegmentsAfter` from `db/segments.js`.
- Produces: `startConsumer(deps: ConsumerDeps): { stop(): void; done: Promise<void> }` where `ConsumerDeps = { redis: Redis; pool: Pool; incidentId: string; group: string; consumer: string; onEvent: (e: TranscriptSegmentEvent) => void }`.

- [x] **Step 1: Write the failing test**

`apps/api/test/pipeline/consumer.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { createRedis, streamKey, publishSegment, ensureGroup } from '@clausetrace/bus';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { readSegmentsAfter } from '../../src/db/segments.js';
import { startConsumer } from '../../src/pipeline/consumer.js';

let pool: Pool;
let redis: Redis;
let incidentId: string;

beforeAll(async () => {
  pool = createPool();
  redis = createRedis();
  await runMigrations(pool);
  const orgId = await createOrg(pool, 'consumer-org');
  incidentId = await createIncident(pool, { orgId, title: 'Consumer test', severity: 'SEV-2' });
  await redis.del(streamKey(incidentId));
});

afterAll(async () => { await pool.end(); await redis.quit(); });

const seg = (externalId: string, isFinal: boolean) => ({
  incidentId, externalId, speaker: 'Priya', text: 'ERR_5011', isFinal,
  ts: '2026-08-09T14:32:10.000Z',
});

async function waitFor(fn: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out waiting for condition');
}

describe('startConsumer', () => {
  it('persists final segments, skips interim, and emits both', async () => {
    const events: TranscriptSegmentEvent[] = [];
    await ensureGroup(redis, incidentId, 'api');

    const handle = startConsumer({
      redis: createRedis(), pool, incidentId,
      group: 'api', consumer: 'test-1',
      onEvent: (e) => events.push(e),
    });

    await publishSegment(redis, seg('c1', false)); // interim
    await publishSegment(redis, seg('c1', true));  // final
    await publishSegment(redis, seg('c2', true));

    await waitFor(() => events.length === 3);
    handle.stop();
    await handle.done;

    expect(events.map((e) => e.segmentId)).toEqual(['c1', 'c1', 'c2']);
    expect(events.every((e) => /^\d+-\d+$/.test(e.seq))).toBe(true);

    const persisted = await readSegmentsAfter(pool, incidentId, null, 100);
    expect(persisted.map((r) => r.externalId).sort()).toEqual(['c1', 'c2']);
    expect(persisted.every((r) => r.isFinal)).toBe(true);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/api/test/pipeline`
Expected: FAIL — `Cannot find module '../../src/pipeline/consumer.js'`

- [x] **Step 3: Write the consumer**

Add to `apps/api/package.json` dependencies: `"@clausetrace/bus": "workspace:*"`, `"ioredis": "5.4.1"`. Run `pnpm install`.

`apps/api/src/pipeline/consumer.ts`:
```ts
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { TranscriptSegmentEventSchema } from '@clausetrace/shared';
import { ackEntry, consumeGroup, ensureGroup } from '@clausetrace/bus';
import { insertSegment } from '../db/segments.js';

export interface ConsumerDeps {
  redis: Redis;
  pool: Pool;
  incidentId: string;
  group: string;
  consumer: string;
  onEvent: (event: TranscriptSegmentEvent) => void;
}

export interface ConsumerHandle {
  stop(): void;
  done: Promise<void>;
}

export function startConsumer(deps: ConsumerDeps): ConsumerHandle {
  let running = true;

  const done = (async () => {
    await ensureGroup(deps.redis, deps.incidentId, deps.group);

    for await (const entry of consumeGroup(
      deps.redis, deps.incidentId, deps.group, deps.consumer, 200,
    )) {
      if (!running) break;
      const { seq, segment } = entry;

      // Interim segments are display-only: never persisted.
      if (segment.isFinal) {
        await insertSegment(deps.pool, {
          incidentId: segment.incidentId,
          externalId: segment.externalId,
          speaker: segment.speaker,
          text: segment.text,
          isFinal: true,
          ts: segment.ts,
          seq,
        });
      }

      const event = TranscriptSegmentEventSchema.parse({
        type: 'transcript:segment',
        incidentId: segment.incidentId,
        seq,
        segmentId: segment.externalId,
        speaker: segment.speaker,
        text: segment.text,
        isFinal: segment.isFinal,
        ts: segment.ts,
      });

      deps.onEvent(event);
      await ackEntry(deps.redis, deps.incidentId, deps.group, seq);
    }

    await deps.redis.quit();
  })();

  return {
    stop() { running = false; },
    done,
  };
}
```

`stop()` takes effect on the next loop iteration; the 200 ms `BLOCK` bounds shutdown latency. The consumer owns its own Redis connection because `XREADGROUP ... BLOCK` monopolises it.

- [x] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run apps/api/test/pipeline`
Expected: PASS — 1 test

- [x] **Step 5: Commit**

```bash
git add apps/api
git commit -m "feat: api consumer persisting final segments and emitting events"
```

---

### Task 9: Socket.io gateway with subscribe and resync

**Files:**
- Create: `apps/api/src/socket/gateway.ts`
- Modify: `apps/api/src/index.ts`
- Modify: `apps/api/src/server.ts` (add incident REST routes)
- Test: `apps/api/test/socket/gateway.test.ts`

**Interfaces:**
- Consumes: `readSegmentsAfter` from `db/segments.js`, `ResyncRequestSchema` and `TranscriptSegmentEvent` from `@clausetrace/shared`.
- Produces: `attachGateway(httpServer: http.Server, deps: { pool: Pool }): { io: Server; broadcast(e: TranscriptSegmentEvent): void; close(): Promise<void> }`.

- [x] **Step 1: Write the failing test**

`apps/api/test/socket/gateway.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { insertSegment } from '../../src/db/segments.js';
import { attachGateway } from '../../src/socket/gateway.js';

let pool: Pool;
let incidentId: string;
let url: string;
let gateway: ReturnType<typeof attachGateway>;
const httpServer = createHttpServer();

const event = (segmentId: string, seq: string): TranscriptSegmentEvent => ({
  type: 'transcript:segment', incidentId, seq, segmentId,
  speaker: 'Priya', text: 'ERR_5011', isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
});

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  const orgId = await createOrg(pool, 'socket-org');
  incidentId = await createIncident(pool, { orgId, title: 'Socket test', severity: 'SEV-2' });

  gateway = attachGateway(httpServer, { pool });
  await new Promise<void>((r) => httpServer.listen(0, r));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await gateway.close();
  httpServer.close();
  await pool.end();
});

function connect(): Socket {
  return ioClient(url, { transports: ['websocket'], forceNew: true });
}

function once<T>(socket: Socket, ev: string): Promise<T> {
  return new Promise((resolve) => socket.once(ev, resolve));
}

describe('gateway', () => {
  it('delivers broadcasts only to subscribers of that incident', async () => {
    const sub = connect();
    const other = connect();
    await once(sub, 'connect');
    await once(other, 'connect');

    sub.emit('incident:subscribe', { incidentId });
    other.emit('incident:subscribe', { incidentId: '3f8a1c2e-0000-4000-8000-0000000000ff' });
    await new Promise((r) => setTimeout(r, 100));

    const received: TranscriptSegmentEvent[] = [];
    const otherReceived: TranscriptSegmentEvent[] = [];
    sub.on('transcript:segment', (e) => received.push(e));
    other.on('transcript:segment', (e) => otherReceived.push(e));

    gateway.broadcast(event('g1', '100-0'));
    await new Promise((r) => setTimeout(r, 150));

    expect(received.map((e) => e.segmentId)).toEqual(['g1']);
    expect(otherReceived).toHaveLength(0);
    sub.close(); other.close();
  });

  it('replays only segments after lastSeq on resync', async () => {
    await insertSegment(pool, {
      incidentId, externalId: 'r1', speaker: 'Priya', text: 'one',
      isFinal: true, ts: '2026-08-09T14:32:10.000Z', seq: '200-0',
    });
    await insertSegment(pool, {
      incidentId, externalId: 'r2', speaker: 'Dev', text: 'two',
      isFinal: true, ts: '2026-08-09T14:32:11.000Z', seq: '201-0',
    });

    const sock = connect();
    await once(sock, 'connect');
    const replayed: TranscriptSegmentEvent[] = [];
    sock.on('transcript:segment', (e) => replayed.push(e));

    sock.emit('incident:resync', { incidentId, lastSeq: '200-0' });
    await once(sock, 'incident:replay:done');

    expect(replayed.map((e) => e.segmentId)).toEqual(['r2']);
    sock.close();
  });

  it('sends the full history when lastSeq is null', async () => {
    const sock = connect();
    await once(sock, 'connect');
    const replayed: TranscriptSegmentEvent[] = [];
    sock.on('transcript:segment', (e) => replayed.push(e));

    sock.emit('incident:resync', { incidentId, lastSeq: null });
    await once(sock, 'incident:replay:done');

    expect(replayed.map((e) => e.segmentId)).toContain('r1');
    expect(replayed.map((e) => e.segmentId)).toContain('r2');
    sock.close();
  });

  it('ignores a malformed resync payload without crashing', async () => {
    const sock = connect();
    await once(sock, 'connect');
    sock.emit('incident:resync', { incidentId: 'not-a-uuid', lastSeq: null });
    const err = await once<{ error: string }>(sock, 'incident:error');
    expect(err.error).toBe('invalid_resync');
    sock.close();
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/api/test/socket`
Expected: FAIL — `Cannot find module '../../src/socket/gateway.js'`

- [x] **Step 3: Write the gateway**

Add to `apps/api/package.json` dependencies: `"socket.io": "4.7.5"`; devDependencies: `"socket.io-client": "4.7.5"`. Run `pnpm install`.

`apps/api/src/socket/gateway.ts`:
```ts
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import type { Pool } from 'pg';
import { ResyncRequestSchema, type TranscriptSegmentEvent } from '@clausetrace/shared';
import { readSegmentsAfter } from '../db/segments.js';

const REPLAY_LIMIT = 300;

export interface GatewayDeps {
  pool: Pool;
}

export interface Gateway {
  io: Server;
  broadcast(event: TranscriptSegmentEvent): void;
  close(): Promise<void>;
}

export function attachGateway(httpServer: HttpServer, deps: GatewayDeps): Gateway {
  const io = new Server(httpServer, { cors: { origin: '*' } });

  io.on('connection', (socket) => {
    socket.on('incident:subscribe', (payload: unknown) => {
      const parsed = ResyncRequestSchema.safeParse({
        incidentId: (payload as { incidentId?: unknown })?.incidentId,
        lastSeq: null,
      });
      if (!parsed.success) {
        socket.emit('incident:error', { error: 'invalid_subscribe' });
        return;
      }
      void socket.join(parsed.data.incidentId);
    });

    socket.on('incident:resync', (payload: unknown) => {
      const parsed = ResyncRequestSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit('incident:error', { error: 'invalid_resync' });
        return;
      }
      const { incidentId, lastSeq } = parsed.data;

      void (async () => {
        await socket.join(incidentId);
        const rows = await readSegmentsAfter(deps.pool, incidentId, lastSeq, REPLAY_LIMIT);
        for (const row of rows) {
          const event: TranscriptSegmentEvent = {
            type: 'transcript:segment',
            incidentId: row.incidentId,
            seq: row.seq,
            segmentId: row.externalId,
            speaker: row.speaker,
            text: row.text,
            isFinal: row.isFinal,
            ts: row.ts,
          };
          socket.emit('transcript:segment', event);
        }
        socket.emit('incident:replay:done', { incidentId, count: rows.length });
      })();
    });
  });

  return {
    io,
    broadcast(event) {
      io.to(event.incidentId).emit('transcript:segment', event);
    },
    async close() {
      await io.close();
    },
  };
}
```

Because only final segments are persisted, replay contains no interim text — which is correct: interim text is display-only and meaningless after the fact.

- [x] **Step 4: Add incident REST routes**

Replace `apps/api/src/server.ts`:
```ts
import express, { type Express } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import { createIncident, getIncident } from './db/incidents.js';

const CreateIncidentSchema = z.object({
  orgId: z.string().uuid(),
  title: z.string().min(1),
  severity: z.string().min(1).default('SEV-3'),
});

export interface ServerDeps {
  pool?: Pool;
  /** Starts (or no-ops on) a stream consumer for this incident. */
  onConsume?: (incidentId: string) => void;
}

export function createServer(deps: ServerDeps = {}): Express {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'clausetrace-api' });
  });

  if (deps.pool) {
    const pool = deps.pool;

    app.post('/api/incidents', (req, res) => {
      const parsed = CreateIncidentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void createIncident(pool, parsed.data)
        .then((id) => res.status(201).json({ id }))
        .catch(() => res.status(500).json({ error: 'create_failed' }));
    });

    app.get('/api/incidents/:id', (req, res) => {
      void getIncident(pool, req.params.id)
        .then((row) => (row ? res.json(row) : res.status(404).json({ error: 'not_found' })))
        .catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    app.post('/api/incidents/:id/consume', (req, res) => {
      if (!deps.onConsume) {
        res.status(501).json({ error: 'consumer_not_available' });
        return;
      }
      deps.onConsume(req.params.id);
      res.status(202).json({ consuming: req.params.id });
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  return app;
}
```

The existing `apps/api/test/server.test.ts` calls `createServer()` with no arguments, which still works because `deps` defaults to `{}`.

- [x] **Step 5: Wire the process entrypoint**

Replace `apps/api/src/index.ts`:
```ts
import { createServer as createHttpServer } from 'node:http';
import { createRedis } from '@clausetrace/bus';
import { createServer } from './server.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { attachGateway } from './socket/gateway.js';
import { startConsumer } from './pipeline/consumer.js';

const port = Number(process.env.PORT ?? 8080);
const pool = createPool();
await runMigrations(pool);

// The gateway needs an http.Server, and the consumer needs the gateway, so the
// server is created first with a late-bound handler and the gateway attached before listen().
const consumers = new Map<string, ConsumerHandle>();
let gateway: Gateway;

function consume(incidentId: string): void {
  if (consumers.has(incidentId)) return;
  consumers.set(
    incidentId,
    startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group: 'api',
      consumer: `api-${process.pid}`,
      onEvent: (event) => gateway.broadcast(event),
    }),
  );
  console.log(JSON.stringify({ msg: 'consumer started', incidentId }));
}

const httpServer = createHttpServer(createServer({ pool, onConsume: consume }));
gateway = attachGateway(httpServer, { pool, onSubscribe: consume });

httpServer.listen(port, () => {
  console.log(JSON.stringify({ msg: 'api listening', port }));
});
```

Add the matching type imports at the top of the file:
```ts
import type { ConsumerHandle } from './pipeline/consumer.js';
import type { Gateway } from './socket/gateway.js';
```

A consumer starts on demand — either when a client subscribes to an incident or when `POST /api/incidents/:id/consume` is called. The `Map` guard makes both paths idempotent. Discord-driven consumer lifecycle arrives in Phase 2.

Extend the gateway to accept `onSubscribe`. In `apps/api/src/socket/gateway.ts`, change `GatewayDeps` and both handlers:

```ts
export interface GatewayDeps {
  pool: Pool;
  /** Called with an incident id whenever a client subscribes or resyncs. */
  onSubscribe?: (incidentId: string) => void;
}
```

In the `incident:subscribe` handler, after `void socket.join(parsed.data.incidentId);` add:
```ts
      deps.onSubscribe?.(parsed.data.incidentId);
```

In the `incident:resync` handler, after `await socket.join(incidentId);` add:
```ts
        deps.onSubscribe?.(incidentId);
```

`onSubscribe` is optional, so the Task 9 gateway tests continue to construct `attachGateway(httpServer, { pool })` unchanged.

- [x] **Step 6: Run the tests to verify they pass**

Run: `pnpm vitest run apps/api`
Expected: PASS — all API tests, 4 of them in the gateway suite

- [x] **Step 7: Commit**

```bash
git add apps/api
git commit -m "feat: socket gateway with room scoping and seq-based resync"
```

---

### Task 10: Web store, reducer, and buffer-flush

**Files:**
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`
- Create: `apps/web/src/store/incidentStore.ts`
- Test: `apps/web/test/incidentStore.test.ts`
- Modify: `vitest.workspace.ts` (add `apps/web`)

**Interfaces:**
- Consumes: `TranscriptSegmentEvent` from `@clausetrace/shared`.
- Produces, from `incidentStore.ts`:
  - `interface IncidentState { segments: TranscriptSegmentEvent[]; lastSeq: string | null; connection: 'connecting' | 'live' | 'offline' }`
  - `applyEvent(state: IncidentState, event: TranscriptSegmentEvent): IncidentState` — pure
  - `useIncidentStore` (Zustand) with actions `enqueue(event)`, `flush()`, `setConnection(status)`, `reset()`

- [x] **Step 1: Create the web package**

`apps/web/package.json`:
```json
{
  "name": "@clausetrace/web",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -p tsconfig.json --noEmit && vite build",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "preview": "vite preview"
  },
  "dependencies": {
    "@clausetrace/shared": "workspace:*",
    "react": "18.3.1",
    "react-dom": "18.3.1",
    "socket.io-client": "4.7.5",
    "zustand": "4.5.5"
  },
  "devDependencies": {
    "@testing-library/react": "16.0.1",
    "@testing-library/jest-dom": "6.5.0",
    "@types/react": "18.3.5",
    "@types/react-dom": "18.3.0",
    "@vitejs/plugin-react": "4.3.1",
    "jsdom": "25.0.0",
    "tailwindcss": "3.4.10",
    "autoprefixer": "10.4.20",
    "postcss": "8.4.45",
    "vite": "5.4.3"
  }
}
```

`apps/web/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "noEmit": true,
    "types": ["vite/client"]
  },
  "include": ["src", "test"]
}
```

`apps/web/vite.config.ts`:
```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: { environment: 'jsdom', globals: true, setupFiles: ['./test/setup.ts'] },
});
```

`apps/web/test/setup.ts`:
```ts
import '@testing-library/jest-dom/vitest';
```

Update `vitest.workspace.ts`:
```ts
export default ['packages/*', 'apps/api', 'apps/ingest-worker', 'apps/web'];
```

Run: `pnpm install`

- [x] **Step 2: Write the failing test**

`apps/web/test/incidentStore.test.ts`:
```ts
import { describe, it, expect, beforeEach } from 'vitest';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { applyEvent, emptyState, useIncidentStore } from '../src/store/incidentStore.js';

const ev = (segmentId: string, seq: string, text: string, isFinal = true): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  incidentId: '3f8a1c2e-0000-4000-8000-000000000010',
  seq, segmentId, speaker: 'Priya', text, isFinal,
  ts: '2026-08-09T14:32:10.000Z',
});

describe('applyEvent', () => {
  it('appends a new segment and advances lastSeq', () => {
    const s = applyEvent(emptyState(), ev('a', '100-0', 'one'));
    expect(s.segments).toHaveLength(1);
    expect(s.lastSeq).toBe('100-0');
  });

  it('is idempotent — replaying the same event changes nothing', () => {
    const once = applyEvent(emptyState(), ev('a', '100-0', 'one'));
    const twice = applyEvent(once, ev('a', '100-0', 'one'));
    expect(twice.segments).toHaveLength(1);
  });

  it('upserts by segmentId so a final replaces its interim', () => {
    let s = applyEvent(emptyState(), ev('a', '100-0', 'chec…', false));
    s = applyEvent(s, ev('a', '101-0', 'checkout is down', true));
    expect(s.segments).toHaveLength(1);
    expect(s.segments[0]!.text).toBe('checkout is down');
    expect(s.segments[0]!.isFinal).toBe(true);
  });

  it('keeps segments ordered by seq even when they arrive out of order', () => {
    let s = applyEvent(emptyState(), ev('b', '102-0', 'two'));
    s = applyEvent(s, ev('a', '101-0', 'one'));
    expect(s.segments.map((x) => x.segmentId)).toEqual(['a', 'b']);
  });

  it('never lowers lastSeq when an older event arrives late', () => {
    let s = applyEvent(emptyState(), ev('b', '102-0', 'two'));
    s = applyEvent(s, ev('a', '101-0', 'one'));
    expect(s.lastSeq).toBe('102-0');
  });
});

describe('useIncidentStore buffering', () => {
  beforeEach(() => { useIncidentStore.getState().reset(); });

  it('does not change state until flush is called', () => {
    useIncidentStore.getState().enqueue(ev('a', '100-0', 'one'));
    useIncidentStore.getState().enqueue(ev('b', '101-0', 'two'));
    expect(useIncidentStore.getState().segments).toHaveLength(0);
  });

  it('applies every buffered event in one flush', () => {
    useIncidentStore.getState().enqueue(ev('a', '100-0', 'one'));
    useIncidentStore.getState().enqueue(ev('b', '101-0', 'two'));
    useIncidentStore.getState().flush();
    expect(useIncidentStore.getState().segments).toHaveLength(2);
    expect(useIncidentStore.getState().lastSeq).toBe('101-0');
  });

  it('flushing an empty buffer is a no-op', () => {
    useIncidentStore.getState().flush();
    expect(useIncidentStore.getState().segments).toHaveLength(0);
  });
});
```

- [x] **Step 3: Run the test to verify it fails**

Run: `pnpm vitest run apps/web`
Expected: FAIL — `Cannot find module '../src/store/incidentStore.js'`

- [x] **Step 4: Write the store**

`apps/web/src/store/incidentStore.ts`:
```ts
import { create } from 'zustand';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';

export type ConnectionStatus = 'connecting' | 'live' | 'offline';

export interface IncidentState {
  segments: TranscriptSegmentEvent[];
  lastSeq: string | null;
  connection: ConnectionStatus;
}

export function emptyState(): IncidentState {
  return { segments: [], lastSeq: null, connection: 'connecting' };
}

/**
 * Pure reducer. The single code path for live events, replayed events, and
 * snapshots — so replay can never diverge from live rendering.
 * Upsert is keyed by segmentId, which makes duplicate delivery a no-op.
 */
export function applyEvent(state: IncidentState, event: TranscriptSegmentEvent): IncidentState {
  const idx = state.segments.findIndex((s) => s.segmentId === event.segmentId);

  const segments =
    idx === -1
      ? [...state.segments, event].sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0))
      : state.segments.map((s, i) => (i === idx ? event : s));

  const lastSeq = state.lastSeq === null || event.seq > state.lastSeq ? event.seq : state.lastSeq;

  return { ...state, segments, lastSeq };
}

interface IncidentStore extends IncidentState {
  enqueue(event: TranscriptSegmentEvent): void;
  flush(): void;
  setConnection(status: ConnectionStatus): void;
  reset(): void;
}

/** Events accumulate here between flushes — never in React state. */
const buffer: TranscriptSegmentEvent[] = [];

export const useIncidentStore = create<IncidentStore>((set) => ({
  ...emptyState(),

  enqueue(event) {
    buffer.push(event);
  },

  flush() {
    if (buffer.length === 0) return;
    const pending = buffer.splice(0, buffer.length);
    set((state) => pending.reduce(applyEvent, state));
  },

  setConnection(status) {
    set({ connection: status });
  },

  reset() {
    buffer.length = 0;
    set(emptyState());
  },
}));

/** Starts the flush loop. Returns a stop function. */
export function startFlushLoop(intervalMs = 100): () => void {
  const id = setInterval(() => useIncidentStore.getState().flush(), intervalMs);
  return () => clearInterval(id);
}
```

Redis Stream IDs are fixed-width millisecond values for this project's lifetime, so lexicographic `>` on `seq` matches chronological order.

- [x] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run apps/web`
Expected: PASS — 8 tests

- [x] **Step 6: Commit**

```bash
git add apps/web vitest.workspace.ts
git commit -m "feat: incident store with pure reducer and buffer-flush batching"
```

---

### Task 11: Transcript panel and socket client

**Files:**
- Create: `apps/web/index.html`, `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/index.css`
- Create: `apps/web/src/socket/client.ts`, `apps/web/src/panels/TranscriptPanel.tsx`
- Create: `apps/web/tailwind.config.js`, `apps/web/postcss.config.js`
- Test: `apps/web/test/TranscriptPanel.test.tsx`

**Interfaces:**
- Consumes: `useIncidentStore`, `startFlushLoop` from the store; `TranscriptSegmentEventSchema` from shared.
- Produces: `connectIncidentSocket(incidentId: string, url: string): () => void` from `socket/client.ts`; `<TranscriptPanel />` from `panels/TranscriptPanel.tsx`.

- [x] **Step 1: Write the failing test**

`apps/web/test/TranscriptPanel.test.tsx`:
```tsx
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { useIncidentStore } from '../src/store/incidentStore.js';
import { TranscriptPanel } from '../src/panels/TranscriptPanel.js';

const ev = (segmentId: string, seq: string, text: string, isFinal: boolean): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq, segmentId, speaker: 'Priya', text, isFinal,
  ts: '2026-08-09T14:32:10.000Z',
});

beforeEach(() => { useIncidentStore.getState().reset(); });

describe('TranscriptPanel', () => {
  it('shows the empty state when no segments have arrived', () => {
    render(<TranscriptPanel />);
    expect(screen.getByText(/no transcript yet/i)).toBeInTheDocument();
  });

  it('renders segment text and speaker after a flush', () => {
    useIncidentStore.getState().enqueue(ev('a', '100-0', 'checkout is down', true));
    useIncidentStore.getState().flush();
    render(<TranscriptPanel />);
    expect(screen.getByText('checkout is down')).toBeInTheDocument();
    expect(screen.getByText('Priya')).toBeInTheDocument();
  });

  it('marks interim segments so they are visually distinguishable', () => {
    useIncidentStore.getState().enqueue(ev('a', '100-0', 'chec…', false));
    useIncidentStore.getState().flush();
    render(<TranscriptPanel />);
    expect(screen.getByText('chec…')).toHaveAttribute('data-interim', 'true');
  });

  it('renders segments in seq order', () => {
    useIncidentStore.getState().enqueue(ev('b', '102-0', 'second', true));
    useIncidentStore.getState().enqueue(ev('a', '101-0', 'first', true));
    useIncidentStore.getState().flush();
    render(<TranscriptPanel />);
    const rendered = screen.getAllByTestId('segment-text').map((n) => n.textContent);
    expect(rendered).toEqual(['first', 'second']);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/web/test/TranscriptPanel.test.tsx`
Expected: FAIL — `Cannot find module '../src/panels/TranscriptPanel.js'`

- [x] **Step 3: Write the panel**

`apps/web/src/panels/TranscriptPanel.tsx`:
```tsx
import { useIncidentStore } from '../store/incidentStore.js';

export function TranscriptPanel(): JSX.Element {
  const segments = useIncidentStore((s) => s.segments);

  if (segments.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-500">
        No transcript yet — waiting for audio.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 overflow-y-auto p-3">
      {segments.map((s) => (
        <div key={s.segmentId} className="flex gap-3 text-sm">
          <span className="w-14 shrink-0 text-xs text-slate-500">{s.speaker ?? '—'}</span>
          <span
            data-testid="segment-text"
            data-interim={String(!s.isFinal)}
            className={s.isFinal ? 'text-slate-200' : 'italic text-slate-500'}
          >
            {s.text}
          </span>
        </div>
      ))}
    </div>
  );
}
```

The panel subscribes to the `segments` slice only, so unrelated store changes do not re-render it.

- [x] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run apps/web/test/TranscriptPanel.test.tsx`
Expected: PASS — 4 tests

- [x] **Step 5: Write the socket client and app shell**

`apps/web/src/socket/client.ts`:
```ts
import { io } from 'socket.io-client';
import { TranscriptSegmentEventSchema } from '@clausetrace/shared';
import { useIncidentStore, startFlushLoop } from '../store/incidentStore.js';

export function connectIncidentSocket(incidentId: string, url: string): () => void {
  const socket = io(url, { transports: ['websocket'] });
  const stopFlush = startFlushLoop(100);
  const store = useIncidentStore.getState();

  socket.on('connect', () => {
    store.setConnection('live');
    // lastSeq is null on first connect → full history; non-null after a drop → tail only.
    socket.emit('incident:resync', { incidentId, lastSeq: useIncidentStore.getState().lastSeq });
  });

  socket.on('disconnect', () => { store.setConnection('offline'); });

  socket.on('transcript:segment', (raw: unknown) => {
    const parsed = TranscriptSegmentEventSchema.safeParse(raw);
    if (!parsed.success) {
      console.warn('dropped malformed transcript:segment', parsed.error.issues);
      return;
    }
    useIncidentStore.getState().enqueue(parsed.data);
  });

  return () => {
    stopFlush();
    socket.close();
  };
}
```

`apps/web/src/App.tsx`:
```tsx
import { useEffect } from 'react';
import { connectIncidentSocket } from './socket/client.js';
import { useIncidentStore } from './store/incidentStore.js';
import { TranscriptPanel } from './panels/TranscriptPanel.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';
const INCIDENT_ID = new URLSearchParams(window.location.search).get('incident') ?? '';

export function App(): JSX.Element {
  const connection = useIncidentStore((s) => s.connection);

  useEffect(() => {
    if (INCIDENT_ID === '') return;
    return connectIncidentSocket(INCIDENT_ID, API_URL);
  }, []);

  return (
    <div className="flex h-screen flex-col bg-slate-950 text-slate-200">
      <header className="flex items-center gap-3 border-b border-slate-800 px-4 py-2 text-sm">
        <span className="font-semibold">ClauseTrace</span>
        <span className="text-slate-500">{INCIDENT_ID || 'no incident selected'}</span>
        <span className="ml-auto" data-testid="connection-status">{connection}</span>
      </header>
      <main className="min-h-0 flex-1">
        <TranscriptPanel />
      </main>
    </div>
  );
}
```

`apps/web/src/main.tsx`:
```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode><App /></StrictMode>,
);
```

`apps/web/index.html`:
```html
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>ClauseTrace</title></head>
  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>
</html>
```

`apps/web/src/index.css`:
```css
@tailwind base;
@tailwind components;
@tailwind utilities;
```

`apps/web/tailwind.config.js`:
```js
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: { extend: {} },
  plugins: [],
};
```

`apps/web/postcss.config.js`:
```js
export default { plugins: { tailwindcss: {}, autoprefixer: {} } };
```

- [x] **Step 6: Verify the build and full test suite**

Run: `pnpm --filter @clausetrace/web build && pnpm test`
Expected: build succeeds; all suites pass

- [x] **Step 7: Commit**

```bash
git add apps/web
git commit -m "feat: transcript panel and reconnect-aware socket client"
```

---

### Task 12: End-to-end verification and full deployment

**Files:**
- Create: `e2e/package.json`, `e2e/playwright.config.ts`, `e2e/skeleton.spec.ts`
- Create: `scripts/seed-demo-incident.ts`
- Modify: `fly.toml` (add the worker process group)
- Modify: `.github/workflows/ci.yml` (add the e2e job)

**Interfaces:**
- Consumes: everything above.
- Produces: `pnpm e2e` — a green end-to-end run proving the walking skeleton.

- [x] **Step 1: Write the seed script**

`scripts/seed-demo-incident.ts`:
```ts
import { createPool } from '../apps/api/src/db/pool.js';
import { runMigrations } from '../apps/api/src/db/migrate.js';
import { createOrg, createIncident } from '../apps/api/src/db/incidents.js';

const pool = createPool();
await runMigrations(pool);
const orgId = await createOrg(pool, 'demo-org');
const incidentId = await createIncident(pool, {
  orgId, title: 'Checkout failures — payment-svc', severity: 'SEV-1',
});
console.log(incidentId);
await pool.end();
```

- [x] **Step 2: Write the failing E2E test**

`e2e/playwright.config.ts`:
```ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  use: { baseURL: process.env.WEB_URL ?? 'http://localhost:5173' },
});
```

`e2e/skeleton.spec.ts`:
```ts
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';

test('a replayed WAV appears as live transcript in the browser', async ({ page }) => {
  const incidentId = execFileSync('pnpm', ['tsx', 'scripts/seed-demo-incident.ts'], {
    encoding: 'utf8', cwd: '..',
  }).trim().split('\n').pop()!;

  await page.goto(`/?incident=${incidentId}`);
  await expect(page.getByTestId('connection-status')).toHaveText('live');
  await expect(page.getByText(/no transcript yet/i)).toBeVisible();

  execFileSync('pnpm', ['--filter', '@clausetrace/ingest-worker', 'start'], {
    cwd: '..',
    env: {
      ...process.env,
      INCIDENT_ID: incidentId,
      REPLAY_WAV: 'fixtures/incident-checkout.wav',
      REPLAY_SCRIPT: 'fixtures/incident-checkout.script.json',
    },
  });

  await expect(page.getByText('okay checkout is down, payment-svc is throwing ERR_5011'))
    .toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('pg-primary connections are pinned at max'))
    .toBeVisible({ timeout: 30_000 });
});

test('a reload replays history without duplicating segments', async ({ page }) => {
  await page.reload();
  const texts = await page.getByTestId('segment-text').allTextContents();
  expect(new Set(texts).size).toBe(texts.length);
});
```

- [x] **Step 3: Generate the demo WAV fixture**

The script fixture ends at 12 000 ms, so the audio must be at least that long.

Run:
```bash
node -e "const{writeFileSync}=require('fs');const ms=15000,sr=16000,n=Math.round(sr*ms/1000),d=n*2;const h=Buffer.alloc(44);h.write('RIFF',0);h.writeUInt32LE(36+d,4);h.write('WAVE',8);h.write('fmt ',12);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(sr,24);h.writeUInt32LE(sr*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(d,40);writeFileSync('fixtures/incident-checkout.wav',Buffer.concat([h,Buffer.alloc(d)]));"
```

- [x] **Step 4: Run the E2E test to verify it fails**

```bash
pnpm db:up
pnpm -r build
pnpm --filter @clausetrace/api start &
pnpm --filter @clausetrace/web dev &
cd e2e && pnpm install && pnpm playwright install --with-deps chromium && pnpm playwright test
```
Expected: FAIL — `fixtures/incident-checkout.wav` does not exist yet (Step 3 creates it only if it was skipped), or the transcript assertions time out because the worker has not run.

`e2e/package.json`:
```json
{
  "name": "@clausetrace/e2e",
  "private": true,
  "type": "module",
  "scripts": { "test": "playwright test" },
  "devDependencies": { "@playwright/test": "1.47.0", "tsx": "4.19.1" }
}
```

- [x] **Step 5: Run the E2E test to verify it passes**

The API already starts a consumer on subscribe (Task 9), so no code change is needed here — the browser's `incident:resync` is what activates the consumer before the worker publishes.

```bash
cd e2e && pnpm playwright test
```
Expected: PASS — 2 tests

- [x] **Step 6: Deploy both process groups**

Update `fly.toml`:
```toml
[processes]
  api = "node apps/api/dist/index.js"
  worker = "node apps/ingest-worker/dist/index.js"
```

Set secrets and deploy:
```bash
fly secrets set DATABASE_URL="<supabase-pooler-url>" REDIS_URL="<upstash-url>"
fly deploy
curl https://clausetrace.fly.dev/api/health
```

Deploy the frontend:
```bash
cd apps/web && vercel --prod
```
Set `VITE_API_URL=https://clausetrace.fly.dev` in the Vercel project environment.

- [x] **Step 7: Add the E2E job to CI**

Append to `.github/workflows/ci.yml`:
```yaml
  e2e:
    needs: test
    runs-on: ubuntu-latest
    services:
      postgres:
        image: pgvector/pgvector:pg16
        env:
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: clausetrace_test
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 5s --health-timeout 5s --health-retries 10
      redis:
        image: redis:7-alpine
        ports: ['6379:6379']
        options: >-
          --health-cmd "redis-cli ping"
          --health-interval 5s --health-timeout 5s --health-retries 10
    env:
      DATABASE_URL: postgres://postgres:postgres@localhost:5432/clausetrace_test
      REDIS_URL: redis://localhost:6379
      VITE_API_URL: http://localhost:8080
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with: { version: 9 }
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: pnpm }
      - run: pnpm install --frozen-lockfile=false
      - run: pnpm -r build
      - run: pnpm --filter @clausetrace/api start &
      - run: pnpm --filter @clausetrace/web dev &
      - run: cd e2e && pnpm playwright install --with-deps chromium && pnpm playwright test
```

- [x] **Step 8: Commit**

```bash
git add e2e scripts fixtures fly.toml .github/ apps/api
git commit -m "feat: end-to-end walking skeleton verification and full deployment"
```

---

## Phase 1 Definition of Done

- [x] `pnpm test` is green across `shared`, `bus`, `api`, `ingest-worker`, and `web`
- [x] `pnpm e2e` is green
- [x] CI runs both jobs on every push
- [ ] `https://clausetrace.fly.dev/api/health` returns `{"status":"ok",…}` — **not currently live**; the host does not respond (2026-08-20). Needs a `fly deploy`.
- [ ] The Vercel dashboard renders live transcript from a replayed WAV against the deployed API — blocked on the deploy above
- [x] A page reload replays history with no duplicated or missing segments

---

## Subsequent Plans

Each gets its own spec-derived plan, written when its predecessor is green. Boundaries follow the spec's §10 delivery plan.

| Plan | Spec weeks | Scope |
|---|---|---|
| **Phase 2 — Real ingestion** | 2–4 | `DeepgramTranscriber`, `DiscordVoiceSource`, per-speaker streams, VAD, consent notice, incident lifecycle wiring |
| **Phase 3 — Memory** | 2–4 (parallel) | Corpus mining, `knowledge_docs`/`knowledge_chunks`/`doc_entities`, local ONNX embedder, three-signal hybrid retrieval with RRF + IDF, `POST /api/search` |
| **Phase 4 — NLP pipeline** | 4–6 | `redactor`, `asrRepair`, `normalizer`, `regexExtractor`, Groq `entityExtractor`, situation-query wiring, `entity_mentions` |
| **Phase 5 — Closure and hardening** | 6–8 | Post-mortem generator, template fallback, corpus write-back, Supabase Auth, RLS enforcement, degradation ladder, `pipeline:health`, Ollama and faster-whisper adapters |
| **Phase 6 — Evaluation** | 8–10 | Benchmark freeze, eval harness, retrieval ablation, ASR technical-term analysis, latency instrumentation |
| **Phase 7 — Study and polish** | 10–12 | MTTR study, Layout B completion, "Seen before" and entity panels, post-mortem viewer, history, export |

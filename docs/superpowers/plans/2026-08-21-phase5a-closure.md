# ClauseTrace AI — Phase 5a: Closure and the Post-mortem Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Closing an incident produces a persisted post-mortem — with or without an LLM — and writes it back to the corpus in the same transaction, so the next incident can retrieve it.

**Architecture:** Closure enqueues a durable job on a Redis stream; the api consumes it, assembles the transcript, entities and matches, generates a post-mortem through Groq with a deterministic template as the fallback path, embeds its chunks, and writes the post-mortem plus an `INCIDENT` knowledge document in one transaction. At-least-once delivery is safe because `postmortems.incident_id` is unique.

**Tech Stack:** TypeScript 5.5, Node 20, Postgres 16 + pgvector, Redis Streams, Zod, Groq via `fetch`, local ONNX embedder, Vitest 2. No new dependencies.

**Source spec:** `docs/superpowers/specs/2026-08-09-clausetrace-design.md` (§4.1, §4.5, §5.3, §5.5)
**Design addendum:** `docs/superpowers/specs/2026-08-21-phase5a-closure-design.md`

## Global Constraints

- **A post-mortem is never absent.** No key, a rate limit, a transport failure, or a reply that fails validation twice all fall through to the template. Coverage is the guarantee; eloquence is not.
- **One transaction.** The post-mortem, its knowledge document, its chunks, its entities and the IDF refresh commit together, or none do. A post-mortem that exists but cannot be retrieved is the state worth preventing.
- **Redelivery produces one post-mortem.** `postmortems.incident_id` is unique and the writer is idempotent.
- **Incident documents are private.** `org_id` is the incident's, not `NULL`; only the mined corpus is globally readable.
- **No test requires a network credential.** The generator is tested against a fake chat-completions server, as the corpus structurer and the entity extractor are.
- TypeScript `strict: true`, no `any`. Zod parse at every boundary.
- Commit after every task. Each task ends green.

## File Structure

| File | Responsibility |
|---|---|
| `db/migrations/006_postmortems.sql` | Create: `postmortems` per §4.5, plus `symptoms` |
| `packages/nlp/src/postmortem/types.ts` | Create: `Postmortem`, `PostmortemInput`, `PostmortemGenerator` |
| `packages/nlp/src/postmortem/template.ts` | Create: `TemplateGenerator` — deterministic, no provider |
| `packages/nlp/src/postmortem/groq.ts` | Create: `GroqPostmortemGenerator` with one repair retry |
| `packages/nlp/src/postmortem/assemble.ts` | Create: `assembleInput` |
| `packages/bus/src/postmortem.ts` | Create: the closure job stream |
| `apps/api/src/db/postmortems.ts` | Create: the closure transaction |
| `apps/api/src/pipeline/closure.ts` | Create: consume → generate → embed → write → emit |
| `apps/api/src/index.ts` | Modify: enqueue on close, start the closure consumer |
| `packages/shared/src/events.ts` | Modify: `postmortem:ready` |

---

### Task 1: The postmortems table

**Files:**
- Create: `db/migrations/006_postmortems.sql`
- Test: `apps/api/test/db/postmortems-schema.test.ts`

**Interfaces:**
- Consumes: `runMigrations`, `createPool`
- Produces: table `postmortems`

- [ ] **Step 1: Write the failing test**

`apps/api/test/db/postmortems-schema.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';

let pool: Pool;
let orgId: string;
const created: string[] = [];

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'postmortem-schema-org');
});
afterAll(async () => {
  await pool.query('delete from incidents where id = any($1::uuid[])', [created]);
  await pool.end();
});

async function incident(): Promise<string> {
  const id = await createIncident(pool, { orgId, title: 'Schema', severity: 'SEV-3' });
  created.push(id);
  return id;
}

const insert = (incidentId: string, generatedBy = 'llm'): Promise<unknown> =>
  pool.query(
    `insert into postmortems
       (incident_id, summary, symptoms, root_cause, resolution, timeline,
        action_items, affected_services, generated_by)
     values ($1,'s','sym','rc','res','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$2)`,
    [incidentId, generatedBy],
  );

describe('postmortems', () => {
  it('stores a post-mortem', async () => {
    const id = await incident();
    await insert(id);
    const { rows } = await pool.query('select symptoms from postmortems where incident_id=$1', [
      id,
    ]);
    expect(rows[0].symptoms).toBe('sym');
  });

  it('holds symptoms separately from the summary, so retrieval can match on it', async () => {
    const { rows } = await pool.query(
      `select column_name from information_schema.columns where table_name='postmortems'`,
    );
    const columns = rows.map((r) => r.column_name);
    expect(columns).toEqual(
      expect.arrayContaining(['summary', 'symptoms', 'root_cause', 'resolution', 'generated_by']),
    );
  });

  it('permits exactly one post-mortem per incident, which is what makes redelivery safe', async () => {
    const id = await incident();
    await insert(id);
    await expect(insert(id)).rejects.toThrow();
  });

  it('records which path produced it', async () => {
    const id = await incident();
    await insert(id, 'template_fallback');
    const { rows } = await pool.query('select generated_by from postmortems where incident_id=$1', [
      id,
    ]);
    expect(rows[0].generated_by).toBe('template_fallback');
  });

  it('cascades when its incident is deleted', async () => {
    const id = await incident();
    await insert(id);
    await pool.query('delete from incidents where id=$1', [id]);
    const { rowCount } = await pool.query('select 1 from postmortems where incident_id=$1', [id]);
    expect(rowCount).toBe(0);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
pnpm db:up
npx vitest run apps/api/test/db/postmortems-schema.test.ts
```
Expected: FAIL — `relation "postmortems" does not exist`.

- [ ] **Step 3: Write the migration**

`db/migrations/006_postmortems.sql`:
```sql
create table if not exists postmortems (
  id                uuid primary key default gen_random_uuid(),
  -- One per incident. This is what makes an at-least-once job safe to redeliver.
  incident_id       uuid not null unique references incidents(id) on delete cascade,
  summary           text not null,
  -- Not in §4.5, added deliberately: knowledge_docs matches on symptoms, and reusing
  -- the summary would put the problem and the fix in one embedding.
  symptoms          text not null,
  root_cause        text not null,
  resolution        text not null,
  timeline          jsonb not null default '[]'::jsonb,
  action_items      jsonb not null default '[]'::jsonb,
  affected_services jsonb not null default '[]'::jsonb,
  -- 'llm' | 'template_fallback', so evaluation can separate the two paths.
  generated_by      text not null,
  generated_at      timestamptz not null default now()
);

create index if not exists postmortems_incident_idx on postmortems (incident_id);

alter table postmortems enable row level security;

drop policy if exists postmortems_org_isolation on postmortems;
create policy postmortems_org_isolation on postmortems
  using (exists (
    select 1 from incidents i
    where i.id = postmortems.incident_id
      and i.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/db/postmortems-schema.test.ts
```
Expected: PASS — 5 tests.

- [ ] **Step 5: Commit**

```bash
git add db/migrations/006_postmortems.sql apps/api/test/db/postmortems-schema.test.ts
git commit -m "feat: postmortems table with its own symptoms field"
```

---

### Task 2: The template generator

**Files:**
- Create: `packages/nlp/src/postmortem/types.ts`, `packages/nlp/src/postmortem/template.ts`
- Modify: `packages/nlp/src/index.ts`
- Test: `packages/nlp/test/postmortem-template.test.ts`

**Interfaces:**
- Consumes: `LiveEntity` from the normaliser
- Produces:
  - `interface PostmortemInput { title: string; severity: string; openedAt: string; closedAt: string; mttrSeconds: number; transcript: Array<{ speaker: string | null; text: string }>; entities: LiveEntity[]; matches: Array<{ title: string; resolution: string }> }`
  - `interface Postmortem { summary: string; symptoms: string; rootCause: string; resolution: string; timeline: Array<{ ts: string; text: string }>; actionItems: string[]; affectedServices: string[] }`
  - `interface PostmortemGenerator { readonly name: 'llm' | 'template_fallback'; generate(input: PostmortemInput): Promise<Postmortem> }`
  - `class TemplateGenerator implements PostmortemGenerator`

- [ ] **Step 1: Write the failing test**

`packages/nlp/test/postmortem-template.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { TemplateGenerator, type PostmortemInput, type LiveEntity } from '../src/index.js';

const entity = (type: LiveEntity['type'], value: string): LiveEntity => ({
  type,
  canonicalValue: value,
  rawValue: value,
  confidence: 1,
  mentions: [],
});

const input = (over: Partial<PostmortemInput> = {}): PostmortemInput => ({
  title: 'Checkout failures',
  severity: 'SEV-1',
  openedAt: '2026-08-21T14:30:00.000Z',
  closedAt: '2026-08-21T15:02:00.000Z',
  mttrSeconds: 1920,
  transcript: [
    { speaker: 'Priya', text: 'checkout is down, payment-svc is throwing ERR_5011' },
    { speaker: 'Sam', text: 'pool is pinned at max, rolling the deploy back' },
    { speaker: 'Priya', text: 'error rate is dropping, we are recovering' },
  ],
  entities: [entity('ERROR_CODE', 'ERR_5011'), entity('SERVICE_NAME', 'payment-svc')],
  matches: [{ title: 'Pool exhaustion', resolution: 'raised the pool ceiling' }],
  ...over,
});

const generator = new TemplateGenerator();

describe('TemplateGenerator', () => {
  it('names itself as the fallback path', () => {
    expect(generator.name).toBe('template_fallback');
  });

  it('fills every required field from a full input', async () => {
    const pm = await generator.generate(input());
    // A post-mortem with an empty field is not coverage.
    expect(pm.summary.length).toBeGreaterThan(0);
    expect(pm.symptoms.length).toBeGreaterThan(0);
    expect(pm.rootCause.length).toBeGreaterThan(0);
    expect(pm.resolution.length).toBeGreaterThan(0);
  });

  it('fills every required field from an empty incident too', async () => {
    const pm = await generator.generate(
      input({ transcript: [], entities: [], matches: [] }),
    );
    expect(pm.summary.length).toBeGreaterThan(0);
    expect(pm.symptoms.length).toBeGreaterThan(0);
    expect(pm.rootCause.length).toBeGreaterThan(0);
    expect(pm.resolution.length).toBeGreaterThan(0);
  });

  it('takes symptoms from the opening of the call, before anyone diagnosed anything', async () => {
    const pm = await generator.generate(input());
    expect(pm.symptoms).toContain('checkout is down');
  });

  it('takes the resolution from the end of the call', async () => {
    const pm = await generator.generate(input());
    expect(pm.resolution).toContain('recovering');
  });

  it('lists the services it saw', async () => {
    const pm = await generator.generate(input());
    expect(pm.affectedServices).toContain('payment-svc');
  });

  it('records the entities and mttr in the summary, so the document is searchable', async () => {
    const pm = await generator.generate(input());
    expect(pm.summary).toContain('ERR_5011');
    expect(pm.summary).toContain('SEV-1');
  });

  it('names the prior incident it matched, since that is what a reader would follow', async () => {
    const pm = await generator.generate(input());
    expect(JSON.stringify(pm)).toContain('Pool exhaustion');
  });

  it('produces a timeline entry per speaker turn', async () => {
    const pm = await generator.generate(input());
    expect(pm.timeline.length).toBeGreaterThan(0);
  });

  it('says plainly that it was generated without a model', async () => {
    const pm = await generator.generate(input());
    // A reader must not mistake a template for an analysis.
    expect(pm.summary.toLowerCase()).toContain('without');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/nlp/test/postmortem-template.test.ts
```
Expected: FAIL — `TemplateGenerator is not exported`.

- [ ] **Step 3: Write the types**

`packages/nlp/src/postmortem/types.ts`:
```typescript
import type { LiveEntity } from '../normalizer.js';

export interface PostmortemInput {
  title: string;
  severity: string;
  openedAt: string;
  closedAt: string;
  mttrSeconds: number;
  /** Finalised segments only, in order. */
  transcript: Array<{ speaker: string | null; text: string }>;
  entities: LiveEntity[];
  matches: Array<{ title: string; resolution: string }>;
}

export interface Postmortem {
  summary: string;
  /** What was observed while it was live. Kept apart from the summary so that
   *  retrieval matches symptoms against symptoms (§4.2). */
  symptoms: string;
  rootCause: string;
  resolution: string;
  timeline: Array<{ ts: string; text: string }>;
  actionItems: string[];
  affectedServices: string[];
}

export interface PostmortemGenerator {
  readonly name: 'llm' | 'template_fallback';
  generate(input: PostmortemInput): Promise<Postmortem>;
}
```

- [ ] **Step 4: Write the template**

`packages/nlp/src/postmortem/template.ts`:
```typescript
import type { Postmortem, PostmortemGenerator, PostmortemInput } from './types.js';

/** Enough opening turns to describe what was seen, before anyone started diagnosing. */
const OPENING_TURNS = 3;
const CLOSING_TURNS = 3;

function turns(input: PostmortemInput, from: 'start' | 'end', count: number): string {
  const lines = input.transcript.map((t) => t.text.trim()).filter((t) => t !== '');
  const slice = from === 'start' ? lines.slice(0, count) : lines.slice(-count);
  return slice.join(' ');
}

/**
 * Deterministic, and never absent. It is less eloquent than a model and it says so —
 * the guarantee this exists to keep is that a closed incident always has a
 * retrievable document, including when a provider is down or unaffordable.
 */
export class TemplateGenerator implements PostmortemGenerator {
  readonly name = 'template_fallback';

  async generate(input: PostmortemInput): Promise<Postmortem> {
    const services = input.entities
      .filter((e) => e.type === 'SERVICE_NAME')
      .map((e) => e.canonicalValue);
    const identifiers = input.entities
      .filter((e) => e.type !== 'SERVICE_NAME')
      .map((e) => e.canonicalValue);

    const minutes = Math.max(1, Math.round(input.mttrSeconds / 60));
    const opening = turns(input, 'start', OPENING_TURNS);
    const closing = turns(input, 'end', CLOSING_TURNS);

    const summary = [
      `${input.severity} incident "${input.title}" ran for about ${minutes} minute(s).`,
      services.length > 0 ? `Services named: ${services.join(', ')}.` : '',
      identifiers.length > 0 ? `Identifiers seen: ${identifiers.join(', ')}.` : '',
      input.matches.length > 0
        ? `Similar prior incidents: ${input.matches.map((m) => m.title).join('; ')}.`
        : '',
      'Assembled from the transcript without a language model.',
    ]
      .filter((part) => part !== '')
      .join(' ');

    return {
      summary,
      symptoms:
        opening === ''
          ? `No transcript was captured for ${input.title}.`
          : `Reported at the start of the call: ${opening}`,
      rootCause:
        identifiers.length > 0
          ? `Not stated in the transcript. Identifiers under discussion: ${identifiers.join(', ')}.`
          : 'Not stated in the transcript.',
      resolution:
        closing === ''
          ? 'No resolution was recorded on the call.'
          : `Recorded at the end of the call: ${closing}`,
      timeline: input.transcript.map((t) => ({
        ts: '',
        text: t.speaker === null ? t.text : `${t.speaker}: ${t.text}`,
      })),
      actionItems:
        input.matches.length > 0
          ? [`Compare with the prior incident "${input.matches[0]?.title ?? ''}".`]
          : [],
      affectedServices: services,
    };
  }
}
```

Add to `packages/nlp/src/index.ts`:
```typescript
export { TemplateGenerator } from './postmortem/template.js';
export type { Postmortem, PostmortemInput, PostmortemGenerator } from './postmortem/types.js';
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
npx vitest run packages/nlp/test/postmortem-template.test.ts
```
Expected: PASS — 10 tests.

- [ ] **Step 6: Commit**

```bash
git add packages/nlp
git commit -m "feat: deterministic post-mortem template, the path that is never absent"
```

---

### Task 3: The Groq generator, and the fallback that wraps it

**Files:**
- Create: `packages/nlp/src/postmortem/groq.ts`, `packages/nlp/src/postmortem/generate.ts`
- Modify: `packages/nlp/src/index.ts`
- Test: `packages/nlp/test/postmortem-groq.test.ts`

**Interfaces:**
- Consumes: `Postmortem`, `PostmortemInput`, `PostmortemGenerator`, `TemplateGenerator` (Task 2); `startGroqServer` (the fake from Phase 4's tests)
- Produces:
  - `class GroqPostmortemGenerator implements PostmortemGenerator` — `new GroqPostmortemGenerator({ apiKey, model?, baseUrl?, fetchImpl? })`
  - `function chooseGenerator(env: NodeJS.ProcessEnv): PostmortemGenerator`
  - `async function generateWithFallback(primary: PostmortemGenerator, input: PostmortemInput): Promise<{ postmortem: Postmortem; generatedBy: 'llm' | 'template_fallback' }>`

- [ ] **Step 1: Write the failing test**

`packages/nlp/test/postmortem-groq.test.ts`:
```typescript
import { describe, it, expect, afterEach } from 'vitest';
import {
  GroqPostmortemGenerator,
  TemplateGenerator,
  chooseGenerator,
  generateWithFallback,
  type PostmortemInput,
} from '../src/index.js';
import { startGroqServer } from './fakes/groq-server.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

const input: PostmortemInput = {
  title: 'Checkout failures',
  severity: 'SEV-1',
  openedAt: '2026-08-21T14:30:00.000Z',
  closedAt: '2026-08-21T15:02:00.000Z',
  mttrSeconds: 1920,
  transcript: [{ speaker: 'Priya', text: 'checkout is down, payment-svc is throwing ERR_5011' }],
  entities: [],
  matches: [],
};

const good = JSON.stringify({
  summary: 'Checkout failed for thirty two minutes.',
  symptoms: 'Checkout returned errors and latency rose.',
  rootCause: 'A deploy halved the connection pool.',
  resolution: 'The deploy was rolled back.',
  timeline: [{ ts: '14:32', text: 'alerts fired' }],
  actionItems: ['Add a pool-size check to the deploy pipeline.'],
  affectedServices: ['payment-svc'],
});

describe('GroqPostmortemGenerator', () => {
  it('returns the model’s post-mortem', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    const pm = await new GroqPostmortemGenerator({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).generate(input);

    expect(pm.rootCause).toBe('A deploy halved the connection pool.');
    expect(pm.symptoms).toBe('Checkout returned errors and latency rose.');
  });

  it('names itself as the llm path', () => {
    expect(new GroqPostmortemGenerator({ apiKey: 'k' }).name).toBe('llm');
  });

  it('retries once when the reply does not validate, and accepts the repair', async () => {
    let call = 0;
    const server = await startGroqServer(() => {
      call += 1;
      return { content: call === 1 ? '{"summary":"only a summary"}' : good };
    });
    close = server.close;

    const pm = await new GroqPostmortemGenerator({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).generate(input);

    expect(call).toBe(2);
    expect(pm.rootCause).toBe('A deploy halved the connection pool.');
  });

  it('tells the model what was wrong when it retries', async () => {
    let call = 0;
    const server = await startGroqServer(() => {
      call += 1;
      return { content: call === 1 ? '{"summary":"only a summary"}' : good };
    });
    close = server.close;

    await new GroqPostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }).generate(input);

    // A bare "try again" wastes the retry; the repair prompt carries the failure.
    expect(server.calls[1]?.userMessage).toMatch(/symptoms|required|invalid/i);
  });

  it('throws after a second invalid reply, so the caller can fall back', async () => {
    const server = await startGroqServer(() => ({ content: '{"summary":"still wrong"}' }));
    close = server.close;

    await expect(
      new GroqPostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }).generate(input),
    ).rejects.toThrow();
  });

  it('sends the transcript and the credential', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new GroqPostmortemGenerator({ apiKey: 'secret', baseUrl: server.baseUrl }).generate(
      input,
    );

    expect(server.calls[0]?.authorization).toBe('Bearer secret');
    expect(server.calls[0]?.userMessage).toContain('ERR_5011');
  });
});

describe('generateWithFallback', () => {
  it('reports the llm path when generation succeeds', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    const result = await generateWithFallback(
      new GroqPostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }),
      input,
    );

    expect(result.generatedBy).toBe('llm');
    expect(result.postmortem.rootCause).toBe('A deploy halved the connection pool.');
  });

  it('falls back on a rate limit rather than failing the closure', async () => {
    const server = await startGroqServer(() => ({ status: 429 }));
    close = server.close;

    const result = await generateWithFallback(
      new GroqPostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }),
      input,
    );

    expect(result.generatedBy).toBe('template_fallback');
    expect(result.postmortem.summary.length).toBeGreaterThan(0);
  });

  it('falls back on a transport failure', async () => {
    const result = await generateWithFallback(
      new GroqPostmortemGenerator({
        apiKey: 'k',
        baseUrl: 'http://127.0.0.1:1',
      }),
      input,
    );

    expect(result.generatedBy).toBe('template_fallback');
  });

  it('falls back when the reply never validates', async () => {
    const server = await startGroqServer(() => ({ content: 'not json at all' }));
    close = server.close;

    const result = await generateWithFallback(
      new GroqPostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }),
      input,
    );

    expect(result.generatedBy).toBe('template_fallback');
  });

  it('uses the template directly when it is the primary', async () => {
    const result = await generateWithFallback(new TemplateGenerator(), input);
    expect(result.generatedBy).toBe('template_fallback');
  });
});

describe('chooseGenerator', () => {
  it('uses the template when no key is configured', () => {
    expect(chooseGenerator({}).name).toBe('template_fallback');
  });

  it('uses the template when the key is empty', () => {
    expect(chooseGenerator({ GROQ_API_KEY: '' }).name).toBe('template_fallback');
  });

  it('uses the llm when a key is present', () => {
    expect(chooseGenerator({ GROQ_API_KEY: 'gsk_x' }).name).toBe('llm');
  });
});
```

- [ ] **Step 2: Copy the fake server into this package's tests**

`packages/nlp/test/fakes/groq-server.ts` already exists from Phase 4 and is reused
unchanged. If it is missing, copy it from `packages/corpus/test/fakes/groq-server.ts`.

- [ ] **Step 3: Run the test to verify it fails**

```bash
npx vitest run packages/nlp/test/postmortem-groq.test.ts
```
Expected: FAIL — `GroqPostmortemGenerator is not exported`.

- [ ] **Step 4: Write the generator**

`packages/nlp/src/postmortem/groq.ts`:
```typescript
import { z } from 'zod';
import type { Postmortem, PostmortemGenerator, PostmortemInput } from './types.js';

const PostmortemSchema = z.object({
  summary: z.string().min(1),
  symptoms: z.string().min(1),
  rootCause: z.string().min(1),
  resolution: z.string().min(1),
  timeline: z.array(z.object({ ts: z.string(), text: z.string() })).default([]),
  actionItems: z.array(z.string()).default([]),
  affectedServices: z.array(z.string()).default([]),
});

const ChatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

const SYSTEM_PROMPT = [
  'You write an incident post-mortem from a war-room transcript.',
  'Reply with a JSON object and nothing else, with keys: summary, symptoms, rootCause,',
  'resolution, timeline (array of {ts,text}), actionItems (array of strings) and',
  'affectedServices (array of strings).',
  'symptoms: only what was observed while the incident was live — not the fix.',
  'rootCause: the underlying cause, or say plainly that the transcript does not state it.',
  'resolution: what actually ended the incident.',
  'Keep technical identifiers exactly as written.',
].join(' ');

/** The transcript can be long; the incident detail is spread through it, so this is generous. */
const MAX_TRANSCRIPT_CHARS = 24000;

export interface GroqPostmortemGeneratorOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

function render(input: PostmortemInput): string {
  const transcript = input.transcript
    .map((t) => (t.speaker === null ? t.text : `${t.speaker}: ${t.text}`))
    .join('\n')
    .slice(0, MAX_TRANSCRIPT_CHARS);

  const entities = input.entities
    .map((e) => `${e.type}=${e.canonicalValue}`)
    .join(', ');
  const matches = input.matches.map((m) => `${m.title}: ${m.resolution}`).join('\n');

  return [
    `Incident: ${input.title} (${input.severity})`,
    `Duration: ${Math.round(input.mttrSeconds / 60)} minutes`,
    entities === '' ? '' : `Entities observed: ${entities}`,
    matches === '' ? '' : `Similar prior incidents:\n${matches}`,
    `Transcript:\n${transcript}`,
  ]
    .filter((part) => part !== '')
    .join('\n\n');
}

export class GroqPostmortemGenerator implements PostmortemGenerator {
  readonly name = 'llm';

  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: GroqPostmortemGeneratorOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model ?? process.env.GROQ_POSTMORTEM_MODEL ?? 'openai/gpt-oss-120b';
    this.baseUrl = opts.baseUrl ?? 'https://api.groq.com/openai/v1';
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /**
   * Throws on failure rather than falling back here: the decision to accept a lesser
   * document belongs to the caller, and `generated_by` has to record which happened.
   */
  async generate(input: PostmortemInput): Promise<Postmortem> {
    const user = render(input);

    const first = await this.ask(user);
    const parsed = PostmortemSchema.safeParse(first);
    if (parsed.success) return parsed.data;

    // One repair attempt, carrying the failure. A bare "try again" wastes the retry.
    const repair = await this.ask(
      `${user}\n\nYour previous reply was rejected: ${parsed.error.message}\nReply again with every required key.`,
    );
    return PostmortemSchema.parse(repair);
  }

  private async ask(user: string): Promise<unknown> {
    const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: user },
        ],
      }),
    });

    if (!res.ok) throw new Error(`groq post-mortem failed: ${res.status}`);
    const envelope = ChatCompletionSchema.parse(await res.json());
    const [choice] = envelope.choices;
    if (choice === undefined) throw new Error('groq returned no choices');

    try {
      return JSON.parse(choice.message.content);
    } catch {
      throw new Error('groq did not return json');
    }
  }
}
```

- [ ] **Step 5: Write the fallback wrapper**

`packages/nlp/src/postmortem/generate.ts`:
```typescript
import { TemplateGenerator } from './template.js';
import { GroqPostmortemGenerator } from './groq.js';
import type { Postmortem, PostmortemGenerator, PostmortemInput } from './types.js';

/**
 * Every failure lands in the same place: no key, a quota refusal, a dead socket, a
 * reply that will not validate twice. Coverage is the guarantee, so the only question
 * this answers is which path produced the document — never whether there is one.
 */
export async function generateWithFallback(
  primary: PostmortemGenerator,
  input: PostmortemInput,
): Promise<{ postmortem: Postmortem; generatedBy: 'llm' | 'template_fallback' }> {
  if (primary.name === 'template_fallback') {
    return { postmortem: await primary.generate(input), generatedBy: 'template_fallback' };
  }

  try {
    return { postmortem: await primary.generate(input), generatedBy: 'llm' };
  } catch {
    return {
      postmortem: await new TemplateGenerator().generate(input),
      generatedBy: 'template_fallback',
    };
  }
}

export function chooseGenerator(env: NodeJS.ProcessEnv): PostmortemGenerator {
  const key = env.GROQ_API_KEY;
  return key === undefined || key === ''
    ? new TemplateGenerator()
    : new GroqPostmortemGenerator({ apiKey: key });
}
```

Add to `packages/nlp/src/index.ts`:
```typescript
export { GroqPostmortemGenerator } from './postmortem/groq.js';
export { generateWithFallback, chooseGenerator } from './postmortem/generate.js';
```

- [ ] **Step 6: Run the test to verify it passes**

```bash
npx vitest run packages/nlp/test/postmortem-groq.test.ts
```
Expected: PASS — 14 tests. No credential is used.

- [ ] **Step 7: Commit**

```bash
git add packages/nlp
git commit -m "feat: groq post-mortem generator with one repair retry and a fallback wrapper"
```

---

### Task 4: Assembling the generator's input

**Files:**
- Create: `packages/nlp/src/postmortem/assemble.ts`
- Modify: `packages/nlp/src/index.ts`
- Test: `packages/nlp/test/postmortem-assemble.test.ts`

**Interfaces:**
- Consumes: `PostmortemInput`, `LiveEntity`
- Produces: `function assembleInput(incident, segments, entities, matches): PostmortemInput` where
  `incident: { title: string; severity: string; createdAt: string; closedAt: string; mttrSeconds: number }`,
  `segments: Array<{ speaker: string | null; text: string; isFinal: boolean }>`,
  `matches: Array<{ title: string; resolution: string }>`

- [ ] **Step 1: Write the failing test**

`packages/nlp/test/postmortem-assemble.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { assembleInput, type LiveEntity } from '../src/index.js';

const incident = {
  title: 'Checkout failures',
  severity: 'SEV-1',
  createdAt: '2026-08-21T14:30:00.000Z',
  closedAt: '2026-08-21T15:02:00.000Z',
  mttrSeconds: 1920,
};

const entity: LiveEntity = {
  type: 'ERROR_CODE',
  canonicalValue: 'ERR_5011',
  rawValue: 'ERR_5011',
  confidence: 1,
  mentions: [],
};

describe('assembleInput', () => {
  it('carries the incident identity through', () => {
    const input = assembleInput(incident, [], [], []);
    expect(input.title).toBe('Checkout failures');
    expect(input.severity).toBe('SEV-1');
    expect(input.mttrSeconds).toBe(1920);
  });

  it('keeps only finalised segments', () => {
    // Interim text is half-heard and often wrong; it is display-only everywhere else
    // in the pipeline and must not end up quoted in a permanent document.
    const input = assembleInput(
      incident,
      [
        { speaker: 'Priya', text: 'checkout is d', isFinal: false },
        { speaker: 'Priya', text: 'checkout is down', isFinal: true },
      ],
      [],
      [],
    );
    expect(input.transcript).toEqual([{ speaker: 'Priya', text: 'checkout is down' }]);
  });

  it('preserves transcript order', () => {
    const input = assembleInput(
      incident,
      [
        { speaker: 'A', text: 'first', isFinal: true },
        { speaker: 'B', text: 'second', isFinal: true },
      ],
      [],
      [],
    );
    expect(input.transcript.map((t) => t.text)).toEqual(['first', 'second']);
  });

  it('carries entities and matches', () => {
    const input = assembleInput(incident, [], [entity], [
      { title: 'Pool exhaustion', resolution: 'raised the ceiling' },
    ]);
    expect(input.entities).toHaveLength(1);
    expect(input.matches[0]?.title).toBe('Pool exhaustion');
  });

  it('handles an incident with no transcript at all', () => {
    const input = assembleInput(incident, [], [], []);
    expect(input.transcript).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/nlp/test/postmortem-assemble.test.ts
```
Expected: FAIL — `assembleInput is not exported`.

- [ ] **Step 3: Write the assembler**

`packages/nlp/src/postmortem/assemble.ts`:
```typescript
import type { LiveEntity } from '../normalizer.js';
import type { PostmortemInput } from './types.js';

export interface ClosedIncident {
  title: string;
  severity: string;
  createdAt: string;
  closedAt: string;
  mttrSeconds: number;
}

/**
 * Interim segments are excluded. They are display-only everywhere else in the
 * pipeline — half-heard and frequently wrong — and must not be quoted in a permanent
 * document that later incidents will retrieve.
 */
export function assembleInput(
  incident: ClosedIncident,
  segments: Array<{ speaker: string | null; text: string; isFinal: boolean }>,
  entities: LiveEntity[],
  matches: Array<{ title: string; resolution: string }>,
): PostmortemInput {
  return {
    title: incident.title,
    severity: incident.severity,
    openedAt: incident.createdAt,
    closedAt: incident.closedAt,
    mttrSeconds: incident.mttrSeconds,
    transcript: segments
      .filter((s) => s.isFinal)
      .map((s) => ({ speaker: s.speaker, text: s.text })),
    entities,
    matches,
  };
}
```

Add to `packages/nlp/src/index.ts`:
```typescript
export { assembleInput } from './postmortem/assemble.js';
export type { ClosedIncident } from './postmortem/assemble.js';
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/nlp/test/postmortem-assemble.test.ts
```
Expected: PASS — 5 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/nlp
git commit -m "feat: assemble the post-mortem input from finalised transcript only"
```

---

### Task 5: The closure job stream

**Files:**
- Create: `packages/bus/src/postmortem.ts`
- Modify: `packages/bus/src/index.ts`
- Test: `packages/bus/test/postmortem.test.ts`

**Interfaces:**
- Consumes: `RedisClient` from `packages/bus/src/stream.js`
- Produces:
  - `POSTMORTEM_STREAM = 'closure:postmortem'`
  - `interface ClosureJob { incidentId: string }`
  - `async function publishClosure(redis, job): Promise<string>`
  - `async function ensureClosureGroup(redis, group): Promise<void>`
  - `async function ackClosure(redis, group, seq): Promise<void>`
  - `async function* consumeClosure(redis, group, consumer, blockMs, shouldContinue?): AsyncIterable<{ seq: string; job: ClosureJob }>`

- [ ] **Step 1: Write the failing test**

`packages/bus/test/postmortem.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createRedis,
  POSTMORTEM_STREAM,
  publishClosure,
  ensureClosureGroup,
  ackClosure,
  consumeClosure,
  type RedisClient,
} from '../src/index.js';

let redis: RedisClient;

beforeAll(async () => {
  redis = createRedis();
  await redis.del(POSTMORTEM_STREAM);
});
afterAll(async () => {
  await redis.quit();
});

async function firstJob(group: string): Promise<{ seq: string; job: { incidentId: string } }> {
  for await (const entry of consumeClosure(redis, group, 'c1', 200)) return entry;
  throw new Error('no entry');
}

describe('the closure job stream', () => {
  it('delivers a published job', async () => {
    await ensureClosureGroup(redis, 'g1');
    await publishClosure(redis, { incidentId: '3f8a1c2e-0000-4000-8000-000000000090' });

    const entry = await firstJob('g1');

    expect(entry.job.incidentId).toBe('3f8a1c2e-0000-4000-8000-000000000090');
    await ackClosure(redis, 'g1', entry.seq);
  }, 20000);

  it('redelivers a job that was never acked, which is what makes the guarantee hold', async () => {
    await ensureClosureGroup(redis, 'g2');
    await publishClosure(redis, { incidentId: '3f8a1c2e-0000-4000-8000-000000000091' });

    const first = await firstJob('g2');
    // Deliberately not acked: simulating a process that died mid-generation.
    const pending = await redis.xpending(POSTMORTEM_STREAM, 'g2');

    expect(first.job.incidentId).toBe('3f8a1c2e-0000-4000-8000-000000000091');
    expect(Number((pending as unknown[])[0])).toBeGreaterThan(0);
    await ackClosure(redis, 'g2', first.seq);
  }, 20000);

  it('drops a malformed payload rather than stopping the consumer', async () => {
    await ensureClosureGroup(redis, 'g3');
    await redis.xadd(POSTMORTEM_STREAM, '*', 'payload', '{"nope":true}');
    await publishClosure(redis, { incidentId: '3f8a1c2e-0000-4000-8000-000000000092' });

    const entry = await firstJob('g3');

    expect(entry.job.incidentId).toBe('3f8a1c2e-0000-4000-8000-000000000092');
    await ackClosure(redis, 'g3', entry.seq);
  }, 20000);

  it('creating a group twice is not an error', async () => {
    await ensureClosureGroup(redis, 'g4');
    await expect(ensureClosureGroup(redis, 'g4')).resolves.toBeUndefined();
  });

  it('rejects a job with no incident id at publish time', async () => {
    await expect(publishClosure(redis, { incidentId: '' })).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
pnpm db:up
npx vitest run packages/bus/test/postmortem.test.ts
```
Expected: FAIL — `POSTMORTEM_STREAM is not exported`.

- [ ] **Step 3: Write the stream**

`packages/bus/src/postmortem.ts`:
```typescript
import { z } from 'zod';
import type { Redis } from 'ioredis';

export const POSTMORTEM_STREAM = 'closure:postmortem';

export const ClosureJobSchema = z.object({
  incidentId: z.string().min(1),
});
export type ClosureJob = z.infer<typeof ClosureJobSchema>;

export interface ClosureEntry {
  seq: string;
  job: ClosureJob;
}

export async function publishClosure(redis: Redis, job: ClosureJob): Promise<string> {
  const valid = ClosureJobSchema.parse(job);
  const seq = await redis.xadd(POSTMORTEM_STREAM, '*', 'payload', JSON.stringify(valid));
  if (seq === null) throw new Error('xadd returned null');
  return seq;
}

export async function ensureClosureGroup(redis: Redis, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', POSTMORTEM_STREAM, group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

export async function ackClosure(redis: Redis, group: string, seq: string): Promise<void> {
  await redis.xack(POSTMORTEM_STREAM, group, seq);
}

/**
 * Mirrors consumeControl's cancellation contract. A job stays pending until it is
 * acked, so a process that dies mid-generation leaves the work to be redelivered —
 * which is the whole reason closure enqueues rather than generating inline.
 */
export async function* consumeClosure(
  redis: Redis,
  group: string,
  consumer: string,
  blockMs: number,
  shouldContinue: () => boolean = () => true,
): AsyncIterable<ClosureEntry> {
  for (;;) {
    if (!shouldContinue()) return;

    const response = (await redis.xreadgroup(
      'GROUP',
      group,
      consumer,
      'COUNT',
      10,
      'BLOCK',
      blockMs,
      'STREAMS',
      POSTMORTEM_STREAM,
      '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (response === null) continue;

    for (const [, entries] of response) {
      for (const [seq, fields] of entries) {
        const raw = fields[1];
        if (raw === undefined) continue;

        const parsed = ClosureJobSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) {
          // A malformed job will never become valid; acking it stops it blocking the
          // group forever, and it is one incident's document rather than the consumer.
          console.warn(JSON.stringify({ msg: 'dropped malformed closure job', seq }));
          await redis.xack(POSTMORTEM_STREAM, group, seq);
          continue;
        }

        yield { seq, job: parsed.data };
      }
    }
  }
}
```

Add to `packages/bus/src/index.ts`:
```typescript
export * from './postmortem.js';
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run packages/bus/test/postmortem.test.ts
```
Expected: PASS — 5 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/bus
git commit -m "feat: durable closure job stream"
```

---

### Task 6: The closure transaction

**Files:**
- Create: `apps/api/src/db/postmortems.ts`
- Test: `apps/api/test/db/postmortems.test.ts`

**Interfaces:**
- Consumes: `Postmortem` (Task 2); `chunkTexts`, `refreshIdf` from `apps/api/src/db/knowledge.js`; `LiveEntity`
- Produces:
  - `interface ClosureWrite { incidentId: string; orgId: string; title: string; postmortem: Postmortem; generatedBy: 'llm' | 'template_fallback'; chunks: Array<{ kind: 'SYMPTOMS' | 'ROOT_CAUSE' | 'RESOLUTION' | 'TIMELINE'; text: string; embedding: Float32Array }>; entities: Array<{ type: LiveEntity['type']; canonicalValue: string }> }`
  - `async function writeClosure(pool: Pool, write: ClosureWrite): Promise<{ postmortemId: string; docId: string; alreadyWritten: boolean }>`
  - `function incidentSourceUrl(incidentId: string): string` — `incident://<id>`

- [ ] **Step 1: Write the failing test**

`apps/api/test/db/postmortems.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import type { Postmortem } from '@clausetrace/nlp';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { writeClosure, incidentSourceUrl } from '../../src/db/postmortems.js';

let pool: Pool;
let orgId: string;
let incidentId: string;

const postmortem: Postmortem = {
  summary: 'Checkout failed for thirty two minutes.',
  symptoms: 'checkout-api returned ERR_5011 and latency climbed',
  rootCause: 'a deploy halved the connection pool',
  resolution: 'the deploy was rolled back and the ceiling raised',
  timeline: [{ ts: '14:32', text: 'alerts fired' }],
  actionItems: ['Add a pool-size check to the deploy pipeline.'],
  affectedServices: ['checkout-api'],
};

const vector = (seed: number): Float32Array =>
  Float32Array.from({ length: 384 }, (_, i) => ((i + seed) % 13) / 13);

function write(over: Partial<Parameters<typeof writeClosure>[1]> = {}) {
  return writeClosure(pool, {
    incidentId,
    orgId,
    title: 'Checkout failures',
    postmortem,
    generatedBy: 'llm',
    chunks: [
      { kind: 'SYMPTOMS', text: postmortem.symptoms, embedding: vector(1) },
      { kind: 'ROOT_CAUSE', text: postmortem.rootCause, embedding: vector(2) },
      { kind: 'RESOLUTION', text: postmortem.resolution, embedding: vector(3) },
    ],
    entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
    ...over,
  });
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'closure-org');
});
afterAll(async () => {
  await pool.query("delete from knowledge_docs where source_url like 'incident://%'");
  await pool.end();
});
beforeEach(async () => {
  incidentId = await createIncident(pool, { orgId, title: 'Closure', severity: 'SEV-1' });
});

describe('writeClosure', () => {
  it('stores the post-mortem', async () => {
    const { postmortemId } = await write();
    const { rows } = await pool.query('select symptoms, generated_by from postmortems where id=$1', [
      postmortemId,
    ]);
    expect(rows[0].symptoms).toBe(postmortem.symptoms);
    expect(rows[0].generated_by).toBe('llm');
  });

  it('writes an INCIDENT knowledge document in the same call', async () => {
    const { docId } = await write();
    const { rows } = await pool.query(
      'select source, symptoms, resolution, source_url, org_id from knowledge_docs where id=$1',
      [docId],
    );
    expect(rows[0].source).toBe('INCIDENT');
    expect(rows[0].symptoms).toBe(postmortem.symptoms);
    expect(rows[0].resolution).toBe(postmortem.resolution);
    expect(rows[0].source_url).toBe(incidentSourceUrl(incidentId));
  });

  it('keeps the incident document private to its organisation', async () => {
    // The mined corpus is globally readable at org_id IS NULL; an incident-derived
    // document must not be.
    const { docId } = await write();
    const { rows } = await pool.query('select org_id from knowledge_docs where id=$1', [docId]);
    expect(rows[0].org_id).toBe(orgId);
  });

  it('stores the chunks with their embeddings', async () => {
    const { docId } = await write();
    const { rows } = await pool.query(
      'select count(*)::int as n from knowledge_chunks where doc_id=$1',
      [docId],
    );
    expect(rows[0].n).toBe(3);
  });

  it('stores the entities and gives them an idf', async () => {
    const { docId } = await write();
    const { rows } = await pool.query(
      'select canonical_value, idf from doc_entities where doc_id=$1',
      [docId],
    );
    expect(rows[0].canonical_value).toBe('ERR_5011');
    expect(Number(rows[0].idf)).toBeGreaterThan(0);
  });

  it('is idempotent: a redelivered job writes one post-mortem, not two', async () => {
    const first = await write();
    const second = await write();
    expect(second.alreadyWritten).toBe(true);
    expect(second.postmortemId).toBe(first.postmortemId);
    const { rows } = await pool.query(
      'select count(*)::int as n from postmortems where incident_id=$1',
      [incidentId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('does not duplicate the knowledge document on redelivery either', async () => {
    await write();
    await write();
    const { rows } = await pool.query(
      'select count(*)::int as n from knowledge_docs where source_url=$1',
      [incidentSourceUrl(incidentId)],
    );
    expect(rows[0].n).toBe(1);
  });

  it('writes nothing at all when part of the write fails', async () => {
    // A post-mortem that exists but cannot be retrieved is the state worth
    // preventing, so the whole thing is one transaction.
    await expect(
      write({ chunks: [{ kind: 'SYMPTOMS', text: 'x', embedding: Float32Array.from([1, 2, 3]) }] }),
    ).rejects.toThrow();

    const { rows } = await pool.query(
      'select count(*)::int as n from postmortems where incident_id=$1',
      [incidentId],
    );
    expect(rows[0].n).toBe(0);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run apps/api/test/db/postmortems.test.ts
```
Expected: FAIL — `Failed to load url ../../src/db/postmortems.js`.

- [ ] **Step 3: Write the transaction**

`apps/api/src/db/postmortems.ts`:
```typescript
import type { Pool } from 'pg';
import type { Postmortem } from '@clausetrace/nlp';
import type { EntityType } from '@clausetrace/extract';

export interface ClosureChunk {
  kind: 'SYMPTOMS' | 'ROOT_CAUSE' | 'RESOLUTION' | 'TIMELINE';
  text: string;
  embedding: Float32Array;
}

export interface ClosureWrite {
  incidentId: string;
  orgId: string;
  title: string;
  postmortem: Postmortem;
  generatedBy: 'llm' | 'template_fallback';
  chunks: ClosureChunk[];
  entities: Array<{ type: EntityType; canonicalValue: string }>;
}

/** Synthetic but honest: knowledge_docs.source_url is unique and drives upsert. */
export function incidentSourceUrl(incidentId: string): string {
  return `incident://${incidentId}`;
}

/**
 * One transaction. A closed incident is retrievable by the next one, or it is not
 * stored at all — the state worth preventing is a post-mortem that exists while being
 * unfindable, because nothing downstream would report it.
 *
 * Idempotent, because the job stream is at-least-once: a second delivery finds the
 * post-mortem already there and returns it.
 */
export async function writeClosure(
  pool: Pool,
  write: ClosureWrite,
): Promise<{ postmortemId: string; docId: string; alreadyWritten: boolean }> {
  const client = await pool.connect();

  try {
    await client.query('begin');

    const existing = await client.query(
      `select p.id as postmortem_id, d.id as doc_id
         from postmortems p
         left join knowledge_docs d on d.source_url = $2
        where p.incident_id = $1`,
      [write.incidentId, incidentSourceUrl(write.incidentId)],
    );
    const already = existing.rows[0];
    if (already !== undefined) {
      await client.query('commit');
      return {
        postmortemId: already.postmortem_id as string,
        docId: (already.doc_id ?? '') as string,
        alreadyWritten: true,
      };
    }

    const pm = await client.query(
      `insert into postmortems
         (incident_id, summary, symptoms, root_cause, resolution, timeline,
          action_items, affected_services, generated_by)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9)
       returning id`,
      [
        write.incidentId,
        write.postmortem.summary,
        write.postmortem.symptoms,
        write.postmortem.rootCause,
        write.postmortem.resolution,
        JSON.stringify(write.postmortem.timeline),
        JSON.stringify(write.postmortem.actionItems),
        JSON.stringify(write.postmortem.affectedServices),
        write.generatedBy,
      ],
    );

    const doc = await client.query(
      `insert into knowledge_docs
         (org_id, source, title, symptoms, root_cause, resolution, timeline,
          affected_services, source_url, content_hash, incident_id)
       values ($1,'INCIDENT',$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)
       returning id`,
      [
        write.orgId,
        write.title,
        write.postmortem.symptoms,
        write.postmortem.rootCause,
        write.postmortem.resolution,
        JSON.stringify(write.postmortem.timeline),
        JSON.stringify(write.postmortem.affectedServices),
        incidentSourceUrl(write.incidentId),
        write.incidentId,
        write.incidentId,
      ],
    );
    const docId = doc.rows[0].id as string;

    for (const chunk of write.chunks) {
      await client.query(
        `insert into knowledge_chunks (doc_id, kind, text, embedding)
         values ($1,$2,$3,$4::vector)`,
        [docId, chunk.kind, chunk.text, `[${Array.from(chunk.embedding).join(',')}]`],
      );
    }

    for (const entity of write.entities) {
      await client.query(
        `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1,$2,$3,0)
         on conflict (doc_id, type, canonical_value) do nothing`,
        [docId, entity.type, entity.canonicalValue],
      );
    }

    // Refreshed inside the transaction: the new document changes every term's
    // document frequency, and a half-updated IDF would mis-rank until the next write.
    await client.query(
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

    await client.query('commit');
    return { postmortemId: pm.rows[0].id as string, docId, alreadyWritten: false };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/db/postmortems.test.ts
```
Expected: PASS — 8 tests. The rollback test relies on a 3-dimension vector being
rejected by the `vector(384)` column.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/postmortems.ts apps/api/test/db/postmortems.test.ts
git commit -m "feat: closure transaction writing post-mortem and corpus document together"
```

---

### Task 7: The closure pipeline, and the loop closing

**Files:**
- Create: `apps/api/src/pipeline/closure.ts`
- Modify: `packages/shared/src/events.ts`, `apps/api/src/index.ts`
- Test: `packages/shared/test/events.test.ts`, `apps/api/test/pipeline/closure.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–6
- Produces:
  - `PostmortemReadyEventSchema` — `{ type: 'postmortem:ready'; incidentId; seq; postmortemId }`
  - `function startClosureConsumer(deps: ClosureDeps): { stop(): void; done: Promise<void> }`
  - `async function runClosure(deps: ClosureDeps, incidentId: string): Promise<void>`

- [ ] **Step 1: Add the event to the shared union**

Append to `packages/shared/test/events.test.ts`:
```typescript
describe('PostmortemReadyEventSchema', () => {
  const ready = {
    type: 'postmortem:ready',
    incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
    seq: '1718040000900-0',
    postmortemId: '9f8a1c2e-0000-4000-8000-0000000000aa',
  };

  it('accepts a ready notice', () => {
    expect(PostmortemReadyEventSchema.parse(ready).postmortemId).toBe(ready.postmortemId);
  });

  it('is part of the server event union', () => {
    expect(ServerEventSchema.parse(ready).type).toBe('postmortem:ready');
  });

  it('rejects one with no post-mortem id', () => {
    expect(() => PostmortemReadyEventSchema.parse({ ...ready, postmortemId: '' })).toThrow();
  });
});
```
Add `PostmortemReadyEventSchema` to that file's import list, then in
`packages/shared/src/events.ts`:
```typescript
export const PostmortemReadyEventSchema = z.object({
  type: z.literal('postmortem:ready'),
  incidentId: z.string().uuid(),
  seq: z.string().min(1),
  postmortemId: z.string().min(1),
});
export type PostmortemReadyEvent = z.infer<typeof PostmortemReadyEventSchema>;
```
and add it to `ServerEventSchema`'s union list.

```bash
npx vitest run packages/shared/test/events.test.ts
```
Expected: PASS.

- [ ] **Step 2: Write the failing closure test**

`apps/api/test/pipeline/closure.test.ts`:
```typescript
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import type { ServerEvent } from '@clausetrace/shared';
import { TemplateGenerator } from '@clausetrace/nlp';
import { loadEmbedder } from '@clausetrace/embed';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident, closeIncident } from '../../src/db/incidents.js';
import { insertSegment } from '../../src/db/segments.js';
import { runClosure } from '../../src/pipeline/closure.js';
import { search } from '../../src/retrieval/search.js';

let pool: Pool;
let orgId: string;
let incidentId: string;
let emitted: ServerEvent[];
let embedder: Awaited<ReturnType<typeof loadEmbedder>>;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'closure-pipeline-org');
  embedder = await loadEmbedder();
}, 120000);
afterAll(async () => {
  await pool.query("delete from knowledge_docs where source_url like 'incident://%'");
  await pool.end();
});
beforeEach(async () => {
  emitted = [];
  incidentId = await createIncident(pool, {
    orgId,
    title: 'Checkout failures — payment-svc',
    severity: 'SEV-1',
  });
  await insertSegment(pool, {
    incidentId,
    externalId: 'c-1',
    speaker: 'Priya',
    text: 'checkout is down, payment-svc is throwing ERR_5011 and the pool is exhausted',
    isFinal: true,
    ts: new Date().toISOString(),
    seq: '1-0',
  });
  await closeIncident(pool, incidentId);
});

const deps = () => ({
  pool,
  embedder,
  generator: new TemplateGenerator(),
  search: async () => [],
  emit: (event: ServerEvent) => emitted.push(event),
});

describe('runClosure', () => {
  it('writes a post-mortem even with no model available', async () => {
    await runClosure(deps(), incidentId);
    const { rows } = await pool.query(
      'select generated_by from postmortems where incident_id=$1',
      [incidentId],
    );
    expect(rows[0].generated_by).toBe('template_fallback');
  }, 60000);

  it('announces that the post-mortem is ready', async () => {
    await runClosure(deps(), incidentId);
    const ready = emitted.find((e) => e.type === 'postmortem:ready');
    expect(ready).toBeDefined();
  }, 60000);

  it('makes the closed incident retrievable by a later search', async () => {
    // Acceptance criterion 6, and the reason the corpus compounds. If the write-back
    // ever breaks, this is the test that says so.
    await runClosure(deps(), incidentId);

    const matches = await search(
      { pool, embedder },
      {
        situationText: 'checkout is down and payment-svc connections are exhausted',
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
        limit: 20,
      },
    );

    expect(matches.some((m) => m.sourceUrl === `incident://${incidentId}`)).toBe(true);
  }, 60000);

  it('is safe to run twice, because the job stream is at-least-once', async () => {
    await runClosure(deps(), incidentId);
    await runClosure(deps(), incidentId);
    const { rows } = await pool.query(
      'select count(*)::int as n from postmortems where incident_id=$1',
      [incidentId],
    );
    expect(rows[0].n).toBe(1);
  }, 60000);

  it('does nothing for an incident that does not exist', async () => {
    await expect(
      runClosure(deps(), '3f8a1c2e-0000-4000-8000-0000000000ff'),
    ).resolves.toBeUndefined();
  }, 30000);
});
```

- [ ] **Step 3: Run the test to verify it fails**

```bash
pnpm models
npx vitest run apps/api/test/pipeline/closure.test.ts
```
Expected: FAIL — `Failed to load url ../../src/pipeline/closure.js`.

- [ ] **Step 4: Write the pipeline**

`apps/api/src/pipeline/closure.ts`:
```typescript
import type { Pool } from 'pg';
import type { ServerEvent } from '@clausetrace/shared';
import {
  assembleInput,
  generateWithFallback,
  type PostmortemGenerator,
} from '@clausetrace/nlp';
import { extractEntities } from '@clausetrace/extract';
import {
  ackClosure,
  consumeClosure,
  ensureClosureGroup,
  type RedisClient,
} from '@clausetrace/bus';
import type { Match, SearchRequest } from '../retrieval/search.js';
import { readSegmentsAfter } from '../db/segments.js';
import { activeEntities } from '../db/entities.js';
import { writeClosure, type ClosureChunk } from '../db/postmortems.js';

const TRANSCRIPT_LIMIT = 2000;

export interface ClosureDeps {
  pool: Pool;
  embedder: { embed(text: string): Promise<Float32Array> };
  generator: PostmortemGenerator;
  search: (req: SearchRequest) => Promise<Match[]>;
  emit: (event: ServerEvent) => void;
  onError?: (err: unknown) => void;
}

export async function runClosure(deps: ClosureDeps, incidentId: string): Promise<void> {
  const incident = await deps.pool.query(
    `select title, severity, created_at, closed_at, mttr_seconds, org_id
       from incidents where id = $1`,
    [incidentId],
  );
  const row = incident.rows[0];
  if (row === undefined) return;

  const segments = await readSegmentsAfter(deps.pool, incidentId, null, TRANSCRIPT_LIMIT);
  const entities = await activeEntities(deps.pool, incidentId);
  const matches = await deps.search({
    situationText: segments.map((s) => s.text).join(' '),
    entities: entities.map((e) => ({ type: e.type, canonicalValue: e.canonicalValue })),
    limit: 5,
  });

  const input = assembleInput(
    {
      title: row.title as string,
      severity: row.severity as string,
      createdAt: new Date(row.created_at).toISOString(),
      closedAt: new Date(row.closed_at ?? Date.now()).toISOString(),
      mttrSeconds: Number(row.mttr_seconds ?? 0),
    },
    segments,
    entities,
    matches.map((m) => ({ title: m.title, resolution: m.resolution })),
  );

  const { postmortem, generatedBy } = await generateWithFallback(deps.generator, input);

  // Embedding happens before the transaction: it is a local model call, not SQL, and
  // holding a transaction open across it would pin a connection for no reason.
  const texts: Array<{ kind: ClosureChunk['kind']; text: string }> = [
    { kind: 'SYMPTOMS', text: postmortem.symptoms },
    { kind: 'ROOT_CAUSE', text: postmortem.rootCause },
    { kind: 'RESOLUTION', text: postmortem.resolution },
  ];
  const chunks: ClosureChunk[] = [];
  for (const chunk of texts) {
    chunks.push({ ...chunk, embedding: await deps.embedder.embed(chunk.text) });
  }

  const identifiers = extractEntities(
    [postmortem.symptoms, postmortem.rootCause, postmortem.resolution].join(' '),
  ).map((e) => ({ type: e.type, canonicalValue: e.canonicalValue }));

  const { postmortemId } = await writeClosure(deps.pool, {
    incidentId,
    orgId: row.org_id as string,
    title: row.title as string,
    postmortem,
    generatedBy,
    chunks,
    entities: identifiers,
  });

  deps.emit({
    type: 'postmortem:ready',
    incidentId,
    seq: `${Date.now()}-0`,
    postmortemId,
  });
}

export function startClosureConsumer(
  deps: ClosureDeps & { redis: RedisClient; group: string; consumer: string },
): { stop(): void; done: Promise<void> } {
  let running = true;

  const done = (async () => {
    await ensureClosureGroup(deps.redis, deps.group);

    for await (const entry of consumeClosure(
      deps.redis,
      deps.group,
      deps.consumer,
      200,
      () => running,
    )) {
      try {
        await runClosure(deps, entry.job.incidentId);
        await ackClosure(deps.redis, deps.group, entry.seq);
      } catch (err: unknown) {
        // Deliberately not acked: the job stays pending and is redelivered, which is
        // the guarantee that a closed incident always ends up documented.
        if (deps.onError) deps.onError(err);
        else console.error(JSON.stringify({ msg: 'closure failed', incidentId: entry.job.incidentId }), err);
      }
    }

    await deps.redis.quit();
  })().catch((err: unknown) => {
    if (deps.onError) deps.onError(err);
    else console.error(JSON.stringify({ msg: 'closure consumer failed' }), err);
  });

  return {
    stop() {
      running = false;
    },
    done,
  };
}
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
npx vitest run apps/api/test/pipeline/closure.test.ts
```
Expected: PASS — 5 tests, including the retrievability test.

- [ ] **Step 6: Enqueue on close and start the consumer**

In `apps/api/src/index.ts`, import and wire:
```typescript
import { publishClosure } from '@clausetrace/bus';
import { chooseGenerator } from '@clausetrace/nlp';
import { startClosureConsumer } from './pipeline/closure.js';

const postmortemGenerator = chooseGenerator(process.env);

const closure = startClosureConsumer({
  redis: createRedis(),
  group: 'closure',
  consumer: `api-${process.pid}`,
  pool,
  embedder,
  generator: postmortemGenerator,
  search: (req) => search({ pool, embedder }, req),
  emit: (event) => gateway.broadcast(event),
});
```
and in the existing `onIncidentClosed` handler, alongside the `leave` publish:
```typescript
      void publishClosure(controlRedis, { incidentId }).catch((err: unknown) =>
        console.error(JSON.stringify({ msg: 'closure enqueue failed', incidentId }), err),
      );
```
Add `closure.stop()` wherever the process handles shutdown, if such a handler exists;
otherwise leave it running for the process lifetime as the consumers already do.

- [ ] **Step 7: Verify the whole suite**

```bash
pnpm db:up
pnpm -r build
pnpm typecheck
pnpm test
```
Expected: PASS — every package.

- [ ] **Step 8: Verify end to end**

```bash
pnpm models
node apps/api/dist/index.js &
pnpm --filter @clausetrace/web dev --port 5173 &
pnpm e2e
```
Expected: PASS. The skeleton tests are unaffected; closure runs only when an incident
is closed, which the e2e does not do.

- [ ] **Step 9: Commit**

```bash
git add apps/api packages/shared
git commit -m "feat: closure pipeline writing a retrievable post-mortem on every close"
```

---

## Phase 5a Definition of Done

- [ ] Closing an incident produces a persisted post-mortem, with or without a provider
- [ ] `generated_by` distinguishes the LLM path from the template path
- [ ] The post-mortem is written to `knowledge_docs` in the same transaction, with the
      incident's `org_id` and an `incident://` provenance url
- [ ] A subsequent search retrieves it — asserted end to end
- [ ] Redelivery of a closure job produces exactly one post-mortem
- [ ] `postmortem:ready` reaches the browser
- [ ] `pnpm test` and `pnpm e2e` green; no test requires a credential

---

## Subsequent Plans

| Plan | Scope |
|---|---|
| **5b — Auth and tenancy** | Supabase Auth, a restricted database role, RLS `FORCE` so the policies already written actually bite, org scoping end to end |
| **5c — Degradation ladder** | Ollama and faster-whisper adapters, `pipeline:health` for every stage, the demo-day fallback ladder |
| **5d — State transitions** | `PATCH /api/incidents/:id/state`, `state_transitions`, the interactive stepper, and the advisory `stateSuggester` |
| **Phase 6 — Evaluation** | Benchmark freeze, eval harness over `packages/nlp`, the retrieval ablation, latency instrumentation |

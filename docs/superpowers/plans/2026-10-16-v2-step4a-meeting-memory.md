# v2 Step 4a — Every Meeting Becomes Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Closing any meeting writes it into the team's memory, as a summary and as one memory per decision. Later meetings get those memories back as cards that say what was decided, when, and why each one matched. Cards are scoped to the team and never point back at the meeting itself.

**Architecture:**
- **Closure branches on the meeting's playbook.** Incidents keep the post-mortem path. Other types get an LLM summary (with a template fallback) stored in `meeting_summaries`, and the summary is written to `knowledge_docs` as a `MEETING` document with a `SUMMARY` chunk.
- **Every type writes its decisions** as separate `DECISION` documents.
- **Retrieval takes a scope:** the org, the meeting to exclude, and the allowed sources (from the playbook's `memoryKinds`). The arms filter on it.
- **The dashboard** shows real dates, a readable "why", and decision cards, and opens the summary when a non-incident meeting closes.

**Tech Stack:** TypeScript, Postgres 16 + pgvector, vitest, React.

**Spec:** `docs/superpowers/specs/2026-10-15-team-memory-copilot-design.md` §4.1 (memory hub, summariser), §5 (`summaries`, `knowledge_docs` kinds), §6 steps 5 and 8.

## Global Constraints

- Playbook `memoryKinds` map to `knowledge_docs.source`:
  - `corpus` → `MINED_PUBLIC`, `SYNTHETIC`, `AUTHORED`
  - `meeting` → `MEETING`
  - `decision` → `DECISION`
  - `document` → no source yet (document upload is Tier 3)
- **Scope:** a document is visible to a meeting when `org_id is null` (the public corpus) or `org_id` = the meeting's org. A meeting's own documents never match it.
- **No scope given** (the `/api/search` endpoint, the eval harness): retrieval behaves exactly as today.
- **Idempotent writes:** summary and decision writes do nothing on a second run, because the closure stream is at-least-once. Decision documents are keyed by `decision://<meetingId>/<index>`.
- **Ordering:** the closure job is published only after the final notes flush and `saveOutcomes`, so it reads the last notes.
- **Incident-only signals:** lifecycle suggestions (`state:suggested`) are emitted only for incident meetings.
- **Migration 012** only adds enum values; it must not use them in the same file, because each migration file runs as one transaction.
- **Deviations from spec §5:**
  - **Kept, not renamed:** `postmortems` stays, and incidents keep it. Other types get `meeting_summaries`.
  - **Deferred:** the cross-encoder reranker moves to the evaluation step, where its gain can be measured.
- **Run tests** from the repo root, with `pnpm db:up` first and `pnpm -r build` before any run that crosses packages.

## File map

| File | Status | Responsibility |
|---|---|---|
| `db/migrations/012_memory.sql` | create | enum values, `meeting_summaries` |
| `apps/api/src/db/memory.ts` + `test/db/memory.test.ts` | create | `writeSummary`, `readSummary`, `writeDecisionDocs`, `refreshIdf` |
| `apps/api/src/db/postmortems.ts` | modify | use `refreshIdf` |
| `apps/api/src/pipeline/summary.ts` + test | create | LLM summary + template |
| `packages/shared/src/events.ts` (+ test) | modify | `summary:ready`; `DECISION` match source |
| `apps/api/src/pipeline/closure.ts` + test | modify | branch by type; decision write-back |
| `apps/api/src/server.ts` + `test/meetings-endpoint.test.ts` | modify | `GET /api/meetings/:id/summary` |
| `apps/api/src/retrieval/{arms,search}.ts` + `test/retrieval/scope.test.ts` | modify/create | scope filters, new chunk kinds, richer `Match` |
| `apps/api/src/pipeline/enrich.ts` + test | modify | scope, real date and root cause, incident-only suggestions |
| `apps/api/src/index.ts` | modify | wiring and close ordering |
| `apps/web/src/store/meetingStore.ts`, `api.ts`, `components/MeetingHeader.tsx`, `components/SummaryDialog.tsx`, `panels/NotesSections.tsx`, `panels/NotesPanel.tsx`, `panels/MatchesPanel.tsx` (+ tests) | modify/create | summary viewing, match cards |

---

### Task 1: Memory storage

**Files:** create `db/migrations/012_memory.sql`, `apps/api/src/db/memory.ts`, `apps/api/test/db/memory.test.ts`; modify `apps/api/src/db/postmortems.ts`.

**Interfaces — Produces:**

```ts
export interface MemoryChunk { kind: 'SUMMARY' | 'DECISION'; text: string; embedding: Float32Array }
export function decisionSourceUrl(meetingId: string, index: number): string;  // decision://<id>/<index>
export async function refreshIdf(client: PoolClient): Promise<void>;
export async function writeSummary(pool: Pool, w: {
  meetingId: string; orgId: string; title: string; playbook: PlaybookId; summary: string;
  notes: MeetingNotes; generatedBy: 'llm' | 'template_fallback'; chunks: MemoryChunk[];
  entities: Array<{ type: EntityType; canonicalValue: string }>;
}): Promise<{ alreadyWritten: boolean }>;
export interface StoredSummary { playbook: PlaybookId; summary: string; notes: MeetingNotes; generatedBy: string; generatedAt: string }
export async function readSummary(pool: Pool, meetingId: string): Promise<StoredSummary | null>;
export async function writeDecisionDocs(pool: Pool, w: {
  meetingId: string; orgId: string; meetingTitle: string;
  decisions: Array<{ text: string; embedding: Float32Array }>;
}): Promise<number>;   // documents newly written
```

- [ ] **Step 1: Migration** `db/migrations/012_memory.sql`:

```sql
-- v2 step 4a: every meeting type becomes memory (spec §4.1, §5). Enum values are only
-- added here; this file runs as one transaction, and a value added in a transaction
-- cannot be used until it commits.
alter type chunk_kind add value if not exists 'SUMMARY';
alter type chunk_kind add value if not exists 'DECISION';
alter type doc_source add value if not exists 'DECISION';

create table if not exists meeting_summaries (
  meeting_id    uuid primary key references meetings(id) on delete cascade,
  playbook      text not null,
  summary       text not null,
  notes         jsonb not null,
  generated_by  text not null check (generated_by in ('llm', 'template_fallback')),
  generated_at  timestamptz not null default now()
);

alter table meeting_summaries enable row level security;

drop policy if exists meeting_summaries_org_isolation on meeting_summaries;
create policy meeting_summaries_org_isolation on meeting_summaries
  using (exists (
    select 1 from meetings m
    where m.id = meeting_summaries.meeting_id
      and m.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));
```

- [ ] **Step 2: Failing tests** `apps/api/test/db/memory.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { writeSummary, readSummary, writeDecisionDocs } from '../../src/db/memory.js';

let pool: Pool;
let orgId: string;
const vec = () => new Float32Array(384).fill(0.01);

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'memory-org');
});
afterAll(async () => {
  await pool.query("delete from knowledge_docs where source_url like 'decision://%' or source_url like 'meeting://%'");
  await pool.end();
});

const notes = { decisions: [{ text: 'Use Postgres for auth', segmentIds: ['s1'] }], action_items: [] };

describe('writeSummary', () => {
  it('stores the summary and makes it retrievable as a meeting document, once', async () => {
    const meetingId = await createMeeting(pool, { orgId, title: 'Auth planning', severity: 'SEV-3', type: 'planning' });
    const write = {
      meetingId, orgId, title: 'Auth planning', playbook: 'planning' as const,
      summary: 'The team chose Postgres for auth.', notes, generatedBy: 'llm' as const,
      chunks: [{ kind: 'SUMMARY' as const, text: 'The team chose Postgres for auth.', embedding: vec() }],
      entities: [],
    };
    expect(await writeSummary(pool, write)).toEqual({ alreadyWritten: false });
    expect(await writeSummary(pool, write)).toEqual({ alreadyWritten: true });

    expect(await readSummary(pool, meetingId)).toMatchObject({ playbook: 'planning', summary: 'The team chose Postgres for auth.', notes, generatedBy: 'llm' });
    const { rows } = await pool.query(
      `select d.source, d.symptoms, d.resolution, c.kind from knowledge_docs d join knowledge_chunks c on c.doc_id = d.id
        where d.source_url = $1`, [`meeting://${meetingId}`]);
    expect(rows).toEqual([{ source: 'MEETING', symptoms: 'The team chose Postgres for auth.', resolution: 'Use Postgres for auth', kind: 'SUMMARY' }]);
  });

  it('reads null for a meeting with no summary', async () => {
    const meetingId = await createMeeting(pool, { orgId, title: 'x', severity: 'SEV-3' });
    expect(await readSummary(pool, meetingId)).toBeNull();
  });
});

describe('writeDecisionDocs', () => {
  it('writes each decision as its own memory, once', async () => {
    const meetingId = await createMeeting(pool, { orgId, title: 'Auth planning', severity: 'SEV-3', type: 'planning' });
    const decisions = [
      { text: 'Use Postgres for auth', embedding: vec() },
      { text: 'Ship on Friday', embedding: vec() },
    ];
    expect(await writeDecisionDocs(pool, { meetingId, orgId, meetingTitle: 'Auth planning', decisions })).toBe(2);
    expect(await writeDecisionDocs(pool, { meetingId, orgId, meetingTitle: 'Auth planning', decisions })).toBe(0);
    const { rows } = await pool.query(
      `select d.title, d.source, d.org_id, d.meeting_id, d.symptoms, c.kind from knowledge_docs d
         join knowledge_chunks c on c.doc_id = d.id where d.meeting_id = $1 and d.source = 'DECISION' order by d.title`, [meetingId]);
    expect(rows.map((r) => r.title)).toEqual(['Ship on Friday', 'Use Postgres for auth']);
    expect(rows[0]).toMatchObject({ source: 'DECISION', org_id: orgId, symptoms: 'Decided in "Auth planning"', kind: 'DECISION' });
  });
});
```

Run → FAIL (module missing).

- [ ] **Step 3: Implement** `apps/api/src/db/memory.ts`:

```ts
import type { Pool, PoolClient } from 'pg';
import type { EntityType } from '@clausetrace/extract';
import type { PlaybookId } from '@clausetrace/playbooks';
import type { MeetingNotes } from '@clausetrace/shared';
import { meetingSourceUrl } from './postmortems.js';

export interface MemoryChunk {
  kind: 'SUMMARY' | 'DECISION';
  text: string;
  embedding: Float32Array;
}

const vector = (e: Float32Array): string => `[${Array.from(e).join(',')}]`;

/** Synthetic but stable: source_url is unique, which is what makes the write idempotent. */
export function decisionSourceUrl(meetingId: string, index: number): string {
  return `decision://${meetingId}/${index}`;
}

/**
 * Every new document changes every term's document frequency; refreshed inside the
 * writer's transaction so the entity arm never ranks on a half-updated IDF.
 */
export async function refreshIdf(client: PoolClient): Promise<void> {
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
}

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface SummaryWrite {
  meetingId: string;
  orgId: string;
  title: string;
  playbook: PlaybookId;
  summary: string;
  notes: MeetingNotes;
  generatedBy: 'llm' | 'template_fallback';
  chunks: MemoryChunk[];
  entities: Array<{ type: EntityType; canonicalValue: string }>;
}

/** The summary and its memory land together or not at all, as a post-mortem does. */
export async function writeSummary(pool: Pool, w: SummaryWrite): Promise<{ alreadyWritten: boolean }> {
  return inTransaction(pool, async (client) => {
    const inserted = await client.query(
      `insert into meeting_summaries (meeting_id, playbook, summary, notes, generated_by)
       values ($1, $2, $3, $4::jsonb, $5)
       on conflict (meeting_id) do nothing
       returning meeting_id`,
      [w.meetingId, w.playbook, w.summary, JSON.stringify(w.notes), w.generatedBy],
    );
    if (inserted.rowCount === 0) return { alreadyWritten: true };

    const decisions = (w.notes.decisions ?? []).map((d) => d.text).join('; ');
    const doc = await client.query(
      `insert into knowledge_docs
         (org_id, source, title, symptoms, root_cause, resolution, source_url, content_hash, meeting_id)
       values ($1, 'MEETING', $2, $3, '', $4, $5, $6, $6)
       returning id`,
      [w.orgId, w.title, w.summary, decisions, meetingSourceUrl(w.meetingId), w.meetingId],
    );
    const docId = doc.rows[0].id as string;
    for (const chunk of w.chunks) {
      await client.query(
        `insert into knowledge_chunks (doc_id, kind, text, embedding) values ($1, $2, $3, $4::vector)`,
        [docId, chunk.kind, chunk.text, vector(chunk.embedding)],
      );
    }
    for (const e of w.entities) {
      await client.query(
        `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1, $2, $3, 0)
         on conflict (doc_id, type, canonical_value) do nothing`,
        [docId, e.type, e.canonicalValue],
      );
    }
    if (w.entities.length > 0) await refreshIdf(client);
    return { alreadyWritten: false };
  });
}

export interface StoredSummary {
  playbook: PlaybookId;
  summary: string;
  notes: MeetingNotes;
  generatedBy: string;
  generatedAt: string;
}

export async function readSummary(pool: Pool, meetingId: string): Promise<StoredSummary | null> {
  const { rows } = await pool.query(
    `select playbook, summary, notes, generated_by, generated_at
       from meeting_summaries where meeting_id = $1`,
    [meetingId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    playbook: r.playbook,
    summary: r.summary,
    notes: r.notes,
    generatedBy: r.generated_by,
    generatedAt: new Date(r.generated_at).toISOString(),
  };
}

/**
 * One memory per decision, so a later meeting is reminded of exactly what was
 * decided rather than of a whole meeting it has to reread to find it.
 */
export async function writeDecisionDocs(
  pool: Pool,
  w: { meetingId: string; orgId: string; meetingTitle: string; decisions: Array<{ text: string; embedding: Float32Array }> },
): Promise<number> {
  if (w.decisions.length === 0) return 0;
  return inTransaction(pool, async (client) => {
    let written = 0;
    for (const [index, d] of w.decisions.entries()) {
      const doc = await client.query(
        `insert into knowledge_docs
           (org_id, source, title, symptoms, root_cause, resolution, source_url, content_hash, meeting_id)
         values ($1, 'DECISION', $2, $3, '', $4, $5, $5, $6)
         on conflict (source_url) do nothing
         returning id`,
        [w.orgId, d.text.slice(0, 200), `Decided in "${w.meetingTitle}"`, d.text, decisionSourceUrl(w.meetingId, index), w.meetingId],
      );
      if (doc.rowCount === 0) continue;
      await client.query(
        `insert into knowledge_chunks (doc_id, kind, text, embedding) values ($1, 'DECISION', $2, $3::vector)`,
        [doc.rows[0].id, d.text, vector(d.embedding)],
      );
      written += 1;
    }
    return written;
  });
}
```

In `apps/api/src/db/postmortems.ts`, replace the inline IDF `update` inside `writeClosure` with `await refreshIdf(client);`, and import `refreshIdf` from `./memory.js`. Keep the comment above it, which explains why it runs inside the transaction. `memory.ts` imports `meetingSourceUrl` from `postmortems.ts`. That cycle is safe, because both are only used inside functions, never at module load.

- [ ] **Step 4: Verify.** `pnpm exec vitest run apps/api/test/db/memory.test.ts apps/api/test/db/postmortems.test.ts` → all pass.

- [ ] **Step 5: Commit** `feat(api): summaries and decisions are written to memory`.

---

### Task 2: The summariser

**Files:** create `apps/api/src/pipeline/summary.ts` and `apps/api/test/pipeline/summary.test.ts`.

**Interfaces — Produces:**

```ts
export interface SummaryInput { title: string; playbook: Playbook; notes: MeetingNotes; transcript: string[] }
export function templateSummary(input: SummaryInput): string;
export async function generateSummary(llm: Llm | null, input: SummaryInput): Promise<{ summary: string; generatedBy: 'llm' | 'template_fallback' }>;
```

- [ ] **Step 1: Failing tests:**

```ts
import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { generateSummary, templateSummary } from '../../src/pipeline/summary.js';

const input = {
  title: 'Auth planning',
  playbook: PLAYBOOKS.planning,
  notes: {
    decisions: [{ text: 'Use Postgres for auth', segmentIds: ['s1'] }],
    action_items: [{ text: 'Write the migration', segmentIds: ['s2'], owner: 'Priya' }],
    open_questions: [],
    discussion: [],
  },
  transcript: ['Priya: we will use postgres for auth', 'Priya: I will write the migration'],
};

describe('summary', () => {
  it('asks the model for a short prose summary of the notes and transcript', async () => {
    const llm = new FakeLlm().reply('summary', { summary: 'The team chose Postgres for auth; Priya will write the migration.' });
    expect(await generateSummary(llm, input)).toEqual({
      summary: 'The team chose Postgres for auth; Priya will write the migration.',
      generatedBy: 'llm',
    });
    const prompt = llm.calls[0]!.messages.at(-1)!.content;
    expect(prompt).toContain('Use Postgres for auth');
    expect(prompt).toContain('Priya: we will use postgres for auth');
  });

  it('falls back to a template built from the notes when the model is unavailable', async () => {
    const result = await generateSummary(new FakeLlm().reply('summary', new Error('down')), input);
    expect(result.generatedBy).toBe('template_fallback');
    expect(result.summary).toContain('Decisions: Use Postgres for auth.');
    expect(result.summary).toContain('Action items: Write the migration (Priya).');
  });

  it('uses the template when no model is configured', async () => {
    expect((await generateSummary(null, input)).generatedBy).toBe('template_fallback');
  });

  it('says so when nothing was noted', () => {
    expect(templateSummary({ ...input, notes: {} })).toBe('Planning meeting "Auth planning". No notes were taken.');
  });
});
```

Run → FAIL.

- [ ] **Step 2: Implement** `apps/api/src/pipeline/summary.ts`:

```ts
import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import type { Playbook } from '@clausetrace/playbooks';
import type { MeetingNotes } from '@clausetrace/shared';

export interface SummaryInput {
  title: string;
  playbook: Playbook;
  notes: MeetingNotes;
  /** "Speaker: text" lines, oldest first. */
  transcript: string[];
}

/** The tail of a long meeting is where its conclusions are; the notes carry the rest. */
const TRANSCRIPT_CHARS = 6_000;

const AnswerSchema = z.object({ summary: z.string().min(20) });

/** Deterministic, so a closed meeting always has a summary whether or not a model answered. */
export function templateSummary(input: SummaryInput): string {
  const parts: string[] = [];
  for (const section of input.playbook.sections) {
    const bullets = input.notes[section.key] ?? [];
    if (bullets.length === 0) continue;
    const items = bullets.map((b) => (b.owner ? `${b.text} (${b.owner})` : b.text));
    parts.push(`${section.title}: ${items.join('; ')}.`);
  }
  const head = `${input.playbook.label} meeting "${input.title}".`;
  return parts.length === 0 ? `${head} No notes were taken.` : `${head} ${parts.join(' ')}`;
}

export async function generateSummary(
  llm: Llm | null,
  input: SummaryInput,
): Promise<{ summary: string; generatedBy: 'llm' | 'template_fallback' }> {
  if (llm === null) return { summary: templateSummary(input), generatedBy: 'template_fallback' };
  const transcript = input.transcript.join('\n').slice(-TRANSCRIPT_CHARS);
  try {
    const { value } = await completeJson(
      llm,
      {
        tag: 'summary',
        maxTokens: 400,
        messages: [
          {
            role: 'system',
            content: [
              `You summarise a ${input.playbook.label.toLowerCase()} meeting for a teammate who missed it.`,
              'Write 3 to 5 sentences of plain prose: what was decided, who will do what, and what is still open.',
              'Use only what the notes and transcript say. Reply with JSON: {"summary"}.',
            ].join(' '),
          },
          {
            role: 'user',
            content: `Meeting: ${input.title}\n\nNotes:\n${JSON.stringify(input.notes)}\n\nTranscript (end):\n${transcript}`,
          },
        ],
      },
      AnswerSchema,
    );
    return { summary: value.summary, generatedBy: 'llm' };
  } catch {
    return { summary: templateSummary(input), generatedBy: 'template_fallback' };
  }
}
```

Run → 4 passed.

- [ ] **Step 3: Commit** `feat(api): summaries for meetings that are not incidents`.

---

### Task 3: Closure by meeting type

**Files:**
- Modify: `packages/shared/src/events.ts` (+ test), `apps/web/src/store/meetingStore.ts` (+ test), `apps/api/src/pipeline/closure.ts` (+ test), `apps/api/src/server.ts` (+ `test/meetings-endpoint.test.ts`), `apps/api/src/index.ts`

**Interfaces — Produces:**
- `SummaryReadyEvent { type: 'summary:ready'; meetingId; seq }`, added to `ServerEventSchema`.
- `HistoricalMatchSchema.source` gains `'DECISION'`.
- Web store: `summaryReady: boolean`.
- `ClosureDeps.llm: Llm | null`.
- `GET /api/meetings/:id/summary` → `StoredSummary`, or 404.

- [ ] **Step 1: Shared event and web reducer.** In `events.ts` add:

```ts
/** A non-incident meeting's summary is stored and its memory written. */
export const SummaryReadyEventSchema = z.object({
  type: z.literal('summary:ready'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
});
export type SummaryReadyEvent = z.infer<typeof SummaryReadyEventSchema>;
```

Add it to the union, and add `'DECISION'` to `HistoricalMatchSchema`'s `source` enum. Add a test to `packages/shared/test/events.test.ts` checking that `ServerEventSchema` accepts `{ type: 'summary:ready', meetingId: <uuid>, seq: '1-0' }`. In the web store:
- add `summaryReady: boolean` (initially `false`);
- add the reducer case `case 'summary:ready': return { ...state, summaryReady: true, lastSeq };`;
- add a matching test in `meetingStore.test.ts`;
- register `'summary:ready'` in `apps/web/src/socket/client.ts`'s `SERVER_EVENTS`.

- [ ] **Step 2: Failing closure tests.** In `apps/api/test/pipeline/closure.test.ts`:
- **Existing tests:** in the `beforeEach` `createMeeting` call, add `type: 'incident'`. These tests are about the incident post-mortem.
- **`deps()`:** add `llm: null`.
- Add a test file section below:

```ts
describe('runClosure — meetings that are not incidents', () => {
  let planningId: string;

  beforeEach(async () => {
    planningId = await createMeeting(pool, { orgId, title: 'Auth planning', severity: 'SEV-3', type: 'planning' });
    await insertSegment(pool, {
      meetingId: planningId, externalId: 'p-1', speaker: 'Priya',
      text: 'we will use postgres for auth', isFinal: true, ts: new Date().toISOString(), seq: '1-0',
    });
    await saveNotes(pool, planningId, 1, {
      decisions: [{ text: 'Use Postgres for auth', segmentIds: ['p-1'] }],
      action_items: [], open_questions: [], discussion: [],
    });
    await closeMeeting(pool, planningId);
  });

  it('writes a summary instead of a post-mortem, and says so', async () => {
    await runClosure(deps(), planningId);
    expect(await readSummary(pool, planningId)).toMatchObject({ playbook: 'planning', generatedBy: 'template_fallback' });
    const pm = await pool.query('select 1 from postmortems where meeting_id = $1', [planningId]);
    expect(pm.rowCount).toBe(0);
    expect(emitted.some((e) => e.type === 'summary:ready' && e.meetingId === planningId)).toBe(true);
  }, 60000);

  it('writes each decision as its own memory', async () => {
    await runClosure(deps(), planningId);
    const { rows } = await pool.query(
      `select title from knowledge_docs where meeting_id = $1 and source = 'DECISION'`, [planningId]);
    expect(rows.map((r) => r.title)).toEqual(['Use Postgres for auth']);
  }, 60000);
});

it('writes an incident’s decisions to memory too', async () => {
  await saveNotes(pool, meetingId, 1, { decisions: [{ text: 'Roll back payment-svc', segmentIds: ['c-1'] }] });
  await runClosure(deps(), meetingId);
  const { rows } = await pool.query(
    `select title from knowledge_docs where meeting_id = $1 and source = 'DECISION'`, [meetingId]);
  expect(rows.map((r) => r.title)).toEqual(['Roll back payment-svc']);
}, 60000);
```

Add the imports: `saveNotes` from `../../src/db/notes.js` and `readSummary` from `../../src/db/memory.js`. In `afterAll`, also delete `decision://%` documents. Run → FAIL.

- [ ] **Step 3: Implement in `closure.ts`.**

Add to `ClosureDeps`: `llm: Llm | null;`. Restructure `runClosure`:

```ts
export async function runClosure(deps: ClosureDeps, meetingId: string): Promise<void> {
  const meeting = await deps.pool.query(
    `select title, severity, type, created_at, closed_at, mttr_seconds, org_id
       from meetings where id = $1`,
    [meetingId],
  );
  const row = meeting.rows[0];
  if (row === undefined) return;

  const stored = await readNotes(deps.pool, meetingId);
  const notes = stored?.notes ?? {};

  if (row.type === 'incident') await writeIncidentClosure(deps, meetingId, row);
  else await writeMeetingSummary(deps, meetingId, row, notes);

  // Every kind of meeting decides things, and a decision is the memory most worth
  // bringing back, so each is written as its own document.
  const decisions = [];
  for (const d of notes.decisions ?? []) {
    decisions.push({ text: d.text, embedding: await deps.embedder.embed(d.text) });
  }
  await writeDecisionDocs(deps.pool, {
    meetingId,
    orgId: row.org_id as string,
    meetingTitle: row.title as string,
    decisions,
  });
}
```

Move the existing body from `const segments = …` through `deps.emit({ type: 'postmortem:ready', … })` into `async function writeIncidentClosure(deps: ClosureDeps, meetingId: string, row: Record<string, unknown>): Promise<void>`, unchanged.

Add:

```ts
async function writeMeetingSummary(
  deps: ClosureDeps,
  meetingId: string,
  row: Record<string, unknown>,
  notes: MeetingNotes,
): Promise<void> {
  const playbook = getPlaybook(row.type as string);
  const segments = await readSegmentsAfter(deps.pool, meetingId, null, TRANSCRIPT_LIMIT);
  const { summary, generatedBy } = await generateSummary(deps.llm, {
    title: row.title as string,
    playbook,
    notes,
    transcript: segments.map((s) => `${s.speaker ?? 'Unknown'}: ${s.text}`),
  });

  const entities = extractEntities(summary).map((e) => ({ type: e.type, canonicalValue: e.canonicalValue }));
  await writeSummary(deps.pool, {
    meetingId,
    orgId: row.org_id as string,
    title: row.title as string,
    playbook: playbook.id,
    summary,
    notes,
    generatedBy,
    chunks: [{ kind: 'SUMMARY', text: summary, embedding: await deps.embedder.embed(summary) }],
    entities,
  });
  deps.emit({ type: 'summary:ready', meetingId, seq: `${Date.now()}-0` });
}
```

Before writing this, check what `readSegmentsAfter` returns (`grep -n "export async function readSegmentsAfter" -A12 apps/api/src/db/segments.ts`). If its rows use other field names (for example `speaker` and `text`), adapt the mapping. Imports to add:
- `readNotes` from `../db/notes.js`;
- `writeSummary` and `writeDecisionDocs` from `../db/memory.js`;
- `generateSummary` from `./summary.js`;
- `getPlaybook` from `@clausetrace/playbooks`;
- `type Llm` from `@clausetrace/llm`;
- `type MeetingNotes` from `@clausetrace/shared`.

- [ ] **Step 4: The summary endpoint.** In `server.ts`, after the post-mortem route:

```ts
    app.get('/api/meetings/:id/summary', (req, res) => {
      if (!UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_id' });
        return;
      }
      void (async () => {
        if (!visible(req, await getMeeting(pool, req.params.id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const summary = await readSummary(pool, req.params.id);
        if (summary === null) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        res.json(summary);
      })().catch(() => res.status(500).json({ error: 'read_failed' }));
    });
```

Test in `meetings-endpoint.test.ts`:
- a meeting with no summary → 404;
- after `writeSummary(…)` → 200 with `summary` and `playbook`.

- [ ] **Step 5: Close ordering and wiring in `index.ts`.**

1. Pass `llm` to `startClosureConsumer({ …, llm })`.
2. In `onMeetingClosed`, move the `publishClosure` call to the end of the flush chain, using `.finally`, so it is published even if the outcomes write fails:

```ts
      void (engine === undefined ? Promise.resolve() : engine.then((e) => e.flush()))
        .then(() => saveOutcomes(pool, meetingId))
        .then((saved) => console.log(JSON.stringify({ msg: 'outcomes saved', meetingId, ...saved })))
        .catch((err: unknown) => console.error(JSON.stringify({ msg: 'outcomes failed', meetingId }), err))
        // Durable: the post-mortem or summary survives an api restart mid-generation,
        // and it is queued only once the final notes it reads are stored.
        .finally(() =>
          void publishClosure(controlRedis, { meetingId }).catch((err: unknown) =>
            console.error(JSON.stringify({ msg: 'closure enqueue failed', meetingId }), err),
          ),
        );
```

Remove the old standalone `publishClosure` call and its comment.

- [ ] **Step 6: Verify.** `pnpm -r build && pnpm -r typecheck && pnpm test` → all pass.

- [ ] **Step 7: Commit** `feat(api): closing any meeting writes it to memory — a summary, or a post-mortem for incidents, plus its decisions`.

---

### Task 4: Retrieval scope

**Files:** modify `apps/api/src/retrieval/arms.ts`, `apps/api/src/retrieval/search.ts`; create `apps/api/test/retrieval/scope.test.ts`.

**Interfaces — Produces:**

```ts
export type DocSource = 'MINED_PUBLIC' | 'SYNTHETIC' | 'AUTHORED' | 'MEETING' | 'DECISION';
export interface SearchScope { orgId: string; excludeMeetingId?: string; sources?: DocSource[] }
// SearchRequest gains `scope?: SearchScope`
// Match gains `rootCause: string; meetingId: string | null; createdAt: string`, and `source: DocSource`
// arms: entityArm/lexicalArm/semanticArm(pool, input, limit, scope?: SearchScope)
// MATCHED_KINDS = ['SYMPTOMS', 'ROOT_CAUSE', 'SUMMARY', 'DECISION']
```

- [ ] **Step 1: Failing test** `apps/api/test/retrieval/scope.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { writeDecisionDocs } from '../../src/db/memory.js';
import { search } from '../../src/retrieval/search.js';
import { fakeVector } from '../helpers/seed-corpus.js';

let pool: Pool;
let orgA: string;
let orgB: string;
let meetingA: string;
let meetingB: string;
let current: string;
const embedder = { embed: async (text: string) => fakeVector(text) };
const TEXT = 'we decided to keep sessions in redis with a one hour expiry';

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'scope-a');
  orgB = await createOrg(pool, 'scope-b');
  meetingA = await createMeeting(pool, { orgId: orgA, title: 'Sessions A', severity: 'SEV-3', type: 'planning' });
  meetingB = await createMeeting(pool, { orgId: orgB, title: 'Sessions B', severity: 'SEV-3', type: 'planning' });
  current = await createMeeting(pool, { orgId: orgA, title: 'Now', severity: 'SEV-3', type: 'planning' });
  for (const [meetingId, orgId] of [[meetingA, orgA], [meetingB, orgB], [current, orgA]] as const) {
    await writeDecisionDocs(pool, {
      meetingId, orgId, meetingTitle: 'Sessions',
      decisions: [{ text: TEXT, embedding: fakeVector(TEXT) }],
    });
  }
});
afterAll(async () => {
  await pool.query(`delete from knowledge_docs where meeting_id = any($1::uuid[])`, [[meetingA, meetingB, current]]);
  await pool.end();
});

const meetingIdsOf = (matches: Array<{ meetingId: string | null }>) => matches.map((m) => m.meetingId);

describe('search scope', () => {
  it('finds a decision as a match, with its meeting and date', async () => {
    const matches = await search({ pool, embedder }, {
      situationText: TEXT, entities: [], limit: 50,
      scope: { orgId: orgA, sources: ['DECISION'] },
    });
    const mine = matches.find((m) => m.meetingId === meetingA);
    expect(mine?.source).toBe('DECISION');
    expect(mine?.resolution).toBe(TEXT);
    expect(Date.parse(mine!.createdAt)).not.toBeNaN();
  });

  it('never returns another team’s memory', async () => {
    const matches = await search({ pool, embedder }, {
      situationText: TEXT, entities: [], limit: 50, scope: { orgId: orgA },
    });
    expect(meetingIdsOf(matches)).not.toContain(meetingB);
  });

  it('never returns the meeting’s own memory to itself', async () => {
    const matches = await search({ pool, embedder }, {
      situationText: TEXT, entities: [], limit: 50,
      scope: { orgId: orgA, excludeMeetingId: current },
    });
    expect(meetingIdsOf(matches)).toContain(meetingA);
    expect(meetingIdsOf(matches)).not.toContain(current);
  });

  it('keeps only the sources the playbook allows', async () => {
    const matches = await search({ pool, embedder }, {
      situationText: TEXT, entities: [], limit: 50,
      scope: { orgId: orgA, sources: ['MEETING'] },
    });
    expect(matches.every((m) => m.source === 'MEETING')).toBe(true);
  });

  it('is unchanged without a scope', async () => {
    const matches = await search({ pool, embedder }, { situationText: TEXT, entities: [], limit: 50 });
    expect(meetingIdsOf(matches)).toEqual(expect.arrayContaining([meetingA, meetingB, current]));
  });
});
```

Run → FAIL. `scope` is ignored, and `meetingId` and `createdAt` do not exist on matches.

- [ ] **Step 2: Implement.**

`arms.ts`: add the following helper, and use it in all three arms.

```ts
import type { SearchScope } from './types.js';

/**
 * Appended to each arm's where clause. Null parameters mean "no restriction", so an
 * unscoped search (the eval harness, /api/search) runs exactly as before.
 */
function scopeSql(first: number): string {
  return `and ($${first}::uuid is null or d.org_id is null or d.org_id = $${first})
          and ($${first + 1}::uuid is null or d.meeting_id is null or d.meeting_id <> $${first + 1})
          and ($${first + 2}::doc_source[] is null or d.source = any($${first + 2}::doc_source[]))`;
}

function scopeParams(scope: SearchScope | undefined): [string | null, string | null, string[] | null] {
  return [scope?.orgId ?? null, scope?.excludeMeetingId ?? null, scope?.sources ?? null];
}
```

Move `DocSource` and `SearchScope` into `apps/api/src/retrieval/types.ts` and export them from there. In `search.ts`, re-export them with `export type { DocSource, SearchScope } from './types.js';`.

Entity arm query:

```sql
select de.doc_id, sum(de.idf)::float8 as score
  from doc_entities de
  join knowledge_docs d on d.id = de.doc_id
 where (de.type, de.canonical_value) in (select * from unnest($1::entity_type[], $2::text[]))
   ${scopeSql(4)}
 group by de.doc_id
 order by score desc
 limit $3
```

Its params are `[types, values, limit, ...scopeParams(scope)]`.

Lexical arm query:

```sql
select c.doc_id, max(ts_rank_cd(c.tsv, q))::float8 as score
  from knowledge_chunks c
  join knowledge_docs d on d.id = c.doc_id,
       websearch_to_tsquery('english', $1) q
 where c.kind = any($2::chunk_kind[])
   and c.tsv @@ q
   ${scopeSql(4)}
 group by c.doc_id
 order by score desc
 limit $3
```

Its params are `[text, MATCHED_KINDS, limit, ...scopeParams(scope)]`.

Semantic arm: the filter goes inside the `nearest` CTE, so the shortlist is drawn from allowed documents. With a corpus of a few thousand chunks, an exact scan is cheap, and a filter applied after a global top-k would starve a team's few documents.

```sql
with nearest as (
  select c.doc_id, 1 - (c.embedding <=> $1::vector) as score
    from knowledge_chunks c
    join knowledge_docs d on d.id = c.doc_id
   where c.kind = any($2::chunk_kind[])
     ${scopeSql(5)}
   order by c.embedding <=> $1::vector
   limit $3
)
select doc_id, max(score)::float8 as score from nearest group by doc_id order by score desc limit $4
```

Its params are `[vector, MATCHED_KINDS, limit * 4, limit, ...scopeParams(scope)]`. Set `const MATCHED_KINDS = ['SYMPTOMS', 'ROOT_CAUSE', 'SUMMARY', 'DECISION'];` and update the comment above it: "Symptoms and root cause are what a live war room produces; summaries and decisions are what every other meeting leaves behind. Resolutions are the answer, not the question."

`search.ts`:
- Add `scope?: SearchScope` to `SearchRequest`.
- Pass `req.scope` to each arm.
- Add `rootCause: string; meetingId: string | null; createdAt: string;` to `Match`, with `source: DocSource`.
- Change the metadata query to `select id, title, resolution, root_cause, source, source_url, meeting_id, created_at from knowledge_docs where id = any($1::uuid[])`, and map `rootCause: row?.root_cause ?? ''`, `meetingId: row?.meeting_id ?? null`, `createdAt: row ? new Date(row.created_at).toISOString() : ''`.

Then fix every compile error from the wider `Match`. Test fakes that build `Match` objects (in `enrich.test.ts`, `closure.test.ts` and the `search` mocks in `server` tests) add `rootCause: ''`, `meetingId: null`, `createdAt: '2026-10-16T00:00:00.000Z'`.

- [ ] **Step 3: Verify.** `pnpm -r build && pnpm exec vitest run apps/api/test/retrieval` → all pass, including the existing search tests (the unscoped path is unchanged).

- [ ] **Step 4: Commit** `feat(api): memory is scoped — your team's, never the meeting itself, only what the playbook allows`.

---

### Task 5: Enrichment uses the scope

**Files:** modify `apps/api/src/pipeline/enrich.ts` (+ `test/pipeline/enrich.test.ts`) and `apps/api/src/index.ts`.

**Interfaces — Produces:**

```ts
// EnricherDeps gains:
scope?: () => Promise<{ orgId: string; meetingType: PlaybookId }>;
// exported helper:
export function sourcesFor(kinds: readonly MemoryKind[]): DocSource[];
```

- [ ] **Step 1: Failing tests.** In `enrich.test.ts`, update the `enricher()` helper's fake `Match` with `rootCause: 'pool too small'`, `meetingId: null`, `createdAt: '2026-10-03T09:00:00.000Z'`. Add an optional `scope` parameter: `enricher(matches, scope?)` passes `scope` through to `createEnricher`, and records each `SearchRequest` it receives into a `requests: SearchRequest[]` array declared at file level and reset in `beforeEach`. Then add:

```ts
it('carries the root cause and the date of each match', async () => {
  await persistSegment();
  await enricher([{ docId: 'd-1' }]).enrich([segment()]);
  const match = emitted.find((e) => e.type === 'match:historical');
  expect(match?.type === 'match:historical' && match.matches[0]).toMatchObject({ rootCause: 'pool too small', date: '2026-10-03' });
});

it('searches only the team’s memory the playbook allows, never the meeting itself', async () => {
  await persistSegment();
  await enricher([], async () => ({ orgId, meetingType: 'planning' })).enrich([segment()]);
  expect(requests[0]!.scope).toEqual({ orgId, excludeMeetingId: meetingId, sources: ['MEETING', 'DECISION'] });
});

it('lets incidents draw on the public corpus as well', async () => {
  await persistSegment();
  await enricher([], async () => ({ orgId, meetingType: 'incident' })).enrich([segment()]);
  expect(requests[0]!.scope!.sources).toEqual(['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED', 'MEETING', 'DECISION']);
});

it('suggests lifecycle states only in incidents', async () => {
  await persistSegment();
  await enricher([], async () => ({ orgId, meetingType: 'planning' })).enrich([segment({ text: 'okay we are rolling back now' })]);
  expect(emitted.some((e) => e.type === 'state:suggested')).toBe(false);
});
```

Run → FAIL.

- [ ] **Step 2: Implement in `enrich.ts`.**

```ts
import { PLAYBOOKS, type MemoryKind, type PlaybookId } from '@clausetrace/playbooks';
import type { DocSource } from '../retrieval/types.js';

const SOURCES: Record<MemoryKind, DocSource[]> = {
  corpus: ['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'],
  meeting: ['MEETING'],
  decision: ['DECISION'],
  document: [],
};

export function sourcesFor(kinds: readonly MemoryKind[]): DocSource[] {
  return kinds.flatMap((k) => SOURCES[k]);
}
```

- Add `scope?: () => Promise<{ orgId: string; meetingType: PlaybookId }>` to `EnricherDeps`.
- In `enrich`, resolve it once per call, before the segment loop: `const scope = await deps.scope?.();`. Pass it into `runSearch(active, nowMs, scope)`, which adds:

```ts
      ...(scope
        ? {
            scope: {
              orgId: scope.orgId,
              excludeMeetingId: deps.meetingId,
              sources: sourcesFor(PLAYBOOKS[scope.meetingType].memoryKinds),
            },
          }
        : {}),
```

- Gate the suggestion with `const suggestion = scope === undefined || scope.meetingType === 'incident' ? suggestStateFromTranscript(segment.text) : null;`.
- In the `match:historical` mapping, set `rootCause: m.rootCause` and `date: m.createdAt.slice(0, 10)`.

In `index.ts`, pass to `createEnricher`:

```ts
    scope: async () => {
      const meeting = await getMeeting(pool, meetingId);
      return { orgId: meeting?.orgId ?? '', meetingType: meeting?.type ?? 'brainstorm' };
    },
```

Before wiring this, run `grep -n "orgId" apps/api/src/db/meetings.ts` to confirm that `MeetingRow` has `orgId`. It does, since `getMeeting` maps `org_id`.

- [ ] **Step 3: Verify.** `pnpm -r build && pnpm -r typecheck && pnpm test` → all pass.

- [ ] **Step 4: Commit** `feat(api): live matches come from the team's memory, with dates and causes`.

---

### Task 6: The dashboard shows memory and summaries

**Files:**
- Create: `apps/web/src/panels/NotesSections.tsx`, `apps/web/src/components/SummaryDialog.tsx`, `apps/web/test/SummaryDialog.test.tsx`
- Modify: `apps/web/src/panels/NotesPanel.tsx`, `apps/web/src/panels/MatchesPanel.tsx` (+ `test/MatchesPanel.test.tsx`), `apps/web/src/api.ts` (+ test), `apps/web/src/components/MeetingHeader.tsx`

**Interfaces — Produces:**
- `fetchSummary(apiUrl, id): Promise<StoredSummary | null>` (404 → null).
- `NotesSections({ playbook, sections })`.
- `SummaryDialog({ summary, onClose })`.
- `whyLabel(signal: string): string`.

- [ ] **Step 1: Failing tests.**

`apps/web/test/MatchesPanel.test.tsx`: find the existing `bandFor` tests. They build signals like `'entity:ERR_5011'`, while the server emits arm names (`'entity'`, `'lexical'`, `'semantic'`). Change those fixtures to arm names, so that `bandFor` of a match with `signals: ['entity', 'semantic']` is `'Strong'` and `['semantic']` is `'Possible'`. Add:

```tsx
it('says why in words, not retriever names', () => {
  expect(whyLabel('entity')).toBe('same identifiers');
  expect(whyLabel('lexical')).toBe('same words');
  expect(whyLabel('semantic')).toBe('similar meaning');
});

it('shows a decision from a past meeting as a decision, with its date', () => {
  useMeetingStore.setState({
    matches: [{
      docId: 'd1', title: 'Use Postgres for auth', similarity: 0.03, rootCause: '',
      resolution: 'Use Postgres for auth', date: '2026-10-03', signals: ['semantic'], source: 'DECISION',
    }],
  });
  render(<MatchesPanel />);
  expect(screen.getByTestId('match-provenance')).toHaveTextContent('Decision');
  expect(screen.getByText('2026-10-03')).toBeInTheDocument();
  expect(screen.getByText('similar meaning')).toBeInTheDocument();
});
```

Use the file's existing render and store-reset setup, and import `whyLabel` with `bandFor`.

`apps/web/test/SummaryDialog.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SummaryDialog } from '../src/components/SummaryDialog.js';

it('shows the summary and the notes it came from', () => {
  render(
    <SummaryDialog
      summary={{
        playbook: 'planning', summary: 'The team chose Postgres for auth.',
        notes: { decisions: [{ text: 'Use Postgres for auth', segmentIds: ['s1'] }] },
        generatedBy: 'llm', generatedAt: '2026-10-16T10:00:00.000Z',
      }}
      onClose={() => {}}
    />,
  );
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByText('The team chose Postgres for auth.')).toBeInTheDocument();
  expect(screen.getByText('Use Postgres for auth')).toBeInTheDocument();
});
```

`api.test.ts`: add `fetchSummary`, mirroring the file's existing `fetchPostmortem` tests (200 → body, 404 → null). If `fetchPostmortem` has no tests there, test the 404 → `null` case and the 200 case with `stubFetch`.

Run → FAIL.

- [ ] **Step 2: Implement.**

`NotesSections.tsx`: move the section-and-bullet rendering out of `NotesPanel` into this component, which takes `{ playbook: Playbook; sections: MeetingNotes }`. Then make `NotesPanel` render `<NotesSections playbook={playbook} sections={notes?.sections ?? {}} />` inside its `PanelShell`. Its tests must still pass unchanged.

`SummaryDialog.tsx`: base it on `PostmortemDialog.tsx`'s modal structure (open it and reuse its overlay, `role="dialog"`, close button and Escape handling). The body renders:
- the summary paragraph;
- `<NotesSections playbook={PLAYBOOKS[summary.playbook]} sections={summary.notes} />`;
- a footer line saying how it was written. Use the same wording `PostmortemDialog` uses for `generatedBy` (find it with `grep -n "generatedBy" apps/web/src/components/PostmortemDialog.tsx`).

`api.ts`: `fetchSummary` mirrors `fetchPostmortem`, but against `/api/meetings/${id}/summary` and typed as `StoredSummary`. Define `StoredSummary` in `api.ts` with the five fields from Task 1.

`MeetingHeader.tsx`:
- Read `summaryReady` from the store.
- Fetch the summary on mount and when `summaryReady` changes, the same way `postmortem` is fetched (only when not an incident).
- When a summary exists, show an **Open summary** button, styled like **Open post-mortem**, that opens `SummaryDialog`.

`MatchesPanel.tsx`:
- `bandFor` → `match.signals.includes('entity') ? 'Strong' : 'Possible'`. Update its comment: an exact identifier hit is a different kind of evidence than a semantic neighbour.
- Add:

```ts
const WHY: Record<string, string> = {
  entity: 'same identifiers',
  lexical: 'same words',
  semantic: 'similar meaning',
};
export const whyLabel = (signal: string): string => WHY[signal] ?? signal;
```

- Provenance by source:
  - `MEETING` → `'Ours'`, with the caption "from a past meeting";
  - `DECISION` → `'Decision'`, with the caption "decided in a past meeting";
  - anything else → `'Public'`, with the caption "mined post-mortem corpus".
- For `DECISION`, the "Resolution" label above the text reads **"Decided"**.
- The why chips render `whyLabel(signal)`.

Keep `data-testid="match-provenance"` and the text `Ours` for `MEETING`. The end-to-end loop test looks for it.

- [ ] **Step 3: Verify.** `pnpm -r build && pnpm -r typecheck && pnpm test` → all pass. Then run the e2e suite as CI does (fresh database, `pnpm fixtures`, API and web in the background) → 6 passed.

- [ ] **Step 4: Commit** `feat(web): memory cards say what, when and why; summaries open on close`.

---

## Manual check (needs a Groq key)

Run two planning meetings back to back, replayed or on Discord. In the first, decide something explicitly ("we'll keep sessions in Redis") and close it. Within about 15 s of discussing sessions in the second, a **Decision** card for the first meeting's decision appears, dated, with "similar meaning" as its reason.

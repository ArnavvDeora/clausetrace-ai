# v2 Step 4b — Ask Memory, Track Commitments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- **Ask memory:** anyone can ask the team's memory a question, from Discord with `/ask` or from the dashboard, and get an answer that cites the meetings and decisions it came from.
- **Open commitments:** action items left open by earlier meetings are shown when a call starts, and can be marked done.
- **Summary in Discord:** when a meeting ends, its summary is posted to the channel.
- **Every model call through the router:** this includes the post-mortem, which also brings the router under the local-only egress rule.

**Architecture:**
- **Q&A engine:** `answerQuestion` runs a scoped search over the org's memory, then asks the model to answer only from what was found, citing source numbers. It says "I don't know" when nothing relevant was found.
- **Action items:** small HTTP endpoints over the `action_items` table that step 3 fills at close.
- **Discord:** the worker's bot gets an `/ask` command, lists open items in its join reply, and polls for the finished summary after `/clausetrace end`, then posts it.
- **Post-mortems:** `LlmPostmortemGenerator` uses the router.
- **Egress:** `chooseLlm` honours `LLM_PROVIDER=ollama`.

**Tech Stack:** TypeScript, Express, discord.js (through the existing ports), React, vitest.

**Spec:** §3 Tier 1 (Q&A, summary and write-back, open action items at the start of the call), §6 steps 1, 7 and 8, §7 (Discord commands and posts), §8 LLM.

## Global Constraints

- **Egress:** `LLM_PROVIDER=ollama` means only the Ollama provider is used, even if a Groq key is present (original spec §6).
- **Q&A:**
  - **Search:** the org's `MEETING` and `DECISION` memory, plus the public corpus, with the top 5 sources given to the model.
  - **Citations:** the answer may cite only those sources, by number, and citations name the source title and date.
  - **Answering:** with no sources, the answer is exactly "I couldn't find anything in your team's memory about that." With no model configured, the answer lists the closest memories instead of inventing prose.
- **Open action items:** the API lists them newest first, capped at 20. The bot's join reply shows at most 5.
- **Summary post:** after `/clausetrace end`, the bot polls for the summary (or the post-mortem, for incidents) every 5 s for up to 2 min, then posts it once. If none appears, it posts nothing.
- Run tests from the repo root, with `pnpm db:up` first and `pnpm -r build` before cross-package runs.

## File map

| File | Status | Responsibility |
|---|---|---|
| `apps/api/src/llm.ts` + test | modify | egress rule |
| `packages/nlp/src/postmortem/llm-generator.ts` + test, `packages/nlp/src/index.ts`, `packages/nlp/package.json` | create/modify | post-mortems through the router |
| `apps/api/src/index.ts` | modify | wiring |
| `apps/api/src/qa.ts` + `test/qa.test.ts` | create | `answerQuestion` |
| `apps/api/src/db/actions.ts` + `test/db/actions.test.ts` | create | list open items, mark done |
| `apps/api/src/server.ts` + `test/ask-endpoint.test.ts` | modify/create | `POST /api/ask`, `GET /api/action-items`, `PATCH /api/action-items/:id` |
| `apps/web/src/api.ts`, `components/AskBox.tsx`, `panels/OpenItems.tsx`, `App.tsx` (+ tests) | modify/create | dashboard |
| `apps/ingest-worker/src/bot/{commands,handler,meetings-api}.ts`, `src/discord/client.ts`, `src/index.ts` (+ tests, fakes) | modify | `/ask`, open items at join, summary post |

---

### Task 1: The router everywhere, and the egress rule

**Files:**
- Modify: `apps/api/src/llm.ts`, `apps/api/test/llm.test.ts`
- Create: `packages/nlp/src/postmortem/llm-generator.ts`, `packages/nlp/test/postmortem-llm-generator.test.ts`
- Modify: `packages/nlp/src/index.ts`, `packages/nlp/package.json`, `apps/api/src/index.ts`

**Interfaces — Produces:**
- `class LlmPostmortemGenerator implements PostmortemGenerator { constructor(llm: Llm) }`, exported from `@clausetrace/nlp`.
- `chooseLlm(env)` returns only Ollama when `env.LLM_PROVIDER === 'ollama'`.

- [ ] **Step 1: Failing tests.**

Append to `apps/api/test/llm.test.ts`:

```ts
it('keeps transcript text local when the operator asked for local-only', () => {
  expect(
    llmProviderNames({ LLM_PROVIDER: 'ollama', GROQ_API_KEY: 'g', OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1' }),
  ).toEqual(['ollama']);
});

it('defaults the local server to loopback in local-only mode', () => {
  expect(llmProviderNames({ LLM_PROVIDER: 'ollama', GROQ_API_KEY: 'g' })).toEqual(['ollama']);
});
```

Create `packages/nlp/test/postmortem-llm-generator.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { LlmPostmortemGenerator } from '../src/postmortem/llm-generator.js';
import { TemplateGenerator } from '../src/postmortem/template.js';

const input = {
  title: 'Checkout failures', severity: 'SEV-1',
  openedAt: '2026-10-16T10:00:00.000Z', closedAt: '2026-10-16T10:20:00.000Z', mttrSeconds: 1200,
  transcript: [{ speaker: 'Priya', text: 'checkout is down' }], entities: [], matches: [],
};

describe('LlmPostmortemGenerator', () => {
  it('writes the post-mortem through the router', async () => {
    const doc = await new TemplateGenerator().generate(input as never);
    const llm = new FakeLlm().reply('postmortem', doc);
    expect(await new LlmPostmortemGenerator(llm).generate(input as never)).toEqual(doc);
    expect(llm.calls[0]!.json).toBe(true);
  });

  it('throws when the model is unavailable, so the caller can fall back to the template', async () => {
    await expect(new LlmPostmortemGenerator(new FakeLlm()).generate(input as never)).rejects.toThrow();
  });
});
```

Before relying on that `input` shape, run `grep -n "export interface PostmortemInput" -A14 packages/nlp/src/postmortem/types.ts` and make the literal match `PostmortemInput` exactly. Field names count; `as never` only silences types, not shape.

Run both → FAIL.

- [ ] **Step 2: Implement.**

In `apps/api/src/llm.ts`, at the top of `providers(env)`:

```ts
  // An egress decision, checked before any key: a Groq key left in the environment
  // must not quietly send the transcript somewhere the operator said it must not go.
  if (env.LLM_PROVIDER === 'ollama') {
    return [
      new OpenAiCompatibleProvider({
        name: 'ollama',
        baseUrl: env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1',
        model: env.OLLAMA_MODEL ?? 'llama3.1:8b',
      }),
    ];
  }
```

Create `packages/nlp/src/postmortem/llm-generator.ts`. Read `openai-compatible.ts` first and reuse its exported `SYSTEM_PROMPT`, `render` and `PostmortemSchema`. If they are not exported, export them, and change nothing else in that file.

```ts
import { completeJson, type Llm } from '@clausetrace/llm';
import { PostmortemSchema, SYSTEM_PROMPT, render } from './openai-compatible.js';
import type { Postmortem, PostmortemGenerator, PostmortemInput } from './types.js';

/** The same prompt and schema, behind the router's timeout and fallback chain. */
export class LlmPostmortemGenerator implements PostmortemGenerator {
  readonly name = 'llm';

  constructor(private readonly llm: Llm) {}

  async generate(input: PostmortemInput): Promise<Postmortem> {
    const { value } = await completeJson(
      this.llm,
      {
        tag: 'postmortem',
        maxTokens: 2000,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: render(input) },
        ],
      },
      PostmortemSchema,
    );
    return value;
  }
}
```

Export it from `packages/nlp/src/index.ts`. Add `"@clausetrace/llm": "workspace:*"` to `packages/nlp/package.json`, then run `pnpm install`.

In `apps/api/src/index.ts`, move `const llm = chooseLlm(…)` above `postmortemGenerator`, and change that line to:

```ts
// Through the router when a model is configured: the same timeouts and fallback as
// the live features, and the same egress rule.
const postmortemGenerator = llm !== null ? new LlmPostmortemGenerator(llm) : chooseGenerator(process.env);
```

- [ ] **Step 3: Verify.** `pnpm -r build && pnpm test` → all pass.

- [ ] **Step 4: Commit** `feat: post-mortems go through the router, and local-only means local-only`.

---

### Task 2: The Q&A engine and the ask endpoint

**Files:** create `apps/api/src/qa.ts`, `apps/api/test/qa.test.ts`, `apps/api/test/ask-endpoint.test.ts`; modify `apps/api/src/server.ts`, `apps/api/src/index.ts`.

**Interfaces — Produces:**

```ts
export interface Citation { n: number; docId: string; title: string; source: DocSource; date: string; meetingId: string | null }
export interface Answer { answer: string; citations: Citation[]; answeredBy: 'llm' | 'retrieval' }
export async function answerQuestion(deps: {
  llm: Llm | null;
  search: (req: SearchRequest) => Promise<Match[]>;
}, q: { orgId: string; question: string; excludeMeetingId?: string }): Promise<Answer>;
// ServerDeps gains: ask?: (q: { orgId: string; question: string; excludeMeetingId?: string }) => Promise<Answer>
// POST /api/ask { orgId, question, meetingId? } → Answer (400 on empty question; 501 when ask is not wired)
```

- [ ] **Step 1: Failing tests** `apps/api/test/qa.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { answerQuestion, NOTHING_FOUND } from '../src/qa.js';
import type { Match, SearchRequest } from '../src/retrieval/search.js';

const match = (docId: string, title: string, source: Match['source'] = 'DECISION'): Match => ({
  docId, title, resolution: title, rootCause: '', source, sourceUrl: null,
  meetingId: 'm-1', createdAt: '2026-10-03T09:00:00.000Z', score: 0.03,
  signals: { entity: null, lexical: 0.01, semantic: 0.02 },
});

function searchReturning(matches: Match[]) {
  const requests: SearchRequest[] = [];
  return { requests, search: async (req: SearchRequest) => (requests.push(req), matches) };
}

describe('answerQuestion', () => {
  it('answers from memory and cites only what it was given', async () => {
    const s = searchReturning([match('d1', 'Sessions live in Redis with a one hour expiry'), match('d2', 'Ship on Friday')]);
    const llm = new FakeLlm().reply('ask', { answer: 'Sessions are kept in Redis for an hour [1].', cited: [1, 7] });
    const a = await answerQuestion({ llm, search: s.search }, { orgId: 'o', question: 'where do sessions live?' });
    expect(a.answer).toBe('Sessions are kept in Redis for an hour [1].');
    expect(a.citations).toEqual([
      { n: 1, docId: 'd1', title: 'Sessions live in Redis with a one hour expiry', source: 'DECISION', date: '2026-10-03', meetingId: 'm-1' },
    ]);
    expect(a.answeredBy).toBe('llm');
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain('[1] Sessions live in Redis');
  });

  it('searches the team’s memory and the public corpus, never the asking meeting', async () => {
    const s = searchReturning([]);
    await answerQuestion({ llm: null, search: s.search }, { orgId: 'o', question: 'q', excludeMeetingId: 'm-now' });
    expect(s.requests[0]!.scope).toEqual({
      orgId: 'o', excludeMeetingId: 'm-now',
      sources: ['MEETING', 'DECISION', 'MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'],
    });
  });

  it('says it found nothing rather than guessing', async () => {
    const llm = new FakeLlm();
    const a = await answerQuestion({ llm, search: searchReturning([]).search }, { orgId: 'o', question: 'q' });
    expect(a).toEqual({ answer: NOTHING_FOUND, citations: [], answeredBy: 'retrieval' });
    expect(llm.calls).toHaveLength(0);
  });

  it('lists the closest memories when no model is available', async () => {
    const s = searchReturning([match('d1', 'Sessions live in Redis')]);
    const a = await answerQuestion({ llm: new FakeLlm().reply('ask', new Error('down')), search: s.search }, { orgId: 'o', question: 'q' });
    expect(a.answeredBy).toBe('retrieval');
    expect(a.answer).toContain('Sessions live in Redis');
    expect(a.citations[0]!.docId).toBe('d1');
  });
});
```

Run → FAIL.

- [ ] **Step 2: Implement** `apps/api/src/qa.ts`:

```ts
import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import type { DocSource, Match, SearchRequest } from './retrieval/search.js';

export const NOTHING_FOUND = "I couldn't find anything in your team's memory about that.";

export interface Citation {
  n: number;
  docId: string;
  title: string;
  source: DocSource;
  date: string;
  meetingId: string | null;
}

export interface Answer {
  answer: string;
  citations: Citation[];
  /** 'retrieval' when the answer is the memories themselves, with no model in between. */
  answeredBy: 'llm' | 'retrieval';
}

const AnswerSchema = z.object({ answer: z.string().min(1), cited: z.array(z.number().int()) });

const SOURCES: DocSource[] = ['MEETING', 'DECISION', 'MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'];

const citation = (m: Match, n: number): Citation => ({
  n,
  docId: m.docId,
  title: m.title,
  source: m.source,
  date: m.createdAt.slice(0, 10),
  meetingId: m.meetingId,
});

/** What memory holds, said plainly, when there is no model to phrase an answer. */
function listing(matches: Match[]): Answer {
  return {
    answer: `Closest in your team's memory: ${matches.map((m, i) => `[${i + 1}] ${m.title}`).join('; ')}.`,
    citations: matches.map((m, i) => citation(m, i + 1)),
    answeredBy: 'retrieval',
  };
}

export async function answerQuestion(
  deps: { llm: Llm | null; search: (req: SearchRequest) => Promise<Match[]> },
  q: { orgId: string; question: string; excludeMeetingId?: string },
): Promise<Answer> {
  const matches = await deps.search({
    situationText: q.question,
    entities: [],
    limit: 5,
    scope: {
      orgId: q.orgId,
      ...(q.excludeMeetingId ? { excludeMeetingId: q.excludeMeetingId } : {}),
      sources: SOURCES,
    },
  });
  if (matches.length === 0) return { answer: NOTHING_FOUND, citations: [], answeredBy: 'retrieval' };
  if (deps.llm === null) return listing(matches);

  const sources = matches
    .map((m, i) => `[${i + 1}] ${m.title} (${m.createdAt.slice(0, 10)}): ${m.resolution}${m.rootCause ? ` — ${m.rootCause}` : ''}`)
    .join('\n');
  try {
    const { value } = await completeJson(
      deps.llm,
      {
        tag: 'ask',
        maxTokens: 400,
        messages: [
          {
            role: 'system',
            content: [
              "You answer a team's question from its own meeting memory.",
              'Use only the numbered sources. Cite them inline as [n]. If they do not answer the question, say so plainly.',
              'Reply with JSON: {"answer", "cited": [n, ...]}. Two or three sentences.',
            ].join(' '),
          },
          { role: 'user', content: `Question: ${q.question}\n\nSources:\n${sources}` },
        ],
      },
      AnswerSchema,
    );
    // A citation the model invented is dropped: every [n] shown must point at a source.
    const citations = [...new Set(value.cited)]
      .filter((n) => n >= 1 && n <= matches.length)
      .map((n) => citation(matches[n - 1]!, n));
    return { answer: value.answer, citations, answeredBy: 'llm' };
  } catch {
    return listing(matches);
  }
}
```

Run `qa.test.ts` → 4 passed.

- [ ] **Step 3: Endpoint test** `apps/api/test/ask-endpoint.test.ts`. Use the setup pattern of `meetings-endpoint.test.ts` for `pool`, migrations and `orgId`.

```ts
it('answers through the wired engine, scoped to the asking meeting’s org', async () => {
  const meetingId = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3', type: 'planning' });
  const seen: unknown[] = [];
  const app = createServer({
    pool,
    ask: async (q) => (seen.push(q), { answer: 'Redis [1].', citations: [], answeredBy: 'llm' as const }),
  });
  const res = await request(app).post('/api/ask').send({ orgId: '3f8a1c2e-0000-4000-8000-0000000000aa', question: 'where?', meetingId });
  expect(res.status).toBe(200);
  expect(res.body.answer).toBe('Redis [1].');
  // The meeting's org wins over the body's, as the token would.
  expect(seen).toEqual([{ orgId, question: 'where?', excludeMeetingId: meetingId }]);
});

it('refuses an empty question', async () => {
  const res = await request(createServer({ pool, ask: async () => ({ answer: '', citations: [], answeredBy: 'llm' as const }) }))
    .post('/api/ask').send({ orgId, question: '  ' });
  expect(res.status).toBe(400);
});
```

- [ ] **Step 4: Implement the endpoint** in `server.ts`:
- Add `ask?: (q: { orgId: string; question: string; excludeMeetingId?: string }) => Promise<Answer>;` to `ServerDeps`, importing `type Answer` from `./qa.js`.
- Inside `if (deps.pool)`, add:

```ts
    const AskSchema = z.object({
      orgId: z.string().uuid(),
      question: z.string().trim().min(1).max(500),
      meetingId: z.string().uuid().optional(),
    });

    app.post('/api/ask', (req, res) => {
      if (!deps.ask) {
        res.status(501).json({ error: 'ask_not_available' });
        return;
      }
      const parsed = AskSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      const ask = deps.ask;
      void (async () => {
        const meeting = parsed.data.meetingId ? await getMeeting(pool, parsed.data.meetingId) : null;
        if (parsed.data.meetingId && !visible(req, meeting)) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        // The asking meeting's org, then the token's, then the body's: the body is the
        // one an attacker controls.
        const orgId = meeting?.orgId ?? orgOf(req) ?? parsed.data.orgId;
        res.json(
          await ask({
            orgId,
            question: parsed.data.question,
            ...(parsed.data.meetingId ? { excludeMeetingId: parsed.data.meetingId } : {}),
          }),
        );
      })().catch(() => res.status(500).json({ error: 'ask_failed' }));
    });
```

- In `index.ts`, pass `ask: (q) => answerQuestion({ llm, search: (req) => search({ pool, embedder }, req) }, q),` to `createServer`.

- [ ] **Step 5: Verify.** `pnpm -r build && pnpm exec vitest run apps/api` → all pass.

- [ ] **Step 6: Commit** `feat(api): ask the team's memory — cited answers, and "I don't know" when it doesn't`.

---

### Task 3: Open action items

**Files:** create `apps/api/src/db/actions.ts` and `apps/api/test/db/actions.test.ts`; modify `apps/api/src/server.ts` and `apps/api/test/ask-endpoint.test.ts` (endpoint tests live there too).

**Interfaces — Produces:**

```ts
export interface OpenActionItem { id: string; text: string; owner: string | null; meetingId: string; meetingTitle: string; createdAt: string }
export async function openActionItems(pool: Pool, orgId: string, limit?: number): Promise<OpenActionItem[]>;  // newest first, default 20
export async function setActionItemStatus(pool: Pool, id: string, status: 'open' | 'done', closedInMeeting?: string): Promise<boolean>;
// GET  /api/action-items?orgId=<uuid>          → OpenActionItem[]
// PATCH /api/action-items/:id { status, meetingId? } → 204, 404 unknown
```

- [ ] **Step 1: Failing tests** `apps/api/test/db/actions.test.ts`, with setup like `notes.test.ts`:

```ts
it('lists open action items across meetings, newest first, with the meeting they came from', async () => {
  const older = await createMeeting(pool, { orgId, title: 'Monday standup', severity: 'SEV-3', type: 'standup' });
  const newer = await createMeeting(pool, { orgId, title: 'Auth planning', severity: 'SEV-3', type: 'planning' });
  await saveNotes(pool, older, 1, { action_items: [{ text: 'Rotate the keys', segmentIds: ['s1'], owner: 'Arun' }] });
  await saveNotes(pool, newer, 1, { action_items: [{ text: 'Write the session store', segmentIds: ['s1'], owner: 'Dev' }] });
  await saveOutcomes(pool, older);
  await saveOutcomes(pool, newer);

  const items = await openActionItems(pool, orgId);
  expect(items.map((i) => [i.text, i.owner, i.meetingTitle])).toEqual([
    ['Write the session store', 'Dev', 'Auth planning'],
    ['Rotate the keys', 'Arun', 'Monday standup'],
  ]);
});

it('drops an item once it is done, and says when there was nothing to change', async () => {
  const [first] = await openActionItems(pool, orgId);
  expect(await setActionItemStatus(pool, first!.id, 'done')).toBe(true);
  expect((await openActionItems(pool, orgId)).map((i) => i.id)).not.toContain(first!.id);
  expect(await setActionItemStatus(pool, '3f8a1c2e-0000-4000-8000-0000000000ff', 'done')).toBe(false);
});
```

Use a fresh org for this file (`createOrg(pool, 'actions-org')`), so other files' items never appear. Run → FAIL.

- [ ] **Step 2: Implement** `apps/api/src/db/actions.ts`:

```ts
import type { Pool } from 'pg';

export interface OpenActionItem {
  id: string;
  text: string;
  owner: string | null;
  meetingId: string;
  meetingTitle: string;
  createdAt: string;
}

/** What the team said it would do and has not yet done, newest first. */
export async function openActionItems(pool: Pool, orgId: string, limit = 20): Promise<OpenActionItem[]> {
  const { rows } = await pool.query(
    `select a.id, a.text, a.owner, a.meeting_id, m.title, a.created_at
       from action_items a join meetings m on m.id = a.meeting_id
      where a.org_id = $1 and a.status = 'open'
      order by a.created_at desc
      limit $2`,
    [orgId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    text: r.text,
    owner: r.owner,
    meetingId: r.meeting_id,
    meetingTitle: r.title,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function setActionItemStatus(
  pool: Pool,
  id: string,
  status: 'open' | 'done',
  closedInMeeting?: string,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update action_items set status = $2, closed_in_meeting = $3 where id = $1`,
    [id, status, status === 'done' ? (closedInMeeting ?? null) : null],
  );
  return (rowCount ?? 0) > 0;
}
```

- [ ] **Step 3: Endpoints.** Tests, appended to `ask-endpoint.test.ts`:
  - `GET /api/action-items?orgId=<orgId>` → 200, an array.
  - A missing or invalid `orgId` → 400.
  - `PATCH /api/action-items/<unknown uuid>` with `{ status: 'done' }` → 404.
  - `PATCH` on a real item → 204.

  To create a real item, use `saveNotes` + `saveOutcomes`, then `openActionItems`.

  Implementation in `server.ts`, inside `if (deps.pool)`:

```ts
    app.get('/api/action-items', (req, res) => {
      const orgId = orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
      if (!UUID.test(orgId)) {
        res.status(400).json({ error: 'invalid_org' });
        return;
      }
      void openActionItems(pool, orgId)
        .then((items) => res.json(items))
        .catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    const ActionStatusSchema = z.object({
      status: z.enum(['open', 'done']),
      meetingId: z.string().uuid().optional(),
    });

    app.patch('/api/action-items/:id', (req, res) => {
      const parsed = ActionStatusSchema.safeParse(req.body);
      if (!parsed.success || !UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void setActionItemStatus(pool, req.params.id, parsed.data.status, parsed.data.meetingId)
        .then((ok) => (ok ? res.status(204).end() : res.status(404).json({ error: 'not_found' })))
        .catch(() => res.status(500).json({ error: 'update_failed' }));
    });
```

Run `pnpm exec vitest run apps/api` → all pass.

- [ ] **Step 4: Commit** `feat(api): open action items across meetings, and marking them done`.

---

### Task 4: Ask and open items on the dashboard

**Files:**
- Create: `apps/web/src/components/AskBox.tsx` (+ test), `apps/web/src/panels/OpenItems.tsx` (+ test)
- Modify: `apps/web/src/api.ts` (+ test), `apps/web/src/App.tsx`, `apps/web/src/store/meetingStore.ts` (expose the meeting's `orgId`)

**Interfaces — Produces:**
- `askMemory(apiUrl, { orgId, question, meetingId }): Promise<Answer>`
- `fetchOpenItems(apiUrl, orgId): Promise<OpenActionItem[]>`
- `markItemDone(apiUrl, id, meetingId): Promise<void>`
- `MeetingMeta` gains `orgId: string`

The web's `Answer`, `Citation` and `OpenActionItem` types are declared in `api.ts` with the same fields as Tasks 2 and 3.

- [ ] **Step 1: The meeting's org.** `GET /api/meetings/:id` already returns `orgId` (it returns the `MeetingRow`). Add `orgId: string` to `MeetingMeta` and make sure `fetchMeeting` keeps it. Check with `grep -n "MeetingMeta\|orgId" apps/web/src/api.ts apps/web/src/store/meetingStore.ts`. If `fetchMeeting` maps fields explicitly, add `orgId`. Update any test fixture that builds a `MeetingMeta` literal.

- [ ] **Step 2: Failing tests.**

`apps/web/test/AskBox.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AskBox } from '../src/components/AskBox.js';

describe('AskBox', () => {
  it('asks, then shows the answer with its sources', async () => {
    const ask = vi.fn(async () => ({
      answer: 'Sessions are kept in Redis for an hour [1].',
      citations: [{ n: 1, docId: 'd1', title: 'Sessions live in Redis', source: 'DECISION' as const, date: '2026-10-03', meetingId: 'm1' }],
      answeredBy: 'llm' as const,
    }));
    render(<AskBox ask={ask} />);
    fireEvent.change(screen.getByRole('textbox', { name: /ask your team's memory/i }), { target: { value: 'where do sessions live?' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(await screen.findByText('Sessions are kept in Redis for an hour [1].')).toBeInTheDocument();
    expect(screen.getByText('[1] Sessions live in Redis · 2026-10-03')).toBeInTheDocument();
    expect(ask).toHaveBeenCalledWith('where do sessions live?');
  });

  it('does not ask an empty question', () => {
    const ask = vi.fn();
    render(<AskBox ask={ask} />);
    fireEvent.submit(screen.getByRole('search'));
    expect(ask).not.toHaveBeenCalled();
  });
});
```

`apps/web/test/OpenItems.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OpenItems } from '../src/panels/OpenItems.js';

const items = [
  { id: 'a1', text: 'Write the session store', owner: 'Dev', meetingId: 'm1', meetingTitle: 'Auth planning', createdAt: '2026-10-03T09:00:00.000Z' },
];

describe('OpenItems', () => {
  it('lists what earlier meetings left open, with who owns it', () => {
    render(<OpenItems items={items} onDone={async () => {}} />);
    expect(screen.getByText('Write the session store')).toBeInTheDocument();
    expect(screen.getByText('Dev · Auth planning')).toBeInTheDocument();
  });

  it('marks an item done and removes it', async () => {
    const onDone = vi.fn(async () => {});
    render(<OpenItems items={items} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: /mark done/i }));
    await waitFor(() => expect(screen.queryByText('Write the session store')).not.toBeInTheDocument());
    expect(onDone).toHaveBeenCalledWith('a1');
  });

  it('renders nothing when nothing is open', () => {
    const { container } = render(<OpenItems items={[]} onDone={async () => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
```

Add `api.test.ts` cases for `askMemory` (POST JSON body to `/api/ask`), `fetchOpenItems` (GET `/api/action-items?orgId=…`) and `markItemDone` (PATCH `{ status: 'done', meetingId }`), following that file's `stubFetch` pattern. Run → FAIL.

- [ ] **Step 3: Implement.**

`AskBox.tsx`:

```tsx
import { useState, type JSX } from 'react';
import type { Answer } from '../api.js';

/** A question to the team's memory, answered with the sources it rests on. */
export function AskBox({ ask }: { ask: (question: string) => Promise<Answer> }): JSX.Element {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="flex flex-col gap-2 rounded border border-edge bg-ink-panel px-4 py-3">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const q = question.trim();
          if (q === '' || busy) return;
          setBusy(true);
          void ask(q)
            .then(setAnswer)
            .catch(() => setAnswer({ answer: 'Memory could not be reached.', citations: [], answeredBy: 'retrieval' }))
            .finally(() => setBusy(false));
        }}
        className="flex gap-2"
      >
        <input
          aria-label="Ask your team's memory"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask your team's memory — e.g. what did we decide about sessions?"
          className="min-w-0 flex-1 rounded border border-edge bg-ink px-3 py-2 text-[13px] text-fg-bright placeholder:text-fg-faint"
        />
        <button type="submit" disabled={busy} className="rounded bg-signal-info px-3 py-2 text-xs font-semibold text-ink disabled:opacity-50">
          {busy ? 'Asking…' : 'Ask'}
        </button>
      </form>
      {answer !== null && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[14px] leading-relaxed text-fg-body">{answer.answer}</p>
          {answer.citations.map((c) => (
            <span key={c.docId} className="font-mono text-[11px] text-fg-faint">
              [{c.n}] {c.title} · {c.date}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
```

`OpenItems.tsx`:

```tsx
import { useState, type JSX } from 'react';
import type { OpenActionItem } from '../api.js';

/** What earlier meetings promised and nobody has closed — the first thing a team should see. */
export function OpenItems({
  items,
  onDone,
}: {
  items: OpenActionItem[];
  onDone: (id: string) => Promise<void>;
}): JSX.Element | null {
  const [done, setDone] = useState<Set<string>>(new Set());
  const open = items.filter((i) => !done.has(i.id));
  if (open.length === 0) return null;
  return (
    <section aria-label="Open from earlier meetings" className="rounded border border-signal-warn/40 bg-ink-panel px-4 py-3">
      <h2 className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-faint">
        Open from earlier meetings · {open.length}
      </h2>
      <ul className="flex flex-col gap-2">
        {open.map((i) => (
          <li key={i.id} className="flex items-start gap-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-[14px] text-fg-body">{i.text}</span>
              <span className="text-[11px] text-fg-faint">{[i.owner, i.meetingTitle].filter(Boolean).join(' · ')}</span>
            </div>
            <button
              type="button"
              aria-label={`Mark done: ${i.text}`}
              onClick={() => void onDone(i.id).then(() => setDone((s) => new Set(s).add(i.id)))}
              className="flex-none rounded border border-edge-btn px-2 py-1 text-[11px] text-fg-mid hover:bg-ink-chip"
            >
              Mark done
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
```

Before using `border-signal-warn` and `text-ink`, check that the colour tokens exist with `grep -n "warn\|signal" apps/web/tailwind.config.js`. If `signal-warn` does not exist, use the token the codebase uses for caution (for example `sev` or `signal-bad`).

`api.ts`: add the three functions and types, following `closeMeeting` and `setMeetingType`.

`App.tsx`: above `<MatchesPanel />` in the first column, wrap the column in `flex flex-col gap-3`, then:
- render `<AskBox ask={(q) => askMemory(API_URL, { orgId, question: q, meetingId: MEETING_ID })} />`;
- render `<OpenItems items={openItems} onDone={(id) => markItemDone(API_URL, id, MEETING_ID)} />`;
- read `orgId` from `useMeetingStore((s) => s.meeting?.orgId)`;
- fetch `openItems` once `orgId` is known, in a `useEffect` with `useState<OpenActionItem[]>([])`.

Render both only when `orgId` is known.

- [ ] **Step 4: Verify.** `pnpm -r build && pnpm -r typecheck && pnpm test` → all pass. Then run the e2e suite (fresh database) → 6 passed.

- [ ] **Step 5: Commit** `feat(web): ask the team's memory, and see what earlier meetings left open`.

---

### Task 5: Discord — `/ask`, open items at join, the summary at the end

**Files:**
- Modify: `apps/ingest-worker/src/bot/commands.ts`, `bot/handler.ts`, `bot/meetings-api.ts`, `src/discord/client.ts`, `src/index.ts`
- Tests and fakes: `test/bot-commands.test.ts`, `test/bot-handler.test.ts`, `test/meetings-api.test.ts`, `test/fakes/meetings-api.ts`

**Interfaces — Produces:**

```ts
// commands.ts
type BotCommand = … | { kind: 'ask'; userId: string; voiceChannel: VoiceChannelRef | null; question: string };
// COMMANDS gains a second top-level command: { name: 'ask', description, options: [{ type: 3, name: 'question', required: true }] }
// meetings-api.ts — MeetingsApi gains:
ask(question: string, meetingId: string | null): Promise<{ answer: string; citations: Array<{ n: number; title: string; date: string }> }>;
openItems(): Promise<Array<{ text: string; owner: string | null; meetingTitle: string }>>;
closingText(meetingId: string): Promise<string | null>;  // summary text, or the post-mortem's summary + resolution; null until written
// handler.ts — BotDeps gains:
post?: (channelId: string, text: string) => Promise<void>;
pollMs?: number;      // 5000
pollTimes?: number;   // 24
```

- [ ] **Step 1: Failing tests.**

`bot-commands.test.ts`: `toBotCommand` of an interaction with `commandName: 'ask'` and a `getString('question')` of `'where do sessions live?'` maps to `{ kind: 'ask', userId: 'u1', voiceChannel: null, question: 'where do sessions live?' }`. `COMMANDS` now has two entries, named `clausetrace` and `ask`. Update the existing "defines one command" test to `toHaveLength(2)`, and check `COMMANDS.map(c => c.name)`.

`bot-handler.test.ts`. Extend `FakeMeetingsApi` with:
- `answer`, defaulting to `{ answer: 'Redis [1].', citations: [{ n: 1, title: 'Sessions live in Redis', date: '2026-10-03' }] }`;
- `items: Array<…> = []`;
- `closing = new Map<string, string>()`, where `closingText` returns `closing.get(id) ?? null`;
- an `asked: Array<[string, string | null]>` record.

Start the bot with `post: async (c, t) => void posts.push([c, t])`, `pollMs: 5` and `pollTimes: 5`. Then:

```ts
it('answers /ask from memory with its sources, using the meeting running in that channel', async () => {
  await gateway.invoke(join(general));
  const reply = await gateway.invoke({ kind: 'ask', userId: 'u1', voiceChannel: general, question: 'where do sessions live?' });
  expect(api.asked).toEqual([['where do sessions live?', 'meeting-1']]);
  expect(reply.ephemeral).toBe(false);
  expect(reply.text).toContain('Redis [1].');
  expect(reply.text).toContain('[1] Sessions live in Redis · 2026-10-03');
});

it('lists what earlier meetings left open when a meeting starts', async () => {
  api.items = [{ text: 'Write the session store', owner: 'Dev', meetingTitle: 'Auth planning' }];
  const reply = await gateway.invoke(join(general));
  expect(reply.text).toContain('Open from earlier: ');
  expect(reply.text).toContain('Write the session store (Dev, from Auth planning)');
});

it('posts the summary to the channel once it is written', async () => {
  await gateway.invoke(join(general));
  await gateway.invoke(end(general));
  api.closing.set('meeting-1', 'The team chose Redis for sessions.');
  await new Promise((r) => setTimeout(r, 50));
  expect(posts).toEqual([['v1', '📝 **Summary**\nThe team chose Redis for sessions.']]);
});

it('posts nothing if no summary appears in time', async () => {
  await gateway.invoke(join(general));
  await gateway.invoke(end(general));
  await new Promise((r) => setTimeout(r, 60));
  expect(posts).toEqual([]);
});
```

`meetings-api.test.ts`:
- **`ask`** POSTs `{ orgId, question, meetingId }` to `/api/ask`.
- **`openItems`** GETs `/api/action-items?orgId=…`.
- **`closingText`** returns the summary's `summary` when `/summary` is 200; otherwise `/postmortem`'s `summary` + `' '` + `resolution`; and `null` when both are 404.

Run → FAIL.

- [ ] **Step 2: Implement.**

`commands.ts`:
- Add the `ask` variant to `BotCommand`.
- Add `ASK_COMMAND = 'ask'` and the command definition `{ name: 'ask', description: "Ask your team's memory", options: [{ type: 3, name: 'question', description: 'What do you want to know?', required: true }] }` to `COMMANDS`.
- In `toBotCommand`, before the `COMMAND_NAME` check: `if (i.commandName === ASK_COMMAND) { const question = i.options.getString('question'); return question ? { kind: 'ask', userId: i.user.id, voiceChannel, question } : null; }`. Compute `voiceChannel` first.
- `getSubcommand()` throws for a command without subcommands in discord.js. Only call it after the `ask` branch has returned. The adapter in `client.ts` passes `interaction.options.getSubcommand()` lazily (it is a function), so that holds.

`meetings-api.ts`: add the three methods to the interface and to `HttpMeetingsApi`, using `this.request`:

```ts
  async ask(question: string, meetingId: string | null) {
    const res = await this.request('/api/ask', {
      method: 'POST',
      body: JSON.stringify({ orgId: this.opts.orgId, question, ...(meetingId ? { meetingId } : {}) }),
    });
    if (!res.ok) throw new Error(`api refused the question: ${res.status}`);
    return (await res.json()) as { answer: string; citations: Array<{ n: number; title: string; date: string }> };
  }

  async openItems() {
    const res = await this.request(`/api/action-items?orgId=${this.opts.orgId}`);
    if (!res.ok) return [];
    return (await res.json()) as Array<{ text: string; owner: string | null; meetingTitle: string }>;
  }

  /** What to post when a meeting ends: its summary, or an incident's post-mortem. */
  async closingText(meetingId: string): Promise<string | null> {
    const summary = await this.request(`/api/meetings/${meetingId}/summary`);
    if (summary.ok) return ((await summary.json()) as { summary: string }).summary;
    const pm = await this.request(`/api/meetings/${meetingId}/postmortem`);
    if (!pm.ok) return null;
    const doc = (await pm.json()) as { summary: string; resolution: string };
    return `${doc.summary} ${doc.resolution}`.trim();
  }
```

`handler.ts`:
- **Join:** after a successful `api.open`, fetch `const open = (await deps.api.openItems().catch(() => [])).slice(0, 5);`. When it is not empty, append `\nOpen from earlier: ` plus the lines `• ${text} (${owner ? `${owner}, ` : ''}from ${meetingTitle})`, joined with `\n`.
- **`ask`:**

```ts
  async function ask(voice: VoiceChannelRef | null, question: string): Promise<BotReply> {
    await prune();
    const meetingId = voice ? (sessions.get(voice.id) ?? null) : null;
    try {
      const a = await deps.api.ask(question, meetingId);
      const sources = a.citations.map((c) => `[${c.n}] ${c.title} · ${c.date}`).join('\n');
      return publicly(sources === '' ? a.answer : `${a.answer}\n${sources}`);
    } catch (err: unknown) {
      return privately(`Couldn't ask memory: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
```

- **End:** after a successful close, start, without awaiting, `void postClosing(channelId, meetingId)`:

```ts
  /** The summary arrives after the reply: closure writes it once the final notes land. */
  async function postClosing(channelId: string, meetingId: string): Promise<void> {
    if (!deps.post) return;
    for (let i = 0; i < (deps.pollTimes ?? 24); i++) {
      await new Promise((r) => setTimeout(r, deps.pollMs ?? 5_000));
      const text = await deps.api.closingText(meetingId).catch(() => null);
      if (text !== null) {
        await deps.post(channelId, `📝 **Summary**\n${text}`).catch(() => undefined);
        return;
      }
    }
  }
```

- Route `cmd.kind === 'ask'` to `ask(cmd.voiceChannel, cmd.question)`.

`index.ts` (worker): pass `post: async (channelId, text) => { await discord.announce(channelId, text); }` into `startBot`. `announce` already exists and returns the message id, which is ignored here.

- [ ] **Step 3: Verify.** `pnpm --filter @clausetrace/ingest-worker typecheck && pnpm exec vitest run apps/ingest-worker` → all pass. Update `docs/discord-live.md`'s checklist with:
  - "`/ask what did we decide about …`: a cited answer";
  - "after `/clausetrace end`, the summary is posted to the channel within about a minute";
  - "`/clausetrace join` lists open items from earlier meetings".

- [ ] **Step 4: Commit** `feat(worker): /ask, open items when a meeting starts, and the summary when it ends`.

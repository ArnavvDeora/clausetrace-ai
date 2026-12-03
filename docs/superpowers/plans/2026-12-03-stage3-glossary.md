# Stage 3: Glossary Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A team keeps a glossary of its own words. ClauseTrace suggests terms after each document upload and each meeting close. People accept, edit or dismiss them. Accepted terms become Deepgram keyterms at stream start (accepted terms first). Their `sounds_like` spellings repair that team's transcripts before notes run, and the notes calls get them as a spelling reference. This is section "3. Glossary" of `docs/superpowers/specs/2026-12-02-accounts-tasks-context-design.md`.

**Architecture:** A new table `glossary_terms` (`db/migrations/020_glossary.sql`) is read and written only through `apps/api/src/db/glossary-terms.ts`. Suggestion is plain regex: entity extraction plus repeated capitalised names, in `apps/api/src/glossary/candidates.ts`. It runs detached after an upload and after a close, in `glossary/suggest.ts`. The keyterm list for a meeting comes from `meetingKeyterms()` in `db/glossary.ts`, in this order: agenda → accepted → frequency terms. It is cut by the worker's own cap, which moves into `@clausetrace/nlp` so the api and the worker share one rule. Team `sounds_like` pairs are compiled into escaped alias rules by `compileSoundsLike()` in `@clausetrace/nlp`. They are held per team in an in-process cache (`glossary/cache.ts`) and handed to that meeting's enricher. A small `spellingReference()` builder adds the accepted terms to the notes prompts. A "Glossary" panel sits under Team Documents.

**Tech Stack:** TypeScript 5.5, Node 20, Express 4.19, Postgres 16, zod 3.23, React 18.3 + Tailwind 3 + Zustand 4.5, Vitest 2.1 + supertest 7 + Testing Library.

## Global Constraints

- `glossary_terms`: id, org_id, term text, sounds_like text[], status enum `suggested|accepted|dismissed`, source enum `document|meeting|manual`, uses int, created_by null, updated_at. Unique (org_id, lower(term)).
- Suggest candidate terms "existing entity extraction: TECH, IDENTIFIER, INSTANCE, VERSION, SERVICE_NAME, plus capitalised multi-word names repeated ≥ 2 times" as `suggested`; **never auto-accept**.
- "Accepted terms, capped at 50 by uses (Deepgram limit used in the worker), become keyterms at stream start (merged with today's keyterm list, the accepted glossary taking priority)."
- "`sounds_like` spellings feed the ASR repair step for that team, before notes run, using the same machinery as the built-in aliases."
- "The notes prompt receives the accepted terms (capped) as the spelling reference."
- Page under Team Documents: "Suggested (accept / edit / dismiss), Accepted (edit, sounds-like, remove). Members+ edit; Viewers read. Over the cap, the page says which terms are not sent."
- Role matrix row: "Upload/delete documents, edit glossary, attach documents" — Owner ✓, Admin ✓, Member ✓, Viewer –. Reads are every role's.
- Errors: "forbidden actions return 403 with a reason the UI shows; the glossary cap is explained on the page."
- Context costs "no extra live LLM calls": suggestion and repair are regex only.
- Worker caps stay as they are: `MAX_TERMS = 50`, `MAX_KEYTERM_TOKENS = 300` (Deepgram allows 100 / 500).
- Fixed cross-stage names (shared contract): `acceptedTerms(pool, orgId, cap = 50): Promise<Array<{ term: string; soundsLike: string[]; uses: number }>>` (uses desc) and `suggestTerms(pool, orgId, candidates: string[], source: 'document' | 'meeting'): Promise<number>`, both in `apps/api/src/db/glossary-terms.ts`. The keyterms go through `glossaryFor(meetingId)` in `apps/api/src/index.ts`.
- Branch `glossary` off `tasks`, in worktree `.worktrees/glossary`. Merged after the 2026-12-05 demo. Nothing deploys before then.
- Migration is `db/migrations/020_glossary.sql`. Additive only. RLS policy on org_id in the 016/018 style.
- No new npm package anywhere in this stage.
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Web tests run only from the uppercase drive in PowerShell: `Set-Location E:\clausetrace-ai\.worktrees\glossary; pnpm vitest run apps/web/...` (a lowercase `e:` cwd breaks React with a null `useState`).
- Build with `pnpm -r --filter "./packages/*" --filter "./apps/*" build`, never plain `pnpm -r build`. Rebuild after changing `packages/nlp`, or the api typecheck will not see the new exports.
- Api DB tests need Postgres on localhost:5433: run `docker compose up -d` first.

## Decisions made while planning

1. **Keyterm order and cap.** `meetingKeyterms()` sends `capKeyterms([agenda terms, accepted terms (top 50 by uses), teamGlossary frequency terms])`. `capKeyterms` (50 terms, 300 tokens) moves from the worker into `@clausetrace/nlp`. *Reason:* the worker applies the same function again, so accepted terms can never be pushed out by frequency terms, and nothing the api sends is over the worker's caps. `GLOSSARY_CAP = 40` stays as the size of the frequency query alone.
2. **"Not sent" on the page.** A term is marked not sent when it is outside `capKeyterms(accepted terms by uses)`. The page also says that a meeting's agenda items go first and may push out the last few. *Reason:* the agenda is different for every meeting, so the page can only state the cap that is always true.
3. **`sounds_like` becomes alias rules.** `compileSoundsLike()` turns each spelling into a `[RegExp, term]` rule:
   - regex characters are escaped;
   - spaces match `[\s-]+`;
   - word boundaries are checked with lookarounds, not `\b`, because a spelling can start with a symbol;
   - the flags are `gi`, and the longest spelling goes first;
   - a spelling under 3 characters, or with no letter in it, is dropped.

   The rules are applied in one pass over the text, as a single alternation, so a term that was just written is never rewritten by a shorter spelling. A function replacer means a `$` in a term is never expanded. They run after the built-in `ALIASES` and before the fuzzy dictionary repair. *Reason:* this is the built-in aliases' rule shape and the same point in the pipeline. Escaping stops a user's spelling from becoming a regex.
4. **Accepted terms join the fuzzy repair dictionary for that team.** *Reason:* nlp's rule is that the repair dictionary equals what the ASR is boosted with, and accepted terms are now boosted. The existing 6-character minimum keeps this conservative.
5. **Team scoping and caching.** A per-team `GlossaryCache` holds `{ terms, rules }`:
   - `get(orgId)` is synchronous, because `prepare()` runs on every line;
   - it is loaded when a meeting's consumer starts;
   - it is refreshed after every glossary write through a new `onGlossaryChanged(orgId)` server dep;
   - a 60 s TTL is the safety net;
   - a generation counter stops an older load from overwriting a newer one.

   Each enricher reads only its own meeting's team. *Reason:* the built-in aliases are global constants, but team pairs must never touch another team's transcript.
6. **Suggestion after upload.** `withSuggestions()` wraps the `DocumentIngest` in `index.ts`. When an upload creates a new document, it fires `suggestFromDocument()` and does not await it. *Reason:* the upload response must not wait, and a failure only logs. A re-upload of the same file is skipped, because it found nothing new.
7. **Suggestion after close.** `meetingClosed()` fires `suggestFromMeeting()` straight away, for every close reason including `stale`, and outside the notes → outcomes → closure chain. *Reason:* the segments are already final and repaired, it costs no model call, and it must never delay the summary.
8. **How candidates are extracted.**
   - Text: the full document (all passages) or the final transcript.
   - Entities: `extractEntities()` from `@clausetrace/extract`, keeping TECH, IDENTIFIER, INSTANCE, VERSION and SERVICE_NAME, using `rawValue` so the spoken or written casing survives.
   - Names: runs of 2–4 capitalised words (`[A-Z][A-Za-z0-9]*` joined by a space or hyphen). Leading sentence words ("The", "So", "Okay"…) are stripped. Names are counted case-insensitively and kept at 2 or more.
   - Everything is ranked by how often it occurs, at most 30 per run.

   *Reason:* this is the spec's list. It reuses the extractor that documents and the Call 1 replay already use, and it stays deterministic.
9. **`uses`.** It counts the documents and meetings that suggested the term. It starts at 1 and goes up on conflict whatever the status is. A suggestion never changes a status, so a dismissed term is never suggested again. *Reason:* the spec ranks by uses but does not define it. This is the only signal available without a live LLM call.
10. **"Remove" means dismiss.** There is no DELETE route. Manually adding a term that already exists makes it accepted. *Reason:* a removed term must not come back from the next meeting's suggestions.
11. **Spelling reference.** At most 40 terms and 600 characters, sent in both the live notes call and the close pass. With no glossary dep the prompt is byte-identical to today's. *Reason:* the token budget, and `scripts/eval-call.mjs` relies on the unchanged call.
12. **Roles.** `GET /api/glossary` is open to every role. `POST /api/glossary` and `PATCH /api/glossary/:id` use `requireRole('member')`. *Reason:* the "edit glossary" cell of the role matrix.
13. **Call 1 replay.** `scripts/eval-call.mjs --glossary <file>` and a new `fixtures/eval-v2/call1/glossary.json` with a team-only pair, `card → cart`, which is too risky as a global alias. The conflicts half of the spec's check needs an attached design doc, so it is Stage 4's. *Reason:* the replay should show what only a team glossary can fix.

---

## File structure

| Path | Action | Single responsibility |
|---|---|---|
| `db/migrations/020_glossary.sql` | create | `glossary_status`, `glossary_source` enums, `glossary_terms` table, unique index, RLS |
| `apps/api/src/db/glossary-terms.ts` | create | every SQL statement for glossary terms: `acceptedTerms`, `suggestTerms`, `listGlossary`, `addTerm`, `updateTerm`; `cleanTerm`, `cleanSoundsLike`, `markSent` |
| `packages/nlp/src/asr-repair.ts` | modify | `AliasRule`, `compileSoundsLike`, `applyAliases`; `repair()` takes team rules |
| `packages/nlp/src/keyterms.ts` | modify | gains `capKeyterms`, `estimateTokens`, `MAX_TERMS`, `MAX_KEYTERM_TOKENS` (moved from the worker) |
| `packages/nlp/src/index.ts` | modify | exports the above |
| `apps/ingest-worker/src/transcribers/keyterms.ts` | modify | re-exports the cap from nlp; keeps `mergeKeyterms`, `keytermParams` |
| `apps/api/src/db/glossary.ts` | modify | `agendaTerms`, `meetingKeyterms` (agenda → accepted → frequency, capped) |
| `apps/api/src/glossary/candidates.ts` | create | `glossaryCandidates(text)`: entity types + repeated capitalised names |
| `apps/api/src/glossary/suggest.ts` | create | `suggestFromDocument`, `suggestFromMeeting`, `withSuggestions` |
| `apps/api/src/glossary/cache.ts` | create | `createGlossaryCache`, `TeamGlossary`, `EMPTY_GLOSSARY` |
| `apps/api/src/pipeline/enrich.ts` | modify | `teamGlossary` dep used by `prepare()` |
| `apps/api/src/pipeline/spelling.ts` | create | `spellingReference(terms)` notes-prompt block |
| `apps/api/src/pipeline/notes.ts` | modify | `glossary` dep; block in live update and close pass |
| `apps/api/src/routes/glossary.ts` | create | `GET/POST /api/glossary`, `PATCH /api/glossary/:id` |
| `apps/api/src/server.ts` | modify | mount glossary routes; `onGlossaryChanged` dep |
| `apps/api/src/index.ts` | modify | `glossaryFor` → `meetingKeyterms`; cache; enricher + notes deps; suggestion hooks |
| `apps/web/src/api.ts` | modify | `GlossaryTerm`, `Glossary`, `fetchGlossary`, `addGlossaryTerm`, `updateGlossaryTerm` |
| `apps/web/src/components/GlossaryPanel.tsx` | create | Suggested / Accepted lists, add form, cap notice |
| `apps/web/src/App.tsx` | modify | GlossaryPanel under DocumentsPanel in the documents view |
| `scripts/eval-call.mjs` | modify | `--glossary <file>` and a glossary-in-notes line |
| `fixtures/eval-v2/call1/glossary.json` | create | the Call 1 team glossary |
| `README.md`, `docs/deploy.md` | modify | glossary section; migration 020 note |
| Tests | create/modify | `apps/api/test/db/glossary-terms.test.ts`, `apps/api/test/db/glossary.test.ts`, `packages/nlp/test/asr-repair.test.ts`, `packages/nlp/test/keyterms-cap.test.ts`, `apps/api/test/glossary/candidates.test.ts`, `apps/api/test/glossary/suggest.test.ts`, `apps/api/test/glossary/cache.test.ts`, `apps/api/test/pipeline/enrich.test.ts`, `apps/api/test/pipeline/spelling.test.ts`, `apps/api/test/glossary-endpoint.test.ts`, `apps/api/test/accounts/role-matrix.test.ts`, `apps/api/test/eval/call1-fixture.test.ts`, `apps/web/test/GlossaryPanel.test.tsx`, `apps/web/test/role-controls.test.tsx` |

---

### Task 1: Migration 020 — `glossary_terms`

**Files:**
- Create: `db/migrations/020_glossary.sql`
- Test: `apps/api/test/db/glossary-terms.test.ts` (created here; Task 2 adds to it)

**Interfaces:**
- Consumes: `orgs`, `users` tables (018).
- Produces: table `glossary_terms(id, org_id, term, sounds_like, status glossary_status, source glossary_source, uses, created_by, updated_at)`, unique index `glossary_terms_org_term_key` on `(org_id, lower(term))`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/test/db/glossary-terms.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `glossary-terms-${randomUUID()}`);
  otherOrg = await createOrg(pool, `glossary-terms-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from glossary_terms where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

describe('020_glossary', () => {
  it('keeps one row per team per term, whatever the case', async () => {
    await pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'Razorpay', 'manual')`, [orgId]);
    await expect(
      pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'razorpay', 'meeting')`, [orgId]),
    ).rejects.toMatchObject({ code: '23505' });
    // Another team may have the same word.
    await pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'razorpay', 'meeting')`, [otherOrg]);
  });

  it('defaults to a suggested term seen once, with no spellings', async () => {
    const { rows } = await pool.query(
      `insert into glossary_terms (org_id, term, source) values ($1, 'pgbouncer', 'document')
       returning status::text, uses, sounds_like, created_by`,
      [orgId],
    );
    expect(rows[0]).toEqual({ status: 'suggested', uses: 1, sounds_like: [], created_by: null });
  });

  it('refuses a status or source outside the enums', async () => {
    await expect(
      pool.query(`insert into glossary_terms (org_id, term, source, status) values ($1, 'x1', 'manual', 'maybe')`, [orgId]),
    ).rejects.toThrow();
    await expect(pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'x2', 'email')`, [orgId])).rejects.toThrow();
  });

  it('has row-level security on, like every team table', async () => {
    const { rows } = await pool.query(`select relrowsecurity from pg_class where relname = 'glossary_terms'`);
    expect(rows[0].relrowsecurity).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `docker compose up -d; pnpm vitest run apps/api/test/db/glossary-terms.test.ts`
Expected: FAIL with `relation "glossary_terms" does not exist`.

- [ ] **Step 3: Write the migration**

```sql
-- db/migrations/020_glossary.sql
-- Glossary (spec 2026-12-02 §3). Additive: no existing table changes.
do $$ begin
  create type glossary_status as enum ('suggested', 'accepted', 'dismissed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type glossary_source as enum ('document', 'meeting', 'manual');
exception when duplicate_object then null; end $$;

create table if not exists glossary_terms (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  -- A keyterm is a term, not a sentence: the worker drops anything over 40 characters.
  term         text not null check (length(btrim(term)) between 1 and 40),
  -- How the ASR mishears it ("razor pay"); repaired to `term` in this team's meetings only.
  sounds_like  text[] not null default '{}',
  -- Suggestions are never accepted automatically.
  status       glossary_status not null default 'suggested',
  source       glossary_source not null,
  -- How many documents and meetings suggested it: accepted terms are sent in this order.
  uses         int not null default 1,
  created_by   uuid null references users(id) on delete set null,
  updated_at   timestamptz not null default now()
);
create unique index if not exists glossary_terms_org_term_key on glossary_terms (org_id, lower(term));
create index if not exists glossary_terms_accepted_idx on glossary_terms (org_id, uses desc) where status = 'accepted';

alter table glossary_terms enable row level security;

drop policy if exists glossary_terms_org_isolation on glossary_terms;
create policy glossary_terms_org_isolation on glossary_terms
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run apps/api/test/db/glossary-terms.test.ts apps/api/test/db/migrate.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add db/migrations/020_glossary.sql apps/api/test/db/glossary-terms.test.ts
git commit -m "feat(db): glossary_terms table, one row per team per term" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Glossary data layer — `db/glossary-terms.ts`

**Files:**
- Create: `apps/api/src/db/glossary-terms.ts`
- Test: `apps/api/test/db/glossary-terms.test.ts` (append)

**Interfaces:**
- Consumes: `glossary_terms` (Task 1).
- Produces:
  - `type GlossaryStatus = 'suggested' | 'accepted' | 'dismissed'`
  - `type GlossarySource = 'document' | 'meeting' | 'manual'`
  - `interface GlossaryTerm { id: string; term: string; soundsLike: string[]; status: GlossaryStatus; source: GlossarySource; uses: number; updatedAt: string }`
  - `ACCEPTED_CAP = 50`, `MAX_TERM_CHARS = 40`, `MAX_SOUNDS_LIKE = 10`, `MAX_SOUNDS_LIKE_CHARS = 60`, `MAX_CANDIDATES = 30`
  - `cleanTerm(raw: string): string | null`, `cleanSoundsLike(raw: string[]): string[]`
  - `acceptedTerms(pool, orgId, cap = 50): Promise<Array<{ term: string; soundsLike: string[]; uses: number }>>`
  - `suggestTerms(pool, orgId, candidates: string[], source: 'document' | 'meeting'): Promise<number>`, which returns the number of new rows
  - `listGlossary(pool, orgId): Promise<{ suggested: GlossaryTerm[]; accepted: GlossaryTerm[] }>`
  - `addTerm(pool, orgId, input: { term: string; soundsLike: string[]; createdBy: string | null }): Promise<{ term: GlossaryTerm; created: boolean }>`
  - `updateTerm(pool, orgId, id, patch: { term?: string; soundsLike?: string[]; status?: GlossaryStatus }): Promise<GlossaryTerm | null | 'duplicate'>`

- [ ] **Step 1: Write the failing tests** (append to `apps/api/test/db/glossary-terms.test.ts`; add the import at the top)

```ts
import {
  acceptedTerms, addTerm, cleanSoundsLike, cleanTerm, listGlossary, suggestTerms, updateTerm,
} from '../../src/db/glossary-terms.js';

describe('glossary terms', () => {
  it('suggests new terms once, counts repeats as uses, and never accepts them', async () => {
    const org = await createOrg(pool, `suggest-${randomUUID()}`);
    expect(await suggestTerms(pool, org, ['Project Falcon', 'project falcon', 'Redis'], 'document')).toBe(2);
    expect(await suggestTerms(pool, org, ['Redis', 'Sentry'], 'meeting')).toBe(1);
    const g = await listGlossary(pool, org);
    expect(g.accepted).toEqual([]);
    expect(g.suggested.map((t) => [t.term, t.uses, t.source])).toEqual([
      ['Redis', 2, 'document'],
      ['Project Falcon', 1, 'document'],
      ['Sentry', 1, 'meeting'],
    ]);
  });

  it('never brings a dismissed term back, and never demotes an accepted one', async () => {
    const org = await createOrg(pool, `dismissed-${randomUUID()}`);
    await suggestTerms(pool, org, ['Kafka', 'Vault'], 'meeting');
    const { suggested } = await listGlossary(pool, org);
    await updateTerm(pool, org, suggested.find((t) => t.term === 'Kafka')!.id, { status: 'dismissed' });
    await updateTerm(pool, org, suggested.find((t) => t.term === 'Vault')!.id, { status: 'accepted' });
    expect(await suggestTerms(pool, org, ['kafka', 'vault'], 'meeting')).toBe(0);
    const g = await listGlossary(pool, org);
    expect(g.suggested).toEqual([]);
    expect(g.accepted.map((t) => [t.term, t.uses])).toEqual([['Vault', 2]]);
  });

  it('returns accepted terms by uses, capped, and only this team’s', async () => {
    const org = await createOrg(pool, `accepted-${randomUUID()}`);
    const other = await createOrg(pool, `accepted-other-${randomUUID()}`);
    await addTerm(pool, org, { term: 'Razorpay', soundsLike: ['razor pay'], createdBy: null });
    await addTerm(pool, org, { term: 'Nginx', soundsLike: [], createdBy: null });
    await suggestTerms(pool, org, ['Nginx'], 'meeting'); // Nginx now has 2 uses
    await addTerm(pool, other, { term: 'Secret Project', soundsLike: [], createdBy: null });
    expect(await acceptedTerms(pool, org)).toEqual([
      { term: 'Nginx', soundsLike: [], uses: 2 },
      { term: 'Razorpay', soundsLike: ['razor pay'], uses: 1 },
    ]);
    expect(await acceptedTerms(pool, org, 1)).toHaveLength(1);
  });

  it('adding an existing term by hand accepts it, keeping its spellings unless new ones are given', async () => {
    const org = await createOrg(pool, `add-${randomUUID()}`);
    await suggestTerms(pool, org, ['Postgres'], 'meeting');
    const first = await addTerm(pool, org, { term: 'postgres', soundsLike: ['post gress'], createdBy: null });
    expect(first.created).toBe(false);
    expect(first.term).toMatchObject({ term: 'Postgres', status: 'accepted', soundsLike: ['post gress'] });
    const again = await addTerm(pool, org, { term: 'Postgres', soundsLike: [], createdBy: null });
    expect(again.term.soundsLike).toEqual(['post gress']);
  });

  it('edits a term, refuses a rename onto another term, and hides other teams’ rows', async () => {
    const org = await createOrg(pool, `edit-${randomUUID()}`);
    const other = await createOrg(pool, `edit-other-${randomUUID()}`);
    const a = (await addTerm(pool, org, { term: 'Mongo', soundsLike: [], createdBy: null })).term;
    await addTerm(pool, org, { term: 'MongoDB', soundsLike: [], createdBy: null });
    expect(await updateTerm(pool, org, a.id, { term: 'MongoDB' })).toBe('duplicate');
    const edited = await updateTerm(pool, org, a.id, { term: 'Mongo Atlas', soundsLike: ['mongo at last'] });
    expect(edited).toMatchObject({ term: 'Mongo Atlas', soundsLike: ['mongo at last'], status: 'accepted' });
    expect(await updateTerm(pool, other, a.id, { status: 'dismissed' })).toBeNull();
  });

  it('cleans terms and spellings', () => {
    expect(cleanTerm('  Project   Falcon ')).toBe('Project Falcon');
    expect(cleanTerm('x')).toBeNull();
    expect(cleanTerm('a'.repeat(41))).toBeNull();
    expect(cleanSoundsLike([' razor  pay ', 'Razor Pay', 'rp', '42', 'r'.repeat(61), 'razer pay'])).toEqual(['razor pay', 'razer pay']);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/db/glossary-terms.test.ts`
Expected: FAIL with `Cannot find module '../../src/db/glossary-terms.js'`.

- [ ] **Step 3: Write the implementation**

```ts
// apps/api/src/db/glossary-terms.ts
import type { Pool } from 'pg';

export type GlossaryStatus = 'suggested' | 'accepted' | 'dismissed';
export type GlossarySource = 'document' | 'meeting' | 'manual';

export interface GlossaryTerm {
  id: string;
  term: string;
  soundsLike: string[];
  status: GlossaryStatus;
  source: GlossarySource;
  uses: number;
  updatedAt: string;
}

/** Accepted terms sent as keyterms: Deepgram's limit as the worker applies it (spec §3). */
export const ACCEPTED_CAP = 50;
/** The worker drops a keyterm longer than this; so does the table. */
export const MAX_TERM_CHARS = 40;
export const MAX_SOUNDS_LIKE = 10;
export const MAX_SOUNDS_LIKE_CHARS = 60;
/** One document or meeting suggests at most this many terms. */
export const MAX_CANDIDATES = 30;
/** The page lists this many suggestions; the rest wait their turn. */
const SUGGESTED_SHOWN = 200;

const COLUMNS = `id, term, sounds_like, status::text as status, source::text as source, uses, updated_at`;

function toTerm(r: Record<string, unknown>): GlossaryTerm {
  return {
    id: r.id as string,
    term: r.term as string,
    soundsLike: (r.sounds_like as string[] | null) ?? [],
    status: r.status as GlossaryStatus,
    source: r.source as GlossarySource,
    uses: r.uses as number,
    updatedAt: (r.updated_at as Date).toISOString(),
  };
}

/** One spacing, 2–40 characters; null when it cannot be a term. */
export function cleanTerm(raw: string): string | null {
  const t = raw.trim().replace(/\s+/g, ' ');
  return t.length >= 2 && t.length <= MAX_TERM_CHARS ? t : null;
}

/**
 * Spellings worth a repair rule: at least 3 characters with a letter in them (a shorter
 * one is part of too many ordinary sentences), case-insensitively distinct, at most 10.
 */
export function cleanSoundsLike(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of raw) {
    const s = r.trim().replace(/\s+/g, ' ');
    const key = s.toLowerCase();
    if (s.length < 3 || s.length > MAX_SOUNDS_LIKE_CHARS || !/[a-z]/i.test(s) || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length === MAX_SOUNDS_LIKE) break;
  }
  return out;
}

/** The team's accepted vocabulary, most-used first (shared contract with Stage 4). */
export async function acceptedTerms(
  pool: Pool,
  orgId: string,
  cap = ACCEPTED_CAP,
): Promise<Array<{ term: string; soundsLike: string[]; uses: number }>> {
  const { rows } = await pool.query<{ term: string; sounds_like: string[]; uses: number }>(
    `select term, sounds_like, uses from glossary_terms
      where org_id = $1 and status = 'accepted'
      order by uses desc, lower(term)
      limit $2`,
    [orgId, cap],
  );
  return rows.map((r) => ({ term: r.term, soundsLike: r.sounds_like, uses: r.uses }));
}

/**
 * New candidates become `suggested`; a term the team already has (in any status) only
 * gains a use. A suggestion never changes a status: dismissed stays dismissed.
 * Returns how many terms were new.
 */
export async function suggestTerms(
  pool: Pool,
  orgId: string,
  candidates: string[],
  source: 'document' | 'meeting',
): Promise<number> {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const c of candidates) {
    const t = cleanTerm(c);
    if (t === null || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    terms.push(t);
    if (terms.length === MAX_CANDIDATES) break;
  }
  if (terms.length === 0) return 0;
  const { rows } = await pool.query<{ inserted: boolean }>(
    `insert into glossary_terms (org_id, term, status, source)
     select $1, t, 'suggested', $3::glossary_source from unnest($2::text[]) as t
     on conflict (org_id, lower(term)) do update set uses = glossary_terms.uses + 1
     returning (xmax = 0) as inserted`,
    [orgId, terms, source],
  );
  return rows.filter((r) => r.inserted).length;
}

export async function listGlossary(
  pool: Pool,
  orgId: string,
): Promise<{ suggested: GlossaryTerm[]; accepted: GlossaryTerm[] }> {
  const [suggested, accepted] = await Promise.all([
    pool.query(
      `select ${COLUMNS} from glossary_terms where org_id = $1 and status = 'suggested'
        order by uses desc, lower(term) limit $2`,
      [orgId, SUGGESTED_SHOWN],
    ),
    pool.query(
      `select ${COLUMNS} from glossary_terms where org_id = $1 and status = 'accepted'
        order by uses desc, lower(term)`,
      [orgId],
    ),
  ]);
  return { suggested: suggested.rows.map(toTerm), accepted: accepted.rows.map(toTerm) };
}

/** Typed in by a person: accepted at once. A term already there is accepted, not doubled. */
export async function addTerm(
  pool: Pool,
  orgId: string,
  input: { term: string; soundsLike: string[]; createdBy: string | null },
): Promise<{ term: GlossaryTerm; created: boolean }> {
  const { rows } = await pool.query(
    `insert into glossary_terms (org_id, term, sounds_like, status, source, created_by)
     values ($1, $2, $3, 'accepted', 'manual', $4)
     on conflict (org_id, lower(term)) do update
       set status = 'accepted',
           sounds_like = case when cardinality(excluded.sounds_like) > 0
                              then excluded.sounds_like else glossary_terms.sounds_like end,
           updated_at = now()
     returning ${COLUMNS}, (xmax = 0) as inserted`,
    [orgId, input.term, input.soundsLike, input.createdBy],
  );
  return { term: toTerm(rows[0]), created: rows[0].inserted === true };
}

/** Another team's id is "not there" (null); renaming onto an existing term is 'duplicate'. */
export async function updateTerm(
  pool: Pool,
  orgId: string,
  id: string,
  patch: { term?: string; soundsLike?: string[]; status?: GlossaryStatus },
): Promise<GlossaryTerm | null | 'duplicate'> {
  try {
    const { rows } = await pool.query(
      `update glossary_terms
          set term = coalesce($3, term),
              sounds_like = coalesce($4::text[], sounds_like),
              status = coalesce($5::glossary_status, status),
              updated_at = now()
        where id = $1 and org_id = $2
        returning ${COLUMNS}`,
      [id, orgId, patch.term ?? null, patch.soundsLike ?? null, patch.status ?? null],
    );
    return rows[0] === undefined ? null : toTerm(rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return 'duplicate';
    throw err;
  }
}
```

Note: the "edits a term" test expects `status: 'accepted'` because `addTerm` made it accepted.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/db/glossary-terms.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/glossary-terms.ts apps/api/test/db/glossary-terms.test.ts
git commit -m "feat(api): glossary data layer: suggest, accept, edit, accepted terms by uses" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: nlp — team sounds-like rules and the shared keyterm cap

**Files:**
- Modify: `packages/nlp/src/asr-repair.ts` (`repair`, `repairAliases`; add `AliasRule`, `compileSoundsLike`, `applyAliases`)
- Modify: `packages/nlp/src/keyterms.ts` (append the cap)
- Modify: `packages/nlp/src/index.ts`
- Modify: `apps/ingest-worker/src/transcribers/keyterms.ts`
- Test: `packages/nlp/test/asr-repair.test.ts` (append), `packages/nlp/test/keyterms-cap.test.ts` (create); `apps/ingest-worker/test/keyterms.test.ts` must still pass unchanged

**Interfaces:**
- Produces (from `@clausetrace/nlp`):
  - `type AliasRule = readonly [RegExp, string]`
  - `compileSoundsLike(entries: ReadonlyArray<{ term: string; soundsLike: readonly string[] }>): AliasRule[]`
  - `applyAliases(text: string, rules: readonly AliasRule[]): string`
  - `repair(text: string, dictionary: string[], teamAliases?: readonly AliasRule[]): string`
  - `capKeyterms(terms: string[]): string[]`, `estimateTokens(term: string): number`, `MAX_TERMS = 50`, `MAX_KEYTERM_TOKENS = 300`

- [ ] **Step 1: Write the failing tests**

Append to `packages/nlp/test/asr-repair.test.ts` (extend the import to `import { applyAliases, compileSoundsLike, repair, repairAliases } from '../src/index.js';`):

```ts
describe('team sounds-like rules', () => {
  const rules = compileSoundsLike([
    { term: 'cart', soundsLike: ['card'] },
    { term: 'Razorpay', soundsLike: ['razor pay', 'razer pay'] },
    { term: 'C++', soundsLike: ['see plus plus'] },
    { term: 'Falcon v2', soundsLike: ['falcon', 'falcon vee two'] },
  ]);

  it('repairs a team spelling to its term, any case, across spaces and hyphens', () => {
    expect(applyAliases('the CARD total and the razer-pay webhook', rules)).toBe('the cart total and the Razorpay webhook');
  });

  it('only matches whole words', () => {
    expect(applyAliases('a cardboard box and a postcard', rules)).toBe('a cardboard box and a postcard');
  });

  it('prefers the longest spelling, and never repairs a term it has just written', () => {
    expect(applyAliases('ship falcon vee two today', rules)).toBe('ship Falcon v2 today');
    expect(applyAliases('falcon', rules)).toBe('Falcon v2');
  });

  it('treats a spelling as text, never as a pattern', () => {
    const tricky = compileSoundsLike([{ term: 'a.b', soundsLike: ['x.y (z)'] }]);
    expect(applyAliases('x.y (z) and xzy (z)', tricky)).toBe('a.b and xzy (z)');
    expect(applyAliases('see plus plus', rules)).toBe('C++');
  });

  it('never expands $ in a term', () => {
    const money = compileSoundsLike([{ term: '$HOME', soundsLike: ['dollar home'] }]);
    expect(applyAliases('cd dollar home', money)).toBe('cd $HOME');
  });

  it('drops spellings too short or with no letters', () => {
    expect(compileSoundsLike([{ term: 'TTL', soundsLike: ['tl', '60', 'tee tee el'] }])).toHaveLength(1);
  });

  it('runs after the built-in aliases and before the dictionary', () => {
    expect(repair('tv medium on the card page', ['t3.medium'], rules)).toBe('t3.medium on the cart page');
    expect(repair('tv medium on the card page', ['t3.medium'])).toBe('t3.medium on the card page');
  });
});
```

Create `packages/nlp/test/keyterms-cap.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { capKeyterms, estimateTokens, MAX_KEYTERM_TOKENS, MAX_TERMS } from '../src/index.js';

describe('capKeyterms (shared by the api and the worker)', () => {
  it('keeps order, dedupes case-insensitively, and stops at 50 terms', () => {
    const terms = ['Razorpay', 'razorpay', ...Array.from({ length: 80 }, (_, i) => `t${i}`)];
    const out = capKeyterms(terms);
    expect(out[0]).toBe('Razorpay');
    expect(out).toHaveLength(MAX_TERMS);
    expect(out).not.toContain('razorpay');
  });

  it('never spends more than 300 tokens', () => {
    const long = Array.from({ length: 50 }, (_, i) => `a-rather-long-keyterm-${i}-xxxxxxxxx`);
    const out = capKeyterms(long);
    expect(out.reduce((n, t) => n + estimateTokens(t), 0)).toBeLessThanOrEqual(MAX_KEYTERM_TOKENS);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run packages/nlp/test/asr-repair.test.ts packages/nlp/test/keyterms-cap.test.ts`
Expected: FAIL with `compileSoundsLike is not a function` / `capKeyterms is not exported`.

- [ ] **Step 3: Implement**

In `packages/nlp/src/asr-repair.ts`, change `repair` to take the team rules and apply them right after the built-ins:

```ts
export function repair(text: string, dictionary: string[], teamAliases: readonly AliasRule[] = []): string {
  const aliased = applyAliases(repairAliases(text), teamAliases);
  // ...the rest of the function is unchanged
```

Type `ALIASES` as `AliasRule[]` (`const ALIASES: AliasRule[] = [ ... ]`) and append:

```ts
/** A fixed correction: every match of the pattern becomes the term. */
export type AliasRule = readonly [RegExp, string];

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Shorter than this, a spelling is part of too many ordinary sentences. */
const MIN_SPELLING = 3;

/**
 * A team's own mishearings ("razor pay" for Razorpay) as rules of the same shape as
 * ALIASES. A spelling is text, never a pattern: it is escaped, matched as whole words in
 * any case, with spaces standing for a space or a hyphen. Longest first, so "falcon vee
 * two" wins over "falcon".
 */
export function compileSoundsLike(
  entries: ReadonlyArray<{ term: string; soundsLike: readonly string[] }>,
): AliasRule[] {
  const pairs: Array<{ spelling: string; term: string }> = [];
  const seen = new Set<string>();
  for (const { term, soundsLike } of entries) {
    for (const raw of soundsLike) {
      const spelling = raw.trim().replace(/\s+/g, ' ');
      const key = spelling.toLowerCase();
      if (spelling.length < MIN_SPELLING || !/[a-z]/i.test(spelling) || spelling === term || seen.has(key)) continue;
      seen.add(key);
      pairs.push({ spelling, term });
    }
  }
  pairs.sort((a, b) => b.spelling.length - a.spelling.length);
  return pairs.map(({ spelling, term }) => {
    const body = spelling.split(' ').map(escapeRegExp).join('[\\s-]+');
    return [new RegExp(`(?<![A-Za-z0-9_])${body}(?![A-Za-z0-9_])`, 'gi'), term] as const;
  });
}

/**
 * Applies compiled sounds-like rules in ONE pass over the text: the patterns are joined
 * into a single alternation (longest first, as compiled), so a term just written ("Falcon
 * v2") is never matched again by a shorter spelling ("falcon"). The term is inserted as
 * written: no `$1` expansion. Only for compileSoundsLike's rules, whose patterns have no
 * capturing groups, so group i is rule i.
 */
export function applyAliases(text: string, rules: readonly AliasRule[]): string {
  if (rules.length === 0) return text;
  const combined = new RegExp(rules.map(([p]) => `(${p.source})`).join('|'), 'gi');
  return text.replace(combined, (...args: unknown[]) => {
    const groups = args.slice(1, rules.length + 1);
    return rules[groups.findIndex((g) => g !== undefined)]![1];
  });
}
```

Append to `packages/nlp/src/keyterms.ts`, moving the code from the worker unchanged:

```ts
/**
 * Deepgram's documented limits (developers.deepgram.com/docs/keyterm, checked
 * 2026-12-02): up to 100 keyterms, and at most 500 tokens across all of them per request
 * or stream; over that, the connection is refused ("Keyterm limit exceeded"). We stay
 * well under both. Here, not in the worker, so the api can tell a team which terms fit.
 */
export const MAX_TERMS = 50;
export const MAX_KEYTERM_TOKENS = 300;
const MAX_TERM_CHARS = 40;

/** A pessimistic token count: about three characters per token, at least one per word. */
export function estimateTokens(term: string): number {
  return Math.max(Math.ceil(term.length / 3), term.split(/\s+/).length);
}

/** Deduped, short terms only, cut at both the count and the token budget. */
export function capKeyterms(terms: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  let tokens = 0;
  for (const raw of terms) {
    const t = raw.trim();
    const key = t.toLowerCase();
    if (key === '' || t.length > MAX_TERM_CHARS || seen.has(key)) continue;
    const cost = estimateTokens(t);
    if (tokens + cost > MAX_KEYTERM_TOKENS) continue;
    seen.add(key);
    out.push(t);
    tokens += cost;
    if (out.length === MAX_TERMS) break;
  }
  return out;
}
```

In `packages/nlp/src/index.ts`, replace the two lines:

```ts
export { repair, repairAliases, applyAliases, compileSoundsLike } from './asr-repair.js';
export type { AliasRule } from './asr-repair.js';
export { loadKeyterms, capKeyterms, estimateTokens, MAX_TERMS, MAX_KEYTERM_TOKENS } from './keyterms.js';
```

Replace the top of `apps/ingest-worker/src/transcribers/keyterms.ts`, from the first import down to the end of `capKeyterms`, with:

```ts
import { capKeyterms } from '@clausetrace/nlp';

// The dictionary and the cap live in @clausetrace/nlp: the api repairs against the same
// list this boosts, and tells a team which glossary terms fit under the same cap.
export { loadKeyterms, capKeyterms, estimateTokens, MAX_TERMS, MAX_KEYTERM_TOKENS } from '@clausetrace/nlp';
```

Keep `mergeKeyterms` and `keytermParams` as they are.

- [ ] **Step 4: Build and run tests to verify they pass**

Run: `pnpm -r --filter "./packages/*" --filter "./apps/*" build; pnpm vitest run packages/nlp/test apps/ingest-worker/test/keyterms.test.ts; pnpm -r typecheck`
Expected: PASS. The worker keyterm tests pass unchanged.

- [ ] **Step 5: Commit**

```bash
git add packages/nlp/src packages/nlp/test apps/ingest-worker/src/transcribers/keyterms.ts
git commit -m "feat(nlp): team sounds-like rules beside the built-in aliases; one keyterm cap for api and worker" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Keyterm order — agenda → accepted glossary → frequency terms

**Files:**
- Modify: `apps/api/src/db/glossary.ts`
- Modify: `apps/api/src/db/glossary-terms.ts` (add `markSent`)
- Modify: `apps/api/src/index.ts` (`glossaryFor`, import line `import { teamGlossary } from './db/glossary.js';`)
- Test: `apps/api/test/db/glossary.test.ts` (append), `apps/api/test/db/glossary-terms.test.ts` (append)

**Interfaces:**
- Consumes: `acceptedTerms` (Task 2), `capKeyterms` (Task 3).
- Produces:
  - `agendaTerms(agenda?: AgendaItem[]): string[]`
  - `meetingKeyterms(pool, opts: { orgId: string; meetingId: string; agenda?: AgendaItem[] }): Promise<string[]>`. Stage 4 inserts attached documents' terms between accepted and frequency here.
  - `markSent<T extends { term: string }>(accepted: T[]): Array<T & { sent: boolean }>`

- [ ] **Step 1: Write the failing tests**

Append to `apps/api/test/db/glossary.test.ts` (add imports: `import { meetingKeyterms } from '../../src/db/glossary.js';`, `import { addTerm, suggestTerms } from '../../src/db/glossary-terms.js';`, `import { estimateTokens } from '@clausetrace/nlp';`):

```ts
describe('meetingKeyterms', () => {
  it('sends the agenda, then the accepted glossary, then the most-said terms', async () => {
    const orgId = await createOrg(pool, 'keyterms-order-org');
    const earlier = await createMeeting(pool, { orgId, title: 'Earlier', severity: 'SEV-3' });
    await said(earlier, 21, 'checkout-svc');
    await addTerm(pool, orgId, { term: 'Razorpay', soundsLike: [], createdBy: null });
    await suggestTerms(pool, orgId, ['NotAccepted'], 'meeting');
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });

    const terms = await meetingKeyterms(pool, {
      orgId,
      meetingId: now,
      agenda: [{ text: 'Cart cache', status: 'pending', segmentIds: [] }],
    });
    expect(terms).toEqual(['Cart cache', 'Razorpay', 'checkout-svc']);
  });

  it('never goes over the worker’s caps, and accepted terms are never pushed out by frequency terms', async () => {
    const orgId = await createOrg(pool, 'keyterms-cap-org');
    const earlier = await createMeeting(pool, { orgId, title: 'Earlier', severity: 'SEV-3' });
    for (let i = 0; i < 10; i++) await said(earlier, 100 + i, `frequent-svc-${i}`);
    for (let i = 0; i < 60; i++) await addTerm(pool, orgId, { term: `Accepted${String(i).padStart(2, '0')}`, soundsLike: [], createdBy: null });
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });

    const terms = await meetingKeyterms(pool, { orgId, meetingId: now });
    expect(terms.length).toBeLessThanOrEqual(50);
    expect(terms.reduce((n, t) => n + estimateTokens(t), 0)).toBeLessThanOrEqual(300);
    expect(terms.some((t) => t.startsWith('frequent-svc'))).toBe(false);
  });

  it('never sends another team’s glossary', async () => {
    const orgId = await createOrg(pool, 'keyterms-iso-a');
    const other = await createOrg(pool, 'keyterms-iso-b');
    await addTerm(pool, other, { term: 'Their Secret', soundsLike: [], createdBy: null });
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });
    expect(await meetingKeyterms(pool, { orgId, meetingId: now })).not.toContain('Their Secret');
  });
});
```

Append to `apps/api/test/db/glossary-terms.test.ts` (import `markSent`):

```ts
describe('markSent', () => {
  it('marks the terms past the cap as not sent, in uses order', () => {
    const accepted = Array.from({ length: 55 }, (_, i) => ({ term: `T${i}` }));
    const marked = markSent(accepted);
    expect(marked.filter((t) => t.sent)).toHaveLength(50);
    expect(marked.slice(50).every((t) => !t.sent)).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/db/glossary.test.ts apps/api/test/db/glossary-terms.test.ts`
Expected: FAIL with `meetingKeyterms is not exported` / `markSent is not exported`.

- [ ] **Step 3: Implement**

In `apps/api/src/db/glossary.ts`, add the imports `import { capKeyterms } from '@clausetrace/nlp';` and `import { acceptedTerms } from './glossary-terms.js';`. Replace the agenda filter inside `teamGlossary` with `const agenda = agendaTerms(opts.agenda);` and append:

```ts
/** An agenda item is boosted only when it is a term ("Razorpay webhook"), not a sentence. */
export function agendaTerms(agenda: AgendaItem[] = []): string[] {
  return agenda.map((a) => a.text).filter((t) => t.trim().split(/\s+/).length <= MAX_AGENDA_WORDS);
}

/**
 * What a meeting's stream is told to expect, in priority order (spec §3): this meeting's
 * agenda, the team's accepted glossary (most-used first), then the terms the team says
 * most. Cut by the worker's own rule (50 terms, 300 tokens), so the accepted glossary is
 * never pushed out by frequency terms and nothing here is dropped by the worker.
 */
export async function meetingKeyterms(
  pool: Pool,
  opts: { orgId: string; meetingId: string; agenda?: AgendaItem[] },
): Promise<string[]> {
  const [accepted, frequent] = await Promise.all([
    acceptedTerms(pool, opts.orgId),
    teamGlossary(pool, { orgId: opts.orgId, excludeMeetingId: opts.meetingId }),
  ]);
  return capKeyterms([...agendaTerms(opts.agenda), ...accepted.map((a) => a.term), ...frequent]);
}
```

Append to `apps/api/src/db/glossary-terms.ts` (add `import { capKeyterms } from '@clausetrace/nlp';`):

```ts
/** Which accepted terms (already in uses order) fit under the keyterm cap; the page names the rest. */
export function markSent<T extends { term: string }>(accepted: T[]): Array<T & { sent: boolean }> {
  const sent = new Set(capKeyterms(accepted.map((a) => a.term)).map((t) => t.toLowerCase()));
  return accepted.map((a) => ({ ...a, sent: sent.has(a.term.toLowerCase()) }));
}
```

In `apps/api/src/index.ts`, change the import to `import { meetingKeyterms } from './db/glossary.js';` and the body of `glossaryFor`:

```ts
async function glossaryFor(meetingId: string): Promise<string[]> {
  const meeting = await getMeeting(pool, meetingId);
  if (meeting === null) return [];
  return meetingKeyterms(pool, { orgId: meeting.orgId, meetingId, agenda: await readAgenda(pool, meetingId) });
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/db/glossary.test.ts apps/api/test/db/glossary-terms.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS. The existing `teamGlossary` tests still pass.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/glossary.ts apps/api/src/db/glossary-terms.ts apps/api/src/index.ts apps/api/test/db/glossary.test.ts apps/api/test/db/glossary-terms.test.ts
git commit -m "feat(api): accepted glossary terms join a meeting's keyterms after the agenda, within the worker's caps" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Candidate terms and suggestion from documents and meetings

**Files:**
- Create: `apps/api/src/glossary/candidates.ts`
- Create: `apps/api/src/glossary/suggest.ts`
- Test: `apps/api/test/glossary/candidates.test.ts`, `apps/api/test/glossary/suggest.test.ts`

**Interfaces:**
- Consumes: `extractEntities` (`@clausetrace/extract`), `suggestTerms`, `MAX_CANDIDATES` (Task 2), `getMeeting`, `readSegmentsAfter`.
- Produces:
  - `SUGGESTED_TYPES: ReadonlySet<string>`
  - `glossaryCandidates(text: string, max?: number): string[]`
  - `suggestFromDocument(pool, orgId: string, documentId: string): Promise<number>`
  - `suggestFromMeeting(pool, meetingId: string): Promise<number>`

- [ ] **Step 1: Write the failing tests**

```ts
// apps/api/test/glossary/candidates.test.ts
import { describe, it, expect } from 'vitest';
import { glossaryCandidates } from '../../src/glossary/candidates.js';

describe('glossaryCandidates', () => {
  it('takes vocabulary entity types as written, and leaves numbers and statuses out', () => {
    const c = glossaryCandidates('Move checkout to Razorpay on a t3.medium; index user_id on payment-svc for v2.4. TTL 60 seconds, 502 from Nginx.');
    expect(c).toEqual(expect.arrayContaining(['Razorpay', 't3.medium', 'user_id', 'payment-svc', 'v2.4', 'Nginx']));
    expect(c).not.toContain('60 seconds');
    expect(c).not.toContain('502');
    expect(c).not.toContain('TTL'); // METRIC is not a suggested type
  });

  it('keeps capitalised multi-word names said at least twice, without the word that started the sentence', () => {
    const text = 'Project Falcon ships soon. The Project Falcon launch needs care. Okay Payment Team, over to you. Payment Team agrees. Monday Review is once.';
    const c = glossaryCandidates(text);
    expect(c).toContain('Project Falcon');
    expect(c).toContain('Payment Team');
    expect(c).not.toContain('Monday Review');
    expect(c).not.toContain('The Project Falcon');
    expect(c).not.toContain('Okay Payment Team');
  });

  it('ranks by how often a term occurs and stops at the cap', () => {
    const text = `${'Redis '.repeat(5)} Postgres Postgres Kafka`;
    expect(glossaryCandidates(text, 2)).toEqual(['Redis', 'Postgres']);
  });

  it('finds nothing in plain prose', () => {
    expect(glossaryCandidates('we talked about the weather and lunch')).toEqual([]);
  });
});
```

```ts
// apps/api/test/glossary/suggest.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { insertSegment } from '../../src/db/segments.js';
import { storeDocument } from '../../src/db/documents.js';
import { listGlossary } from '../../src/db/glossary-terms.js';
import { suggestFromDocument, suggestFromMeeting } from '../../src/glossary/suggest.js';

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
```

Note: check `PassageWrite` in `apps/api/src/db/documents.ts` before running. If it needs more fields than `text, locator, embedding, entities`, add them to the two passage objects.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/glossary/candidates.test.ts apps/api/test/glossary/suggest.test.ts`
Expected: FAIL with `Cannot find module '../../src/glossary/candidates.js'`.

- [ ] **Step 3: Implement**

```ts
// apps/api/src/glossary/candidates.ts
import { extractEntities } from '@clausetrace/extract';
import { MAX_CANDIDATES } from '../db/glossary-terms.js';

/** Entity types that are vocabulary (spec §3). Numbers, statuses and paths are not. */
export const SUGGESTED_TYPES: ReadonlySet<string> = new Set(['TECH', 'IDENTIFIER', 'INSTANCE', 'VERSION', 'SERVICE_NAME']);

/** Two to four capitalised words in a row: "Payment Team", "Project Falcon Two". */
const NAME = /\b[A-Z][A-Za-z0-9]*(?:[ -][A-Z][A-Za-z0-9]*){1,3}\b/g;
/** A sentence can start with any of these; they are not part of the name that follows. */
const LEADING = new Set([
  'a', 'an', 'the', 'so', 'and', 'but', 'or', 'then', 'okay', 'ok', 'yes', 'no', 'yeah', 'we', 'i', 'you',
  'this', 'that', 'also', 'hi', 'hey', 'if', 'when', 'our', 'my', 'for', 'in', 'on', 'at', 'to', 'is', 'it', 'let', 'maybe',
]);
const MIN_NAME_REPEATS = 2;

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const occurrences = (text: string, term: string): number =>
  text.match(new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(term)}(?![A-Za-z0-9_])`, 'gi'))?.length ?? 0;

/** "The Project Falcon" → "Project Falcon"; null when one word or none is left. */
function trimName(raw: string): string | null {
  let name = raw;
  for (;;) {
    const first = /^([A-Za-z0-9]+)[ -]/.exec(name);
    if (first === null || !LEADING.has(first[1]!.toLowerCase())) break;
    name = name.slice(first[0].length);
  }
  return /[ -]/.test(name) ? name : null;
}

/**
 * Terms worth suggesting from a document or a transcript (spec §3): the vocabulary types
 * the regex extractor finds, as written, plus capitalised multi-word names said or written
 * at least twice. Ranked by how often they occur. No model is called.
 */
export function glossaryCandidates(text: string, max = MAX_CANDIDATES): string[] {
  const found = new Map<string, { term: string; first: number }>();
  const add = (term: string, at: number): void => {
    const key = term.toLowerCase();
    if (!found.has(key)) found.set(key, { term, first: at });
  };

  for (const e of extractEntities(text)) {
    if (SUGGESTED_TYPES.has(e.type) && /[A-Za-z]/.test(e.rawValue)) add(e.rawValue.trim(), e.start);
  }

  const names = new Map<string, { name: string; count: number; first: number }>();
  for (const m of text.matchAll(NAME)) {
    const name = trimName(m[0]);
    if (name === null) continue;
    const key = name.toLowerCase();
    const seen = names.get(key);
    if (seen) seen.count++;
    else names.set(key, { name, count: 1, first: m.index ?? 0 });
  }
  for (const n of names.values()) if (n.count >= MIN_NAME_REPEATS) add(n.name, n.first);

  return [...found.values()]
    .map((f) => ({ ...f, count: occurrences(text, f.term) }))
    .sort((a, b) => b.count - a.count || a.first - b.first)
    .slice(0, max)
    .map((f) => f.term);
}
```

```ts
// apps/api/src/glossary/suggest.ts
import type { Pool } from 'pg';
import { getMeeting } from '../db/meetings.js';
import { readSegmentsAfter } from '../db/segments.js';
import { suggestTerms } from '../db/glossary-terms.js';
import { glossaryCandidates } from './candidates.js';

/** A document's passages, in order, as one text; its terms become suggestions. */
export async function suggestFromDocument(pool: Pool, orgId: string, documentId: string): Promise<number> {
  const { rows } = await pool.query<{ text: string }>(
    `select symptoms as text from knowledge_docs
      where document_id = $1 and org_id = $2
      order by split_part(source_url, '/', 4)::int`,
    [documentId, orgId],
  );
  return suggestTerms(pool, orgId, glossaryCandidates(rows.map((r) => r.text).join('\n')), 'document');
}

/** A closed meeting's final (already repaired) lines; interim lines were never said for sure. */
export async function suggestFromMeeting(pool: Pool, meetingId: string): Promise<number> {
  const meeting = await getMeeting(pool, meetingId);
  if (meeting === null) return 0;
  const rows = await readSegmentsAfter(pool, meetingId, null, 5000);
  const text = rows.filter((r) => r.isFinal).map((r) => r.text).join('\n');
  return suggestTerms(pool, meeting.orgId, glossaryCandidates(text), 'meeting');
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/glossary/candidates.test.ts apps/api/test/glossary/suggest.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/glossary/candidates.ts apps/api/src/glossary/suggest.ts apps/api/test/glossary
git commit -m "feat(api): suggest glossary terms from a document or a closed meeting, regex only" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Suggestion runs after upload and after close, blocking neither

**Files:**
- Modify: `apps/api/src/glossary/suggest.ts` (add `withSuggestions`)
- Modify: `apps/api/src/index.ts` (`documents:` dep in `createServer({...})`; `meetingClosed()`)
- Test: `apps/api/test/glossary/suggest.test.ts` (append)

**Interfaces:**
- Consumes: `DocumentIngest` (`apps/api/src/documents/ingest.ts`), `suggestFromDocument`, `suggestFromMeeting` (Task 5).
- Produces: `withSuggestions(ingest: DocumentIngest, suggest: (orgId: string, documentId: string) => Promise<unknown>, onError: (err: unknown) => void): DocumentIngest`

- [ ] **Step 1: Write the failing tests** (append; add `import { withSuggestions } from '../../src/glossary/suggest.js';` and `import type { DocumentRow } from '../../src/db/documents.js';`)

```ts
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/glossary/suggest.test.ts`
Expected: FAIL with `withSuggestions is not exported`.

- [ ] **Step 3: Implement**

Append to `apps/api/src/glossary/suggest.ts` (add `import type { DocumentIngest } from '../documents/ingest.js';`):

```ts
/**
 * Upload answers first; the glossary catches up. A new document's terms are suggested
 * in the background, and a failure there is logged, never surfaced as a failed upload.
 */
export function withSuggestions(
  ingest: DocumentIngest,
  suggest: (orgId: string, documentId: string) => Promise<unknown>,
  onError: (err: unknown) => void,
): DocumentIngest {
  return {
    async ingest(orgId, filename, bytes) {
      const result = await ingest.ingest(orgId, filename, bytes);
      if (result.created) void suggest(orgId, result.document.id).catch(onError);
      return result;
    },
  };
}
```

In `apps/api/src/index.ts`, add `import { suggestFromDocument, suggestFromMeeting, withSuggestions } from './glossary/suggest.js';` and replace the `documents:` line in `createServer({...})`:

```ts
    documents: withSuggestions(
      { ingest: (orgId, filename, bytes) => ingestDocument({ pool, embedder }, { orgId, filename, bytes }) },
      (orgId, documentId) => suggestFromDocument(pool, orgId, documentId),
      (err) => console.error(JSON.stringify({ msg: 'glossary suggestion failed', source: 'document' }), err),
    ),
```

In `meetingClosed()`, directly after `checkers.delete(meetingId);` and before the `if (info.reason === 'stale')` branch:

```ts
  // The glossary page's suggestions (spec §3): regex over the final lines, no model, and
  // nothing waits on it, for every kind of close.
  void suggestFromMeeting(pool, meetingId)
    .then((terms) => {
      if (terms > 0) console.log(JSON.stringify({ msg: 'glossary suggested', meetingId, terms }));
    })
    .catch((err: unknown) =>
      console.error(JSON.stringify({ msg: 'glossary suggestion failed', source: 'meeting', meetingId }), err),
    );
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/glossary apps/api/test/documents-endpoint.test.ts apps/api/test/close-endpoint.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/glossary/suggest.ts apps/api/src/index.ts apps/api/test/glossary/suggest.test.ts
git commit -m "feat(api): suggest glossary terms after each upload and each close without delaying either" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Team sounds-like reaches the repair step — cache and enricher

**Files:**
- Create: `apps/api/src/glossary/cache.ts`
- Modify: `apps/api/src/pipeline/enrich.ts` (`EnricherDeps`, `prepare`)
- Modify: `apps/api/src/index.ts` (top-level cache; `consume()`)
- Test: `apps/api/test/glossary/cache.test.ts` (create), `apps/api/test/pipeline/enrich.test.ts` (append)

**Interfaces:**
- Consumes: `compileSoundsLike`, `AliasRule`, `repair(text, dictionary, teamAliases)` (Task 3), `acceptedTerms` (Task 2).
- Produces:
  - `interface TeamGlossary { terms: string[]; rules: AliasRule[] }`, `EMPTY_GLOSSARY`, `GLOSSARY_TTL_MS = 60_000`, `RULES_CAP = 500`
  - `interface GlossaryCache { get(orgId: string): TeamGlossary; refresh(orgId: string): Promise<TeamGlossary> }`
  - `createGlossaryCache(deps: { load: (orgId: string) => Promise<Array<{ term: string; soundsLike: string[] }>>; ttlMs?: number; now?: () => number; onError?: (err: unknown) => void }): GlossaryCache`
  - `EnricherDeps.teamGlossary?: () => TeamGlossary`
  - In `index.ts`: `const glossaries: GlossaryCache` (Tasks 8 and 9 use it)

- [ ] **Step 1: Write the failing tests**

```ts
// apps/api/test/glossary/cache.test.ts
import { describe, it, expect } from 'vitest';
import { applyAliases } from '@clausetrace/nlp';
import { createGlossaryCache, EMPTY_GLOSSARY } from '../../src/glossary/cache.js';

const flush = () => new Promise((r) => setImmediate(r));

describe('glossary cache', () => {
  it('serves nothing until loaded, then the team’s terms and rules', async () => {
    const cache = createGlossaryCache({ load: async () => [{ term: 'cart', soundsLike: ['card'] }] });
    expect(cache.get('a')).toBe(EMPTY_GLOSSARY);
    await flush();
    const g = cache.get('a');
    expect(g.terms).toEqual(['cart']);
    expect(applyAliases('the card', g.rules)).toBe('the cart');
  });

  it('keeps each team’s spellings to that team', async () => {
    const cache = createGlossaryCache({
      load: async (org) => (org === 'a' ? [{ term: 'cart', soundsLike: ['card'] }] : []),
    });
    await cache.refresh('a');
    await cache.refresh('b');
    expect(applyAliases('the card', cache.get('b').rules)).toBe('the card');
  });

  it('reloads on refresh (an edit), and a slower older load never overwrites a newer one', async () => {
    const resolvers: Array<(v: Array<{ term: string; soundsLike: string[] }>) => void> = [];
    const cache = createGlossaryCache({ load: () => new Promise((r) => resolvers.push(r)) });
    const older = cache.refresh('a');
    const newer = cache.refresh('a');
    resolvers[1]!([{ term: 'New', soundsLike: [] }]);
    await newer;
    resolvers[0]!([{ term: 'Old', soundsLike: [] }]);
    await older;
    expect(cache.get('a').terms).toEqual(['New']);
  });

  it('reloads in the background once the entry is older than the TTL', async () => {
    let clock = 0;
    let version = 1;
    const cache = createGlossaryCache({ load: async () => [{ term: `v${version}`, soundsLike: [] }], ttlMs: 1000, now: () => clock });
    await cache.refresh('a');
    version = 2;
    clock = 1001;
    expect(cache.get('a').terms).toEqual(['v1']); // stale value served, reload started
    await flush();
    expect(cache.get('a').terms).toEqual(['v2']);
  });
});
```

Append to `apps/api/test/pipeline/enrich.test.ts` (imports: `import { compileSoundsLike } from '@clausetrace/nlp';`, `import { EMPTY_GLOSSARY } from '../../src/glossary/cache.js';`):

```ts
describe('team sounds-like in prepare()', () => {
  it('repairs with this meeting’s team glossary, and only that one', () => {
    const base = { pool, meetingId, extractor: new RegexEntityExtractor(), keyterms: [], search: async () => [], emit: () => undefined };
    const ours = createEnricher({
      ...base,
      teamGlossary: () => ({ terms: ['cart'], rules: compileSoundsLike([{ term: 'cart', soundsLike: ['card'] }]) }),
    });
    const theirs = createEnricher({ ...base, teamGlossary: () => EMPTY_GLOSSARY });
    const none = createEnricher(base);
    expect(ours.prepare('the card total is wrong').text).toBe('the cart total is wrong');
    expect(theirs.prepare('the card total is wrong').text).toBe('the card total is wrong');
    expect(none.prepare('the card total is wrong').text).toBe('the card total is wrong');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/glossary/cache.test.ts apps/api/test/pipeline/enrich.test.ts`
Expected: FAIL with `Cannot find module '../../src/glossary/cache.js'`.

- [ ] **Step 3: Implement**

```ts
// apps/api/src/glossary/cache.ts
import { compileSoundsLike, type AliasRule } from '@clausetrace/nlp';

/** What one team's meetings repair with: accepted terms and their sounds-like rules. */
export interface TeamGlossary {
  terms: string[];
  rules: AliasRule[];
}
export const EMPTY_GLOSSARY: TeamGlossary = { terms: [], rules: [] };
/** A safety net only: every edit refreshes the team at once. */
export const GLOSSARY_TTL_MS = 60_000;
/** Repair rules come from every accepted term, not only the 50 sent as keyterms. */
export const RULES_CAP = 500;

export interface GlossaryCache {
  /** Synchronous, for the per-line repair: the last loaded glossary; a stale one reloads in the background. */
  get(orgId: string): TeamGlossary;
  /** Reloads now: when a meeting's consumer starts, and after every glossary edit. */
  refresh(orgId: string): Promise<TeamGlossary>;
}

export function createGlossaryCache(deps: {
  load: (orgId: string) => Promise<Array<{ term: string; soundsLike: string[] }>>;
  ttlMs?: number;
  now?: () => number;
  onError?: (err: unknown) => void;
}): GlossaryCache {
  const ttl = deps.ttlMs ?? GLOSSARY_TTL_MS;
  const now = deps.now ?? Date.now;
  const entries = new Map<string, { value: TeamGlossary; at: number }>();
  /** The latest load started per team: an older load finishing later is not stored. */
  const generation = new Map<string, number>();
  const background = new Set<string>();

  async function refresh(orgId: string): Promise<TeamGlossary> {
    const gen = (generation.get(orgId) ?? 0) + 1;
    generation.set(orgId, gen);
    const rows = await deps.load(orgId);
    const value: TeamGlossary = { terms: rows.map((r) => r.term), rules: compileSoundsLike(rows) };
    if (generation.get(orgId) === gen) entries.set(orgId, { value, at: now() });
    return value;
  }

  return {
    get(orgId) {
      const entry = entries.get(orgId);
      if ((entry === undefined || now() - entry.at > ttl) && !background.has(orgId)) {
        background.add(orgId);
        void refresh(orgId)
          .catch((err: unknown) => deps.onError?.(err))
          .finally(() => background.delete(orgId));
      }
      return entry?.value ?? EMPTY_GLOSSARY;
    },
    refresh,
  };
}
```

In `apps/api/src/pipeline/enrich.ts`, add `import type { TeamGlossary } from '../glossary/cache.js';` and add to `EnricherDeps`:

```ts
  /**
   * This meeting's team glossary (spec §3), read per line: its sounds-like spellings are
   * repaired after the built-in aliases, and its accepted terms join the dictionary.
   * Absent, repair is exactly what it was.
   */
  teamGlossary?: () => TeamGlossary;
```

Replace `prepare`:

```ts
    prepare(text) {
      // Redaction first (§6), then repair: repairing a secret would be pointless, and
      // the dictionary should never see one.
      const { clean, redactions } = redact(text);
      const team = deps.teamGlossary?.();
      if (team === undefined || (team.terms.length === 0 && team.rules.length === 0)) {
        return { text: repair(clean, deps.keyterms), redactions };
      }
      return { text: repair(clean, [...team.terms, ...deps.keyterms], team.rules), redactions };
    },
```

In `apps/api/src/index.ts`, add the imports `import { acceptedTerms } from './db/glossary-terms.js';` and `import { createGlossaryCache, EMPTY_GLOSSARY, RULES_CAP } from './glossary/cache.js';`. After `const keyterms = await loadKeyterms();` add:

```ts
// Each team's glossary, for repair and the notes prompt: per team, never shared, and
// refreshed on every edit (onGlossaryChanged) as well as when a meeting starts.
const glossaries = createGlossaryCache({
  load: (orgId) => acceptedTerms(pool, orgId, RULES_CAP),
  onError: (err) => console.error(JSON.stringify({ msg: 'glossary load failed' }), err),
});
```

In `consume()`, before `const enricher = createEnricher({`:

```ts
  // The team's sounds-like spellings, loaded before the first line arrives when it can be.
  let teamOrg: string | null = null;
  void getMeeting(pool, meetingId)
    .then((m) => {
      if (m === null) return;
      teamOrg = m.orgId;
      return glossaries.refresh(m.orgId);
    })
    .catch((err: unknown) => console.error(JSON.stringify({ msg: 'glossary load failed', meetingId }), err));
```

Add to the `createEnricher({ ... })` argument, after `keyterms,`:

```ts
    teamGlossary: () => (teamOrg === null ? EMPTY_GLOSSARY : glossaries.get(teamOrg)),
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/glossary apps/api/test/pipeline/enrich.test.ts apps/api/test/pipeline/consumer.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/glossary/cache.ts apps/api/src/pipeline/enrich.ts apps/api/src/index.ts apps/api/test/glossary/cache.test.ts apps/api/test/pipeline/enrich.test.ts
git commit -m "feat(api): a team's sounds-like spellings repair its own transcripts before notes run" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Notes prompt — the spelling reference

**Files:**
- Create: `apps/api/src/pipeline/spelling.ts`
- Modify: `apps/api/src/pipeline/notes.ts` (`NotesEngineDeps`, `update()` user message, `reconcile()` user message)
- Modify: `apps/api/src/index.ts` (`createNotesEngine({...})` in `consume()`)
- Test: `apps/api/test/pipeline/spelling.test.ts`

**Interfaces:**
- Consumes: `glossaries` (Task 7).
- Produces: `SPELLING_TERMS = 40`, `SPELLING_CHARS = 600`, `spellingReference(terms: readonly string[]): string`, `NotesEngineDeps.glossary?: () => Promise<string[]>`. Stage 4 adds its passages block as a separate builder beside this one.

- [ ] **Step 1: Write the failing tests**

```ts
// apps/api/test/pipeline/spelling.test.ts
import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { createNotesEngine } from '../../src/pipeline/notes.js';
import { spellingReference, SPELLING_CHARS, SPELLING_TERMS } from '../../src/pipeline/spelling.js';

const ID = '3f8a1c2e-0000-4000-8000-000000000311';
let n = 0;
const seg = (text: string): TranscriptSegmentEvent => ({
  type: 'transcript:segment', meetingId: ID, seq: `${++n}-0`, segmentId: `s${n}`, speaker: 'Priya', text, isFinal: true, ts: '2026-12-03T10:00:00.000Z',
});

describe('spellingReference', () => {
  it('is empty with no terms', () => {
    expect(spellingReference([])).toBe('');
  });

  it('lists the terms to spell exactly', () => {
    expect(spellingReference(['Razorpay', 't3.medium'])).toBe(
      'Team glossary (spell these exactly as written when they come up): Razorpay, t3.medium\n\n',
    );
  });

  it('is capped by count and by characters', () => {
    const many = Array.from({ length: 100 }, (_, i) => `Term${i}`);
    expect(spellingReference(many).split(', ')).toHaveLength(SPELLING_TERMS);
    const long = Array.from({ length: 40 }, (_, i) => `${'x'.repeat(30)}${i}`);
    expect(spellingReference(long).length).toBeLessThan(SPELLING_CHARS + 120);
  });
});

describe('the notes calls', () => {
  const engine = (llm: FakeLlm, glossary?: () => Promise<string[]>) =>
    createNotesEngine({
      meetingId: ID, llm, playbook: async () => PLAYBOOKS.planning, save: async () => undefined, emit: () => undefined,
      closeBudget: { tokensPerMinute: 1e9 },
      ...(glossary ? { glossary } : {}),
    });

  it('carries the accepted terms in the live update and the close pass', async () => {
    const llm = new FakeLlm().reply('notes', { sections: {} }).reply('notes-close', { add: {} });
    const e = engine(llm, async () => ['Razorpay']);
    const lines = Array.from({ length: 8 }, (_, i) => seg(`line ${i}`));
    for (const l of lines) e.add(l);
    await e.tick();
    await e.closePass(lines);
    expect(llm.calls.find((c) => c.tag === 'notes')!.messages.at(-1)!.content).toContain('Team glossary (spell these exactly as written when they come up): Razorpay');
    expect(llm.calls.find((c) => c.tag === 'notes-close')!.messages.at(-1)!.content).toContain('Razorpay');
  });

  it('leaves the call exactly as before without a glossary', async () => {
    const llm = new FakeLlm().reply('notes', { sections: {} });
    const e = engine(llm);
    for (let i = 0; i < 8; i++) e.add(seg(`line ${i}`));
    await e.tick();
    expect(llm.calls[0]!.messages.at(-1)!.content).not.toContain('Team glossary');
  });

  it('carries on when the glossary cannot be read', async () => {
    const llm = new FakeLlm().reply('notes', { sections: {} });
    const e = engine(llm, async () => {
      throw new Error('db down');
    });
    for (let i = 0; i < 8; i++) e.add(seg(`line ${i}`));
    await e.tick();
    expect(llm.calls).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/pipeline/spelling.test.ts`
Expected: FAIL with `Cannot find module '../../src/pipeline/spelling.js'`.

- [ ] **Step 3: Implement**

```ts
// apps/api/src/pipeline/spelling.ts
/** At most this many accepted terms go to a notes call as its spelling reference. */
export const SPELLING_TERMS = 40;
/** And at most this many characters of them: the notes calls have a token budget. */
export const SPELLING_CHARS = 600;

/**
 * The spelling reference for the notes calls (spec §3): the team's accepted terms, most
 * used first, so a bullet says "Razorpay" and not "razor pay". Empty with no terms, so
 * the prompt is then exactly what it was.
 */
export function spellingReference(terms: readonly string[]): string {
  const kept: string[] = [];
  let chars = 0;
  for (const t of terms) {
    if (kept.length === SPELLING_TERMS || chars + t.length + 2 > SPELLING_CHARS) break;
    kept.push(t);
    chars += t.length + 2;
  }
  return kept.length === 0 ? '' : `Team glossary (spell these exactly as written when they come up): ${kept.join(', ')}\n\n`;
}
```

In `apps/api/src/pipeline/notes.ts`, add `import { spellingReference } from './spelling.js';` and add to `NotesEngineDeps` (after `recommendations`):

```ts
  /**
   * The team's accepted glossary terms, read per call, as the spelling reference. Absent
   * (or unreadable), the call is exactly what it was before (the evaluation relies on it).
   */
  glossary?: () => Promise<string[]>;
```

Inside `createNotesEngine`, add a helper:

```ts
  const spelling = async (): Promise<string> =>
    spellingReference((await deps.glossary?.().catch(() => [] as string[])) ?? []);
```

In `update()`, after `const conflicts = ...;` add `const reference = await spelling();`. In the user `content`, insert `reference +` directly before `` `Current notes:\n${JSON.stringify(notes)}\n\n` + ``.

In `reconcile()`, after `const system = closePrompt(playbook);` add `const reference = await spelling();`. In the `user` string, insert `reference +` directly before `` `Notes so far:\n${JSON.stringify(brief)}\n\n` + ``.

In `apps/api/src/index.ts`, in `createNotesEngine({ ... })` inside `consume()`, add after `initial,`:

```ts
          // The accepted glossary as the spelling reference (spec §3), from the same cache as repair.
          glossary: async () => (meeting ? glossaries.get(meeting.orgId).terms : []),
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/pipeline/spelling.test.ts apps/api/test/pipeline/notes.test.ts apps/api/test/pipeline/notes-rules.test.ts apps/api/test/eval/call1-fixture.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS. The existing notes tests are unchanged, because the prompt is unchanged without a glossary.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/pipeline/spelling.ts apps/api/src/pipeline/notes.ts apps/api/src/index.ts apps/api/test/pipeline/spelling.test.ts
git commit -m "feat(api): the notes calls get the team's accepted terms as a spelling reference" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Glossary HTTP routes and the role matrix

**Files:**
- Create: `apps/api/src/routes/glossary.ts`
- Modify: `apps/api/src/server.ts` (`ServerDeps`; mount after `mountDocumentRoutes(...)`)
- Modify: `apps/api/src/index.ts` (`onGlossaryChanged` in `createServer({...})`)
- Test: `apps/api/test/glossary-endpoint.test.ts` (create), `apps/api/test/accounts/role-matrix.test.ts` (append rows)

**Interfaces:**
- Consumes: `listGlossary`, `addTerm`, `updateTerm`, `cleanTerm`, `cleanSoundsLike`, `markSent`, `ACCEPTED_CAP` (Tasks 2 and 4), `MAX_KEYTERM_TOKENS` (Task 3), `principalOf`, `requireRole('member')`.
- Produces:
  - `GET /api/glossary` → `200 { suggested: GlossaryTerm[]; accepted: Array<GlossaryTerm & { sent: boolean }>; cap: { terms: 50; tokens: 300 } }`
  - `POST /api/glossary` `{ term, soundsLike? }` → `201|200 { term: GlossaryTerm }`; `400 { error: 'invalid_term', message }`
  - `PATCH /api/glossary/:id` `{ term?, soundsLike?, status?: 'accepted'|'dismissed' }` → `200 { term }`; `404 { error: 'not_found' }`; `409 { error: 'duplicate', message }`
  - `ServerDeps.onGlossaryChanged?: (orgId: string) => void`
  - `mountGlossaryRoutes(app, d: { pool; orgOf; requireWrite?; onChanged? })`

- [ ] **Step 1: Write the failing tests**

```ts
// apps/api/test/glossary-endpoint.test.ts
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg } from '../src/db/meetings.js';
import { addTerm, suggestTerms } from '../src/db/glossary-terms.js';
import { createServer } from '../src/server.js';
import { makeMember, TEST_SECRET } from './helpers/accounts.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let pool: Pool;
let orgId: string;
const changed: string[] = [];
const app = () => createServer({ pool, onGlossaryChanged: (org) => changed.push(org) });

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `glossary-endpoint-${randomUUID()}`);
});
afterAll(async () => {
  await pool.end();
});

describe('/api/glossary', () => {
  it('lists suggested and accepted terms with the cap', async () => {
    await suggestTerms(pool, orgId, ['Project Falcon'], 'document');
    const res = await request(app()).get(`/api/glossary?orgId=${orgId}`);
    expect(res.status).toBe(200);
    expect(res.body.cap).toEqual({ terms: 50, tokens: 300 });
    expect(res.body.suggested.map((t: { term: string }) => t.term)).toContain('Project Falcon');
  });

  it('accepts a suggestion with an edit, edits its spellings, and dismisses another', async () => {
    await suggestTerms(pool, orgId, ['Razor Pay', 'Noise Words'], 'meeting');
    const { body } = await request(app()).get(`/api/glossary?orgId=${orgId}`);
    const razor = body.suggested.find((t: { term: string }) => t.term === 'Razor Pay');
    const noise = body.suggested.find((t: { term: string }) => t.term === 'Noise Words');

    const accepted = await request(app()).patch(`/api/glossary/${razor.id}?orgId=${orgId}`).send({ term: 'Razorpay', status: 'accepted' });
    expect(accepted.status).toBe(200);
    expect(accepted.body.term).toMatchObject({ term: 'Razorpay', status: 'accepted' });

    const spelled = await request(app()).patch(`/api/glossary/${razor.id}?orgId=${orgId}`).send({ soundsLike: ['razor pay', 'x'] });
    expect(spelled.body.term.soundsLike).toEqual(['razor pay']);

    await request(app()).patch(`/api/glossary/${noise.id}?orgId=${orgId}`).send({ status: 'dismissed' }).expect(200);
    const after = await request(app()).get(`/api/glossary?orgId=${orgId}`);
    expect(after.body.suggested.map((t: { term: string }) => t.term)).not.toContain('Noise Words');
    expect(after.body.accepted.map((t: { term: string }) => t.term)).toContain('Razorpay');
    expect(changed.filter((o) => o === orgId).length).toBeGreaterThanOrEqual(3);
  });

  it('adds a term by hand, accepted', async () => {
    const res = await request(app()).post(`/api/glossary?orgId=${orgId}`).send({ term: '  Sentry ', soundsLike: ['century'] });
    expect(res.status).toBe(201);
    expect(res.body.term).toMatchObject({ term: 'Sentry', status: 'accepted', source: 'manual', soundsLike: ['century'] });
  });

  it('says why a term was refused', async () => {
    const bad = await request(app()).post(`/api/glossary?orgId=${orgId}`).send({ term: 'x' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'invalid_term', message: 'A term is 2 to 40 characters.' });
    const t = (await addTerm(pool, orgId, { term: 'Kafka', soundsLike: [], createdBy: null })).term;
    await addTerm(pool, orgId, { term: 'Kafka Streams', soundsLike: [], createdBy: null });
    const dup = await request(app()).patch(`/api/glossary/${t.id}?orgId=${orgId}`).send({ term: 'kafka streams' });
    expect(dup.status).toBe(409);
    expect(dup.body).toEqual({ error: 'duplicate', message: 'That term is already in the glossary.' });
    await request(app()).patch(`/api/glossary/${t.id}?orgId=${orgId}`).send({}).expect(400);
  });

  it('marks accepted terms past the cap as not sent', async () => {
    const org = await createOrg(pool, `glossary-cap-${randomUUID()}`);
    for (let i = 0; i < 55; i++) await addTerm(pool, org, { term: `Term${String(i).padStart(2, '0')}`, soundsLike: [], createdBy: null });
    const res = await request(app()).get(`/api/glossary?orgId=${org}`);
    expect(res.body.accepted.filter((t: { sent: boolean }) => !t.sent)).toHaveLength(5);
  });

  it('hides another team’s term behind a 404', async () => {
    const authed = createServer({ pool, authSecret: TEST_SECRET, allowLinks: false });
    const t = (await addTerm(pool, orgId, { term: 'Private Term', soundsLike: [], createdBy: null })).term;
    const outsider = await makeMember(pool, await createOrg(pool, `glossary-outsider-${randomUUID()}`), 'owner');
    await request(authed).patch(`/api/glossary/${t.id}`).set('authorization', `Bearer ${outsider.token}`).send({ status: 'dismissed' }).expect(404);
    const list = await request(authed).get('/api/glossary').set('authorization', `Bearer ${outsider.token}`);
    expect(list.body.accepted.map((x: { term: string }) => x.term)).not.toContain('Private Term');
  });
});
```

Append to the `rows` array in `apps/api/test/accounts/role-matrix.test.ts`:

```ts
  { action: 'read the glossary', min: 'viewer', call: () => request(app).get('/api/glossary') },
  { action: 'add a glossary term', min: 'member', call: () => request(app).post('/api/glossary').send({ term: `Matrix ${Date.now()}` }) },
  {
    action: 'edit a glossary term',
    min: 'member',
    call: () => request(app).patch('/api/glossary/3f8a1c2e-0000-4000-8000-0000000000ee').send({ status: 'dismissed' }),
  },
```

The matrix's existing refusal assertion (`This needs the Member role or higher.`) holds for both write rows. A Member's PATCH of an unknown id is a 404, which the matrix counts as allowed.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/glossary-endpoint.test.ts apps/api/test/accounts/role-matrix.test.ts`
Expected: FAIL with 404s on `/api/glossary`.

- [ ] **Step 3: Implement**

```ts
// apps/api/src/routes/glossary.ts
import type { Express, Request, RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { MAX_KEYTERM_TOKENS } from '@clausetrace/nlp';
import { principalOf } from '../auth/roles.js';
import {
  ACCEPTED_CAP, addTerm, cleanSoundsLike, cleanTerm, listGlossary, markSent, updateTerm,
} from '../db/glossary-terms.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SoundsLike = z.array(z.string().max(200)).max(20);
const AddSchema = z.object({ term: z.string().max(200), soundsLike: SoundsLike.default([]) });
const PatchSchema = z
  .object({ term: z.string().max(200).optional(), soundsLike: SoundsLike.optional(), status: z.enum(['accepted', 'dismissed']).optional() })
  .refine((p) => p.term !== undefined || p.soundsLike !== undefined || p.status !== undefined);
const BAD_TERM = { error: 'invalid_term', message: 'A term is 2 to 40 characters.' };

export function mountGlossaryRoutes(
  app: Express,
  d: {
    pool: Pool;
    orgOf: (req: Request) => string | null;
    /** Editing is a Member's (spec role matrix, "edit glossary"); reads are anyone's in the team. */
    requireWrite?: RequestHandler<any>;
    /** After every write, so the team's repair rules and spelling reference reload. */
    onChanged?: (orgId: string) => void;
  },
): void {
  const write: RequestHandler<any> = d.requireWrite ?? ((_req, _res, next) => next());
  /** The token's org; in development, with no token, the query's. */
  const orgFor = (req: Request): string | null => {
    const org = d.orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
    return UUID.test(org) ? org : null;
  };

  app.get('/api/glossary', (req, res) => {
    const orgId = orgFor(req);
    if (orgId === null) {
      res.status(400).json({ error: 'invalid_org' });
      return;
    }
    void listGlossary(d.pool, orgId)
      .then(({ suggested, accepted }) =>
        res.json({ suggested, accepted: markSent(accepted), cap: { terms: ACCEPTED_CAP, tokens: MAX_KEYTERM_TOKENS } }),
      )
      .catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.post('/api/glossary', write, (req, res) => {
    const orgId = orgFor(req);
    const parsed = AddSchema.safeParse(req.body);
    if (orgId === null || !parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const term = cleanTerm(parsed.data.term);
    if (term === null) {
      res.status(400).json(BAD_TERM);
      return;
    }
    void addTerm(d.pool, orgId, { term, soundsLike: cleanSoundsLike(parsed.data.soundsLike), createdBy: principalOf(req)?.userId ?? null })
      .then(({ term: saved, created }) => {
        d.onChanged?.(orgId);
        res.status(created ? 201 : 200).json({ term: saved });
      })
      .catch(() => res.status(500).json({ error: 'write_failed' }));
  });

  app.patch('/api/glossary/:id', write, (req, res) => {
    const orgId = orgFor(req);
    const parsed = PatchSchema.safeParse(req.body);
    if (orgId === null || !UUID.test(req.params.id) || !parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const term = parsed.data.term === undefined ? undefined : cleanTerm(parsed.data.term);
    if (term === null) {
      res.status(400).json(BAD_TERM);
      return;
    }
    void updateTerm(d.pool, orgId, req.params.id, {
      ...(term !== undefined ? { term } : {}),
      ...(parsed.data.soundsLike !== undefined ? { soundsLike: cleanSoundsLike(parsed.data.soundsLike) } : {}),
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
    })
      .then((saved) => {
        if (saved === null) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        if (saved === 'duplicate') {
          res.status(409).json({ error: 'duplicate', message: 'That term is already in the glossary.' });
          return;
        }
        d.onChanged?.(orgId);
        res.json({ term: saved });
      })
      .catch(() => res.status(500).json({ error: 'write_failed' }));
  });
}
```

In `apps/api/src/server.ts`, add `import { mountGlossaryRoutes } from './routes/glossary.js';` and add to `ServerDeps`:

```ts
  /** Told after every glossary write, so that team's repair rules and spelling reference reload. */
  onGlossaryChanged?: (orgId: string) => void;
```

Directly after `mountDocumentRoutes(app, { ... });` add:

```ts
    mountGlossaryRoutes(app, {
      pool,
      orgOf,
      requireWrite: requireRole('member'),
      ...(deps.onGlossaryChanged ? { onChanged: deps.onGlossaryChanged } : {}),
    });
```

In `apps/api/src/index.ts`, add to `createServer({ ... })`:

```ts
    onGlossaryChanged: (orgId) =>
      void glossaries.refresh(orgId).catch((err: unknown) =>
        console.error(JSON.stringify({ msg: 'glossary reload failed', orgId }), err),
      ),
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/glossary-endpoint.test.ts apps/api/test/accounts/role-matrix.test.ts apps/api/test/server.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS. All 12 new role-matrix cases (3 actions × 4 roles) pass.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/routes/glossary.ts apps/api/src/server.ts apps/api/src/index.ts apps/api/test/glossary-endpoint.test.ts apps/api/test/accounts/role-matrix.test.ts
git commit -m "feat(api): glossary endpoints, Members edit and every role reads; edits reload the team's repair" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Web — Glossary panel under Team Documents

**Files:**
- Modify: `apps/web/src/api.ts` (append after `deleteDocument`)
- Create: `apps/web/src/components/GlossaryPanel.tsx`
- Modify: `apps/web/src/App.tsx` (the `route.view === 'documents'` branch)
- Test: `apps/web/test/GlossaryPanel.test.tsx` (create), `apps/web/test/role-controls.test.tsx` (append)

**Interfaces:**
- Consumes: the Task 9 endpoints; `useCan('member')` from `apps/web/src/session.ts`; `apiFetch` from `apps/web/src/auth.ts`.
- Produces:
  - `interface GlossaryTerm { id: string; term: string; soundsLike: string[]; status: 'suggested' | 'accepted' | 'dismissed'; source: 'document' | 'meeting' | 'manual'; uses: number; updatedAt: string }`
  - `interface Glossary { suggested: GlossaryTerm[]; accepted: Array<GlossaryTerm & { sent: boolean }>; cap: { terms: number; tokens: number } }`
  - `fetchGlossary(apiUrl, orgId): Promise<Glossary>`
  - `addGlossaryTerm(apiUrl, orgId, input: { term: string; soundsLike: string[] }): Promise<GlossaryTerm>`
  - `updateGlossaryTerm(apiUrl, orgId, id, patch: { term?: string; soundsLike?: string[]; status?: 'accepted' | 'dismissed' }): Promise<GlossaryTerm>`
  - `GlossaryPanel({ apiUrl, orgId })`

- [ ] **Step 1: Write the failing tests**

```tsx
// apps/web/test/GlossaryPanel.test.tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GlossaryPanel } from '../src/components/GlossaryPanel.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';
const t = (over: Record<string, unknown>) => ({ id: 'x', term: 'X', soundsLike: [], status: 'suggested', source: 'document', uses: 1, updatedAt: '2026-12-03T10:00:00Z', ...over });
const glossary = (over: Record<string, unknown> = {}) => ({
  suggested: [t({ id: 's1', term: 'Razor Pay', uses: 3 })],
  accepted: [t({ id: 'a1', term: 'Nginx', status: 'accepted', soundsLike: ['engine x'], sent: true })],
  cap: { terms: 50, tokens: 300 },
  ...over,
});

function mockFetch(body: unknown = glossary()) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (init?.method === 'PATCH' || init?.method === 'POST') return new Response(JSON.stringify({ term: t({}) }), { status: 200 });
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  return calls;
}
const sent = (calls: Array<{ url: string; init?: RequestInit }>, method: string) =>
  calls.filter((c) => c.init?.method === method).map((c) => ({ url: c.url, body: JSON.parse(String(c.init!.body)) }));

beforeEach(() => vi.unstubAllGlobals());

describe('GlossaryPanel', () => {
  it('lists suggested and accepted terms with their spellings', async () => {
    mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByText('Razor Pay')).toBeInTheDocument();
    expect(screen.getByText('Nginx')).toBeInTheDocument();
    expect(screen.getByText(/engine x/)).toBeInTheDocument();
  });

  it('accepts a suggestion as it is, or edited', async () => {
    const calls = mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    const row = (await screen.findByText('Razor Pay')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: /^accept$/i }));
    await userEvent.click(within(row).getByRole('button', { name: /edit/i }));
    const input = within(row).getByLabelText(/term/i);
    await userEvent.clear(input);
    await userEvent.type(input, 'Razorpay');
    await userEvent.click(within(row).getByRole('button', { name: /accept edited/i }));
    expect(sent(calls, 'PATCH')).toEqual([
      { url: `http://api/api/glossary/s1?orgId=${ORG}`, body: { status: 'accepted' } },
      { url: `http://api/api/glossary/s1?orgId=${ORG}`, body: { term: 'Razorpay', status: 'accepted' } },
    ]);
  });

  it('dismisses a suggestion and removes an accepted term', async () => {
    const calls = mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.click(await screen.findByRole('button', { name: /dismiss razor pay/i }));
    await userEvent.click(screen.getByRole('button', { name: /remove nginx/i }));
    expect(sent(calls, 'PATCH').map((c) => c.body)).toEqual([{ status: 'dismissed' }, { status: 'dismissed' }]);
  });

  it('edits an accepted term’s sounds-like spellings', async () => {
    const calls = mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    const row = (await screen.findByText('Nginx')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: /edit/i }));
    const spellings = within(row).getByLabelText(/sounds like/i);
    await userEvent.clear(spellings);
    await userEvent.type(spellings, 'engine x, n jinx');
    await userEvent.click(within(row).getByRole('button', { name: /save/i }));
    expect(sent(calls, 'PATCH')[0]!.body).toEqual({ term: 'Nginx', soundsLike: ['engine x', 'n jinx'] });
  });

  it('adds a term by hand', async () => {
    const calls = mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.type(await screen.findByLabelText(/^new term$/i), 'Sentry');
    await userEvent.type(screen.getByLabelText(/new term sounds like/i), 'century');
    await userEvent.click(screen.getByRole('button', { name: /add term/i }));
    expect(sent(calls, 'POST')).toEqual([{ url: `http://api/api/glossary?orgId=${ORG}`, body: { term: 'Sentry', soundsLike: ['century'] } }]);
  });

  it('says which terms are not sent over the cap', async () => {
    mockFetch(glossary({ accepted: [t({ id: 'a9', term: 'Rarely Said', status: 'accepted', sent: false })] }));
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByRole('note')).toHaveTextContent('Not sent to live transcription: Rarely Said');
    expect(screen.getByRole('note')).toHaveTextContent('50 most-used terms');
  });
});
```

Append to `apps/web/test/role-controls.test.tsx` (import `GlossaryPanel`):

```tsx
  it('lets a Viewer read the glossary but not change it', async () => {
    signedInAs('viewer');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      suggested: [{ id: 's1', term: 'Razor Pay', soundsLike: [], status: 'suggested', source: 'document', uses: 1, updatedAt: '2026-12-03T10:00:00Z' }],
      accepted: [], cap: { terms: 50, tokens: 300 },
    }), { status: 200 })));
    render(<GlossaryPanel apiUrl="http://api" orgId="3f8a1c2e-0000-4000-8000-0000000000aa" />);
    expect(await screen.findByText('Razor Pay')).toBeInTheDocument();
    for (const name of [/^accept$/i, /dismiss razor pay/i, /add term/i]) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button.closest('[title]')).toHaveAttribute('title', REASON);
    }
    vi.unstubAllGlobals();
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run (PowerShell, uppercase drive): `Set-Location E:\clausetrace-ai\.worktrees\glossary; pnpm vitest run apps/web/test/GlossaryPanel.test.tsx apps/web/test/role-controls.test.tsx`
Expected: FAIL with `Cannot find module '../src/components/GlossaryPanel.js'`.

- [ ] **Step 3: Implement**

Append to `apps/web/src/api.ts`:

```ts
export interface GlossaryTerm {
  id: string;
  term: string;
  soundsLike: string[];
  status: 'suggested' | 'accepted' | 'dismissed';
  source: 'document' | 'meeting' | 'manual';
  uses: number;
  updatedAt: string;
}

export interface Glossary {
  suggested: GlossaryTerm[];
  /** In the order they are sent; `sent: false` is past the keyterm cap. */
  accepted: Array<GlossaryTerm & { sent: boolean }>;
  cap: { terms: number; tokens: number };
}

async function glossaryWrite(res: Response): Promise<GlossaryTerm> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string; reason?: string };
    throw new Error(body.message ?? body.reason ?? `glossary update failed: ${res.status}`);
  }
  return ((await res.json()) as { term: GlossaryTerm }).term;
}

export async function fetchGlossary(apiUrl: string, orgId: string): Promise<Glossary> {
  const res = await apiFetch(`${apiUrl}/api/glossary?orgId=${orgId}`);
  await expectOk(res, 'fetch glossary');
  return (await res.json()) as Glossary;
}

export async function addGlossaryTerm(apiUrl: string, orgId: string, input: { term: string; soundsLike: string[] }): Promise<GlossaryTerm> {
  return glossaryWrite(
    await apiFetch(`${apiUrl}/api/glossary?orgId=${orgId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
}

export async function updateGlossaryTerm(
  apiUrl: string,
  orgId: string,
  id: string,
  patch: { term?: string; soundsLike?: string[]; status?: 'accepted' | 'dismissed' },
): Promise<GlossaryTerm> {
  return glossaryWrite(
    await apiFetch(`${apiUrl}/api/glossary/${id}?orgId=${orgId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  );
}
```

```tsx
// apps/web/src/components/GlossaryPanel.tsx
import { useCallback, useEffect, useState, type FormEvent, type JSX, type ReactNode } from 'react';
import { BookA } from 'lucide-react';
import { addGlossaryTerm, fetchGlossary, updateGlossaryTerm, type Glossary, type GlossaryTerm } from '../api.js';
import { useCan } from '../session.js';

const splitSpellings = (s: string): string[] => s.split(',').map((x) => x.trim()).filter(Boolean);
const button =
  'rounded-lg border border-line px-2 py-1 text-[12px] hover:bg-panel disabled:cursor-not-allowed disabled:opacity-50';

/**
 * The team's own words (spec §3). Suggestions come from uploads and closed meetings and
 * are never accepted on their own; accepted terms are sent to live transcription (most
 * used first, up to the cap), their sounds-like spellings are repaired in this team's
 * transcripts, and the notes spell them as written.
 */
export function GlossaryPanel({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const can = useCan('member');
  const [glossary, setGlossary] = useState<Glossary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newTerm, setNewTerm] = useState('');
  const [newSpellings, setNewSpellings] = useState('');

  const reload = useCallback(() => {
    void fetchGlossary(apiUrl, orgId)
      .then(setGlossary)
      .catch(() => setGlossary({ suggested: [], accepted: [], cap: { terms: 50, tokens: 300 } }));
  }, [apiUrl, orgId]);
  useEffect(reload, [reload]);

  async function run(action: () => Promise<unknown>): Promise<void> {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the glossary.');
    }
    reload();
  }

  async function onAdd(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (newTerm.trim() === '') return;
    await run(() => addGlossaryTerm(apiUrl, orgId, { term: newTerm.trim(), soundsLike: splitSpellings(newSpellings) }));
    setNewTerm('');
    setNewSpellings('');
  }

  const gate = (child: ReactNode): JSX.Element => (
    <span title={can.allowed ? undefined : can.reason} className="inline-flex">
      {child}
    </span>
  );
  const notSent = glossary?.accepted.filter((t) => !t.sent) ?? [];

  return (
    <section aria-labelledby="glossary-heading" className="space-y-4">
      <header className="flex items-center gap-2">
        <BookA className="h-4 w-4" aria-hidden />
        <h2 id="glossary-heading" className="text-[15px] font-semibold">Glossary</h2>
      </header>
      <p className="text-[13px] text-muted">
        Your team&apos;s own words. Accepted terms are sent to live transcription, repaired in your transcripts when they
        are misheard, and spelled as written in the notes.
      </p>

      <form onSubmit={(e) => void onAdd(e)} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-[12px]">
          New term
          <input aria-label="New term" value={newTerm} onChange={(e) => setNewTerm(e.target.value)} disabled={!can.allowed} className="rounded-lg border border-line px-2 py-1 text-[13px]" />
        </label>
        <label className="flex flex-col text-[12px]">
          Sounds like (comma-separated)
          <input aria-label="New term sounds like" value={newSpellings} onChange={(e) => setNewSpellings(e.target.value)} disabled={!can.allowed} className="rounded-lg border border-line px-2 py-1 text-[13px]" />
        </label>
        {gate(<button type="submit" disabled={!can.allowed} className={button}>Add term</button>)}
      </form>

      {error !== null && (
        <p role="alert" className="rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText">{error}</p>
      )}

      {glossary === null ? (
        <p className="text-[13px] text-muted">Loading the glossary…</p>
      ) : (
        <>
          <div>
            <h3 className="mb-2 text-[13px] font-medium">Suggested</h3>
            {glossary.suggested.length === 0 ? (
              <p className="text-[13px] text-muted">No suggestions. They appear after an upload or a meeting.</p>
            ) : (
              <ul className="space-y-1">
                {glossary.suggested.map((t) => (
                  <SuggestedRow key={t.id} term={t} gate={gate} disabled={!can.allowed}
                    onAccept={(term) => run(() => updateGlossaryTerm(apiUrl, orgId, t.id, { ...(term !== undefined ? { term } : {}), status: 'accepted' }))}
                    onDismiss={() => run(() => updateGlossaryTerm(apiUrl, orgId, t.id, { status: 'dismissed' }))} />
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="mb-2 text-[13px] font-medium">Accepted</h3>
            {notSent.length > 0 && (
              <p role="note" className="mb-2 rounded-xl border border-line bg-panel px-3 py-2 text-[12px]">
                Live transcription takes the {glossary.cap.terms} most-used terms (and at most {glossary.cap.tokens} tokens
                in all; a meeting&apos;s agenda items go first). Not sent to live transcription: {notSent.map((t) => t.term).join(', ')}.
                They are still repaired and spelled in the notes.
              </p>
            )}
            {glossary.accepted.length === 0 ? (
              <p className="text-[13px] text-muted">No accepted terms yet.</p>
            ) : (
              <ul className="space-y-1">
                {glossary.accepted.map((t) => (
                  <AcceptedRow key={t.id} term={t} gate={gate} disabled={!can.allowed}
                    onSave={(term, soundsLike) => run(() => updateGlossaryTerm(apiUrl, orgId, t.id, { term, soundsLike }))}
                    onRemove={() => run(() => updateGlossaryTerm(apiUrl, orgId, t.id, { status: 'dismissed' }))} />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function SuggestedRow(props: {
  term: GlossaryTerm;
  disabled: boolean;
  gate: (child: ReactNode) => JSX.Element;
  onAccept: (term?: string) => Promise<void>;
  onDismiss: () => Promise<void>;
}): JSX.Element {
  const { term: t, disabled, gate } = props;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(t.term);
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px]">
      {editing ? (
        <input aria-label="Term" value={value} onChange={(e) => setValue(e.target.value)} className="rounded border border-line px-2 py-0.5" />
      ) : (
        <span className="font-medium">{t.term}</span>
      )}
      <span className="text-[11px] text-muted">from {t.source === 'document' ? 'a document' : 'a meeting'} · seen {t.uses}×</span>
      <span className="ml-auto flex gap-1">
        {editing
          ? gate(<button type="button" disabled={disabled} className={button} onClick={() => void props.onAccept(value)}>Accept edited</button>)
          : gate(<button type="button" disabled={disabled} className={button} onClick={() => void props.onAccept()}>Accept</button>)}
        {!editing && gate(<button type="button" disabled={disabled} className={button} onClick={() => setEditing(true)}>Edit</button>)}
        {gate(<button type="button" disabled={disabled} className={button} aria-label={`Dismiss ${t.term}`} onClick={() => void props.onDismiss()}>Dismiss</button>)}
      </span>
    </li>
  );
}

function AcceptedRow(props: {
  term: GlossaryTerm & { sent: boolean };
  disabled: boolean;
  gate: (child: ReactNode) => JSX.Element;
  onSave: (term: string, soundsLike: string[]) => Promise<void>;
  onRemove: () => Promise<void>;
}): JSX.Element {
  const { term: t, disabled, gate } = props;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(t.term);
  const [spellings, setSpellings] = useState(t.soundsLike.join(', '));
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px]">
      {editing ? (
        <>
          <input aria-label="Term" value={value} onChange={(e) => setValue(e.target.value)} className="rounded border border-line px-2 py-0.5" />
          <input aria-label="Sounds like" value={spellings} onChange={(e) => setSpellings(e.target.value)} className="rounded border border-line px-2 py-0.5" />
        </>
      ) : (
        <>
          <span className="font-medium">{t.term}</span>
          {t.soundsLike.length > 0 && <span className="text-[11px] text-muted">sounds like: {t.soundsLike.join(', ')}</span>}
          {!t.sent && <span className="rounded bg-panel px-1.5 text-[11px]">not sent</span>}
        </>
      )}
      <span className="ml-auto flex gap-1">
        {editing
          ? gate(<button type="button" disabled={disabled} className={button} onClick={() => void props.onSave(value.trim(), splitSpellings(spellings)).then(() => setEditing(false))}>Save</button>)
          : gate(<button type="button" disabled={disabled} className={button} onClick={() => setEditing(true)}>Edit</button>)}
        {gate(<button type="button" disabled={disabled} className={button} aria-label={`Remove ${t.term}`} onClick={() => void props.onRemove()}>Remove</button>)}
      </span>
    </li>
  );
}
```

If `lucide-react` in this repo has no `BookA` icon, use `BookOpen`. Check with `grep -n "BookA\b" node_modules/lucide-react/dist/lucide-react.d.ts`.

In `apps/web/src/App.tsx`, add `import { GlossaryPanel } from './components/GlossaryPanel.js';` and change the documents branch's wrapper to:

```tsx
              <div className="mx-auto max-w-4xl space-y-8 p-6">
                <DocumentsPanel apiUrl={API_URL} orgId={orgId} onCountChange={setDocumentCount} />
                <GlossaryPanel apiUrl={API_URL} orgId={orgId} />
              </div>
```

- [ ] **Step 4: Run tests to verify they pass**

Run (PowerShell, uppercase drive): `Set-Location E:\clausetrace-ai\.worktrees\glossary; pnpm vitest run apps/web/test/GlossaryPanel.test.tsx apps/web/test/role-controls.test.tsx apps/web/test/DocumentsPanel.test.tsx apps/web/test/App.test.tsx; pnpm --filter @clausetrace/web typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/api.ts apps/web/src/components/GlossaryPanel.tsx apps/web/src/App.tsx apps/web/test/GlossaryPanel.test.tsx apps/web/test/role-controls.test.tsx
git commit -m "feat(web): glossary page under Team Documents: suggested, accepted, sounds-like, and which terms are not sent" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Re-run the Call 1 replay with a glossary

**Files:**
- Create: `fixtures/eval-v2/call1/glossary.json`
- Modify: `scripts/eval-call.mjs`
- Test: `apps/api/test/eval/call1-fixture.test.ts` (append)

**Interfaces:**
- Consumes: `compileSoundsLike`, `repair(text, dictionary, teamAliases)` (Task 3); `NotesEngineDeps.glossary` (Task 8).
- Produces: `node --env-file=.env scripts/eval-call.mjs --glossary fixtures/eval-v2/call1/glossary.json [--json]`. With `--json`, the output gains `glossary: { terms, inTranscript, inNotes }`.

- [ ] **Step 1: Write the failing offline test** (append to `apps/api/test/eval/call1-fixture.test.ts`; change its nlp import to `import { compileSoundsLike, repair } from '@clausetrace/nlp';`)

```ts
describe('Call 1 with the team glossary (spec §3 Testing)', () => {
  const glossary = JSON.parse(readFileSync(join(DIR, 'glossary.json'), 'utf8')) as Array<{ term: string; soundsLike: string[] }>;
  const repaired = transcript.lines
    .map((l) => repair(l.text, glossary.map((g) => g.term), compileSoundsLike(glossary)))
    .join('\n');

  it('fixes what only this team can say is wrong: "card" is the cart', () => {
    expect(text).toMatch(/\bcard\b/i); // the built-in repair rightly leaves it
    expect(repaired).not.toMatch(/\bcard\b/i);
    expect(repaired).toMatch(/cache the cart/i);
  });

  it('keeps every checklist term the built-in repair already found', () => {
    for (const term of gold.entities as string[]) expect(repaired.toLowerCase()).toContain(term.toLowerCase());
    expect(repaired.match(/t3\.medium/g)).toHaveLength(2);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/api/test/eval/call1-fixture.test.ts`
Expected: FAIL with `ENOENT ... glossary.json`.

- [ ] **Step 3: Add the fixture and the script flag**

```json
[
  { "term": "cart", "soundsLike": ["card"] },
  { "term": "Razorpay", "soundsLike": ["razor pay"] },
  { "term": "Nginx", "soundsLike": ["engine x"] },
  { "term": "t3.medium", "soundsLike": ["tv medium"] },
  { "term": "Sentry", "soundsLike": [] },
  { "term": "GitHub Actions", "soundsLike": [] },
  { "term": "EC2", "soundsLike": [] },
  { "term": "v2.4", "soundsLike": [] }
]
```

In `scripts/eval-call.mjs`:
- add to the header comment: `node --env-file=.env scripts/eval-call.mjs --glossary fixtures/eval-v2/call1/glossary.json   # with a team glossary (spec §3)`
- replace `const { repair, loadKeyterms } = await pkg('nlp');` with `const { repair, loadKeyterms, compileSoundsLike } = await pkg('nlp');`
- after `const keyterms = await loadKeyterms();` add:

```js
// A team glossary, as the api would load it for this team: sounds-like rules for the
// repair, accepted terms for the dictionary and the notes calls' spelling reference.
const glossaryArg = argv.includes('--glossary') ? argv[argv.indexOf('--glossary') + 1] : null;
const glossary = glossaryArg ? JSON.parse(await readFile(join(ROOT, glossaryArg), 'utf8')) : [];
const teamTerms = glossary.map((g) => g.term);
const teamRules = compileSoundsLike(glossary);
```

- change the line `text: repair(l.text, keyterms),` to `text: repair(l.text, [...teamTerms, ...keyterms], teamRules),`
- add to the `createNotesEngine({ ... })` argument: `...(teamTerms.length > 0 ? { glossary: async () => teamTerms } : {}),`
- after `const finalScore = ...` add:

```js
// Spelled exactly as the glossary has it, in the repaired transcript and in the final notes.
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (hay, term) => new RegExp(`(?<![A-Za-z0-9_])${escape(term)}(?![A-Za-z0-9_])`).test(hay);
const notesText = Object.values(notes).flat().map((b) => b.text).join('\n');
const glossaryScore = {
  terms: teamTerms.length,
  inTranscript: teamTerms.filter((t) => exact(transcriptText, t)),
  inNotes: teamTerms.filter((t) => exact(notesText, t)),
};
```

- in the `--json` branch, add `glossary: glossaryScore` to the printed object
- at the end of the text branch, add:

```js
  if (teamTerms.length > 0) {
    console.log(`glossary: ${glossaryScore.inTranscript.length}/${teamTerms.length} terms in the repaired transcript, ${glossaryScore.inNotes.length} spelled exactly in the final notes (${glossaryScore.inNotes.join(', ') || '-'})`);
  }
```

- [ ] **Step 4: Run the offline test, then the replay both ways**

Run: `pnpm vitest run apps/api/test/eval/call1-fixture.test.ts`
Expected: PASS.

Run: `pnpm -r --filter "./packages/*" --filter "./apps/*" build; node --env-file=.env scripts/eval-call.mjs --json > $env:TEMP\call1-base.json; node --env-file=.env scripts/eval-call.mjs --glossary fixtures/eval-v2/call1/glossary.json --json > $env:TEMP\call1-glossary.json`

Expected:
- With `GROQ_API_KEY` set, both runs finish.
- Compare `final.entities.presentAfterRepair` (must stay 100%), `final.decisions.recall`, `final.actionItems.recall` and `final.junk.count` between the two files.
- The glossary run must not lose a decision or an action item beyond one item of model noise. If it does, re-run once before concluding.
- `glossary.inTranscript` is 8/8. Record `glossary.inNotes` and the recalls for Task 12.
- Without a key, both print `eval-call: skipped`. Record "not run (no key)" instead of numbers.

- [ ] **Step 5: Commit**

```bash
git add fixtures/eval-v2/call1/glossary.json scripts/eval-call.mjs apps/api/test/eval/call1-fixture.test.ts
git commit -m "test(eval): replay Call 1 with a team glossary and score its terms in the notes" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Docs and final verification

**Files:**
- Modify: `README.md` (new section after "## Documents and the team graph"; a line in "## Evaluation")
- Modify: `docs/deploy.md` (section "## Day to day")

**Interfaces:**
- Consumes: everything above; the replay numbers from Task 11.

- [ ] **Step 1: Write the README section**

Insert after the "Documents and the team graph" section:

```markdown
## Team glossary

Under Documents, the Glossary lists your team's own words. After every upload and every
closed meeting, ClauseTrace suggests terms it found: technologies, identifiers, instance
types, versions, service names, and capitalised names said or written at least twice.
Nothing is accepted on its own. A Member, Admin or Owner accepts, edits or dismisses each
suggestion, or adds a term by hand with how it tends to be misheard ("razor pay" for Razorpay).
Viewers can read the glossary.

Accepted terms do three things, with no extra model calls:

- **Live transcription.** They are sent to Deepgram when a meeting starts, after that
  meeting's agenda and before the terms the team says most. Up to 50 terms and 300 tokens
  go, most-used first. The page names any term past the cap.
- **Repair.** Their sounds-like spellings are repaired in that team's transcripts, right
  after the built-in fixes. A spelling is matched as whole words, never as a pattern, and
  never in another team's meetings.
- **Notes.** The notes calls are told to spell up to 40 of them exactly as written.

`GET /api/glossary`, `POST /api/glossary` `{ term, soundsLike }`, and
`PATCH /api/glossary/:id` `{ term?, soundsLike?, status: 'accepted' | 'dismissed' }`.
Removing a term dismisses it, so later meetings do not suggest it again.
```

In "## Evaluation", add a line: `` `node --env-file=.env scripts/eval-call.mjs --glossary fixtures/eval-v2/call1/glossary.json` replays Call 1 with a team glossary (Stage 3): <numbers from Task 11, or "not run: no key">. ``

- [ ] **Step 2: Write the deploy note**

Add to "## Day to day" in `docs/deploy.md`:

```markdown
### Updating to the glossary (Stage 3)

Back up first (see above). The api applies `db/migrations/020_glossary.sql` on start; it
only adds the `glossary_terms` table, so a rollback to the previous image keeps working.
There is nothing to configure. Suggestions start with the next upload or closed meeting,
and existing documents can be re-suggested by uploading them again only if their content
changed (an identical file is recognised and skipped).
```

- [ ] **Step 3: Run the full verification**

Run: `docker compose up -d; pnpm -r --filter "./packages/*" --filter "./apps/*" build; pnpm -r typecheck; pnpm vitest run packages apps/api apps/ingest-worker`
Then (PowerShell, uppercase drive): `Set-Location E:\clausetrace-ai\.worktrees\glossary; pnpm vitest run apps/web`
Expected: everything passes. Read the output before claiming it (superpowers:verification-before-completion).

- [ ] **Step 4: Spec coverage check**

Tick each against the code:
- the table and its unique index (Task 1);
- suggestion after upload and after close, never auto-accepted (Tasks 5, 6);
- accepted capped at 50 by uses, as keyterms with priority (Task 4);
- sounds-like repair for that team before notes (Task 7);
- the spelling reference (Task 8);
- the page with Suggested / Accepted, Members edit, Viewers read, and the over-cap message (Tasks 9, 10);
- 403 with a reason (Task 9 matrix);
- glossary cap and sounds-like repair tests (Tasks 3, 4, 7);
- the Call 1 replay (Task 11).

- [ ] **Step 5: Commit**

```bash
git add README.md docs/deploy.md
git commit -m "docs: team glossary, and the migration note for deploy day" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review notes

- **Spec coverage:** every bullet of spec §3 has a task (see Task 12 Step 4). Role-matrix cells: read (viewer) and add/edit (member) × 4 roles, in Task 9, plus a Viewer UI test in Task 10. Cross-team isolation: HTTP 404 (Task 9), keyterms (Task 4), repair cache (Task 7). Testing section: "glossary cap and sounds-like repair" in Tasks 3, 4 and 7; the Call 1 replay with a glossary in Task 11. The attached-design-doc and conflicts half of that replay is Stage 4's.
- **Names used across tasks:** `acceptedTerms`, `suggestTerms`, `markSent`, `meetingKeyterms`, `compileSoundsLike`, `applyAliases`, `AliasRule`, `capKeyterms`, `glossaryCandidates`, `suggestFromDocument`, `suggestFromMeeting`, `withSuggestions`, `createGlossaryCache`, `TeamGlossary`, `EMPTY_GLOSSARY`, `RULES_CAP`, `spellingReference`, `NotesEngineDeps.glossary`, `EnricherDeps.teamGlossary`, `ServerDeps.onGlossaryChanged`, `mountGlossaryRoutes`. Each is defined once and used with the same signature.
- **Line drift:** Stage 2 (`tasks`) lands first and may move lines in `index.ts`, `server.ts`, `App.tsx` and `role-matrix.test.ts`. Every anchor above is a function or call name, not a line number.

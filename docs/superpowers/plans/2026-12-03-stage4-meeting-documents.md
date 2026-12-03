# Stage 4: Documents Attached to a Meeting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Member attaches the team's documents to a meeting (from the "Add ClauseTrace to a meeting" form or from the live meeting page) and the meeting uses them: a cached ≤ 120-word summary per document goes into the brief (incident and design first), conflict checking searches attached documents first, the notes call carries at most 3 short passages (≤ 600 characters) that copilot suggestions can cite, attached documents' terms join the meeting's keyterms, and every citation shows the document's kind ("design doc · section 3"), as specified in section "4. Documents attached to a meeting" of `docs/superpowers/specs/2026-12-02-accounts-tasks-context-design.md`.

**Architecture:** A new migration (`021_meeting_documents.sql`) adds `meeting_documents` and gives `documents` a `kind` enum and a nullable `summary`. A data module (`db/meeting-documents.ts`) owns attaching, listing (`attachedDocuments`) and the nearest attached passages. Stage 3's `meetingKeyterms` (in `db/glossary.ts`) gains an attached-document slot between the accepted glossary and the frequency terms. The api attaches documents inside `POST /api/meetings` (before the meeting is announced, exactly where the agenda is saved today) and through new `/api/meetings/:id/documents` routes for the live page. A summarizer makes one plain-text LLM call per document that has no summary and caches it on the row; the brief waits for it. `nearestPassages` gains an "attached to this meeting first" ordering with the similarity floor applied in SQL, so existing callers keep their ranking. Passage selection for the notes call is pure code over local embeddings (no LLM). The web gets a kind selector on upload and per document, a document picker on the join form and the live page, and kind-aware citations in conflict cards, the brief and recommendations. The Call 1 replay gains `--doc` to measure terms and conflicts with an attached design doc.

**Tech Stack:** TypeScript 5.5, Node 20, Express 4.19, Postgres 16 + pgvector, zod 3.23, `@clausetrace/llm` (router with provider fallback, `FakeLlm` in tests), `@clausetrace/embed` (local MiniLM, 384-dim), React 18.3 + Vite 5 + Tailwind 3 + Zustand 4.5, Vitest 2.1 + supertest 7 + Testing Library.

## Global Constraints

- `meeting_documents`: meeting_id, document_id, attached_by, attached_at; primary key (meeting_id, document_id).
- `documents` gains `kind` enum `policy|design|incident|runbook|plan|other` default `other`, and `summary` text null.
- Attach from the "Add ClauseTrace to a meeting" form (pick existing or upload) or from the live meeting page.
- On attach, one LLM call makes a ≤ 120-word summary if the document has none (cached on the document).
- The brief includes attached documents' summaries (incident and design first).
- Conflict checking searches attached documents first, then the rest.
- The notes call includes at most 3 short passages (≤ 600 characters total) from attached documents most relevant to current conflicts or agenda items, so copilot suggestions can cite them. No extra live LLM calls.
- Attached documents' glossary terms join that meeting's keyterms.
- Citations show the kind ("design doc · section 3").
- Role matrix row: "Upload/delete documents, edit glossary, attach documents" — Owner ✓, Admin ✓, Member ✓, Viewer –. Reading is every role's ("Read meetings, notes, transcripts, insights, graph, ask memory").
- Forbidden actions return 403 with a reason the UI shows (the existing `requireRole` body: `{ error: 'forbidden', reason: 'This needs the Member role or higher.' }`).
- Disallowed controls are hidden or disabled with a tooltip (`useCan('member')` → `disabled` + `title={can.reason}`).
- Migrations are additive. This stage's migration is `db/migrations/021_meeting_documents.sql` (019 = tasks, 020 = glossary). Follow 016/018 style: `do $$ … exception when duplicate_object` for the enum, RLS policy on `org_id`.
- Branch `meeting-docs`, cut from `glossary`, in worktree `E:\clausetrace-ai\.worktrees\meeting-docs`. Nothing deploys before the 2026-12-05 demo.
- Keyterm order for a meeting: agenda terms → accepted glossary (`acceptedTerms`) → attached documents' terms → existing `teamGlossary` frequency terms, all through `glossaryFor(meetingId)`.
- Notes prompt: Stage 3's spelling-reference block and this stage's passage block stay separate, small, testable builder functions.
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Web tests run only from the uppercase drive in PowerShell: `Set-Location E:\clausetrace-ai\.worktrees\meeting-docs; pnpm vitest run apps/web/...` (a lowercase `e:` cwd breaks React with a null `useState`).
- Build with `pnpm -r --filter "./packages/*" --filter "./apps/*" build`, never plain `pnpm -r build`. Rebuild after changing `packages/shared` or the web/api typecheck reports "no exported member".
- Api DB tests need Postgres on localhost:5433: run `docker compose up -d` first.
- No new npm package anywhere in this stage.

## Decisions made while planning

1. **Attaching happens inside `POST /api/meetings`, after `createMeeting` and before `onMeetingOpened`.** The form's create call is the one that also creates the Recall bot (Meet/Teams/Zoom links all go through `recall.createBot`; the Zoom webhook and Discord paths create meetings without the form). Saving attachments where the agenda is saved means the brief and the join keyterms, both fired from `onMeetingOpened`, already see them. The body gains `documentIds` (≤ 10 uuids); uploads in the form happen first through the existing `POST /api/documents`, and the returned id is simply checked in the picker.
2. **Unknown or other-team document ids fail the create with 400 `unknown_document`, before any meeting or bot exists.** Silently dropping them would hide a mistake; checking first means no half-created meeting.
3. **`meeting_documents` also carries `org_id`.** The spec lists four columns; every other table has `org_id` with an RLS policy (016/018 style), and the attach SQL derives it from the meeting so it cannot disagree. Additive.
4. **At most 10 documents per meeting (`MAX_ATTACHED`), 409 `too_many_documents` beyond.** The brief, the passage scan and the keyterm budget all grow with the count; the spec is silent.
5. **Detach exists (`DELETE /api/meetings/:id/documents/:documentId`, Member+).** The spec only says attach; a wrong pick needs an undo, and it sits in the same matrix cell.
6. **The summary is one `llm.complete` call (plain text, not `completeJson`).** `completeJson` makes a second "repair" call on bad JSON, which would break "one LLM call". The reply is trimmed in code to 120 words. The router's provider fallback (Groq → `LLM_FALLBACK_*` → Ollama) applies as for every other call. Input: the first 8 passages (`documentPassages(pool, id, 8)`, about 2,000 words).
7. **A failed or impossible summary is not cached.** On `LlmUnavailableError`, an empty reply, or no model configured, `summary` stays null, the failure is logged, and the next attach or brief tries again. Until then the brief cites the document's opening (the first 240 characters of its first passage, the same excerpt the Documents list shows).
8. **Summaries are made on attach (both entry points) and awaited by the brief.** `briefMeeting` first calls `summarizer.ensure` for each attached document lacking a summary; an in-flight map keyed by document id means the attach hook and the brief share one call. Attaching from the live page does not rewrite the brief (it was written for the start of the meeting) and does not re-send keyterms (Deepgram's stream has already started); it does affect conflicts and the notes passages from the next update.
9. **Brief sources: attached documents come first, ordered incident, design, policy, runbook, plan, other, then attach time; at most 5.** `BriefSource.kind` gains `'document'` and an optional `docKind`. A brief with only attached documents is no longer "empty". The template fallback adds up to two document points.
10. **"Attached documents first" is an ordering in `nearestPassages`, with the similarity floor moved into SQL.** New optional `opts: { meetingId?, minSimilarity? }`: rows below `minSimilarity` are dropped in a `having`, then rows are ordered by `(attached is null), distance`. Without `opts` the SQL ranks exactly as today (the "attached" key is constant), so the decision search, `/api/search` and existing tests are untouched. The floor must move into SQL because the checker only takes `DOCUMENT_CANDIDATES = 2`: a weak attached passage taking a slot and then being filtered out would push out a strong unattached one.
11. **Passages for the notes call are chosen by local embeddings and plain code, no LLM.** Queries, in order: current conflict decisions, then agenda items not yet `decided`; the meeting title only when both are empty (otherwise a meeting with no agenda would never get passages). Each query is embedded locally (cached per text) and matched against the attached passages by exact cosine scan; each passage keeps its best score; passages under 0.35 cosine are dropped; the top 3 are kept. The 600 characters are split evenly (`floor(600 / n)` each), and inside each passage the window starts at the sentence sharing the most words with the query that picked it, cut at a word boundary with "…". Total is always ≤ 600.
12. **Copilot suggestions cite a passage by number.** Passages appear in the prompt as `[D1]…[D3]`; a recommendation may return `"doc": n`. Grounding turns a valid number into `cites: { docId, label }` on the `Recommendation` (unknown numbers are dropped, as unknown segment ids are). The extra prompt sentence about `"doc"` is only added when passages exist, so a meeting without attachments sends exactly today's prompt (the evaluation relies on that).
13. **`kind` is set on upload with a `kind` query parameter and changed with `PATCH /api/documents/:id`.** Re-uploading an existing file (same content hash) keeps its current kind; changing it is the edit's job. Both are Member+. The upload form and the join/live pickers show a kind select defaulting to "Other".
14. **Kind labels: policy → "policy", design → "design doc", incident → "incident report", runbook → "runbook", plan → "plan", other → "document".** One `citationLabel(kind, locator)` in `@clausetrace/shared` gives "design doc · section 3" everywhere (conflict cards, brief, recommendations); the contradiction event gains `previous.docKind`, read back from `documents.kind` for stored conflicts too.
15. **Attached-document terms are the `doc_entities` of the attached documents' passages, most frequent first, at most 20, excluding the number-like types `teamGlossary` already excludes.** They take the third slot in Stage 3's `meetingKeyterms` (`db/glossary.ts`), and the result is still cut by Stage 3's `capKeyterms` from `@clausetrace/nlp` (50 terms, 300 tokens). So accepted glossary terms are never pushed out by a document. `glossaryFor` in `index.ts` already calls `meetingKeyterms` and is not touched.
16. **The live page learns of attachments by refetching after its own attach/detach, with no new socket event.** Attaching is rare and the attacher sees it at once; others see it on reload. YAGNI.
17. **The replay check is a `--doc <file>` flag on `scripts/eval-call.mjs` plus a committed design-doc fixture.** With it, the replay adds the document's terms to the repair dictionary (the replay's stand-in for keyterms, since its transcript is text), feeds the passage selector to the notes engine, and runs the real contradiction checker over the final decisions against the document's passages. Numbers with and without the flag are recorded in `docs/results.md`.

## File Structure

| Path | Action | Responsibility |
|---|---|---|
| `db/migrations/021_meeting_documents.sql` | create | `document_kind` enum; `documents.kind`, `documents.summary`; `meeting_documents` with RLS |
| `packages/shared/src/documents.ts` | create | `DOCUMENT_KINDS`, `DocumentKind`, `DocumentKindSchema`, `documentKindLabel`, `citationLabel`, `BRIEF_KIND_ORDER` |
| `packages/shared/src/index.ts` | modify | export `documents.js` |
| `packages/shared/src/events.ts` | modify | `previous.docKind`, `BriefSource.kind: 'document'` + `docKind`, `Recommendation.cites` |
| `apps/api/src/db/documents.ts` | modify | `kind`/`summary` on rows, `kind` on write, `setDocumentKind`, `readDocument`, `saveSummaryIfMissing`, `nearestPassages(opts)` |
| `apps/api/src/retrieval/search.ts` | modify | `Match.documentKind?` |
| `apps/api/src/db/meeting-documents.ts` | create | `MAX_ATTACHED`, `attachDocument`, `detachDocument`, `attachedDocuments`, `documentsInOrg`, `nearestAttachedPassages`, `PassageCandidate` |
| `apps/api/src/db/glossary.ts` | modify | export `NOT_VOCABULARY`; add `attachedDocumentTerms`; Stage 3's `meetingKeyterms` gains the attached slot (agenda → accepted → attached → frequency) |
| `apps/api/src/db/conflicts.ts` | modify | stored conflicts carry `docKind` |
| `apps/api/src/pipeline/document-summary.ts` | create | `createDocumentSummarizer`, `clipWords`, `SUMMARY_MAX_WORDS` |
| `apps/api/src/pipeline/brief.ts` | modify | attached documents as first sources |
| `apps/api/src/pipeline/contradict.ts` | modify | `previous.docKind` |
| `apps/api/src/pipeline/notes-documents.ts` | create | `passageQueries`, `rankPassages`, `bestWindow`, `pickPassages`, `documentsBlock`, `createPassageSelector`, `CitedPassage` |
| `apps/api/src/pipeline/notes.ts` | modify | `documents` dep, passage block in the prompt, `doc` → `cites` grounding |
| `apps/api/src/routes/documents.ts` | modify | `kind` on upload, `PATCH /api/documents/:id` |
| `apps/api/src/routes/meeting-documents.ts` | create | GET/POST/DELETE `/api/meetings/:id/documents` |
| `apps/api/src/documents/ingest.ts` | modify | `ingest(orgId, filename, bytes, kind?)` |
| `apps/api/src/server.ts` | modify | `documentIds` on create, mount meeting-document routes, `onDocumentsAttached` |
| `apps/api/src/index.ts` | modify | summarizer, brief wiring, attached-first conflicts, passage selector (`glossaryFor` unchanged) |
| `apps/web/src/api.ts` | modify | kind on documents, meeting-document calls, `documentIds` on start |
| `apps/web/src/components/KindSelect.tsx` | create | the kind `<select>` |
| `apps/web/src/components/DocumentPicker.tsx` | create | pick existing or upload (join form and live page) |
| `apps/web/src/components/DocumentsPanel.tsx` | modify | kind on upload and per row |
| `apps/web/src/components/JoinCall.tsx` | modify | optional documents picker, `documentIds` |
| `apps/web/src/Landing.tsx` | modify | passes `documents` to `JoinCall` |
| `apps/web/src/components/MeetingDocuments.tsx` | create | attached list + attach/detach on the live page |
| `apps/web/src/views/MeetingView.tsx` | modify | renders `MeetingDocuments` in the copilot column |
| `apps/web/src/panels/Contradictions.tsx`, `BriefCard.tsx`, `Recommendations.tsx` | modify | kind-aware citation labels |
| `fixtures/eval-v2/call1/design-doc.md` | create | the attached design doc for the replay |
| `scripts/eval-call.mjs` | modify | `--doc <file>` |
| `docs/results.md`, `docs/deploy.md`, `README.md` | modify | replay numbers, migration note, feature line |

---

## Task 1: Migration 021 and the shared kind vocabulary

**Files:**
- Create: `db/migrations/021_meeting_documents.sql`, `packages/shared/src/documents.ts`
- Modify: `packages/shared/src/index.ts`, `packages/shared/src/events.ts` (`ContradictionEventSchema.previous`, `BriefSourceSchema`, `RecommendationSchema`)
- Test: `packages/shared/test/documents.test.ts` (create), `apps/api/test/db/migrate.test.ts` (append one test)

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `DOCUMENT_KINDS = ['policy','design','incident','runbook','plan','other'] as const`, `type DocumentKind`, `DocumentKindSchema`
  - `documentKindLabel(kind: DocumentKind): string`
  - `citationLabel(kind: DocumentKind | null | undefined, locator: string | null | undefined): string`
  - `BRIEF_KIND_ORDER: readonly DocumentKind[]` = incident, design, policy, runbook, plan, other
  - `ContradictionEvent['previous'].docKind?: DocumentKind | null`
  - `BriefSource.kind` includes `'document'`; `BriefSource.docKind?: DocumentKind`
  - `Recommendation.cites?: { docId: string; label: string }`
  - Tables: `documents.kind document_kind not null default 'other'`, `documents.summary text null`, `meeting_documents(meeting_id, document_id, org_id, attached_by, attached_at)`

- [ ] **Step 1: Write the failing tests**

`packages/shared/test/documents.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  BRIEF_KIND_ORDER,
  BriefSourceSchema,
  ContradictionEventSchema,
  DOCUMENT_KINDS,
  RecommendationSchema,
  citationLabel,
  documentKindLabel,
} from '../src/index.js';

describe('document kinds', () => {
  it('are the six the spec names, "other" last', () => {
    expect(DOCUMENT_KINDS).toEqual(['policy', 'design', 'incident', 'runbook', 'plan', 'other']);
  });

  it('read as words in a citation', () => {
    expect(documentKindLabel('design')).toBe('design doc');
    expect(documentKindLabel('incident')).toBe('incident report');
    expect(documentKindLabel('other')).toBe('document');
    expect(citationLabel('design', 'section 3')).toBe('design doc · section 3');
    expect(citationLabel('policy', '')).toBe('policy');
    expect(citationLabel(null, 'p. 4')).toBe('document · p. 4');
  });

  it('puts incident and design first for the brief', () => {
    expect(BRIEF_KIND_ORDER.slice(0, 2)).toEqual(['incident', 'design']);
    expect([...BRIEF_KIND_ORDER].sort()).toEqual([...DOCUMENT_KINDS].sort());
  });
});

describe('events that cite a document', () => {
  it('a contradiction may name the document kind, and old events still parse', () => {
    const base = {
      type: 'memory:contradiction',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000001',
      seq: '1-0',
      decision: 'Access tokens last one hour',
      segmentIds: ['s1'],
      relation: 'updates',
      reason: 'The design doc says 15 minutes.',
      previous: { docId: 'k1', title: 'auth.md · Tokens', date: '2026-11-01', meetingId: null, kind: 'document' },
    };
    expect(ContradictionEventSchema.parse(base).previous.docKind).toBeUndefined();
    const withKind = { ...base, previous: { ...base.previous, docKind: 'design' } };
    expect(ContradictionEventSchema.parse(withKind).previous.docKind).toBe('design');
  });

  it('a brief source may be an attached document', () => {
    const s = BriefSourceSchema.parse({ n: 1, kind: 'document', title: 'auth.md', date: '2026-11-01', meetingId: null, docKind: 'design' });
    expect(s).toMatchObject({ kind: 'document', docKind: 'design' });
  });

  it('a recommendation may cite a passage', () => {
    const r = RecommendationSchema.parse({
      id: 'r-1',
      kind: 'advice',
      text: 'Check the token lifetime in the design doc.',
      segmentIds: ['s1'],
      cites: { docId: 'k1', label: 'design doc · Tokens' },
    });
    expect(r.cites).toEqual({ docId: 'k1', label: 'design doc · Tokens' });
  });
});
```

Append to `apps/api/test/db/migrate.test.ts` (inside its top-level `describe`, reusing its `pool`):

```ts
  it('adds document kinds, summaries and meeting attachments (021)', async () => {
    const cols = await pool.query(
      `select column_name, column_default, is_nullable from information_schema.columns
        where table_name = 'documents' and column_name in ('kind', 'summary') order by column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: 'kind', column_default: "'other'::document_kind", is_nullable: 'NO' },
      { column_name: 'summary', column_default: null, is_nullable: 'YES' },
    ]);
    const md = await pool.query(
      `select column_name from information_schema.columns where table_name = 'meeting_documents' order by column_name`,
    );
    expect(md.rows.map((r) => r.column_name)).toEqual(['attached_at', 'attached_by', 'document_id', 'meeting_id', 'org_id']);
    const rls = await pool.query(`select relrowsecurity from pg_class where relname = 'meeting_documents'`);
    expect(rls.rows[0].relrowsecurity).toBe(true);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `docker compose up -d; pnpm vitest run packages/shared/test/documents.test.ts apps/api/test/db/migrate.test.ts`
Expected: FAIL — `DOCUMENT_KINDS` is not exported; the migrate test finds no `kind` column.

- [ ] **Step 3: Write the migration and the shared module**

`db/migrations/021_meeting_documents.sql`:

```sql
-- Documents attached to a meeting (spec 2026-12-02 §4). Additive only.
do $$ begin
  create type document_kind as enum ('policy', 'design', 'incident', 'runbook', 'plan', 'other');
exception when duplicate_object then null; end $$;

alter table documents add column if not exists kind document_kind not null default 'other';
-- Made by one model call on first attach; null until then, and after a failed call.
alter table documents add column if not exists summary text null;

create table if not exists meeting_documents (
  meeting_id   uuid not null references meetings(id) on delete cascade,
  document_id  uuid not null references documents(id) on delete cascade,
  -- Derived from the meeting on insert, for the same row-level policy every table has.
  org_id       uuid not null references orgs(id) on delete cascade,
  -- Null for the bot, a legacy link, or a person since removed.
  attached_by  uuid null references users(id) on delete set null,
  attached_at  timestamptz not null default now(),
  primary key (meeting_id, document_id)
);
create index if not exists meeting_documents_document_idx on meeting_documents (document_id);

alter table meeting_documents enable row level security;
drop policy if exists meeting_documents_org_isolation on meeting_documents;
create policy meeting_documents_org_isolation on meeting_documents
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);
```

`packages/shared/src/documents.ts`:

```ts
import { z } from 'zod';

/** What a team says a document is; the brief and every citation read it. */
export const DOCUMENT_KINDS = ['policy', 'design', 'incident', 'runbook', 'plan', 'other'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const DocumentKindSchema = z.enum(DOCUMENT_KINDS);

const LABELS: Record<DocumentKind, string> = {
  policy: 'policy',
  design: 'design doc',
  incident: 'incident report',
  runbook: 'runbook',
  plan: 'plan',
  other: 'document',
};

export const documentKindLabel = (kind: DocumentKind): string => LABELS[kind];

/** "design doc · section 3": what a citation shows (spec §4). */
export function citationLabel(kind: DocumentKind | null | undefined, locator: string | null | undefined): string {
  const label = LABELS[kind ?? 'other'];
  return locator ? `${label} · ${locator}` : label;
}

/** The brief reads attached documents in this order: incident and design first. */
export const BRIEF_KIND_ORDER: readonly DocumentKind[] = ['incident', 'design', 'policy', 'runbook', 'plan', 'other'];
```

`packages/shared/src/index.ts` — add the line:

```ts
export * from './documents.js';
```

`packages/shared/src/events.ts` — add at the top `import { DocumentKindSchema } from './documents.js';`, then:

In `ContradictionEventSchema.previous`, after `excerpt`:

```ts
    /** The document's kind, for "design doc · section 3". Absent for a decision and for older events. */
    docKind: DocumentKindSchema.nullable().optional(),
```

Replace `BriefSourceSchema` with:

```ts
export const BriefSourceSchema = z.object({
  n: z.number().int().min(1),
  kind: z.enum(['summary', 'decision', 'action', 'question', 'agenda', 'document']),
  title: z.string(),
  date: z.string(),
  meetingId: z.string().nullable(),
  /** For kind "document": what the team says it is. */
  docKind: DocumentKindSchema.optional(),
});
```

In `RecommendationSchema`, after `state`:

```ts
  /** The attached-document passage this advice rests on, as the room should read it. */
  cites: z.object({ docId: z.string().min(1), label: z.string().min(1) }).optional(),
```

- [ ] **Step 4: Run tests to verify they pass, then rebuild packages**

Run: `pnpm vitest run packages/shared/test apps/api/test/db/migrate.test.ts; pnpm -r --filter "./packages/*" --filter "./apps/*" build`
Expected: PASS; build clean (all new fields are optional, so no existing constructor breaks).

- [ ] **Step 5: Commit**

```bash
git add db/migrations/021_meeting_documents.sql packages/shared/src/documents.ts packages/shared/src/index.ts packages/shared/src/events.ts packages/shared/test/documents.test.ts apps/api/test/db/migrate.test.ts
git commit -m "feat(db,shared): document kinds and summaries, meeting attachments, kind-aware citations" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 2: Data layer — kinds, summaries and attachments

**Files:**
- Modify: `apps/api/src/db/documents.ts` (`DocumentRow`, `DocumentWrite`, `COLUMNS`, `toRow`, `storeDocument`, new functions)
- Create: `apps/api/src/db/meeting-documents.ts`
- Test: `apps/api/test/db/documents.test.ts` (append), `apps/api/test/db/meeting-documents.test.ts` (create)

**Interfaces:**
- Consumes: Task 1 tables and `DocumentKind`.
- Produces:
  - `DocumentRow.kind: DocumentKind`, `DocumentRow.summary: string | null`; `DocumentWrite.kind?: DocumentKind`
  - `setDocumentKind(pool: Pool, orgId: string, id: string, kind: DocumentKind): Promise<DocumentRow | null>`
  - `readDocument(pool: Pool, id: string): Promise<DocumentRow | null>`
  - `saveSummaryIfMissing(pool: Pool, documentId: string, summary: string): Promise<boolean>`
  - `MAX_ATTACHED = 10`
  - `interface AttachedDocument { id: string; filename: string; kind: DocumentKind; summary: string | null; excerpt: string | null; uploadedAt: string; attachedAt: string; attachedBy: string | null }`
  - `attachDocument(pool, a: { orgId: string; meetingId: string; documentId: string; attachedBy: string | null }): Promise<'attached' | 'already' | 'not_found' | 'too_many'>`
  - `detachDocument(pool, orgId: string, meetingId: string, documentId: string): Promise<boolean>`
  - `attachedDocuments(pool: Pool, meetingId: string): Promise<AttachedDocument[]>` (incident, design, policy, runbook, plan, other; then attach time)
  - `documentsInOrg(pool: Pool, orgId: string, ids: string[]): Promise<string[]>`

- [ ] **Step 1: Write the failing tests**

Append to `apps/api/test/db/documents.test.ts` (reuses its `pool`, `orgId`, `otherOrg`, `write`):

```ts
describe('document kind and summary', () => {
  it('stores a kind given on upload, "other" otherwise, and no summary yet', async () => {
    const plain = await storeDocument(pool, write(`kind-a-${randomUUID()}`));
    expect(plain.document).toMatchObject({ kind: 'other', summary: null });
    const design = await storeDocument(pool, { ...write(`kind-b-${randomUUID()}`), kind: 'design' });
    expect(design.document.kind).toBe('design');
  });

  it('keeps an existing document’s kind when the same file is uploaded again', async () => {
    const hash = `kind-c-${randomUUID()}`;
    await storeDocument(pool, { ...write(hash), kind: 'runbook' });
    const again = await storeDocument(pool, { ...write(hash), kind: 'policy' });
    expect(again).toMatchObject({ created: false, document: { kind: 'runbook' } });
  });

  it('changes a kind in its own team only', async () => {
    const { document } = await storeDocument(pool, write(`kind-d-${randomUUID()}`));
    expect(await setDocumentKind(pool, otherOrg, document.id, 'incident')).toBeNull();
    expect((await setDocumentKind(pool, orgId, document.id, 'incident'))?.kind).toBe('incident');
  });

  it('caches a summary once and never overwrites it', async () => {
    const { document } = await storeDocument(pool, write(`sum-${randomUUID()}`));
    expect(await saveSummaryIfMissing(pool, document.id, 'First.')).toBe(true);
    expect(await saveSummaryIfMissing(pool, document.id, 'Second.')).toBe(false);
    expect((await readDocument(pool, document.id))?.summary).toBe('First.');
  });
});
```

(Extend the file's import from `documents.js` with `setDocumentKind, saveSummaryIfMissing, readDocument`.)

`apps/api/test/db/meeting-documents.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { storeDocument } from '../../src/db/documents.js';
import {
  MAX_ATTACHED,
  attachDocument,
  attachedDocuments,
  detachDocument,
  documentsInOrg,
} from '../../src/db/meeting-documents.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;
const vec = (x: number) => {
  const v = new Float32Array(384).fill(0);
  v[0] = 1;
  v[1] = x;
  return v;
};
const doc = async (filename: string, kind: 'design' | 'incident' | 'policy' | 'other' = 'other', org = orgId) =>
  (
    await storeDocument(pool, {
      orgId: org,
      filename,
      mime: 'text/markdown',
      bytes: 100,
      pages: null,
      contentHash: `${filename}-${randomUUID()}`,
      kind,
      passages: [{ text: `${filename} opens with this sentence about tokens.`, locator: 'Intro', embedding: vec(0), entities: [] }],
    })
  ).document.id;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `md-${randomUUID()}`);
  otherOrg = await createOrg(pool, `md-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

describe('attaching documents to a meeting', () => {
  it('attaches once, says so the second time, and lists incident and design first', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Auth review', severity: 'SEV-3' });
    const policy = await doc('policy.md', 'policy');
    const design = await doc('design.md', 'design');
    const incident = await doc('incident.md', 'incident');
    for (const id of [policy, design, incident]) {
      expect(await attachDocument(pool, { orgId, meetingId: meeting, documentId: id, attachedBy: null })).toBe('attached');
    }
    expect(await attachDocument(pool, { orgId, meetingId: meeting, documentId: policy, attachedBy: null })).toBe('already');
    const list = await attachedDocuments(pool, meeting);
    expect(list.map((d) => d.kind)).toEqual(['incident', 'design', 'policy']);
    expect(list[0]).toMatchObject({ filename: 'incident.md', summary: null, attachedBy: null });
    expect(list[0]!.excerpt).toContain('opens with this sentence');
  });

  it('refuses another team’s document or meeting as not found', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Mine', severity: 'SEV-3' });
    const theirs = await doc('theirs.md', 'other', otherOrg);
    expect(await attachDocument(pool, { orgId, meetingId: meeting, documentId: theirs, attachedBy: null })).toBe('not_found');
    const mine = await doc('mine.md');
    expect(await attachDocument(pool, { orgId: otherOrg, meetingId: meeting, documentId: mine, attachedBy: null })).toBe('not_found');
  });

  it(`stops at ${MAX_ATTACHED} documents`, async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Many', severity: 'SEV-3' });
    for (let i = 0; i < MAX_ATTACHED; i++) {
      await attachDocument(pool, { orgId, meetingId: meeting, documentId: await doc(`d${i}.md`), attachedBy: null });
    }
    expect(await attachDocument(pool, { orgId, meetingId: meeting, documentId: await doc('one-more.md'), attachedBy: null })).toBe('too_many');
  });

  it('detaches in its own team only', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Detach', severity: 'SEV-3' });
    const id = await doc('detach.md');
    await attachDocument(pool, { orgId, meetingId: meeting, documentId: id, attachedBy: null });
    expect(await detachDocument(pool, otherOrg, meeting, id)).toBe(false);
    expect(await detachDocument(pool, orgId, meeting, id)).toBe(true);
    expect(await attachedDocuments(pool, meeting)).toEqual([]);
  });

  it('says which ids are the team’s documents', async () => {
    const mine = await doc('ok.md');
    const theirs = await doc('no.md', 'other', otherOrg);
    expect(await documentsInOrg(pool, orgId, [mine, theirs])).toEqual([mine]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/db/documents.test.ts apps/api/test/db/meeting-documents.test.ts`
Expected: FAIL — `setDocumentKind` is not exported; `meeting-documents.js` does not exist.

- [ ] **Step 3: Implement**

`apps/api/src/db/documents.ts`:

```ts
// imports: add
import type { DocumentKind } from '@clausetrace/shared';

// DocumentWrite: add
  /** Set on first upload only; the same file again keeps the kind it has. */
  kind?: DocumentKind;

// DocumentRow: add
  kind: DocumentKind;
  /** ≤ 120 words, made on first attach; null until then. */
  summary: string | null;

const COLUMNS = 'id, filename, mime, bytes, pages, passages, uploaded_at, kind, summary';

// toRow: add
    kind: r.kind as DocumentKind,
    summary: (r.summary as string | null) ?? null,
```

In `storeDocument`, change the insert to carry the kind:

```ts
      `insert into documents (org_id, filename, mime, bytes, pages, passages, content_hash, kind)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (org_id, content_hash) do nothing
       returning ${COLUMNS}`,
      [w.orgId, w.filename, w.mime, w.bytes, w.pages, w.passages.length, w.contentHash, w.kind ?? 'other'],
```

New functions (after `deleteDocument`):

```ts
/** Another team's id is "not there", as for delete. */
export async function setDocumentKind(pool: Pool, orgId: string, id: string, kind: DocumentKind): Promise<DocumentRow | null> {
  const { rows } = await pool.query(
    `update documents set kind = $3 where id = $1 and org_id = $2 returning ${COLUMNS}`,
    [id, orgId, kind],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

export async function readDocument(pool: Pool, id: string): Promise<DocumentRow | null> {
  const { rows } = await pool.query(`select ${COLUMNS} from documents where id = $1`, [id]);
  return rows[0] ? toRow(rows[0]) : null;
}

/** First writer wins: a summary, once made, is the document's. */
export async function saveSummaryIfMissing(pool: Pool, documentId: string, summary: string): Promise<boolean> {
  const res = await pool.query('update documents set summary = $2 where id = $1 and summary is null', [documentId, summary]);
  return (res.rowCount ?? 0) > 0;
}
```

`apps/api/src/db/meeting-documents.ts`:

```ts
import type { Pool } from 'pg';
import { BRIEF_KIND_ORDER, type DocumentKind } from '@clausetrace/shared';

/** Enough for any meeting; the brief, the passage scan and the keyterm budget stay bounded. */
export const MAX_ATTACHED = 10;

export interface AttachedDocument {
  id: string;
  filename: string;
  kind: DocumentKind;
  summary: string | null;
  /** The opening of the first passage: what the brief cites until a summary exists. */
  excerpt: string | null;
  uploadedAt: string;
  attachedAt: string;
  attachedBy: string | null;
}

/**
 * Both the meeting and the document must be the caller's team's; the row's org_id is
 * the meeting's, so it cannot disagree with either.
 */
export async function attachDocument(
  pool: Pool,
  a: { orgId: string; meetingId: string; documentId: string; attachedBy: string | null },
): Promise<'attached' | 'already' | 'not_found' | 'too_many'> {
  const found = await pool.query(
    `select (select count(*)::int from meeting_documents where meeting_id = m.id) as n,
            exists (select 1 from meeting_documents where meeting_id = m.id and document_id = d.id) as already
       from meetings m join documents d on d.org_id = m.org_id
      where m.id = $1 and d.id = $2 and m.org_id = $3`,
    [a.meetingId, a.documentId, a.orgId],
  );
  const row = found.rows[0] as { n: number; already: boolean } | undefined;
  if (row === undefined) return 'not_found';
  if (row.already) return 'already';
  if (row.n >= MAX_ATTACHED) return 'too_many';
  await pool.query(
    `insert into meeting_documents (meeting_id, document_id, org_id, attached_by)
     values ($1, $2, $3, $4) on conflict do nothing`,
    [a.meetingId, a.documentId, a.orgId, a.attachedBy],
  );
  return 'attached';
}

export async function detachDocument(pool: Pool, orgId: string, meetingId: string, documentId: string): Promise<boolean> {
  const res = await pool.query(
    'delete from meeting_documents where meeting_id = $1 and document_id = $2 and org_id = $3',
    [meetingId, documentId, orgId],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Incident and design first (spec §4), then the order they were attached. */
export async function attachedDocuments(pool: Pool, meetingId: string): Promise<AttachedDocument[]> {
  const { rows } = await pool.query(
    `select d.id, d.filename, d.kind, d.summary, d.uploaded_at, md.attached_at, md.attached_by,
            (select left(k.symptoms, 240) from knowledge_docs k
              where k.document_id = d.id
              order by split_part(k.source_url, '/', 4)::int limit 1) as excerpt
       from meeting_documents md join documents d on d.id = md.document_id
      where md.meeting_id = $1
      order by array_position($2::text[], d.kind::text), md.attached_at, d.filename`,
    [meetingId, [...BRIEF_KIND_ORDER]],
  );
  return rows.map((r) => ({
    id: r.id as string,
    filename: r.filename as string,
    kind: r.kind as DocumentKind,
    summary: (r.summary as string | null) ?? null,
    excerpt: (r.excerpt as string | null) ?? null,
    uploadedAt: new Date(r.uploaded_at as string).toISOString(),
    attachedAt: new Date(r.attached_at as string).toISOString(),
    attachedBy: (r.attached_by as string | null) ?? null,
  }));
}

export async function documentsInOrg(pool: Pool, orgId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { rows } = await pool.query('select id from documents where org_id = $1 and id = any($2::uuid[])', [orgId, ids]);
  const found = new Set(rows.map((r) => r.id as string));
  return ids.filter((id) => found.has(id));
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/db/documents.test.ts apps/api/test/db/meeting-documents.test.ts apps/api/test/documents-endpoint.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS. (The documents list response now carries `kind` and `summary`; the existing endpoint test uses `toMatchObject`, so it still passes.)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/documents.ts apps/api/src/db/meeting-documents.ts apps/api/test/db/documents.test.ts apps/api/test/db/meeting-documents.test.ts
git commit -m "feat(api): document kinds and cached summaries; attach, detach and list a meeting's documents" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 3: HTTP — kind on upload and edit, attach on create and from the live page (role matrix)

**Files:**
- Modify: `apps/api/src/routes/documents.ts`, `apps/api/src/documents/ingest.ts` (`DocumentIngest.ingest` gains `kind?`), `apps/api/src/server.ts` (`ServerDeps`, `CreateMeetingSchema`, `POST /api/meetings`, mounting)
- Create: `apps/api/src/routes/meeting-documents.ts`
- Test: `apps/api/test/meeting-documents-endpoint.test.ts` (create), `apps/api/test/accounts/role-matrix.test.ts` (append rows), `apps/api/test/documents-endpoint.test.ts` (append)

**Interfaces:**
- Consumes: `attachDocument`, `detachDocument`, `attachedDocuments`, `documentsInOrg`, `MAX_ATTACHED`, `setDocumentKind` (Task 2); `DocumentKindSchema` (Task 1); `requireRole`, `principalOf` (Stage 1).
- Produces:
  - `DocumentIngest.ingest(orgId: string, filename: string, bytes: Uint8Array, kind?: DocumentKind)`
  - `POST /api/documents?name=…&kind=design` (Member+; unknown kind → 400 `invalid_kind`)
  - `PATCH /api/documents/:id` body `{ kind }` → 200 `{ document }` / 404 (Member+)
  - `GET /api/meetings/:id/documents` → `AttachedDocument[]` (every role; other team → 404)
  - `POST /api/meetings/:id/documents` body `{ documentId }` → 201 (attached) / 200 (already) with `{ documents: AttachedDocument[] }`; 404 `not_found`; 409 `too_many_documents` (Member+)
  - `DELETE /api/meetings/:id/documents/:documentId` → 204 / 404 (Member+)
  - `POST /api/meetings` body gains `documentIds?: string[]` (uuid, ≤ `MAX_ATTACHED`); unknown → 400 `unknown_document` before anything is created
  - `ServerDeps.onDocumentsAttached?: (meetingId: string, documentIds: string[]) => void` — called after any new attachment (create and live)
  - `mountMeetingDocumentRoutes(app, d: { pool: Pool; orgOf: (req: Request) => string | null; requireWrite: RequestHandler<any>; userOf: (req: Request) => string | null; onAttached?: (meetingId: string, documentIds: string[]) => void }): void`

- [ ] **Step 1: Write the failing tests**

Append to the `rows` array in `apps/api/test/accounts/role-matrix.test.ts` (before the closing `];`):

```ts
  { action: 'read a meeting’s documents', min: 'viewer', call: () => request(app).get(`/api/meetings/${meeting}/documents`) },
  {
    action: 'attach a document',
    min: 'member',
    call: () => request(app).post(`/api/meetings/${meeting}/documents`).send({ documentId: '3f8a1c2e-0000-4000-8000-0000000000ee' }),
  },
  {
    action: 'detach a document',
    min: 'member',
    call: () => request(app).delete(`/api/meetings/${meeting}/documents/3f8a1c2e-0000-4000-8000-0000000000ee`),
  },
  {
    action: 'change a document’s kind',
    min: 'member',
    call: () => request(app).patch('/api/documents/3f8a1c2e-0000-4000-8000-0000000000dd').send({ kind: 'design' }),
  },
```

And append inside `describe('cross-team isolation over HTTP', …)`:

```ts
  it('hides team A’s meeting documents from team B behind a 404', async () => {
    const outsider = await makeMember(pool, orgB, 'owner');
    await request(app).get(`/api/meetings/${meeting}/documents`).set('authorization', `Bearer ${outsider.token}`).expect(404);
    await request(app)
      .post(`/api/meetings/${meeting}/documents`)
      .set('authorization', `Bearer ${outsider.token}`)
      .send({ documentId: '3f8a1c2e-0000-4000-8000-0000000000ee' })
      .expect(404);
  });
```

`apps/api/test/meeting-documents-endpoint.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createMeeting, createOrg } from '../src/db/meetings.js';
import { storeDocument } from '../src/db/documents.js';
import { createServer } from '../src/server.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;
const attached: Array<[string, string[]]> = [];
const opened: string[] = [];

const doc = async (org = orgId, kind: 'design' | 'other' = 'other') =>
  (
    await storeDocument(pool, {
      orgId: org,
      filename: `f-${randomUUID()}.md`,
      mime: 'text/markdown',
      bytes: 10,
      pages: null,
      contentHash: randomUUID(),
      kind,
      passages: [{ text: 'Tokens last fifteen minutes.', locator: 'Tokens', embedding: new Float32Array(384).fill(0.01), entities: [] }],
    })
  ).document.id;

const app = () =>
  createServer({
    pool,
    onDocumentsAttached: (m, ids) => void attached.push([m, ids]),
    onMeetingOpened: (id) => void opened.push(id),
  });

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `mde-${randomUUID()}`);
  otherOrg = await createOrg(pool, `mde-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

describe('/api/meetings/:id/documents', () => {
  it('attaches, lists, tells the summarizer, and detaches', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Live', severity: 'SEV-3' });
    const id = await doc(orgId, 'design');
    const first = await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: id });
    expect(first.status).toBe(201);
    expect(first.body.documents).toHaveLength(1);
    expect(first.body.documents[0]).toMatchObject({ id, kind: 'design' });
    expect(attached).toContainEqual([meeting, [id]]);

    const again = await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: id });
    expect(again.status).toBe(200);

    const list = await request(app()).get(`/api/meetings/${meeting}/documents`);
    expect(list.body.map((d: { id: string }) => d.id)).toEqual([id]);

    await request(app()).delete(`/api/meetings/${meeting}/documents/${id}`).expect(204);
    await request(app()).delete(`/api/meetings/${meeting}/documents/${id}`).expect(404);
  });

  it('refuses another team’s document as not found, and a bad body as 400', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Strict', severity: 'SEV-3' });
    const theirs = await doc(otherOrg);
    await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: theirs }).expect(404);
    await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: 'nope' }).expect(400);
  });
});

describe('POST /api/meetings with documentIds', () => {
  it('attaches the documents before the meeting is announced', async () => {
    const a = await doc();
    const b = await doc();
    const res = await request(app()).post('/api/meetings').send({ orgId, title: 'With docs', documentIds: [a, b, a] });
    expect(res.status).toBe(201);
    const list = await request(app()).get(`/api/meetings/${res.body.id}/documents`);
    expect(list.body.map((d: { id: string }) => d.id).sort()).toEqual([a, b].sort());
    expect(opened).toContain(res.body.id);
    expect(attached).toContainEqual([res.body.id, [a, b]]);
  });

  it('creates nothing when a document is not the team’s', async () => {
    const theirs = await doc(otherOrg);
    const before = opened.length;
    const res = await request(app()).post('/api/meetings').send({ orgId, title: 'Bad docs', documentIds: [theirs] });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'unknown_document' });
    expect(opened.length).toBe(before);
  });
});

describe('document kind over HTTP', () => {
  it('sets a kind on upload and changes it later', async () => {
    const ingestApp = createServer({
      pool,
      documents: {
        ingest: async (org, filename, _bytes, kind) =>
          storeDocument(pool, {
            orgId: org,
            filename,
            mime: 'text/markdown',
            bytes: 5,
            pages: null,
            contentHash: randomUUID(),
            ...(kind ? { kind } : {}),
            passages: [],
          }),
      },
    });
    const up = await request(ingestApp)
      .post(`/api/documents?name=runbook.md&orgId=${orgId}&kind=runbook`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('hello'));
    expect(up.status).toBe(201);
    expect(up.body.document.kind).toBe('runbook');

    await request(ingestApp)
      .post(`/api/documents?name=x.md&orgId=${orgId}&kind=poem`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('hello'))
      .expect(400, { error: 'invalid_kind' });

    const patched = await request(ingestApp).patch(`/api/documents/${up.body.document.id}?orgId=${orgId}`).send({ kind: 'incident' });
    expect(patched.status).toBe(200);
    expect(patched.body.document.kind).toBe('incident');
    await request(ingestApp).patch(`/api/documents/${up.body.document.id}?orgId=${otherOrg}`).send({ kind: 'plan' }).expect(404);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/meeting-documents-endpoint.test.ts apps/api/test/accounts/role-matrix.test.ts`
Expected: FAIL — routes return 404 for viewer GET (no route), `onDocumentsAttached` is not a `ServerDeps` key.

- [ ] **Step 3: Implement**

`apps/api/src/documents/ingest.ts` — change the interface and pass the kind through:

```ts
export interface DocumentIngest {
  ingest(orgId: string, filename: string, bytes: Uint8Array, kind?: DocumentKind): Promise<{ document: DocumentRow; created: boolean }>;
}
```

`ingestDocument`'s `input` gains `kind?: DocumentKind`, and its `storeDocument` call adds `...(input.kind ? { kind: input.kind } : {})`. (Import `type DocumentKind` from `@clausetrace/shared`.) In `apps/api/src/index.ts`, the wiring becomes `ingest: (orgId, filename, bytes, kind) => ingestDocument({ pool, embedder }, { orgId, filename, bytes, ...(kind ? { kind } : {}) })`.

`apps/api/src/routes/documents.ts` — in the upload handler, after the `name` check:

```ts
    const kindParam = typeof req.query.kind === 'string' ? req.query.kind : undefined;
    const kind = kindParam === undefined ? undefined : DocumentKindSchema.safeParse(kindParam);
    if (kind !== undefined && !kind.success) {
      res.status(400).json({ error: 'invalid_kind' });
      return;
    }
    const ingest = d.ingest;
    void ingest
      .ingest(orgId, name, new Uint8Array(req.body), kind?.data)
```

Add the edit route (import `setDocumentKind` and `DocumentKindSchema`; the json parser is already global in `server.ts`):

```ts
  app.patch('/api/documents/:id', write, (req, res) => {
    const orgId = orgFor(req);
    const kind = DocumentKindSchema.safeParse((req.body as { kind?: unknown } | undefined)?.kind);
    if (orgId === null || !UUID.test(req.params.id) || !kind.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    void setDocumentKind(d.pool, orgId, req.params.id, kind.data)
      .then((document) => (document ? res.json({ document }) : res.status(404).json({ error: 'not_found' })))
      .catch(() => res.status(500).json({ error: 'update_failed' }));
  });
```

`apps/api/src/routes/meeting-documents.ts`:

```ts
import type { Express, Request, RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { getMeeting } from '../db/meetings.js';
import { attachDocument, attachedDocuments, detachDocument } from '../db/meeting-documents.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AttachSchema = z.object({ documentId: z.string().uuid() });

export function mountMeetingDocumentRoutes(
  app: Express,
  d: {
    pool: Pool;
    /** Null in development: every org is visible. */
    orgOf: (req: Request) => string | null;
    /** Attach and detach are a Member's (spec role matrix); reading is anyone's in the team. */
    requireWrite: RequestHandler<any>;
    userOf: (req: Request) => string | null;
    onAttached?: (meetingId: string, documentIds: string[]) => void;
  },
): void {
  /** The meeting's org when the caller may see it; null is "not there", as for another team's. */
  async function meetingOrg(req: Request, id: string): Promise<string | null> {
    if (!UUID.test(id)) return null;
    const meeting = await getMeeting(d.pool, id);
    const org = d.orgOf(req);
    return meeting !== null && (org === null || meeting.orgId === org) ? meeting.orgId : null;
  }

  app.get('/api/meetings/:id/documents', (req, res) => {
    void (async () => {
      if ((await meetingOrg(req, req.params.id)) === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.json(await attachedDocuments(d.pool, req.params.id));
    })().catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.post('/api/meetings/:id/documents', d.requireWrite, (req, res) => {
    const parsed = AttachSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const meetingId = req.params.id;
    void (async () => {
      const orgId = await meetingOrg(req, meetingId);
      if (orgId === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const outcome = await attachDocument(d.pool, {
        orgId,
        meetingId,
        documentId: parsed.data.documentId,
        attachedBy: d.userOf(req),
      });
      if (outcome === 'not_found') {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      if (outcome === 'too_many') {
        res.status(409).json({ error: 'too_many_documents', message: 'A meeting can have up to 10 documents.' });
        return;
      }
      if (outcome === 'attached') d.onAttached?.(meetingId, [parsed.data.documentId]);
      res.status(outcome === 'attached' ? 201 : 200).json({ documents: await attachedDocuments(d.pool, meetingId) });
    })().catch(() => res.status(500).json({ error: 'attach_failed' }));
  });

  app.delete('/api/meetings/:id/documents/:documentId', d.requireWrite, (req, res) => {
    const { id, documentId } = req.params;
    void (async () => {
      const orgId = await meetingOrg(req, id);
      if (orgId === null || !UUID.test(documentId) || !(await detachDocument(d.pool, orgId, id, documentId))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.status(204).end();
    })().catch(() => res.status(500).json({ error: 'detach_failed' }));
  });
}
```

`apps/api/src/server.ts`:

- `ServerDeps` gains:

```ts
  /** Documents were newly attached to a meeting: their summaries are made in the background. */
  onDocumentsAttached?: (meetingId: string, documentIds: string[]) => void;
```

- `CreateMeetingSchema` gains (import `MAX_ATTACHED`, `attachDocument`, `documentsInOrg`):

```ts
  /** The team's documents this meeting should use (spec §4); checked before anything is created. */
  documentIds: z.array(z.string().uuid()).max(MAX_ATTACHED).optional(),
```

- In `POST /api/meetings`: destructure `const { agenda, meetingUrl, documentIds, ...meeting } = parsed.data;`, then inside the async block, before `createMeeting`:

```ts
        const wanted = [...new Set(documentIds ?? [])];
        if (wanted.length > 0 && (await documentsInOrg(pool, orgId, wanted)).length !== wanted.length) {
          res.status(400).json({ error: 'unknown_document' });
          return;
        }
```

and directly after the agenda save (still before either `onMeetingOpened` call):

```ts
        // Before the meeting is announced: the brief and the join keyterms read them.
        for (const documentId of wanted) {
          await attachDocument(pool, { orgId, meetingId: id, documentId, attachedBy: principalOf(req)?.userId ?? null });
        }
        if (wanted.length > 0) deps.onDocumentsAttached?.(id, wanted);
```

- Next to the existing `mountDocumentRoutes(...)` line:

```ts
    mountMeetingDocumentRoutes(app, {
      pool,
      orgOf,
      requireWrite: requireRole('member'),
      userOf: (req) => principalOf(req)?.userId ?? null,
      ...(deps.onDocumentsAttached ? { onAttached: deps.onDocumentsAttached } : {}),
    });
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/meeting-documents-endpoint.test.ts apps/api/test/accounts/role-matrix.test.ts apps/api/test/documents-endpoint.test.ts apps/api/test/meetings-endpoint.test.ts apps/api/test/integrations-recall.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS — Viewer gets 403 with the reason body on attach, detach and kind edit; every role reads; team B gets 404.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/routes/documents.ts apps/api/src/routes/meeting-documents.ts apps/api/src/documents/ingest.ts apps/api/src/server.ts apps/api/src/index.ts apps/api/test/meeting-documents-endpoint.test.ts apps/api/test/accounts/role-matrix.test.ts
git commit -m "feat(api): attach documents when adding ClauseTrace to a meeting or from the live page; kind on upload and edit" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 4: The ≤ 120-word summary, one LLM call, cached

**Files:**
- Create: `apps/api/src/pipeline/document-summary.ts`
- Modify: `apps/api/src/index.ts` (create the summarizer; `onDocumentsAttached` wiring)
- Test: `apps/api/test/pipeline/document-summary.test.ts` (create)

**Interfaces:**
- Consumes: `Llm` (`@clausetrace/llm`); `readDocument`, `saveSummaryIfMissing`, `documentPassages` (Task 2 / existing).
- Produces:
  - `SUMMARY_MAX_WORDS = 120`, `SUMMARY_INPUT_PASSAGES = 8`
  - `clipWords(text: string, max: number): string`
  - `interface DocumentSummarizer { ensure(documentId: string): Promise<string | null> }`
  - `createDocumentSummarizer(deps: { llm: Llm | null; read: (documentId: string) => Promise<{ filename: string; summary: string | null } | null>; passages: (documentId: string) => Promise<string[]>; save: (documentId: string, summary: string) => Promise<void>; onError?: (documentId: string, err: unknown) => void }): DocumentSummarizer`

- [ ] **Step 1: Write the failing test**

`apps/api/test/pipeline/document-summary.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { FakeLlm, LlmUnavailableError } from '@clausetrace/llm';
import { clipWords, createDocumentSummarizer, SUMMARY_MAX_WORDS } from '../../src/pipeline/document-summary.js';

function setup(llm: FakeLlm | null, stored: string | null = null) {
  const saved: Array<[string, string]> = [];
  const errors: unknown[] = [];
  let summary = stored;
  const s = createDocumentSummarizer({
    llm,
    read: async () => ({ filename: 'auth-design.md', summary }),
    passages: async () => ['Access tokens last 15 minutes.', 'Refresh tokens last 7 days.'],
    save: async (id, text) => {
      saved.push([id, text]);
      summary = text;
    },
    onError: (_id, e) => errors.push(e),
  });
  return { s, saved, errors };
}

describe('clipWords', () => {
  it('keeps at most n words and marks a cut', () => {
    expect(clipWords('a b c', 5)).toBe('a b c');
    expect(clipWords('a b c d', 2)).toBe('a b…');
  });
});

describe('the document summarizer', () => {
  it('makes one call, trims to 120 words and caches it', async () => {
    const long = Array.from({ length: 200 }, (_, i) => `w${i}`).join(' ');
    const llm = new FakeLlm().reply('document-summary', long);
    const { s, saved } = setup(llm);
    const out = await s.ensure('d1');
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.json).toBeUndefined();
    expect(llm.calls[0]!.messages[1]!.content).toContain('Access tokens last 15 minutes.');
    expect(out!.split(/\s+/)).toHaveLength(SUMMARY_MAX_WORDS);
    expect(saved).toEqual([['d1', out]]);
  });

  it('does not call the model when the document already has a summary', async () => {
    const llm = new FakeLlm();
    const { s } = setup(llm, 'Already summarized.');
    expect(await s.ensure('d1')).toBe('Already summarized.');
    expect(llm.calls).toHaveLength(0);
  });

  it('shares one call between two callers at once', async () => {
    const llm = new FakeLlm().reply('document-summary', 'Tokens: 15 minutes and 7 days.');
    const { s } = setup(llm);
    const [a, b] = await Promise.all([s.ensure('d1'), s.ensure('d1')]);
    expect(a).toBe(b);
    expect(llm.calls).toHaveLength(1);
  });

  it('caches nothing when every provider fails, and tries again next time', async () => {
    const llm = new FakeLlm()
      .reply('document-summary', new LlmUnavailableError(['groq: 429']))
      .reply('document-summary', 'Second try worked.');
    const { s, saved, errors } = setup(llm);
    expect(await s.ensure('d1')).toBeNull();
    expect(saved).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(await s.ensure('d1')).toBe('Second try worked.');
  });

  it('caches nothing for an empty reply or with no model configured', async () => {
    const empty = setup(new FakeLlm().reply('document-summary', '   '));
    expect(await empty.s.ensure('d1')).toBeNull();
    expect(empty.saved).toEqual([]);
    const none = setup(null);
    expect(await none.s.ensure('d1')).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/api/test/pipeline/document-summary.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`apps/api/src/pipeline/document-summary.ts`:

```ts
import type { Llm } from '@clausetrace/llm';

export const SUMMARY_MAX_WORDS = 120;
/** About 2,000 words: the opening of a long document says what it is about. */
export const SUMMARY_INPUT_PASSAGES = 8;

const SYSTEM_PROMPT = [
  'You summarize a team document so people about to meet know what it says.',
  `Write at most ${SUMMARY_MAX_WORDS} words of plain prose: what the document is, and the rules, numbers and decisions it states.`,
  'Use only what the text says. No headings, no lists, no preamble.',
].join('\n');

export function clipWords(text: string, max: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length <= max ? words.join(' ') : `${words.slice(0, max).join(' ')}…`;
}

export interface DocumentSummarizer {
  /** The document's summary, made now if it has none. Null when it cannot be made; nothing is cached then. */
  ensure(documentId: string): Promise<string | null>;
}

export function createDocumentSummarizer(deps: {
  llm: Llm | null;
  read: (documentId: string) => Promise<{ filename: string; summary: string | null } | null>;
  passages: (documentId: string) => Promise<string[]>;
  save: (documentId: string, summary: string) => Promise<void>;
  onError?: (documentId: string, err: unknown) => void;
}): DocumentSummarizer {
  const inFlight = new Map<string, Promise<string | null>>();

  async function make(documentId: string): Promise<string | null> {
    const doc = await deps.read(documentId);
    if (doc === null) return null;
    if (doc.summary !== null) return doc.summary;
    if (deps.llm === null) return null;
    try {
      // One plain-text call (spec §4): completeJson would add a repair call on bad JSON.
      const reply = await deps.llm.complete({
        tag: 'document-summary',
        maxTokens: 300,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Document: ${doc.filename}\n\n${(await deps.passages(documentId)).join('\n\n')}` },
        ],
      });
      const summary = reply.text.trim() === '' ? null : clipWords(reply.text, SUMMARY_MAX_WORDS);
      if (summary !== null) await deps.save(documentId, summary);
      return summary;
    } catch (err: unknown) {
      deps.onError?.(documentId, err);
      return null;
    }
  }

  return {
    ensure(documentId) {
      const running = inFlight.get(documentId);
      if (running) return running;
      const p = make(documentId).finally(() => inFlight.delete(documentId));
      inFlight.set(documentId, p);
      return p;
    },
  };
}
```

Note: the test expects exactly 120 words; `clipWords` appends "…" to the 120th word without adding a word, so `split(/\s+/)` still has 120 entries.

`apps/api/src/index.ts` — after `briefer` is created:

```ts
const summarizer = createDocumentSummarizer({
  llm,
  read: (id) => readDocument(pool, id),
  passages: async (id) => (await documentPassages(pool, id, SUMMARY_INPUT_PASSAGES)).map((p) => p.text),
  save: async (id, text) => void (await saveSummaryIfMissing(pool, id, text)),
  onError: (documentId, err) => console.error(JSON.stringify({ msg: 'document summary failed', documentId }), err),
});
```

and in the `createServer({...})` deps:

```ts
    // On attach, one call makes each new document's summary (spec §4); the brief waits for it.
    onDocumentsAttached: (_meetingId, ids) => {
      for (const id of ids) void summarizer.ensure(id);
    },
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/pipeline/document-summary.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/pipeline/document-summary.ts apps/api/src/index.ts apps/api/test/pipeline/document-summary.test.ts
git commit -m "feat(api): one model call summarizes an attached document in 120 words, cached; failures retry later" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 5: The brief includes attached documents (incident and design first)

**Files:**
- Modify: `apps/api/src/pipeline/brief.ts`, `apps/api/src/index.ts` (`createBriefer` deps, `briefMeeting`)
- Test: `apps/api/test/pipeline/brief.test.ts` (append)

**Interfaces:**
- Consumes: `AttachedDocument`, `attachedDocuments` (Task 2); `summarizer.ensure` (Task 4); `BriefSource.docKind` (Task 1).
- Produces:
  - `BriefDeps.attached?: (meetingId: string) => Promise<AttachedDocument[]>`
  - `Briefer.brief(req: { orgId: string; topic: string; excludeMeetingId?: string; meetingId?: string })`
  - `LIMITS.document = 5`

- [ ] **Step 1: Write the failing tests**

Append to `apps/api/test/pipeline/brief.test.ts` (add imports `FakeLlm` if not present and `type AttachedDocument` from `../../src/db/meeting-documents.js`):

```ts
describe('attached documents in the brief', () => {
  const doc = (filename: string, kind: AttachedDocument['kind'], summary: string | null): AttachedDocument => ({
    id: filename,
    filename,
    kind,
    summary,
    excerpt: `${filename} begins here.`,
    uploadedAt: '2026-11-20T10:00:00.000Z',
    attachedAt: '2026-12-03T09:00:00.000Z',
    attachedBy: null,
  });
  const empty = {
    material: async () => ({ summaries: [], openQuestions: [], notCovered: [] }),
    openItems: async () => [],
    decisions: async () => [],
  };

  it('numbers attached documents first, in the order given, with their kind, and cites summaries', async () => {
    const llm = new FakeLlm().reply('brief', {
      headline: 'Tokens are changing.',
      points: [{ text: 'The design doc sets 15-minute tokens.', sources: [1] }],
      openQuestions: [],
      suggestedAgenda: ['Token lifetime'],
    });
    const briefer = createBriefer({
      llm,
      ...empty,
      attached: async () => [doc('incident.md', 'incident', 'The outage of 12 Nov.'), doc('auth.md', 'design', null)],
    });
    const brief = await briefer.brief({ orgId: 'o', topic: 'Auth', meetingId: 'm1', excludeMeetingId: 'm1' });
    expect(brief.sources.slice(0, 2)).toEqual([
      { n: 1, kind: 'document', title: 'incident.md', date: '2026-11-20', meetingId: null, docKind: 'incident' },
      { n: 2, kind: 'document', title: 'auth.md', date: '2026-11-20', meetingId: null, docKind: 'design' },
    ]);
    const prompt = llm.calls[0]!.messages[1]!.content;
    expect(prompt).toContain('[1] (incident report, 2026-11-20, "incident.md") The outage of 12 Nov.');
    // No summary yet: the document's opening stands in for it.
    expect(prompt).toContain('[2] (design doc, 2026-11-20, "auth.md") auth.md begins here.');
    expect(brief.generatedBy).toBe('llm');
  });

  it('is not "empty" when the only material is an attached document, and the template cites it', async () => {
    const briefer = createBriefer({ llm: null, ...empty, attached: async () => [doc('auth.md', 'design', 'Tokens last 15 minutes. More.')] });
    const brief = await briefer.brief({ orgId: 'o', topic: 'Auth', meetingId: 'm1' });
    expect(brief.generatedBy).toBe('template');
    expect(brief.points[0]).toEqual({ text: 'Tokens last 15 minutes.', sources: [1] });
  });

  it('works as before with no meeting id', async () => {
    const attached = vi.fn(async () => [doc('auth.md', 'design', 'x')]);
    const briefer = createBriefer({ llm: null, ...empty, attached });
    const brief = await briefer.brief({ orgId: 'o', topic: 'Auth' });
    expect(attached).not.toHaveBeenCalled();
    expect(brief.generatedBy).toBe('empty');
  });
});
```

(Import `vi` from vitest if the file does not already.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/pipeline/brief.test.ts`
Expected: FAIL — `attached` is not a `BriefDeps` key; sources have no document entries.

- [ ] **Step 3: Implement**

`apps/api/src/pipeline/brief.ts`:

```ts
// imports: add
import { documentKindLabel, type DocumentKind } from '@clausetrace/shared';
import type { AttachedDocument } from '../db/meeting-documents.js';

// BriefDeps: add
  /** Documents attached to this meeting, incident and design first (spec §4). */
  attached?: (meetingId: string) => Promise<AttachedDocument[]>;

// Briefer.brief's request: add `meetingId?: string`

// SYSTEM_PROMPT: change the second line to
  "team's own recent meetings and the documents attached to this meeting: summaries, decisions, open action items, questions nobody",

const LIMITS = { document: 5, summary: 5, decision: 5, action: 8, question: 6, agenda: 6 } as const;
```

In `brief()`, fetch the documents alongside the rest:

```ts
    async brief({ orgId, topic, excludeMeetingId, meetingId }) {
      const [material, items, decisions, documents] = await Promise.all([
        deps.material(orgId, excludeMeetingId),
        deps.openItems(orgId),
        deps.decisions(orgId, topic, excludeMeetingId).catch(() => []),
        meetingId !== undefined && deps.attached ? deps.attached(meetingId).catch(() => []) : Promise.resolve([]),
      ]);
```

Give `add` an optional kind and number the documents first:

```ts
      const add = (
        kind: BriefSource['kind'],
        title: string,
        date: string,
        meetingId: string | null,
        body: string,
        docKind?: DocumentKind,
      ) => {
        const n = sources.length + 1;
        sources.push({ n, kind, title, date, meetingId, ...(docKind ? { docKind } : {}) });
        lines.push(`[${n}] (${docKind ? documentKindLabel(docKind) : kind}, ${date}, "${title}") ${body}`);
        return n;
      };

      // Attached documents first: they are what this meeting was given to read.
      const documentN = documents.slice(0, LIMITS.document).map((d) => ({
        n: add('document', d.filename, d.uploadedAt.slice(0, 10), null, d.summary ?? d.excerpt ?? '', d.kind),
        d,
      }));
```

In the template fallback's `points`, put documents first:

```ts
        points: [
          ...documentN
            .filter(({ d }) => d.summary !== null)
            .slice(0, 2)
            .map(({ n, d }) => ({ text: firstSentence(d.summary!), sources: [n] })),
          ...summaryN.slice(0, 3).map(({ n, s }) => ({ text: firstSentence(s.summary), sources: [n] })),
          ...decisionN.slice(0, 3).map(({ n, d }) => ({ text: d.title, sources: [n] })),
        ],
```

(Rename the inner `d` of `decisionN` mapping if TypeScript reports shadowing; the code above uses separate closures, so it compiles as written.)

`apps/api/src/index.ts` — `createBriefer({...})` gains `attached: (meetingId) => attachedDocuments(pool, meetingId),`, and `briefMeeting` becomes:

```ts
async function briefMeeting(meetingId: string): Promise<void> {
  const meeting = await getMeeting(pool, meetingId);
  if (meeting === null) return;
  // Each attached document's summary first: one call each, shared with the attach hook.
  for (const d of await attachedDocuments(pool, meetingId)) {
    if (d.summary === null) await summarizer.ensure(d.id);
  }
  const brief = await briefer.brief({ orgId: meeting.orgId, topic: meeting.title, excludeMeetingId: meetingId, meetingId });
  await saveBrief(pool, meetingId, brief);
  broadcast({ type: 'brief:ready', meetingId, seq: `${Date.now()}-0`, brief });
}
```

Move the `summarizer` declaration (Task 4) above `briefMeeting` if it is not already.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/pipeline/brief.test.ts apps/api/test/brief-endpoint.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS (existing brief tests are unchanged: without `meetingId` no document is fetched).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/pipeline/brief.ts apps/api/src/index.ts apps/api/test/pipeline/brief.test.ts
git commit -m "feat(api): the brief opens with the meeting's attached documents, incident and design first" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 6: Conflict checking searches attached documents first

**Files:**
- Modify: `apps/api/src/db/documents.ts` (`nearestPassages`), `apps/api/src/retrieval/search.ts` (`Match`), `apps/api/src/pipeline/contradict.ts`, `apps/api/src/db/conflicts.ts`, `apps/api/src/index.ts` (`similarDocuments`, `recommendations.conflicts` source text)
- Test: `apps/api/test/db/documents.test.ts` (append), `apps/api/test/pipeline/contradict.test.ts` (append), `apps/api/test/db/conflicts.test.ts` (append)

**Interfaces:**
- Consumes: `meeting_documents` (Task 1), `attachDocument` (Task 2), `citationLabel`, `documentKindLabel` (Task 1).
- Produces:
  - `nearestPassages(pool, orgId, embedding, limit, opts?: { meetingId?: string; minSimilarity?: number }): Promise<Match[]>` — rows below `minSimilarity` dropped; passages attached to `meetingId` first, then the rest, each by cosine
  - `Match.documentKind?: DocumentKind | null`
  - Contradiction events and stored conflicts set `previous.docKind`

- [ ] **Step 1: Write the failing tests**

Append to `apps/api/test/db/documents.test.ts` (add imports `createMeeting` from `meetings.js` and `attachDocument` from `meeting-documents.js`):

```ts
describe('nearestPassages with a meeting: attached documents first', () => {
  it('puts an attached passage above a closer unattached one, keeps order without a meeting, and drops weak rows first', async () => {
    const org = await createOrg(pool, `attached-first-${randomUUID()}`);
    const one = (hash: string, x: number, kind: 'design' | 'other') =>
      storeDocument(pool, {
        orgId: org,
        filename: `${hash}.md`,
        mime: 'text/markdown',
        bytes: 10,
        pages: null,
        contentHash: `${hash}-${randomUUID()}`,
        kind,
        passages: [{ text: hash, locator: 'Tokens', embedding: vec(x), entities: [] }],
      });
    const close = await one('close', 0, 'other'); // cosine 1.0 to vec(0)
    const attached = await one('attached', 0.6, 'design'); // cosine ≈ 0.86
    const weak = await one('weak', 40, 'design'); // cosine ≈ 0.02
    const meeting = await createMeeting(pool, { orgId: org, title: 'Auth', severity: 'SEV-3' });
    await attachDocument(pool, { orgId: org, meetingId: meeting, documentId: attached.document.id, attachedBy: null });
    await attachDocument(pool, { orgId: org, meetingId: meeting, documentId: weak.document.id, attachedBy: null });

    const plain = await nearestPassages(pool, org, vec(0), 2);
    expect(plain.map((m) => m.context)).toEqual(['close', 'attached']);

    const first = await nearestPassages(pool, org, vec(0), 2, { meetingId: meeting, minSimilarity: 0.55 });
    expect(first.map((m) => m.context)).toEqual(['attached', 'close']);
    expect(first[0]!.documentKind).toBe('design');
    expect(first[1]!.documentKind).toBe('other');
    await pool.query('delete from documents where org_id = $1', [org]);
  });
});
```

Append to `apps/api/test/pipeline/contradict.test.ts`:

```ts
describe('document kind on the card', () => {
  it('says which kind of document was contradicted', async () => {
    const passage: Match = {
      docId: 'k1',
      title: 'auth.md · Tokens',
      resolution: '',
      rootCause: 'Tokens',
      context: 'Access tokens last 15 minutes.',
      source: 'DOCUMENT',
      sourceUrl: null,
      meetingId: null,
      createdAt: '2026-11-20T10:00:00.000Z',
      score: 0.8,
      signals: { entity: null, lexical: null, semantic: 0.8 },
      documentKind: 'design',
    };
    const llm = new FakeLlm().reply('contradict', { verdicts: [{ n: 1, relation: 'updates', reason: 'Longer tokens.' }] });
    const events: ContradictionEvent[] = [];
    const checker = createContradictionChecker({
      meetingId: ID,
      llm,
      similarDecisions: async () => [],
      similarDocuments: async () => [passage],
      emit: (e) => events.push(e),
    });
    await checker.check(notes('Access tokens last one hour'));
    expect(events[0]!.previous).toMatchObject({ kind: 'document', locator: 'Tokens', docKind: 'design' });
  });
});
```

Append to `apps/api/test/db/conflicts.test.ts` a test that stores a document with `kind: 'incident'`, records a conflict against its passage (`againstDocId` = the passage's `knowledge_docs.id`, read with `select id from knowledge_docs where document_id = $1`), and asserts:

```ts
    const [stored] = await conflictsForMeeting(pool, meetingId);
    expect(stored!.previous).toMatchObject({ kind: 'document', docKind: 'incident' });
```

and that a conflict against a decision has `previous.docKind` `null`. (Use the file's existing org/meeting setup and its `storeDocument` helper pattern from `documents.test.ts`.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/db/documents.test.ts apps/api/test/pipeline/contradict.test.ts apps/api/test/db/conflicts.test.ts`
Expected: FAIL — the attached passage is second; `documentKind`/`docKind` undefined.

- [ ] **Step 3: Implement**

`apps/api/src/retrieval/search.ts` — `Match` gains (import `type DocumentKind` from `@clausetrace/shared`):

```ts
  /** For a document passage: what the team says the document is. Absent for other sources. */
  documentKind?: DocumentKind | null;
```

`apps/api/src/db/documents.ts` — replace `nearestPassages`:

```ts
/**
 * The team's passages nearest to a text, with their real cosine as the score.
 *
 * Not the semantic arm: with the HNSW index, pgvector filters after taking about forty
 * candidates from the whole table, and a team's few passages lose to the public corpus.
 * "+ 0" keeps the planner off that index, so this is an exact scan, which is cheap
 * because one team has few passages.
 *
 * With a meeting, passages of the documents attached to it come first, then the rest
 * (spec §4). The floor is applied here, before the limit, so a weak attached passage
 * never takes the place of a strong one. Without options the order is exactly as before.
 */
export async function nearestPassages(
  pool: Pool,
  orgId: string,
  embedding: Float32Array,
  limit: number,
  opts: { meetingId?: string; minSimilarity?: number } = {},
): Promise<Match[]> {
  const { rows } = await pool.query(
    `select d.id, d.title, d.resolution, d.root_cause, d.symptoms, d.source_url, d.meeting_id, d.created_at,
            doc.kind, (md.document_id is not null) as attached,
            (1 - min(c.embedding <=> $2::vector))::float8 as score
       from knowledge_chunks c
       join knowledge_docs d on d.id = c.doc_id
       left join documents doc on doc.id = d.document_id
       left join meeting_documents md on md.document_id = d.document_id and md.meeting_id = $4::uuid
      where d.org_id = $1 and d.source = 'DOCUMENT' and c.kind = 'PASSAGE'
      group by d.id, doc.kind, md.document_id
     having (1 - min(c.embedding <=> $2::vector)) >= $5
      order by (md.document_id is null), min(c.embedding <=> $2::vector) + 0
      limit $3`,
    [orgId, vector(embedding), limit, opts.meetingId ?? null, opts.minSimilarity ?? -1],
  );
  return rows.map((r) => {
    const score = Number(r.score);
    return {
      docId: r.id as string,
      title: r.title as string,
      resolution: (r.resolution as string | null) ?? '',
      rootCause: (r.root_cause as string | null) ?? '',
      context: (r.symptoms as string | null) ?? '',
      source: 'DOCUMENT' as const,
      sourceUrl: (r.source_url as string | null) ?? null,
      meetingId: (r.meeting_id as string | null) ?? null,
      createdAt: new Date(r.created_at as string).toISOString(),
      score,
      signals: { entity: null, lexical: null, semantic: score },
      documentKind: (r.kind as DocumentKind | null) ?? null,
    };
  });
}
```

`apps/api/src/pipeline/contradict.ts` — in the emitted `previous`, add:

```ts
          docKind: previous.source === 'DOCUMENT' ? (previous.documentKind ?? null) : null,
```

and in the prompt line for a document, name the kind so the model knows what it weighs:

```ts
        m.source === 'DOCUMENT'
          ? `[${i + 1}] From ${m.title}${m.documentKind ? ` (${documentKindLabel(m.documentKind)})` : ''}: "${m.context}"`
```

(Import `documentKindLabel` from `@clausetrace/shared`.)

`apps/api/src/db/conflicts.ts` — in `conflictsForMeeting`, add `left join documents doc on doc.id = k.document_id`, select `doc.kind as doc_kind`, and in `previous`:

```ts
        docKind: document ? ((r.doc_kind as DocumentKind | null) ?? null) : null,
```

`apps/api/src/index.ts`:

```ts
        // search() fuses by rank, so its signals are not cosines; nearestPassages scores
        // each passage with its real cosine. Documents attached to this meeting first.
        similarDocuments: async (text) => {
          const meeting = await getMeeting(pool, meetingId);
          if (meeting === null) return [];
          return nearestPassages(pool, meeting.orgId, await embedder.embed(text), DOCUMENT_CANDIDATES, {
            meetingId,
            minSimilarity: DOCUMENT_MIN_SIMILARITY,
          });
        },
```

and the notes engine's `recommendations.conflicts` source text:

```ts
                source:
                  c.previous.kind === 'document'
                    ? `${c.previous.title} (${citationLabel(c.previous.docKind, c.previous.locator)})`
                    : `the decision of ${c.previous.date}`,
```

(Import `DOCUMENT_MIN_SIMILARITY` alongside `DOCUMENT_CANDIDATES`, and `citationLabel` from `@clausetrace/shared`.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/db/documents.test.ts apps/api/test/pipeline/contradict.test.ts apps/api/test/db/conflicts.test.ts apps/api/test/db/snapshot.test.ts apps/api/test/retrieval; pnpm --filter @clausetrace/api typecheck`
Expected: PASS — existing `nearestPassages` tests unchanged (no options), the attached passage wins with a meeting.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/documents.ts apps/api/src/retrieval/search.ts apps/api/src/pipeline/contradict.ts apps/api/src/db/conflicts.ts apps/api/src/index.ts apps/api/test/db/documents.test.ts apps/api/test/pipeline/contradict.test.ts apps/api/test/db/conflicts.test.ts
git commit -m "feat(api): conflict checks weigh a meeting's attached documents first and name their kind" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 7: Attached documents' terms join the meeting's keyterms

**Files:**
- Modify: `apps/api/src/db/glossary.ts` (add `attachedDocumentTerms`; add the attached slot to Stage 3's `meetingKeyterms`)
- Test: `apps/api/test/db/glossary.test.ts` (append)
- Not modified: `apps/api/src/index.ts` — Stage 3's `glossaryFor` already calls `meetingKeyterms`, so the join command picks up the new slot as it is.

**Interfaces:**
- Consumes: from Stage 3, `meetingKeyterms(pool, opts: { orgId: string; meetingId: string; agenda?: AgendaItem[] }): Promise<string[]>`, `agendaTerms(agenda?: AgendaItem[]): string[]` and `teamGlossary` (all in `db/glossary.ts`); `acceptedTerms(pool, orgId, cap = 50)` and `addTerm(pool, orgId, { term, soundsLike, createdBy })` (`db/glossary-terms.ts`); `capKeyterms` (`@clausetrace/nlp`, 50 terms / 300 tokens). From this stage, `storeDocument` and `attachDocument` (Task 2).
- Produces:
  - `NOT_VOCABULARY` becomes exported. It was a private `const` in `db/glossary.ts`, and the Task 12 replay uses it.
  - `ATTACHED_TERMS = 20`
  - `attachedDocumentTerms(pool: Pool, meetingId: string, cap = ATTACHED_TERMS): Promise<string[]>`, in `db/glossary.ts`. It is the vocabulary of the attached documents' passages, most frequent first, without the `NOT_VOCABULARY` types. It lives beside `teamGlossary` and reuses its `NOT_VOCABULARY`, so `glossary.ts` and `meeting-documents.ts` do not import each other.
  - `meetingKeyterms` keeps Stage 3's signature. Its body becomes `capKeyterms([agenda, accepted, attached, frequency])`.

- [ ] **Step 1: Write the failing tests**

Append to `apps/api/test/db/glossary.test.ts`. Stage 3 already imports `meetingKeyterms`, `addTerm`, `createOrg` and `createMeeting` there. Add these imports: `attachedDocumentTerms` (from `../../src/db/glossary.js`), `storeDocument` (from `../../src/db/documents.js`), `attachDocument` (from `../../src/db/meeting-documents.js`) and `randomUUID` (from `node:crypto`).

```ts
describe('attached documents in a meeting’s keyterms (Stage 4)', () => {
  const attach = async (
    orgId: string,
    meetingId: string,
    entities: Array<{ type: 'SERVICE_NAME' | 'TECH' | 'QUANTITY'; canonicalValue: string }>,
  ) => {
    const { document } = await storeDocument(pool, {
      orgId,
      filename: `t-${randomUUID()}.md`,
      mime: 'text/markdown',
      bytes: 10,
      pages: null,
      contentHash: randomUUID(),
      passages: [
        { text: 'one', locator: 'A', embedding: new Float32Array(384).fill(0.01), entities },
        { text: 'two', locator: 'B', embedding: new Float32Array(384).fill(0.01), entities: entities.slice(0, 1) },
      ],
    });
    await attachDocument(pool, { orgId, meetingId, documentId: document.id, attachedBy: null });
  };

  it('takes the attached documents’ terms, most frequent first, without numbers', async () => {
    const orgId = await createOrg(pool, `kt-attached-${randomUUID()}`);
    const meeting = await createMeeting(pool, { orgId, title: 'Payments', severity: 'SEV-3' });
    await attach(orgId, meeting, [
      { type: 'SERVICE_NAME', canonicalValue: 'razorpay-webhook' },
      { type: 'TECH', canonicalValue: 'Nginx' },
      { type: 'QUANTITY', canonicalValue: '60 seconds' },
    ]);
    expect(await attachedDocumentTerms(pool, meeting)).toEqual(['razorpay-webhook', 'Nginx']);
  });

  it('sends the agenda, then the accepted glossary, then attached terms, then the team’s frequent terms', async () => {
    const orgId = await createOrg(pool, `kt-order-${randomUUID()}`);
    const other = await createMeeting(pool, { orgId, title: 'Other', severity: 'SEV-3' });
    await attach(orgId, other, [{ type: 'TECH', canonicalValue: 'Nginx' }]);
    await addTerm(pool, orgId, { term: 'Kubernetes', soundsLike: [], createdBy: null });
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });
    await attach(orgId, now, [{ type: 'TECH', canonicalValue: 'Sentry' }]);

    const terms = await meetingKeyterms(pool, {
      orgId,
      meetingId: now,
      agenda: [{ text: 'Checkout latency', status: 'pending', segmentIds: [] }],
    });
    expect(terms.slice(0, 3)).toEqual(['Checkout latency', 'Kubernetes', 'Sentry']);
    // Nginx is attached only to the other meeting, so here it can only come in as a frequency term.
    expect(terms.indexOf('Nginx')).toBeGreaterThan(2);
  });

  it('never lets an attached document push out an accepted term', async () => {
    const orgId = await createOrg(pool, `kt-cap-${randomUUID()}`);
    for (let i = 0; i < 60; i++) {
      await addTerm(pool, orgId, { term: `Accepted${String(i).padStart(2, '0')}`, soundsLike: [], createdBy: null });
    }
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });
    await attach(orgId, now, [{ type: 'TECH', canonicalValue: 'AttachedOnly' }]);

    const terms = await meetingKeyterms(pool, { orgId, meetingId: now });
    expect(terms.length).toBeLessThanOrEqual(50);
    expect(terms.every((t) => t.startsWith('Accepted'))).toBe(true);
    expect(terms).not.toContain('AttachedOnly');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/db/glossary.test.ts`
Expected: FAIL. `attachedDocumentTerms` is not exported, and the order test gets `['Checkout latency', 'Kubernetes', …]` without Sentry in third place.

- [ ] **Step 3: Implement**

In `apps/api/src/db/glossary.ts`, change `const NOT_VOCABULARY` to `export const NOT_VOCABULARY`. Then add after `teamGlossary`:

```ts
/** At most this many terms come from a meeting's attached documents. */
export const ATTACHED_TERMS = 20;

/** The vocabulary of the documents attached to a meeting, most frequent first (spec §4). */
export async function attachedDocumentTerms(pool: Pool, meetingId: string, cap = ATTACHED_TERMS): Promise<string[]> {
  const { rows } = await pool.query<{ term: string }>(
    `select de.canonical_value as term
       from meeting_documents md
       join knowledge_docs k on k.document_id = md.document_id
       join doc_entities de on de.doc_id = k.id
      where md.meeting_id = $1 and de.type::text <> all($3::text[])
      group by de.canonical_value
      order by count(*) desc, de.canonical_value
      limit $2`,
    [meetingId, cap, NOT_VOCABULARY],
  );
  return rows.map((r) => r.term);
}
```

Change the body of Stage 3's `meetingKeyterms` (keep its signature), and add "then the documents attached to this meeting" to its doc comment:

```ts
  const [accepted, attached, frequent] = await Promise.all([
    acceptedTerms(pool, opts.orgId),
    attachedDocumentTerms(pool, opts.meetingId),
    teamGlossary(pool, { orgId: opts.orgId, excludeMeetingId: opts.meetingId }),
  ]);
  return capKeyterms([...agendaTerms(opts.agenda), ...accepted.map((a) => a.term), ...attached, ...frequent]);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/db/glossary.test.ts apps/api/test/db/glossary-terms.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS, including Stage 3's existing `meetingKeyterms` tests (their meetings have no attached documents, so the new slot is empty).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/glossary.ts apps/api/test/db/glossary.test.ts
git commit -m "feat(api): attached documents' terms join the meeting's keyterms, after the accepted glossary" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 8: Passages for the notes call, chosen without a model, citable by suggestions

**Files:**
- Create: `apps/api/src/pipeline/notes-documents.ts`
- Modify: `apps/api/src/db/meeting-documents.ts` (add `PassageCandidate`, `nearestAttachedPassages`), `apps/api/src/pipeline/notes.ts` (`NotesEngineDeps.documents`, prompt, `RecommendationAnswer.doc`, grounding), `apps/api/src/index.ts` (selector wiring)
- Test: `apps/api/test/pipeline/notes-documents.test.ts` (create), `apps/api/test/pipeline/notes.test.ts` (append), `apps/api/test/db/meeting-documents.test.ts` (append)

**Interfaces:**
- Consumes: `citationLabel` (Task 1); `attachDocument` (Task 2); `AgendaItem`.
- Produces:
  - `interface PassageCandidate { passageId: string; documentId: string; filename: string; kind: DocumentKind; locator: string; text: string; score: number }`
  - `nearestAttachedPassages(pool: Pool, meetingId: string, embedding: Float32Array, limit: number): Promise<PassageCandidate[]>`
  - `MAX_PASSAGES = 3`, `MAX_PASSAGE_CHARS = 600`, `PASSAGE_MIN_SIMILARITY = 0.35`
  - `interface CitedPassage { docId: string; label: string; filename: string; text: string }`
  - `passageQueries(input: { conflicts: string[]; agenda: AgendaItem[]; title: string }): string[]`
  - `rankPassages(perQuery: Array<{ query: string; candidates: PassageCandidate[] }>): Array<PassageCandidate & { query: string }>`
  - `bestWindow(text: string, query: string, max: number): string`
  - `pickPassages(ranked: Array<PassageCandidate & { query: string }>, max?: number, maxChars?: number): CitedPassage[]`
  - `documentsBlock(passages: CitedPassage[]): string`
  - `createPassageSelector(deps: { embed: (text: string) => Promise<Float32Array>; nearest: (embedding: Float32Array) => Promise<PassageCandidate[]> }): { passages(queries: string[]): Promise<CitedPassage[]> }`
  - `NotesEngineDeps.documents?: { passages: (queries: string[]) => Promise<CitedPassage[]> }`

- [ ] **Step 1: Write the failing tests**

`apps/api/test/pipeline/notes-documents.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import type { PassageCandidate } from '../../src/db/meeting-documents.js';
import {
  MAX_PASSAGE_CHARS,
  bestWindow,
  createPassageSelector,
  documentsBlock,
  passageQueries,
  pickPassages,
  rankPassages,
} from '../../src/pipeline/notes-documents.js';

const cand = (passageId: string, score: number, text = `${passageId} text.`): PassageCandidate => ({
  passageId,
  documentId: 'doc-1',
  filename: 'auth-design.md',
  kind: 'design',
  locator: 'Tokens',
  text,
  score,
});

describe('passageQueries', () => {
  it('asks about conflicts first, then agenda items not yet decided', () => {
    expect(
      passageQueries({
        conflicts: ['Access tokens last one hour'],
        agenda: [
          { text: 'Token lifetime', status: 'pending', segmentIds: [] },
          { text: 'Release date', status: 'decided', segmentIds: [] },
        ],
        title: 'Auth review',
      }),
    ).toEqual(['Access tokens last one hour', 'Token lifetime']);
  });

  it('falls back to the title only when there is nothing else', () => {
    expect(passageQueries({ conflicts: [], agenda: [], title: 'Auth review' })).toEqual(['Auth review']);
    expect(passageQueries({ conflicts: [], agenda: [], title: '' })).toEqual([]);
  });
});

describe('rankPassages', () => {
  it('keeps each passage’s best score, best first, and drops weak ones', () => {
    const ranked = rankPassages([
      { query: 'q1', candidates: [cand('a', 0.5), cand('b', 0.9)] },
      { query: 'q2', candidates: [cand('a', 0.8), cand('c', 0.2)] },
    ]);
    expect(ranked.map((r) => [r.passageId, r.score, r.query])).toEqual([
      ['b', 0.9, 'q1'],
      ['a', 0.8, 'q2'],
    ]);
  });
});

describe('bestWindow', () => {
  it('starts at the sentence that shares most words with the query and stays within the budget', () => {
    const text = 'Logs are kept 90 days. Access tokens last 15 minutes. Refresh tokens last 7 days.';
    expect(bestWindow(text, 'how long do access tokens last', 60)).toBe('Access tokens last 15 minutes. Refresh tokens last 7 days.');
    const cut = bestWindow(text, 'access tokens', 20);
    expect(cut.length).toBeLessThanOrEqual(20);
    expect(cut.endsWith('…')).toBe(true);
  });
});

describe('pickPassages', () => {
  it('keeps at most 3 passages and 600 characters in all, labelled by kind', () => {
    const long = 'Access tokens last 15 minutes. '.repeat(30);
    const out = pickPassages(rankPassages([{ query: 'access tokens', candidates: ['a', 'b', 'c', 'd'].map((id) => cand(id, 0.9, long)) }]));
    expect(out).toHaveLength(3);
    expect(out.reduce((n, p) => n + p.text.length, 0)).toBeLessThanOrEqual(MAX_PASSAGE_CHARS);
    expect(out[0]).toMatchObject({ docId: 'a', label: 'design doc · Tokens', filename: 'auth-design.md' });
  });
});

describe('documentsBlock', () => {
  it('is empty with no passages, and numbers them D1… otherwise', () => {
    expect(documentsBlock([])).toBe('');
    const block = documentsBlock([{ docId: 'a', label: 'design doc · Tokens', filename: 'auth.md', text: 'Tokens last 15 minutes.' }]);
    expect(block).toContain('[D1] design doc · Tokens (auth.md): "Tokens last 15 minutes."');
  });
});

describe('createPassageSelector', () => {
  it('embeds each query once, however often it is asked', async () => {
    const embed = vi.fn(async () => new Float32Array(384));
    const selector = createPassageSelector({ embed, nearest: async () => [cand('a', 0.9)] });
    await selector.passages(['Token lifetime']);
    const out = await selector.passages(['Token lifetime']);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(out.map((p) => p.docId)).toEqual(['a']);
  });
});
```

Append to `apps/api/test/pipeline/notes.test.ts` inside `describe('recommendations', …)`:

```ts
  it('sends attached passages in the call and turns a cited passage into a citation', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { decisions: [{ text: 'Access tokens last one hour', segmentIds: ['s1'] }] },
      recommendations: [
        { kind: 'advice', text: 'The design doc says 15 minutes; agree which wins.', segmentIds: ['s1'], doc: 1 },
        { kind: 'advice', text: 'Rotate the signing key.', segmentIds: ['s1'], doc: 7 },
      ],
    });
    const recs: RecommendationsEvent[] = [];
    const asked: string[][] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      recommendations: { emit: (e) => recs.push(e), conflicts: () => [{ decision: 'Access tokens last one hour', reason: 'r', source: 's' }] },
      documents: {
        passages: async (queries) => {
          asked.push(queries);
          return [{ docId: 'k1', label: 'design doc · Tokens', filename: 'auth.md', text: 'Access tokens last 15 minutes.' }];
        },
      },
    });
    engine.add(seg('access tokens should last one hour'));
    await engine.flush();

    expect(asked[0]).toEqual(['Access tokens last one hour']);
    const user = llm.calls[0]!.messages[1]!.content;
    expect(user).toContain('[D1] design doc · Tokens (auth.md): "Access tokens last 15 minutes."');
    expect(llm.calls[0]!.messages[0]!.content).toContain('"doc"');
    expect(recs[0]!.items[0]!.cites).toEqual({ docId: 'k1', label: 'design doc · Tokens' });
    expect(recs[0]!.items[1]!.cites).toBeUndefined();
  });

  it('sends exactly the old prompt when no passages are found', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: {}, recommendations: [] });
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      recommendations: { emit: () => undefined },
      documents: { passages: async () => [] },
    });
    engine.add(seg('hello'));
    await engine.flush();
    expect(llm.calls[0]!.messages[0]!.content).not.toContain('"doc"');
    expect(llm.calls[0]!.messages[1]!.content).not.toContain('Attached documents');
  });
```

Append to `apps/api/test/db/meeting-documents.test.ts`:

```ts
describe('nearestAttachedPassages', () => {
  it('scans only this meeting’s attached passages, nearest first, with kind and locator', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Scan', severity: 'SEV-3' });
    const attached = await doc('scan-design.md', 'design');
    await doc('scan-unattached.md', 'other');
    await attachDocument(pool, { orgId, meetingId: meeting, documentId: attached, attachedBy: null });
    const out = await nearestAttachedPassages(pool, meeting, vec(0), 3);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ documentId: attached, filename: 'scan-design.md', kind: 'design', locator: 'Intro' });
    expect(out[0]!.score).toBeCloseTo(1, 5);
  });
});
```

(Add `nearestAttachedPassages` to that file's import.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/api/test/pipeline/notes-documents.test.ts apps/api/test/pipeline/notes.test.ts apps/api/test/db/meeting-documents.test.ts`
Expected: FAIL — modules/exports missing; `documents` is not a `NotesEngineDeps` key.

- [ ] **Step 3: Implement**

`apps/api/src/db/meeting-documents.ts` — add:

```ts
export interface PassageCandidate {
  /** The passage's knowledge_docs id: what a citation points at. */
  passageId: string;
  documentId: string;
  filename: string;
  kind: DocumentKind;
  locator: string;
  text: string;
  /** Cosine similarity to the query. */
  score: number;
}

const vector = (e: Float32Array): string => `[${Array.from(e).join(',')}]`;

/** An exact scan of one meeting's attached passages: a handful of documents, so cheap. */
export async function nearestAttachedPassages(
  pool: Pool,
  meetingId: string,
  embedding: Float32Array,
  limit: number,
): Promise<PassageCandidate[]> {
  const { rows } = await pool.query(
    `select k.id, d.id as document_id, d.filename, d.kind, k.root_cause, k.symptoms,
            (1 - min(c.embedding <=> $2::vector))::float8 as score
       from meeting_documents md
       join documents d on d.id = md.document_id
       join knowledge_docs k on k.document_id = d.id
       join knowledge_chunks c on c.doc_id = k.id and c.kind = 'PASSAGE'
      where md.meeting_id = $1
      group by k.id, d.id
      order by min(c.embedding <=> $2::vector) + 0
      limit $3`,
    [meetingId, vector(embedding), limit],
  );
  return rows.map((r) => ({
    passageId: r.id as string,
    documentId: r.document_id as string,
    filename: r.filename as string,
    kind: r.kind as DocumentKind,
    locator: (r.root_cause as string | null) ?? '',
    text: (r.symptoms as string | null) ?? '',
    score: Number(r.score),
  }));
}
```

`apps/api/src/pipeline/notes-documents.ts`:

```ts
import { citationLabel, type AgendaItem } from '@clausetrace/shared';
import type { PassageCandidate } from '../db/meeting-documents.js';

/** Spec §4: at most 3 short passages, at most 600 characters in all. */
export const MAX_PASSAGES = 3;
export const MAX_PASSAGE_CHARS = 600;
/** Below this a passage is about something else; it would only take room. */
export const PASSAGE_MIN_SIMILARITY = 0.35;
const MAX_QUERIES = 8;
const EMBED_CACHE = 64;

export interface CitedPassage {
  docId: string;
  label: string;
  filename: string;
  text: string;
}

/** What the room is weighing now: conflicts first, then agenda items not yet decided; the title only when neither exists. */
export function passageQueries(input: { conflicts: string[]; agenda: AgendaItem[]; title: string }): string[] {
  const open = input.agenda.filter((a) => a.status !== 'decided').map((a) => a.text);
  const wanted = [...input.conflicts, ...open].map((q) => q.trim()).filter(Boolean);
  const queries = wanted.length > 0 ? wanted : [input.title.trim()].filter(Boolean);
  return [...new Set(queries)].slice(0, MAX_QUERIES);
}

/** Each passage at its best score over every query, best first, weak ones dropped. */
export function rankPassages(
  perQuery: Array<{ query: string; candidates: PassageCandidate[] }>,
): Array<PassageCandidate & { query: string }> {
  const best = new Map<string, PassageCandidate & { query: string }>();
  for (const { query, candidates } of perQuery) {
    for (const c of candidates) {
      if (c.score < PASSAGE_MIN_SIMILARITY) continue;
      const seen = best.get(c.passageId);
      if (seen === undefined || c.score > seen.score) best.set(c.passageId, { ...c, query });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

const words = (s: string): Set<string> =>
  new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

/** The part of a passage the query is about: from its best-matching sentence, within `max` characters. */
export function bestWindow(text: string, query: string, max: number): string {
  const sentences = text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  const q = words(query);
  let start = 0;
  let bestHits = -1;
  sentences.forEach((s, i) => {
    let hits = 0;
    for (const w of words(s)) if (q.has(w)) hits++;
    if (hits > bestHits) {
      bestHits = hits;
      start = i;
    }
  });
  let out = '';
  for (const s of sentences.slice(start)) {
    const next = out === '' ? s : `${out} ${s}`;
    if (next.length > max) break;
    out = next;
  }
  if (out !== '') return out;
  const first = sentences[start] ?? text;
  const cut = first.slice(0, Math.max(0, max - 1));
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The top passages, the character budget split evenly, so the total never passes `maxChars`. */
export function pickPassages(
  ranked: Array<PassageCandidate & { query: string }>,
  max = MAX_PASSAGES,
  maxChars = MAX_PASSAGE_CHARS,
): CitedPassage[] {
  const top = ranked.slice(0, max);
  if (top.length === 0) return [];
  const each = Math.floor(maxChars / top.length);
  return top.map((c) => ({
    docId: c.passageId,
    label: citationLabel(c.kind, c.locator),
    filename: c.filename,
    text: bestWindow(c.text, c.query, each),
  }));
}

/** The notes call's view of the attached documents; empty when there is nothing to show. */
export function documentsBlock(passages: CitedPassage[]): string {
  if (passages.length === 0) return '';
  return `Attached documents (short passages):\n${passages
    .map((p, i) => `[D${i + 1}] ${p.label} (${p.filename}): "${p.text}"`)
    .join('\n')}\n\n`;
}

/** Local embeddings and SQL only: no model call (spec §4). Each query text is embedded once. */
export function createPassageSelector(deps: {
  embed: (text: string) => Promise<Float32Array>;
  nearest: (embedding: Float32Array) => Promise<PassageCandidate[]>;
}): { passages(queries: string[]): Promise<CitedPassage[]> } {
  const cache = new Map<string, Float32Array>();
  async function embedding(q: string): Promise<Float32Array> {
    const hit = cache.get(q);
    if (hit) return hit;
    const e = await deps.embed(q);
    if (cache.size >= EMBED_CACHE) cache.delete(cache.keys().next().value as string);
    cache.set(q, e);
    return e;
  }
  return {
    async passages(queries) {
      if (queries.length === 0) return [];
      const perQuery = [];
      for (const query of queries) perQuery.push({ query, candidates: await deps.nearest(await embedding(query)) });
      return pickPassages(rankPassages(perQuery));
    },
  };
}
```

`apps/api/src/pipeline/notes.ts`:

- `NotesEngineDeps` gains:

```ts
  /**
   * Passages of the documents attached to this meeting, chosen without a model for what
   * the room is weighing (spec §4). Absent or empty, the call is exactly what it was.
   */
  documents?: { passages: (queries: string[]) => Promise<CitedPassage[]> };
```

- `RecommendationAnswer` gains `doc: z.number().int().optional(),`.
- Add near `recommendPrompt`:

```ts
const CITE_PROMPT =
  'When a recommendation rests on one of the attached document passages, put its number (1 for [D1]) in "doc".';
```

- In `update()`, after `conflicts` is read (both `agenda` and `conflicts` are in scope), fetch the passages before building the prompt:

```ts
      const passages = deps.documents
        ? await deps.documents
            .passages(passageQueries({ conflicts: conflicts.map((c) => c.decision), agenda, title: (await deps.title?.read()) ?? '' }))
            .catch(() => [] as CitedPassage[])
        : [];
      if (recommending && passages.length > 0) system += `\n${CITE_PROMPT}`;
```

(Place the `system += CITE_PROMPT` line after `if (recommending) system += ...recommendPrompt...`.)

- In the user content, between the conflicts block and `New transcript lines`, add `documentsBlock(passages) +`. Stage 3's `reference +` (from `spellingReference()` in `pipeline/spelling.ts`) stays where Stage 3 put it, directly before `Current notes:`. The two blocks are independent strings, and both are sent when both exist. The close pass (`reconcile()`) keeps Stage 3's spelling reference and gets no passages, because the passages serve live suggestions.
- `groundRecommendations` takes `passages: CitedPassage[]` as a fourth parameter (call site: `groundRecommendations(value.recommendations ?? [], playbook.lifecycle, agenda, passages)`) and, in the `out.push({...})`, adds:

```ts
        ...(r.doc !== undefined && passages[r.doc - 1] !== undefined
          ? { cites: { docId: passages[r.doc - 1]!.docId, label: passages[r.doc - 1]!.label } }
          : {}),
```

- Imports: `documentsBlock, passageQueries, type CitedPassage` from `./notes-documents.js`.

`apps/api/src/index.ts` — in `consume()`'s `createNotesEngine({...})`:

```ts
          // At most 3 short passages from this meeting's attached documents (spec §4):
          // local embeddings and an exact scan, no model call.
          documents: createPassageSelector({
            embed: (text) => embedder.embed(text),
            nearest: (embedding) => nearestAttachedPassages(pool, meetingId, embedding, MAX_PASSAGES),
          }),
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/api/test/pipeline/notes-documents.test.ts apps/api/test/pipeline/notes.test.ts apps/api/test/db/meeting-documents.test.ts apps/api/test/eval; pnpm --filter @clausetrace/api typecheck`
Expected: PASS — including the existing notes tests (no `documents` dep → unchanged prompt) and the offline Call 1 fixture test.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/pipeline/notes-documents.ts apps/api/src/pipeline/notes.ts apps/api/src/db/meeting-documents.ts apps/api/src/index.ts apps/api/test/pipeline/notes-documents.test.ts apps/api/test/pipeline/notes.test.ts apps/api/test/db/meeting-documents.test.ts
git commit -m "feat(api): the notes call carries up to 3 attached-document passages (600 chars), chosen without a model, and suggestions cite them" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 9: Web — kind on upload and per document

**Files:**
- Modify: `apps/web/src/api.ts` (`DocumentItem`, `uploadDocument`, new `setDocumentKind`, meeting-document calls, `startMeeting` input), `apps/web/src/components/DocumentsPanel.tsx`
- Create: `apps/web/src/components/KindSelect.tsx`
- Test: `apps/web/test/DocumentsPanel.test.tsx` (append), `apps/web/test/role-controls.test.tsx` (append), `apps/web/test/api.test.ts` (append)

**Interfaces:**
- Consumes: `DOCUMENT_KINDS`, `DocumentKind`, `documentKindLabel` (Task 1); routes from Task 3.
- Produces:
  - `DocumentItem.kind: DocumentKind`, `DocumentItem.summary?: string | null`
  - `uploadDocument(apiUrl, orgId, file, kind?: DocumentKind)`
  - `setDocumentKind(apiUrl: string, orgId: string, id: string, kind: DocumentKind): Promise<DocumentItem>`
  - `interface MeetingDocument { id: string; filename: string; kind: DocumentKind; summary: string | null; excerpt: string | null; uploadedAt: string; attachedAt: string; attachedBy: string | null }`
  - `fetchMeetingDocuments(apiUrl: string, meetingId: string): Promise<MeetingDocument[]>`
  - `attachDocument(apiUrl: string, meetingId: string, documentId: string): Promise<MeetingDocument[]>` (throws the server's `message`/`error`)
  - `detachDocument(apiUrl: string, meetingId: string, documentId: string): Promise<void>`
  - `startMeeting` input gains `documentIds?: string[]`
  - `KindSelect({ value, onChange, disabled?, title?, label }: { value: DocumentKind; onChange: (k: DocumentKind) => void; disabled?: boolean; title?: string; label: string }): JSX.Element`

- [ ] **Step 1: Write the failing tests**

Append to `apps/web/test/api.test.ts` (it already stubs `fetch`; follow its pattern):

```ts
describe('meeting documents api', () => {
  it('attaches a document and returns the meeting’s list', async () => {
    const fn = vi.fn(async () => new Response(JSON.stringify({ documents: [{ id: 'd1' }] }), { status: 201 }));
    vi.stubGlobal('fetch', fn);
    const list = await attachDocument('http://api', 'm1', 'd1');
    expect(list).toEqual([{ id: 'd1' }]);
    expect(fn).toHaveBeenCalledWith('http://api/api/meetings/m1/documents', expect.objectContaining({ method: 'POST', body: JSON.stringify({ documentId: 'd1' }) }));
  });

  it('says why an attach was refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'too_many_documents', message: 'A meeting can have up to 10 documents.' }), { status: 409 })));
    await expect(attachDocument('http://api', 'm1', 'd1')).rejects.toThrow('A meeting can have up to 10 documents.');
  });

  it('sends the kind with an upload', async () => {
    const fn = vi.fn(async () => new Response(JSON.stringify({ document: { id: 'd1' } }), { status: 201 }));
    vi.stubGlobal('fetch', fn);
    await uploadDocument('http://api', 'o1', new File(['x'], 'a.md'), 'design');
    expect(fn.mock.calls[0]![0]).toBe('http://api/api/documents?name=a.md&orgId=o1&kind=design');
  });
});
```

(Import `attachDocument`, `uploadDocument` from `../src/api.js`.)

Append to `apps/web/test/DocumentsPanel.test.tsx` (the `doc` constant gains `kind: 'other'`):

```ts
  it('uploads with the chosen kind and changes a document’s kind', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    mockFetch((url, init) => {
      calls.push({ url, init });
      if (init?.method === 'POST') return new Response(JSON.stringify({ document: { ...doc, kind: 'design' } }), { status: 201 });
      if (init?.method === 'PATCH') return new Response(JSON.stringify({ document: { ...doc, kind: 'incident' } }), { status: 200 });
      return new Response(JSON.stringify([doc]), { status: 200 });
    });
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    await screen.findByText('data-policy.md');
    await userEvent.selectOptions(screen.getByLabelText('Kind for new uploads'), 'design');
    await userEvent.upload(screen.getByLabelText(/upload a document/i), new File(['# x'], 'auth.md'));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('&kind=design'))).toBe(true));

    await userEvent.selectOptions(screen.getByLabelText('Kind of data-policy.md'), 'incident');
    const patch = await waitFor(() => calls.find((c) => c.init?.method === 'PATCH')!);
    expect(patch.url).toBe(`http://api/api/documents/d1?orgId=${ORG}`);
    expect(patch.init?.body).toBe(JSON.stringify({ kind: 'incident' }));
  });
```

Append to `apps/web/test/role-controls.test.tsx`:

```ts
  it('disables changing a document’s kind, and says why', async () => {
    signedInAs('viewer');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([
      { id: 'd1', filename: 'a.md', mime: 'text/markdown', bytes: 10, pages: null, passages: 1, uploadedAt: '2026-11-14T10:00:00Z', kind: 'other' },
    ]), { status: 200 })));
    render(<DocumentsPanel apiUrl="http://api" orgId="3f8a1c2e-0000-4000-8000-0000000000aa" />);
    const select = await screen.findByLabelText('Kind of a.md');
    expect(select).toBeDisabled();
    expect(select).toHaveAttribute('title', REASON);
    vi.unstubAllGlobals();
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run (PowerShell): `Set-Location E:\clausetrace-ai\.worktrees\meeting-docs; pnpm vitest run apps/web/test/api.test.ts apps/web/test/DocumentsPanel.test.tsx apps/web/test/role-controls.test.tsx`
Expected: FAIL — `attachDocument` not exported; no kind selects.

- [ ] **Step 3: Implement**

`apps/web/src/api.ts` (import `type DocumentKind` from `@clausetrace/shared`):

```ts
export interface DocumentItem {
  id: string;
  filename: string;
  mime: string;
  bytes: number;
  pages: number | null;
  passages: number;
  uploadedAt: string;
  kind: DocumentKind;
  summary?: string | null;
  /** The opening of the first passage. Present in the list, absent right after an upload. */
  excerpt?: string | null;
}

export async function uploadDocument(
  apiUrl: string,
  orgId: string,
  file: File,
  kind?: DocumentKind,
): Promise<{ document: DocumentItem; created: boolean }> {
  const res = await apiFetch(
    `${apiUrl}/api/documents?name=${encodeURIComponent(file.name)}&orgId=${orgId}${kind ? `&kind=${kind}` : ''}`,
    { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `upload failed: ${res.status}`);
  }
  const { document } = (await res.json()) as { document: DocumentItem };
  return { document, created: res.status === 201 };
}

export async function setDocumentKind(apiUrl: string, orgId: string, id: string, kind: DocumentKind): Promise<DocumentItem> {
  const res = await apiFetch(`${apiUrl}/api/documents/${id}?orgId=${orgId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind }),
  });
  await expectOk(res, 'set document kind');
  return ((await res.json()) as { document: DocumentItem }).document;
}

export interface MeetingDocument {
  id: string;
  filename: string;
  kind: DocumentKind;
  summary: string | null;
  excerpt: string | null;
  uploadedAt: string;
  attachedAt: string;
  attachedBy: string | null;
}

export async function fetchMeetingDocuments(apiUrl: string, meetingId: string): Promise<MeetingDocument[]> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/documents`);
  await expectOk(res, 'fetch meeting documents');
  return (await res.json()) as MeetingDocument[];
}

export async function attachDocument(apiUrl: string, meetingId: string, documentId: string): Promise<MeetingDocument[]> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/documents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentId }),
  });
  const body = (await res.json().catch(() => ({}))) as { documents?: MeetingDocument[]; message?: string; error?: string };
  if (!res.ok || body.documents === undefined) throw new Error(body.message ?? body.error ?? `status ${res.status}`);
  return body.documents;
}

export async function detachDocument(apiUrl: string, meetingId: string, documentId: string): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/documents/${documentId}`, { method: 'DELETE' });
  await expectOk(res, 'detach document');
}
```

`startMeeting`'s `input` type gains `documentIds?: string[]` (the body is already `JSON.stringify(input)`).

`apps/web/src/components/KindSelect.tsx`:

```tsx
import type { JSX } from 'react';
import { DOCUMENT_KINDS, documentKindLabel, type DocumentKind } from '@clausetrace/shared';

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What the team says a document is: the brief and every citation show it. */
export function KindSelect({
  value,
  onChange,
  disabled = false,
  title,
  label,
}: {
  value: DocumentKind;
  onChange: (kind: DocumentKind) => void;
  disabled?: boolean;
  title?: string;
  label: string;
}): JSX.Element {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      title={title}
      onChange={(e) => onChange(e.target.value as DocumentKind)}
      className="rounded-lg border border-edge bg-ink-sunken px-2 py-1 text-[11px] text-fg-mid disabled:opacity-40"
    >
      {DOCUMENT_KINDS.map((k) => (
        <option key={k} value={k}>
          {capital(documentKindLabel(k))}
        </option>
      ))}
    </select>
  );
}
```

`apps/web/src/components/DocumentsPanel.tsx`:
- state `const [uploadKind, setUploadKind] = useState<DocumentKind>('other');`
- next to the upload control, render `<KindSelect label="Kind for new uploads" value={uploadKind} onChange={setUploadKind} disabled={!can.allowed} title={can.allowed ? undefined : can.reason} />`
- in `onChoose`, call `uploadDocument(apiUrl, orgId, file, uploadKind)`
- in each row, beside the filename:

```tsx
<KindSelect
  label={`Kind of ${d.filename}`}
  value={d.kind}
  disabled={!can.allowed}
  title={can.allowed ? undefined : can.reason}
  onChange={(kind) =>
    void setDocumentKind(apiUrl, orgId, d.id, kind)
      .then((updated) => setDocs((list) => list?.map((x) => (x.id === d.id ? { ...x, kind: updated.kind } : x)) ?? null))
      .catch(() => setError('Could not change the kind. Try again.'))
  }
/>
```

- [ ] **Step 4: Run tests to verify they pass**

Run (PowerShell): `Set-Location E:\clausetrace-ai\.worktrees\meeting-docs; pnpm vitest run apps/web/test/api.test.ts apps/web/test/DocumentsPanel.test.tsx apps/web/test/role-controls.test.tsx; pnpm --filter @clausetrace/web typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/api.ts apps/web/src/components/KindSelect.tsx apps/web/src/components/DocumentsPanel.tsx apps/web/test/api.test.ts apps/web/test/DocumentsPanel.test.tsx apps/web/test/role-controls.test.tsx
git commit -m "feat(web): choose a document's kind on upload and change it later" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 10: Web — attach documents from the "Add ClauseTrace to a meeting" form

**Files:**
- Create: `apps/web/src/components/DocumentPicker.tsx`
- Modify: `apps/web/src/components/JoinCall.tsx`, `apps/web/src/Landing.tsx`
- Test: `apps/web/test/DocumentPicker.test.tsx` (create), `apps/web/test/JoinCall.test.tsx` (append)

**Interfaces:**
- Consumes: `fetchDocuments`, `uploadDocument`, `DocumentItem`, `startMeeting` (`documentIds`) (Task 9); `KindSelect` (Task 9); `useCan`.
- Produces:
  - `DocumentPicker({ apiUrl, orgId, selected, onToggle, onUploaded, exclude? }: { apiUrl: string; orgId: string; selected: string[]; onToggle: (id: string) => void; onUploaded: (doc: DocumentItem) => void; exclude?: string[] }): JSX.Element` — checkboxes for the team's documents (minus `exclude`), a kind select and an "Upload and attach" file input; Member+ (disabled with tooltip otherwise)
  - `JoinCall` props gain `documents?: { apiUrl: string; orgId: string }`; `start` input gains `documentIds?: string[]`

- [ ] **Step 1: Write the failing tests**

`apps/web/test/DocumentPicker.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DocumentPicker } from '../src/components/DocumentPicker.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';
const doc = (id: string, filename: string) => ({ id, filename, mime: 'text/markdown', bytes: 10, pages: null, passages: 1, uploadedAt: '2026-11-14T10:00:00Z', kind: 'other' });

beforeEach(() => vi.unstubAllGlobals());

describe('DocumentPicker', () => {
  it('lists the team’s documents to pick, minus ones already attached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([doc('d1', 'auth.md'), doc('d2', 'old.md')]), { status: 200 })));
    const onToggle = vi.fn();
    render(<DocumentPicker apiUrl="http://api" orgId={ORG} selected={[]} onToggle={onToggle} onUploaded={() => {}} exclude={['d2']} />);
    await userEvent.click(await screen.findByLabelText('auth.md'));
    expect(onToggle).toHaveBeenCalledWith('d1');
    expect(screen.queryByLabelText('old.md')).not.toBeInTheDocument();
  });

  it('uploads a new file with its kind and hands it back', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      return init?.method === 'POST'
        ? new Response(JSON.stringify({ document: doc('d9', 'design.md') }), { status: 201 })
        : new Response('[]', { status: 200 });
    }));
    const onUploaded = vi.fn();
    render(<DocumentPicker apiUrl="http://api" orgId={ORG} selected={[]} onToggle={() => {}} onUploaded={onUploaded} />);
    await userEvent.selectOptions(screen.getByLabelText('Kind for the upload'), 'design');
    await userEvent.upload(screen.getByLabelText(/upload and attach/i), new File(['# d'], 'design.md'));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(expect.objectContaining({ id: 'd9' })));
    expect(calls.some((u) => u.endsWith('&kind=design'))).toBe(true);
  });
});
```

Append to `apps/web/test/JoinCall.test.tsx`:

```tsx
  it('sends the picked documents with the meeting', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([
      { id: 'd1', filename: 'auth.md', mime: 'text/markdown', bytes: 10, pages: null, passages: 1, uploadedAt: '2026-11-14T10:00:00Z', kind: 'design' },
    ]), { status: 200 })));
    const start = vi.fn(async () => 'm-1');
    render(<JoinCall start={start} onStarted={() => {}} documents={{ apiUrl: 'http://api', orgId: 'o1' }} />);
    fireEvent.click(await screen.findByLabelText('auth.md'));
    fill('https://meet.google.com/abc-defg-hij');
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({ title: 'Design review', meetingUrl: 'https://meet.google.com/abc-defg-hij', documentIds: ['d1'] }),
    );
    vi.unstubAllGlobals();
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run (PowerShell): `Set-Location E:\clausetrace-ai\.worktrees\meeting-docs; pnpm vitest run apps/web/test/DocumentPicker.test.tsx apps/web/test/JoinCall.test.tsx`
Expected: FAIL — `DocumentPicker` missing; `JoinCall` ignores `documents`.

- [ ] **Step 3: Implement**

`apps/web/src/components/DocumentPicker.tsx`:

```tsx
import { useEffect, useState, type ChangeEvent, type JSX } from 'react';
import { Upload } from 'lucide-react';
import type { DocumentKind } from '@clausetrace/shared';
import { fetchDocuments, uploadDocument, type DocumentItem } from '../api.js';
import { useCan } from '../session.js';
import { KindSelect } from './KindSelect.js';

/** Pick the team's documents for a meeting, or upload one and attach it (spec §4). */
export function DocumentPicker({
  apiUrl,
  orgId,
  selected,
  onToggle,
  onUploaded,
  exclude = [],
}: {
  apiUrl: string;
  orgId: string;
  selected: string[];
  onToggle: (id: string) => void;
  onUploaded: (doc: DocumentItem) => void;
  /** Already attached: not offered again. */
  exclude?: string[];
}): JSX.Element {
  const can = useCan('member');
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [kind, setKind] = useState<DocumentKind>('other');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tip = can.allowed ? undefined : can.reason;

  useEffect(() => {
    let cancelled = false;
    void fetchDocuments(apiUrl, orgId)
      .then((list) => !cancelled && setDocs(list))
      .catch(() => !cancelled && setDocs([]));
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  async function onChoose(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file === undefined) return;
    setBusy(true);
    setError(null);
    try {
      const { document } = await uploadDocument(apiUrl, orgId, file, kind);
      setDocs((list) => [document, ...list.filter((d) => d.id !== document.id)]);
      onUploaded(document);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }

  const offered = docs.filter((d) => !exclude.includes(d.id));
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-[12px] text-fg-faint">Documents for this meeting (optional)</legend>
      {offered.map((d) => (
        <label key={d.id} className="flex items-center gap-2 text-[12px] text-fg-body">
          <input
            type="checkbox"
            aria-label={d.filename}
            checked={selected.includes(d.id)}
            disabled={!can.allowed}
            title={tip}
            onChange={() => onToggle(d.id)}
          />
          {d.filename}
        </label>
      ))}
      <div className="flex items-center gap-2">
        <KindSelect label="Kind for the upload" value={kind} onChange={setKind} disabled={!can.allowed} title={tip} />
        <label className="inline-flex cursor-pointer items-center gap-1 text-[12px] text-signal-info" title={tip}>
          <Upload className="size-3.5" aria-hidden="true" />
          {busy ? 'Uploading…' : 'Upload and attach'}
          <input
            type="file"
            aria-label="Upload and attach"
            className="sr-only"
            accept=".pdf,.docx,.md,.markdown,.txt"
            disabled={!can.allowed || busy}
            onChange={(e) => void onChoose(e)}
          />
        </label>
      </div>
      {error !== null && (
        <p role="alert" className="text-[12px] text-signal-badText">
          {error}
        </p>
      )}
    </fieldset>
  );
}
```

`apps/web/src/components/JoinCall.tsx`:
- props gain `documents?: { apiUrl: string; orgId: string };` and `start`'s input type gains `documentIds?: string[]`
- state `const [documentIds, setDocumentIds] = useState<string[]>([]);`
- in `onSubmit`'s `start({...})` call add `...(documentIds.length > 0 ? { documentIds } : {}),`
- below the title/agenda grid:

```tsx
        {documents !== undefined && (
          <DocumentPicker
            apiUrl={documents.apiUrl}
            orgId={documents.orgId}
            selected={documentIds}
            onToggle={(id) => setDocumentIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))}
            onUploaded={(doc) => setDocumentIds((ids) => (ids.includes(doc.id) ? ids : [...ids, doc.id]))}
          />
        )}
```

`apps/web/src/Landing.tsx` — `<JoinCall ... documents={{ apiUrl, orgId }} />`.

- [ ] **Step 4: Run tests to verify they pass**

Run (PowerShell): `Set-Location E:\clausetrace-ai\.worktrees\meeting-docs; pnpm vitest run apps/web/test/DocumentPicker.test.tsx apps/web/test/JoinCall.test.tsx apps/web/test/Landing.test.tsx apps/web/test/role-controls.test.tsx; pnpm --filter @clausetrace/web typecheck`
Expected: PASS (existing `JoinCall` tests pass no `documents`, so no picker renders and `start` is called as before).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/DocumentPicker.tsx apps/web/src/components/JoinCall.tsx apps/web/src/Landing.tsx apps/web/test/DocumentPicker.test.tsx apps/web/test/JoinCall.test.tsx
git commit -m "feat(web): pick or upload documents when adding ClauseTrace to a meeting" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 11: Web — attached documents on the live page, and kind in every citation

**Files:**
- Create: `apps/web/src/components/MeetingDocuments.tsx`
- Modify: `apps/web/src/views/MeetingView.tsx`, `apps/web/src/panels/Contradictions.tsx`, `apps/web/src/panels/BriefCard.tsx`, `apps/web/src/panels/Recommendations.tsx`
- Test: `apps/web/test/MeetingDocuments.test.tsx` (create), `apps/web/test/Contradictions.test.tsx`, `apps/web/test/BriefCard.test.tsx`, `apps/web/test/Recommendations.test.tsx` (append one test each)

**Interfaces:**
- Consumes: `fetchMeetingDocuments`, `attachDocument`, `detachDocument`, `MeetingDocument` (Task 9); `DocumentPicker` (Task 10); `citationLabel`, `documentKindLabel` (Task 1); `previous.docKind`, `BriefSource.docKind`, `Recommendation.cites` (Task 1).
- Produces: `MeetingDocuments({ apiUrl, orgId, meetingId }: { apiUrl: string; orgId: string; meetingId: string }): JSX.Element`

- [ ] **Step 1: Write the failing tests**

`apps/web/test/MeetingDocuments.test.tsx`:

```tsx
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSession } from '../src/session.js';
import { MeetingDocuments } from '../src/components/MeetingDocuments.js';

const attached = { id: 'd1', filename: 'auth.md', kind: 'design', summary: 'Tokens last 15 minutes.', excerpt: null, uploadedAt: '2026-11-14T10:00:00Z', attachedAt: '2026-12-03T09:00:00Z', attachedBy: null };
const teamDoc = { id: 'd2', filename: 'runbook.md', mime: 'text/markdown', bytes: 10, pages: null, passages: 1, uploadedAt: '2026-11-14T10:00:00Z', kind: 'runbook' };

afterEach(() => {
  vi.unstubAllGlobals();
  useSession.setState({ status: 'open', role: null });
});

describe('MeetingDocuments', () => {
  it('shows attached documents with their kind and summary, and attaches another', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/api/meetings/m1/documents') && init?.method === 'POST') {
        return new Response(JSON.stringify({ documents: [attached, { ...teamDoc, summary: null, excerpt: null, attachedAt: '', attachedBy: null }] }), { status: 201 });
      }
      if (url.endsWith('/api/meetings/m1/documents')) return new Response(JSON.stringify([attached]), { status: 200 });
      return new Response(JSON.stringify([teamDoc]), { status: 200 });
    }));
    render(<MeetingDocuments apiUrl="http://api" orgId="o1" meetingId="m1" />);
    expect(await screen.findByText('auth.md')).toBeInTheDocument();
    expect(screen.getByText('Design doc')).toBeInTheDocument();
    expect(screen.getByText('Tokens last 15 minutes.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /attach a document/i }));
    await userEvent.click(await screen.findByLabelText('runbook.md'));
    await waitFor(() => expect(screen.getByText('runbook.md', { selector: 'span' })).toBeInTheDocument());
    expect(calls.find((c) => c.init?.method === 'POST')!.init?.body).toBe(JSON.stringify({ documentId: 'd2' }));
  });

  it('disables attaching and detaching for a Viewer, with the reason', async () => {
    useSession.setState({ status: 'user', role: 'viewer' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([attached]), { status: 200 })));
    render(<MeetingDocuments apiUrl="http://api" orgId="o1" meetingId="m1" />);
    await screen.findByText('auth.md');
    const attach = screen.getByRole('button', { name: /attach a document/i });
    expect(attach).toBeDisabled();
    expect(attach).toHaveAttribute('title', "Your role (Viewer) can't do this. Ask an Admin.");
    expect(screen.getByRole('button', { name: /detach auth.md/i })).toBeDisabled();
  });
});
```

Append to `apps/web/test/Contradictions.test.tsx` (use its existing store-seeding pattern to put one contradiction in `useMeetingStore`):

```tsx
  it('names the document’s kind and section', () => {
    // seed one contradiction whose previous is { kind: 'document', title: 'auth.md · Tokens', locator: 'Tokens', excerpt: 'Access tokens last 15 minutes.', docKind: 'design', ... }
    render(<Contradictions />);
    expect(screen.getByText('design doc · Tokens')).toBeInTheDocument();
  });
```

(Write the seeding with the same helper the file already uses for its document-conflict test, changing only `docKind: 'design'`.)

Append to `apps/web/test/BriefCard.test.tsx`:

```tsx
  it('cites an attached document by its kind', () => {
    const brief = {
      topic: 'Auth', headline: 'Tokens are changing.', openQuestions: [], notCovered: [], suggestedAgenda: [], generatedBy: 'llm' as const,
      points: [{ text: 'The design doc sets 15-minute tokens.', sources: [1] }],
      sources: [{ n: 1, kind: 'document' as const, title: 'auth.md', date: '2026-11-20', meetingId: null, docKind: 'design' as const }],
    };
    render(<BriefCard brief={brief} hasAgenda onUseAgenda={async () => {}} />);
    expect(screen.getByText('design doc · auth.md')).toBeInTheDocument();
  });
```

Append to `apps/web/test/Recommendations.test.tsx` (seed the store's recommendations the way the file already does):

```tsx
  it('shows which document passage a suggestion rests on', () => {
    // seed one advice recommendation with cites: { docId: 'k1', label: 'design doc · Tokens' }
    render(<Recommendations onAddAgenda={async () => {}} />);
    expect(screen.getByText('From design doc · Tokens')).toBeInTheDocument();
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run (PowerShell): `Set-Location E:\clausetrace-ai\.worktrees\meeting-docs; pnpm vitest run apps/web/test/MeetingDocuments.test.tsx apps/web/test/Contradictions.test.tsx apps/web/test/BriefCard.test.tsx apps/web/test/Recommendations.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

`apps/web/src/components/MeetingDocuments.tsx`:

```tsx
import { useEffect, useState, type JSX } from 'react';
import { FileText, X } from 'lucide-react';
import { documentKindLabel } from '@clausetrace/shared';
import { attachDocument, detachDocument, fetchMeetingDocuments, type MeetingDocument } from '../api.js';
import { useCan } from '../session.js';
import { DocumentPicker } from './DocumentPicker.js';

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What this meeting was given to read: the brief, conflict checks and suggestions use it (spec §4). */
export function MeetingDocuments({ apiUrl, orgId, meetingId }: { apiUrl: string; orgId: string; meetingId: string }): JSX.Element | null {
  const can = useCan('member');
  const tip = can.allowed ? undefined : can.reason;
  const [docs, setDocs] = useState<MeetingDocument[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchMeetingDocuments(apiUrl, meetingId)
      .then((list) => !cancelled && setDocs(list))
      .catch(() => !cancelled && setDocs([]));
    return () => {
      cancelled = true;
    };
  }, [apiUrl, meetingId]);

  const attach = (id: string): void => {
    setError(null);
    void attachDocument(apiUrl, meetingId, id)
      .then((list) => {
        setDocs(list);
        setPicking(false);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not attach it.'));
  };

  if (docs === null) return null;
  return (
    <section aria-label="Meeting documents" className="flex flex-col gap-2 rounded-2xl border border-edge bg-ink-panel px-4 py-3">
      <div className="flex items-center justify-between">
        <h2 className="text-[11px] font-semibold uppercase tracking-label text-fg-faint">Documents</h2>
        <button
          type="button"
          disabled={!can.allowed}
          title={tip}
          onClick={() => setPicking((p) => !p)}
          className="text-[11px] text-signal-info hover:underline disabled:opacity-40"
        >
          Attach a document
        </button>
      </div>
      {docs.length === 0 && <p className="text-[12px] text-fg-faint">None attached.</p>}
      {docs.map((d) => (
        <article key={d.id} className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2 text-[12.5px] text-fg-body">
            <FileText className="size-3.5 flex-none text-fg-faint" aria-hidden="true" />
            <span>{d.filename}</span>
            <span className="rounded-full bg-ink-chip px-1.5 text-[10.5px] text-fg-mid">{capital(documentKindLabel(d.kind))}</span>
            <button
              type="button"
              aria-label={`Detach ${d.filename}`}
              disabled={!can.allowed}
              title={tip}
              onClick={() => void detachDocument(apiUrl, meetingId, d.id).then(() => setDocs((l) => l?.filter((x) => x.id !== d.id) ?? null))}
              className="ml-auto text-fg-faint hover:text-fg-mid disabled:opacity-40"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
          {(d.summary ?? d.excerpt) && <p className="text-[11.5px] text-fg-mid">{d.summary ?? d.excerpt}</p>}
        </article>
      ))}
      {picking && (
        <DocumentPicker
          apiUrl={apiUrl}
          orgId={orgId}
          selected={[]}
          exclude={docs.map((d) => d.id)}
          onToggle={attach}
          onUploaded={(doc) => attach(doc.id)}
        />
      )}
      {error !== null && (
        <p role="alert" className="text-[12px] text-signal-badText">
          {error}
        </p>
      )}
    </section>
  );
}
```

`apps/web/src/views/MeetingView.tsx` — in the copilot column, directly above `{brief !== null && (<BriefCard …/>)}`:

```tsx
            {orgId !== undefined && <MeetingDocuments apiUrl={apiUrl} orgId={orgId} meetingId={meetingId} />}
```

(`orgId` is already in scope where `AskBox` uses it; import `MeetingDocuments`.)

`apps/web/src/panels/Contradictions.tsx` — inside the document branch, after the blockquote, add (import `citationLabel`):

```tsx
              <p className="text-[11px] text-fg-faint">{citationLabel(c.previous.docKind, c.previous.locator)}</p>
```

and change the header text to `your ${c.previous.docKind ? documentKindLabel(c.previous.docKind) : 'document'} ${c.previous.title}`.

`apps/web/src/panels/BriefCard.tsx` — in the source line:

```tsx
                      <span key={n} className="text-[11px] text-fg-faint">
                        {s.kind === 'document' ? `${documentKindLabel(s.docKind ?? 'other')} · ${s.title}` : `${s.title} · ${s.date}`}
                      </span>
```

`apps/web/src/panels/Recommendations.tsx` — `Card` gains an optional `cites?: string` prop rendered under the text:

```tsx
      {cites !== undefined && <p className="text-[11px] text-fg-faint">From {cites}</p>}
```

and the advice card call site passes `{...(r.cites ? { cites: r.cites.label } : {})}`.

- [ ] **Step 4: Run tests to verify they pass**

Run (PowerShell): `Set-Location E:\clausetrace-ai\.worktrees\meeting-docs; pnpm vitest run apps/web; pnpm --filter @clausetrace/web typecheck`
Expected: PASS (whole web suite).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/MeetingDocuments.tsx apps/web/src/views/MeetingView.tsx apps/web/src/panels/Contradictions.tsx apps/web/src/panels/BriefCard.tsx apps/web/src/panels/Recommendations.tsx apps/web/test/MeetingDocuments.test.tsx apps/web/test/Contradictions.test.tsx apps/web/test/BriefCard.test.tsx apps/web/test/Recommendations.test.tsx
git commit -m "feat(web): attach documents on the live page; conflicts, brief and suggestions cite 'design doc · section'" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 12: Re-run the Call 1 replay with an attached design doc

**Files:**
- Create: `fixtures/eval-v2/call1/design-doc.md`
- Modify: `scripts/eval-call.mjs` (`--doc <file>`)
- Modify: `docs/results.md` (record the numbers)

**Interfaces:**
- Consumes (from the built `apps/api/dist`): `pipeline/notes-documents.js` (`createPassageSelector`, `MAX_PASSAGES`), `pipeline/contradict.js` (`createContradictionChecker`, `DOCUMENT_MIN_SIMILARITY`, `DOCUMENT_CANDIDATES`), `documents/parse.js` (`toBlocks`), `documents/split.js` (`splitPassages`), `db/glossary.js` (`NOT_VOCABULARY`); `@clausetrace/embed` `loadEmbedder`; `@clausetrace/extract` `extractEntities`.
- Produces: `node --env-file=.env scripts/eval-call.mjs --doc fixtures/eval-v2/call1/design-doc.md [--json]` prints, in addition to today's report: `doc terms: N (in repair dictionary)`, `passages sent: k`, and `conflicts: n` with one line per conflict (`relation · citation · decision`).

- [ ] **Step 1: Write the design-doc fixture**

`fixtures/eval-v2/call1/design-doc.md` — an earlier design the Call 1 decisions partly revise (so the checker has real updates to find):

```markdown
# Auth and API performance design (v1, October)

## Tokens
The API issues JWT access tokens that expire after 900 seconds (15 minutes). Refresh tokens are valid for 7 days and are rotated on every use. A revoked refresh token is rejected by the auth service immediately. We chose short-lived access tokens so a leaked token is useful for minutes, not hours. Signing keys rotate monthly and both keys are accepted for one day after a rotation.

## Datastore
We store users, sessions and orders in Postgres. MongoDB was evaluated and rejected because orders need transactions across tables. Slow queries on the orders table must be fixed with indexes before any cache is added. The orders listing filters by user_id and sorts by created_at.

## Caching
Responses for the orders listing may be cached in Redis with a TTL of 300 seconds. Cache keys include the user id. The cache is invalidated when an order changes state.

## Infrastructure and release
The API runs on a single t3.medium EC2 instance behind Nginx. Errors are reported to Sentry and deploys run from GitHub Actions. Payments go through Razorpay; a 502 from the Razorpay webhook must be retried with backoff. Releases ship on Mondays; v2.4 is planned for the first Monday after the auth changes are reviewed. The p95 latency target for the orders listing is 500 milliseconds.
```

- [ ] **Step 2: Add `--doc` to the replay**

In `scripts/eval-call.mjs`, after the existing `const keyterms = await loadKeyterms();` line, add:

```js
// --doc <file>: the meeting has this document attached (spec §4). Its terms join the
// repair dictionary (the replay's stand-in for keyterms), its passages feed the notes
// call, and the final decisions are checked against it, as the live api does.
const docPath = argv.includes('--doc') ? join(ROOT, argv[argv.indexOf('--doc') + 1]) : null;
let docPassages = [];
let docTerms = [];
let embedder = null;
if (docPath !== null) {
  const { toBlocks } = await api('documents/parse.js');
  const { splitPassages } = await api('documents/split.js');
  const { NOT_VOCABULARY } = await api('db/glossary.js');
  const { loadEmbedder } = await pkg('embed');
  embedder = await loadEmbedder();
  const { blocks } = await toBlocks('markdown', new Uint8Array(await readFile(docPath)));
  const name = docPath.split(/[\\/]/).pop();
  for (const [i, p] of splitPassages(blocks).entries()) {
    docPassages.push({ passageId: `doc-${i}`, documentId: 'doc', filename: name, kind: 'design', locator: p.locator, text: p.text, embedding: await embedder.embed(p.text) });
  }
  const counts = new Map();
  for (const p of docPassages) {
    for (const e of extractEntities(p.text)) {
      if (NOT_VOCABULARY.includes(e.type)) continue;
      counts.set(e.canonicalValue, (counts.get(e.canonicalValue) ?? 0) + 1);
    }
  }
  docTerms = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([t]) => t);
}
const cosine = (a, b) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
};
const nearestDoc = async (embedding, limit) =>
  docPassages
    .map(({ embedding: e, ...p }) => ({ ...p, score: cosine(embedding, e) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
// Stage 3's team terms first, then the built-in keyterms, then the document's terms.
const dictionary = [...teamTerms, ...keyterms, ...docTerms];
```

Stage 3 made the repair line `text: repair(l.text, [...teamTerms, ...keyterms], teamRules),`. Change it to `text: repair(l.text, dictionary, teamRules),`. Put the `--doc` block after Stage 3's glossary block, because it reads `teamTerms`.

In `createNotesEngine({...})`, add:

```js
  ...(docPath !== null
    ? (() => {
        const { createPassageSelector, MAX_PASSAGES } = notesDocuments;
        const selector = createPassageSelector({ embed: (t) => embedder.embed(t), nearest: (e) => nearestDoc(e, MAX_PASSAGES) });
        return {
          documents: {
            passages: async (q) => {
              const out = await selector.passages(q);
              passagesSent = Math.max(passagesSent, out.length);
              return out;
            },
          },
        };
      })()
    : {}),
```

with, before the engine is created:

```js
const notesDocuments = docPath !== null ? await api('pipeline/notes-documents.js') : null;
let passagesSent = 0;
```

After `await engine.closePass(lines);`, run the real checker against the document:

```js
const conflicts = [];
if (docPath !== null) {
  const { createContradictionChecker, DOCUMENT_MIN_SIMILARITY, DOCUMENT_CANDIDATES } = await api('pipeline/contradict.js');
  const { citationLabel } = await pkg('shared');
  const checker = createContradictionChecker({
    meetingId: MID,
    llm,
    similarDecisions: async () => [],
    similarDocuments: async (text) =>
      (await nearestDoc(await embedder.embed(text), DOCUMENT_CANDIDATES * 2))
        .filter((p) => p.score >= DOCUMENT_MIN_SIMILARITY)
        .map((p) => ({
          docId: p.passageId, title: `${p.filename} · ${p.locator}`, resolution: '', rootCause: p.locator, context: p.text,
          source: 'DOCUMENT', sourceUrl: null, meetingId: null, createdAt: transcript.meetingDate, score: p.score,
          signals: { entity: null, lexical: null, semantic: p.score }, documentKind: p.kind,
        })),
    emit: (e) => conflicts.push(`${e.relation} · ${citationLabel(e.previous.docKind, e.previous.locator)} · ${e.decision}`),
    onError: (err) => errors.push(String(err?.message ?? err)),
  });
  await checker.check(notes);
}
```

Report it: in the `--json` branch add `doc: docPath ? { terms: docTerms, passagesSent, conflicts } : null` to the object; in the text branch, after the entities lines:

```js
  if (docPath !== null) {
    console.log(`\ndoc: ${docTerms.length} terms in the repair dictionary (${docTerms.join(', ')}); up to ${passagesSent} passages sent per notes call`);
    console.log(`conflicts: ${conflicts.length}`);
    for (const c of conflicts) console.log(`  ${c}`);
  }
```

Also update the usage comment at the top: `node --env-file=.env scripts/eval-call.mjs [--fixture fixtures/eval-v2/call1] [--doc fixtures/eval-v2/call1/design-doc.md] [--json]`. Stage 3's `--glossary` line stays, and the two flags combine.

- [ ] **Step 3: Build and run both replays**

Run:

```
pnpm -r --filter "./packages/*" --filter "./apps/*" build
node --env-file=.env scripts/eval-call.mjs --json > $env:TEMP\call1-base.json
node --env-file=.env scripts/eval-call.mjs --doc fixtures/eval-v2/call1/design-doc.md --json > $env:TEMP\call1-doc.json
```

Both commands should also pass Stage 3's `--glossary fixtures/eval-v2/call1/glossary.json`, so that the document is the only difference between them.

Expected: both exit 0. With the doc: `doc.terms` includes Razorpay, Nginx, Sentry, t3.medium (or their canonical forms); `doc.passagesSent` between 1 and 3; `doc.conflicts` contains at least one `updates · design doc · Tokens · …` line (Call 1 sets 1-hour access / 30-day refresh tokens against the doc's 15 minutes / 7 days) and likely one for the Redis TTL (60 s vs 300 s). Decision, action-item and owner recall must not drop by more than one item against the base run; if they do, the passage block is distracting the notes model — stop and report before continuing.

Without a `GROQ_API_KEY` the script prints "skipped" and exits 0; then run it on a machine with the key before merging.

- [ ] **Step 4: Record the numbers**

Append to `docs/results.md` a section:

```markdown
## Call 1 replay with an attached design doc (Stage 4, 2026-12-xx)

`node --env-file=.env scripts/eval-call.mjs --glossary fixtures/eval-v2/call1/glossary.json [--doc fixtures/eval-v2/call1/design-doc.md]`, model <model from the run>.

| | base | + design doc |
|---|---|---|
| decisions recall (final) | <base.final.decisions.recall> | <doc.final.decisions.recall> |
| action items recall (final) | … | … |
| owners accuracy | … | … |
| checklist terms in repaired transcript | <base.final.entities.presentAfterRepair> | <doc.final.entities.presentAfterRepair> |
| conflicts found | n/a (no document) | <doc.doc.conflicts.length> |

Conflicts with the doc: <one line each from doc.doc.conflicts>.
```

Fill every cell from the two JSON files (no estimates).

- [ ] **Step 5: Commit**

```bash
git add fixtures/eval-v2/call1/design-doc.md scripts/eval-call.mjs docs/results.md
git commit -m "eval: Call 1 replay with an attached design doc: terms, passages and conflicts" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 13: Docs, full suite, and the branch check

**Files:**
- Modify: `docs/deploy.md`, `README.md`

**Interfaces:**
- Consumes: everything above.
- Produces: operator and user notes.

- [ ] **Step 1: Write the docs**

`docs/deploy.md` — under the update steps (after Stage 1's "back up before updating"):

```markdown
### Meeting documents (Stage 4)

- Migration `021_meeting_documents.sql` runs on api start, like every migration. It only adds: `documents.kind` (default `other`), `documents.summary`, and the `meeting_documents` table. No backfill is needed; existing documents show as "Document" until someone sets a kind.
- No new environment variables. Summaries use the same model chain as notes (`GROQ_API_KEY`, then `LLM_FALLBACK_*`, then `OLLAMA_BASE_URL`); with no model configured, documents are attached without a summary and the brief shows their opening instead.
- Each document is summarized once, on first attach (one model call). A failed call is retried on the next attach or brief.
```

`README.md` — in the feature list:

```markdown
- **Documents attached to a meeting.** Pick or upload documents when adding ClauseTrace to a call, or on the live page. Each gets a 120-word summary for the brief (incident reports and design docs first), conflict checks look at them first, their terms tune transcription, and suggestions cite them by kind ("design doc · section 3").
```

- [ ] **Step 2: Run the whole suite and typecheck**

Run (PowerShell):

```
Set-Location E:\clausetrace-ai\.worktrees\meeting-docs
docker compose up -d
pnpm -r --filter "./packages/*" --filter "./apps/*" build
pnpm vitest run
pnpm -r typecheck
```

Expected: all tests PASS, no type errors. In particular `apps/api/test/accounts/role-matrix.test.ts` shows the four new rows × four roles, and `apps/api/test/eval` (offline Call 1 fixture) is unchanged.

- [ ] **Step 3: Commit**

```bash
git add docs/deploy.md README.md
git commit -m "docs: meeting documents (migration 021, summaries, no new env)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review

- **Spec coverage.** Data (Task 1, 2). Attach from the form (Tasks 3, 10) and live page (Tasks 3, 11). One-call cached summary (Task 4). Brief, incident and design first (Task 5). Attached documents first in conflicts (Task 6). ≤ 3 passages / ≤ 600 characters, no extra live LLM calls, citable by suggestions (Task 8). Attached terms in keyterms (Task 7). Kind in citations (Tasks 1, 6, 8, 11). Role-matrix cells: upload/delete (existing rows), attach, detach, kind edit (Member+, Viewer 403) and read attached (every role), cross-team 404 (Task 3); web disabled-with-tooltip (Tasks 9, 11). Testing section: "attached-document priority in conflicts" (Task 6), Call 1 replay with an attached design doc (Task 12).
- **Placeholders.** The only fill-ins are the measured numbers in `docs/results.md` (Task 12, Step 4), which can only come from the run; three web tests reuse each file's existing store-seeding helper, named in the step.
- **Type consistency.** `PassageCandidate` (Task 8, `db/meeting-documents.ts`) is consumed by `rankPassages`/`pickPassages`/`createPassageSelector` and the replay; `CitedPassage.docId` is the passage id, matching `previous.docId` and `cites.docId`; `AttachedDocument` (Task 2) is used by the brief (Task 5) and mirrored by the web `MeetingDocument` (Task 9); `nearestPassages(…, opts)` (Task 6) keeps its old 4-argument form; Task 7 extends Stage 3's `meetingKeyterms(pool, { orgId, meetingId, agenda? })` in `db/glossary.ts` and keeps its signature. It uses Stage 3's `acceptedTerms`, `agendaTerms`, `capKeyterms` (`@clausetrace/nlp`) and `addTerm` (in the tests). No `meeting-keyterms.ts` or `KEYTERM_CAP` exists. The passages block (Task 8) sits beside Stage 3's `spellingReference()`; it does not replace it.

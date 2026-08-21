# ClauseTrace AI — Phase 5a: Closure and the post-mortem (design addendum)

> **This is an addendum, not a replacement.** The closure flow is specified in
> [the design specification](2026-08-09-clausetrace-design.md) §5.5, the tables in
> §4.5, the corpus surface in §4.1, and the socket contract in §5.3. Recorded here are
> the decisions those sections do not make.

**Predecessors:** Phases 1–4 (PRs #13 → #37).

## Scope

Phase 5 as §10 defines it is four independent subsystems. This addendum covers the
first only:

| Sub-project | Status |
|---|---|
| **5a — Closure and the post-mortem** | This document |
| 5b — Auth and tenancy (Supabase Auth, restricted role, RLS `FORCE`) | Later |
| 5c — Degradation ladder, Ollama and faster-whisper adapters | Later |
| 5d — State transitions, interactive stepper, `stateSuggester` | Later |

5a delivers acceptance criteria 5 and 6: every closed incident produces a persisted,
retrievable post-mortem — including when the LLM provider is unavailable — and a
closed incident's post-mortem is retrievable as a match by a subsequent incident.

## Decision 1 — the job is durable, not fire-and-forget

Closure enqueues onto a Redis stream that the api consumes with a consumer group.
`POST /api/incidents/:id/close` keeps returning immediately with `mttrSeconds`.

The guarantee being made is 100% documentation coverage. An api that restarts while
generating must not lose the post-mortem, which rules out an in-process promise. At
least once delivery is safe because `postmortems.incident_id` is unique: a redelivered
job finds the work already done and acks.

## Decision 2 — the template fallback is a path, not an error handler

The generator falls back to the deterministic template when **any** of these happen:

- no API key is configured
- the provider refuses on quota or rate limit
- the request fails in transport
- the reply fails schema validation, after one repair retry

Coverage is the guarantee; eloquence is not. `generated_by` records `'llm'` or
`'template_fallback'` so evaluation can separate them, and so a reader knows which
they are looking at.

The template assembles from the same inputs as the LLM — transcript, entities,
matches — and is therefore never absent, which is what converts "100% documentation
coverage" from an aspiration into a property of the system.

## Decision 3 — the post-mortem carries its own `symptoms`

§4.5's `postmortems` table has `summary`, `root_cause` and `resolution`, but
`knowledge_docs` needs `symptoms`. Using the summary would put the problem and the fix
in one embedding — exactly the blurring §4.2 splits chunks to avoid — and
incident-derived documents would retrieve worse than mined ones.

So the generator produces `symptoms` explicitly, describing only what was observed
while the incident was live, and migration 006 stores it. Retrieval then matches
symptoms against symptoms, on both sides of the corpus.

## Decision 4 — one transaction, or nothing

Embedding runs first, because it is a local model call rather than SQL. Then a single
transaction writes:

1. `postmortems`
2. `knowledge_docs` — `source = 'INCIDENT'`, `org_id = incident.org_id`
3. `knowledge_chunks` with their embeddings
4. `doc_entities`, then an IDF refresh

A closed incident is therefore retrievable by the next one or not stored at all. The
state worth preventing is a post-mortem that exists but cannot be found, because
nothing downstream would report it.

Two details:

- **Tenancy inverts for incident documents.** The mined corpus is globally readable at
  `org_id IS NULL`; an incident-derived document carries its incident's `org_id` and
  stays private to that organisation.
- **`source_url` is unique and drives upsert**, so incident documents get
  `incident://<incident-id>`. Synthetic, but honest provenance that keeps the
  constraint working and makes the origin legible in a search result.

## Decision 5 — model

`openai/gpt-oss-120b`, one call per incident. §5.5 names Groq 70B; that model id has
been retired, as `llama-3.3-70b-versatile` was mid-project. The id stays in
`GROQ_POSTMORTEM_MODEL`.

One call per incident is affordable on the free tier — unlike per-segment extraction,
which is why Phase 4 runs regex live. It does share the daily budget with corpus
mining, so a day spent mining is a day without generated post-mortems; the template
covers that.

## Components

| File | Responsibility |
|---|---|
| `db/migrations/006_postmortems.sql` | `postmortems` per §4.5, plus `symptoms` |
| `packages/nlp/src/postmortem/assemble.ts` | Transcript + entities + matches → generator input |
| `packages/nlp/src/postmortem/template.ts` | Deterministic post-mortem from the same input |
| `packages/nlp/src/postmortem/groq.ts` | `GroqPostmortemGenerator`, Zod-constrained, one repair retry |
| `packages/nlp/src/postmortem/port.ts` | `PostmortemGenerator`, `PostmortemInput`, `Postmortem` |
| `packages/bus/src/postmortem.ts` | The closure job stream: publish, consume, ack |
| `apps/api/src/db/postmortems.ts` | The closure transaction |
| `apps/api/src/pipeline/closure.ts` | Consume job → assemble → generate → embed → write → emit |
| `apps/api/src/index.ts` | Enqueue on close; start the closure consumer |

The generator and template live in `packages/nlp` for the same reason the extractors
do: Phase 6's eval harness scores them directly, without standing up a server.

## Testing

- The template is tested with no provider configured at all, and asserted to produce
  every required field from a minimal input — a post-mortem with an empty resolution
  is not coverage.
- The Groq generator runs against a fake chat-completions server: valid reply, invalid
  reply then valid repair, invalid twice (falls back), 429 (falls back), transport
  failure (falls back).
- The closure transaction is tested against real Postgres, including the case where
  the same job is delivered twice.
- **The compounding claim gets its own end-to-end test**: close an incident, then
  search, and find its post-mortem among the matches. That is acceptance criterion 6,
  and it should fail loudly if the write-back ever breaks.

## Definition of Done

- [ ] Closing an incident produces a persisted post-mortem, with or without a provider
- [ ] `generated_by` distinguishes the LLM path from the template path
- [ ] The post-mortem is written to `knowledge_docs` in the same transaction, with the
      incident's `org_id` and an `incident://` provenance url
- [ ] A subsequent search retrieves it — asserted end to end
- [ ] Redelivery of a closure job produces exactly one post-mortem
- [ ] `postmortem:ready` reaches the browser
- [ ] `pnpm test` and `pnpm e2e` green; no test requires a credential

## Out of scope

The post-mortem viewer route and Markdown export (Phase 7), `state_transitions` in the
assembled input (it arrives with 5d), auth and RLS `FORCE` (5b), and the wider
degradation ladder (5c).

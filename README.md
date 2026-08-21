# ClauseTrace AI

Real-time incident War Room copilot. Ingests live audio from an incident call, transcribes it, extracts technical entities, retrieves similar past incidents from a cross-incident memory store, streams everything to a dashboard, and on closure generates a structured post-mortem that becomes retrievable memory for the next incident.

> **Status:** Phase 1 (walking skeleton, [PR #13](https://github.com/ArnavvDeora/clausetrace-ai/pull/13)) and Phase 2 (real ingestion — Discord voice plus Deepgram streaming ASR, [PR #26](https://github.com/ArnavvDeora/clausetrace-ai/pull/26)) are merged and green in CI. Phase 3 — cross-incident memory and retrieval — is next. The Fly.io deployment is stale and needs a redeploy.

## Documents

| Document | What it is |
|---|---|
| [Design specification](docs/superpowers/specs/2026-08-09-clausetrace-design.md) | **Authoritative.** Architecture, DDL, retrieval algorithm, data flow, security, evaluation methodology, 12-week delivery plan, decision log. |
| [Backend PRD v2](docs/prd/backend-prd-v2.md) | Product requirements for the pipeline and API. |
| [Frontend PRD v2](docs/prd/frontend-prd-v2.md) | Product requirements for the dashboard. |
| [Phase 1 plan](docs/superpowers/plans/2026-08-09-phase1-walking-skeleton.md) | 12 TDD tasks building the deployed walking skeleton. |
| [Phase 2 plan](docs/superpowers/plans/2026-08-10-phase2-real-ingestion.md) | 12 TDD tasks replacing the WAV replay and stub ASR with Discord voice and Deepgram. |
| [Phase 3 design addendum](docs/superpowers/specs/2026-08-20-phase3-memory-design.md) | The four Phase 3 decisions the design spec does not make. |
| [Phase 3 plan](docs/superpowers/plans/2026-08-20-phase3-memory.md) | 12 TDD tasks building the corpus, the embedder and hybrid retrieval. |

Where the PRDs and the design spec disagree, the design spec wins.

## Architecture

Two Node/TypeScript processes. `ingest-worker` is stateful and holds live audio connections; `api` is stateless and horizontally scalable. A durable Redis Stream sits between them, which is what makes reconnect replay and zero-loss documentation possible.

```
Discord voice / WAV replay
        │  per-speaker PCM
        ▼
   ingest-worker ──▶ Redis Stream ──▶ api ──▶ Socket.io ──▶ dashboard
                     (durable,          │
                      replayable)       ▼
                              Postgres + pgvector
                              Groq (NER, post-mortem)
```

**Stack:** TypeScript · Node 20 · pnpm workspaces · Express · Socket.io · Redis Streams · Supabase Postgres + pgvector · Deepgram (ASR) · Groq (LLM) · local ONNX embeddings · React + Vite + Tailwind + Zustand · Fly.io + Vercel.

Every external provider sits behind an interface with a working local implementation — `WavReplaySource`, `FasterWhisperTranscriber`, `OllamaProvider` — so the system runs end-to-end with no incident content leaving the deployment.

## Phase 1 — The Spine

A deployed end-to-end loop before any real ML lands: a WAV file replays through the worker, produces transcript segments, flows through the stream, is persisted idempotently, and renders live in a browser — with `seq`-based reconnect replay verified by Playwright.

The ordering principle is deliberate: **the thinnest end-to-end loop is deployed in week 1 and never allowed to break.** Every later phase thickens a module inside a spine that already works.

Subsequent phases (real ingestion, memory, NLP, closure, evaluation, study) are listed at the end of the Phase 1 plan.

## Development

```bash
pnpm install
pnpm db:up      # Postgres (pgvector) + Redis via Docker
pnpm models     # download the local ONNX embedding model into models/
pnpm test
```

## Memory and retrieval

The corpus of public post-mortems is mined once and committed as structured JSON —
summaries and source links, never verbatim article text — then seeded into Postgres:

```bash
pnpm sources                       # rebuild the url list from danluu/post-mortems (optional)
GROQ_API_KEY=... pnpm mine         # fixtures/corpus-sources.json -> fixtures/corpus/*.json
pnpm seed:corpus                   # -> knowledge_docs, embedded chunks, entities, IDF
```

**On Groq's free tier**, the daily token budget will stop a full run part way through.
That is expected and harmless: mining is incremental, so running `pnpm mine` again
after the window resets picks up where it stopped. Exit code 3 means "quota reached,
run me again"; the output reports how much of the corpus exists so far.

Each request sends the first `CORPUS_MAX_CHARS` characters of an article — 6000 by
default, roughly 1.5k tokens. `pnpm mine --limit 50` caps a single session.

The model is `GROQ_MODEL`, defaulting to `openai/gpt-oss-120b`. **Groq retires model
ids without warning**; when that happens every request answers 404 and the run stops
with exit code 4 rather than recording one failure per url. List what your key can
reach with:

```bash
curl -s https://api.groq.com/openai/v1/models   -H "Authorization: Bearer $GROQ_API_KEY" | jq -r '.data[].id'
```

Requests are paced 15 s apart, because the binding free-tier limit is tokens per
minute (~8k) rather than requests per minute.

`pnpm sources` fetches the public index, drops aggregators, essays and non-software
failures, and keeps only URLs that still resolve to a real article — a dead link
costs a Groq call during mining and yields nothing.

Mining is incremental: an already-mined URL is skipped unless `--force`, so a run
interrupted by a rate limit resumes rather than restarting. `POST /api/search` then
takes a situation summary plus an entity set and returns ranked matches, each carrying
the per-signal contributions that produced its score.

## Live verification (needs credentials)

Everything in CI runs against fakes — no test requires a network credential. To verify the real services:

```bash
cp .env.example .env    # fill in DEEPGRAM_API_KEY
pnpm -r build
node scripts/live-check.mjs path/to/real-speech.wav
```

The committed fixture is **silence**, so it returns zero segments and exits 1 — supply a WAV of real speech (16 kHz, 16-bit, mono).

For Discord, additionally set `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID`, invite the bot with the **Connect** and **Speak** voice permissions plus **Send Messages**, then run the worker with `AUDIO_SOURCE=discord ASR_PROVIDER=deepgram`.

## Team

Aditi Kapil · Arnav Deora · Naman Sangar · Kumar Kashish · Hardik Kumar

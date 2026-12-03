# ClauseTrace AI

A team memory copilot for live meetings. It joins a Discord voice call, transcribes it, takes notes, and — while the team is still talking — brings back the team's own past decisions, open commitments and related incidents. Every meeting it closes becomes memory for the next one. Incidents, standups, planning meetings and brainstorms are each a playbook.

> **Status:** v2 in progress — ClauseTrace is becoming a team memory copilot for any
> meeting (spec: [2026-10-15 design](docs/superpowers/specs/2026-10-15-team-memory-copilot-design.md)).
> Done: live Discord with `/clausetrace join|end` (step 1), meetings as the core concept
> with four playbooks — incident, standup, planning, brainstorm (step 2).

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

## Demo

```bash
pnpm demo
```

One command: checks the services, indexes any new corpus documents, starts the api and
the dashboard, opens an incident, and replays a recorded war-room call into it. See
[docs/demo.md](docs/demo.md) for the four-minute walkthrough and what to do when
something breaks.

## Development

```bash
pnpm install
pnpm db:up      # Postgres (pgvector) + Redis via Docker
pnpm models     # download the local ONNX embedding model into models/
pnpm test
```

## Documents and the team graph

Upload a team's own documents (PDF, Word `.docx`, Markdown or plain text) from the Documents
panel on the front page, or `POST /api/documents?name=<file>&orgId=<org>`. Files can be up to
10 MB and 400 passages (about 80,000 words); anything else is refused with a clear reason.
Uploading the same file twice returns the existing document. Nothing is sent to a model at
upload: text is parsed, split into passages at headings and pages, and embedded locally.

Passages join team memory. When the team asks a question, an answer that draws on a document
cites it as `file · locator`, for example `data-policy.md · Retention` or `Policy.pdf · p. 4`.
During a live meeting, a decision that contradicts a document passage raises the same conflict
warning as a contradicted earlier decision, naming the file and quoting the passage. The
meeting brief is unchanged: it reads decisions only. Conflicts are stored, so the warnings
are still on screen for anyone who rejoins a meeting after the api restarts. Removing a
document also removes the warnings raised against it.

Anyone holding a team's dashboard link can upload and remove its documents. That is
deliberate: the link is how someone joins the team, and the person uploading is a link holder
too. To take back access, rotate `AUTH_JWT_SECRET` in `deploy/.env`. That invalidates every
link, and the worker's service token as well, so mint a new one with `scripts/mint-token.mjs`.

The knowledge graph (decisions, documents, people, conflicts, each edge with its evidence) is at
`/?graph=1`, linked from the front page. A document node links back to the Documents list.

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

## Documents attached to a meeting

- **Documents attached to a meeting.** Pick or upload documents when adding ClauseTrace to a call, or on the live page. Each gets a 120-word summary for the brief (incident reports and design docs first), conflict checks look at them first, their terms tune transcription, and suggestions cite them by kind ("design doc · section 3").

## Tasks

Every action item becomes a task, matched to a team member by name or alias; Tasks page (My
tasks, Team tasks, Unassigned), editable from the meeting page; open tasks per person in the
pre-meeting brief; Viewers can change the status of their own tasks only.

API: `GET /api/tasks?assignee=me|<id>|none&status=&meeting=`, `POST /api/tasks`,
`PATCH /api/tasks/:id`, `DELETE /api/tasks/:id`. The socket event `task:update` is sent per
team so open pages refresh.

## Team insights

`/?view=insights`, linked from the sidebar, shows how a team meets over the last 7, 30 or
90 days: meetings per week and by type, hours met, decisions made, action items done and
overdue, conflicts caught, each speaker's share of the words spoken, and the identifiers
the team keeps naming. Everything is counted from what ClauseTrace already stores; no
model is called. `GET /api/analytics?days=30` returns the same figures as JSON, and
`GET /api/meetings/:id/analytics` one meeting's.

Share of words is not talk time: transcript lines carry no duration, so time spoken and
interruptions are not measured.

## Hinglish

Set `DEEPGRAM_LANGUAGE=multi` in `deploy/.env` and restart the worker
(`docker compose up -d worker`). Deepgram's Nova-3 then transcribes speech that moves
between Hindi and English mid-sentence, expecting those two languages unless
`DEEPGRAM_LANGUAGE_HINTS` names others. Notes and summaries are still written in English,
so a Hinglish meeting becomes searchable memory like any other; names, numbers and
technical terms are kept as said. If Deepgram refuses the connection in this mode, set
`DEEPGRAM_KEYTERMS=off`, which stops boosting the technical-term list. Leave
`DEEPGRAM_LANGUAGE` empty for English, as before.

Not yet measured: the word error rate on Hinglish speech needs recorded clips with typed
reference transcripts (`pnpm eval:asr`).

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

## Auth and tenancy

Set `AUTH_JWT_SECRET` and every request needs an HS256 token carrying an `org` claim;
leave it unset and the api serves everything, which is what the demo and the tests
use. It says which mode it is in at startup:

```json
{"msg":"auth configured","mode":"open (development)"}
```

Auth that cannot be turned off makes the demo path a second system nobody exercises,
so the difference is announced rather than hidden.

Another tenant's incident answers **404, not 403** — a 403 confirms it exists, and a
tenant that can tell "not yours" from "not there" can enumerate the other tenant's
incident ids. The socket checks the same claim as the HTTP endpoints; an api that
scopes one door and not the other is not scoped.

Row-level security policies are defined on every org-scoped table and
[`withOrgClaim`](apps/api/src/db/tenancy.ts) sets the claim they read. They are not yet
the enforcing barrier — the api connects as the tables' owner, and an owner bypasses a
policy unless `force row level security` is set. [The test](apps/api/test/db/rls.test.ts)
demonstrates the policy expression isolates rows under an ordinary role; making it the
barrier is one `alter table` per table plus a restricted role, once every query path
goes through `withOrgClaim`.

## Running with nothing leaving the machine

§6 of the design claims that with the local providers set, no incident content leaves
the deployment. Two pieces of software make that true, and neither is bundled:

```bash
# The LLM — post-mortems and, optionally, entity extraction
winget install Ollama.Ollama        # or: brew install ollama
ollama pull llama3.1:8b
ollama serve                        # listens on 127.0.0.1:11434

# ASR — a local faster-whisper server speaking OpenAI's transcription API
docker run --rm -p 8000:8000 ghcr.io/speaches-ai/speaches:latest-cpu
```

Then:

```bash
LLM_PROVIDER=ollama NER_PROVIDER=ollama node apps/api/dist/index.js
ASR_PROVIDER=faster-whisper AUDIO_SOURCE=wav REPLAY_WAV=... node apps/ingest-worker/dist/index.js
```

The api prints where transcript text goes at startup, so the claim can be read back
rather than inferred:

```json
{"msg":"ner configured","provider":"ollama","endpoint":"http://127.0.0.1:11434/v1"}
```

What you give up, and it is not nothing: the local transcriber buffers audio into
four-second windows, so there are **no interim results**, a segment lands up to four
seconds after the words were said rather than 300 ms, and a sentence spanning a window
boundary becomes two segments. This is the demo fallback (§10.1), not the demo.

`NER_PROVIDER=ollama` is optional and usually the wrong choice on a laptop: an 8B
model on CPU takes seconds per call against a 500 ms budget, and the pipeline will sit
at degrade level 1–2 the whole call. Leaving `NER_PROVIDER` unset uses the regex
extractor, which sends nothing anywhere either.

## Evaluation

Everything §7 promises has a harness, and each one refuses to print a number it cannot
stand behind:

| Command | Reports |
|---|---|
| `pnpm eval:entities` | per-type P/R/F1, regex baseline beside the LLM, plus Cohen's κ |
| `pnpm eval:retrieval` | the four-configuration ablation: Recall@5, MRR, p95 |
| `pnpm eval:asr` | word error rate and technical-term recall |
| `pnpm eval:postmortems` | schema validity; `--judge` adds the rubric **and its agreement with human ratings** |
| `pnpm latency:report <log>` | p50/p95 per stage from a captured run |
| `pnpm study:report` | the MTTR study: n, mean, SD, Cohen's d with CI, Welch's t |

`node --env-file=.env scripts/eval-call.mjs --glossary fixtures/eval-v2/call1/glossary.json` replays Call 1 with a team glossary (Stage 3). Both live runs finished with 0 errors. Base: entities presentAfterRepair 100%, decisions recall 80% (it missed the composite-index/Redis 60s decision), action items recall 100%, junk 0. With the glossary: the same four numbers, plus glossary terms in the transcript 8/8 and in the notes 6/8 (cart, Razorpay, t3.medium, GitHub Actions, EC2, v2.4; not Nginx, Sentry).

The test split refuses to be scored without `--final`, and every use is dated in
`fixtures/benchmark/test-runs.log`. The post-mortem judge prints **UNVALIDATED** rather
than a score until a human has rated at least some of the same documents.

To fill the benchmark: `pnpm draft` then `pnpm annotate --annotator <you> --split dev`
— see [docs/benchmark-annotation.md](docs/benchmark-annotation.md).

The MTTR study is [pre-registered](docs/mttr-study-preregistration.md) with a
[protocol](docs/mttr-study-protocol.md); `?mode=search` is its control condition.

## What is left

Every remaining task needs a person or a credential — the code is done. The running
order, with commands, is in [docs/remaining-work.md](docs/remaining-work.md); what has
actually been measured so far is in [docs/results.md](docs/results.md).

## Team

Aditi Kapil · Arnav Deora · Naman Sangar · Kumar Kashish · Hardik Kumar

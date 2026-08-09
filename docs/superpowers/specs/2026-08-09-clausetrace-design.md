# ClauseTrace AI — System Design Specification

**Status:** Approved for implementation planning
**Date:** 2026-08-09
**Supersedes:** `ClauseTrace_Backend_PRD.md` v1.0, `ClauseTrace_Frontend_PRD.md` v1.0
**Related:** `docs/prd/backend-prd-v2.md`, `docs/prd/frontend-prd-v2.md`

This is the authoritative technical design. The two v2 PRDs restate the product-facing requirements derived from it; where they disagree, this document wins.

---

## 1. Context and Objective

ClauseTrace AI turns live incident-call speech into structured, searchable technical knowledge. It ingests audio from an incident "War Room," transcribes it in real time, extracts technical entities, retrieves semantically and lexically similar past incidents from a cross-incident memory store, streams all of it to a dashboard, and on closure generates a structured post-mortem that itself becomes a retrievable memory.

**Delivery target:** a capstone-grade, deployed, evaluated system in ~12 weeks (Aug–Nov 2026), architected so that continuing toward a real product requires extension rather than rewrite.

### 1.1 What changed from v1, and why

The v1 PRDs described the system well but were not buildable as written. Six defects drove this redesign.

| # | Defect in v1 | Resolution |
|---|---|---|
| 1 | **Cold start unaddressed.** Cross-incident memory is the entire value proposition, and the corpus starts empty. | A seeded `knowledge_docs` corpus of mined public post-mortems ships with the product. Closed incidents write into the same table. §4.1 |
| 2 | **Unfalsifiable metrics.** "≥90% accuracy" and "≥40% MTTR reduction" specify no metric, dataset, or method. | Per-type precision/recall/F1 on a frozen benchmark; Recall@5 and MRR for retrieval; a pre-registered controlled study for MTTR. §7 |
| 3 | **Wrong retrieval primitive.** Error codes and file paths are literal tokens; cosine similarity over them returns adjacent nonsense. | Three-signal hybrid retrieval — exact entity overlap (IDF-weighted), lexical, and semantic — fused by Reciprocal Rank Fusion. §4.3 |
| 4 | **No security model.** Incident calls contain credentials, PII, hostnames, and customer data, all shipped to a third-party LLM. | Mandatory redaction before egress; Supabase Auth with org-scoped RLS; recorded consent notice; redaction audit log holding no plaintext. §6 |
| 5 | **Two scope items consume the timeline for near-zero return.** Whisper fine-tuning requires a labelled technical-speech corpus that does not exist; Discord-only ingestion is a hobbyist constraint. | Off-the-shelf streaming ASR with domain biasing plus post-ASR repair; fine-tuning revisited only if measurement demands it. Discord retained as the first `AudioSource` adapter behind an interface. §3.2, §5 |
| 6 | **Frontend over-designed for the user's actual state.** Four equally weighted panels emphasise nothing. | Layout B: transcript plus a context rail in which "Seen before" is the dominant element. §5 |

### 1.2 Strategy

Ship the capstone first; keep every decision compatible with becoming a real product. Concretely, every choice below satisfies both: *cheapest thing that ships the demo* **and** *not a dead end for production*.

---

## 2. Architecture

### 2.1 Two processes

```
┌──────────────────────────────────────────────────────────────┐
│  ingest-worker   (Node/TS · stateful · always-on · 1 replica)│
│    Discord voice ──┬─ per-speaker Opus → PCM 16 kHz mono     │
│     (or WAV file)  └─ VAD gate → Deepgram WS (one/speaker)   │
│                          interim + final transcript segments │
└──────────────────────────────┬───────────────────────────────┘
                               ▼
                 ┌───────────────────────────┐
                 │ Redis Stream              │  durable · replayable
                 │ incident:{id}:events      │  consumer groups
                 └─────────────┬─────────────┘
                               ▼
┌──────────────────────────────────────────────────────────────┐
│  api   (Node/TS · stateless · N replicas)                    │
│    pipeline consumer:                                        │
│      redact → extract(LLM) → normalize/dedupe →              │
│      embed(local) → retrieve(hybrid) → persist → emit        │
│    Socket.io server (Redis adapter · rooms = incidentId)     │
│    REST API (incidents · search · postmortems)               │
└───────────────┬───────────────────────────┬──────────────────┘
                ▼                           ▼
     Supabase Postgres              Groq  (8B live NER,
     + pgvector + tsvector + RLS     70B post-mortem)
                                    Ollama adapter as fallback
```

**Rationale for the split.** `ingest-worker` owns Discord UDP voice connections and per-speaker ASR websockets. It cannot be scaled horizontally or restarted freely — it is a pet. `api` is a herd. Combining them means the API cannot be redeployed or scaled without dropping the call.

**Rationale for Redis Streams over pub/sub.** Pub/sub silently drops messages when no consumer is attached, which would make three requirements unachievable: zero-loss documentation, partial-failure survival, and `seq`-based socket replay. Streams provide durability, consumer groups, and replay-from-offset.

**Deployment for v1:** both processes in one Fly.io app, separate process groups. They split into separate apps without code change.

### 2.2 Provider interfaces

```ts
interface AudioSource      { subscribe(incidentId: string): AsyncIterable<PcmChunk> }
interface AudioTranscriber { stream(pcm: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment> }
interface LLMProvider      { complete<T>(prompt: string, schema: ZodSchema<T>): Promise<T> }
interface Embedder         { embed(texts: string[]): Promise<Float32Array[]> }
```

| Interface | v1 implementation | Alternate implementation |
|---|---|---|
| `AudioSource` | `DiscordVoiceSource` | `WavReplaySource` (tests, CI, demo fallback); later `ZoomRtmsSource` |
| `AudioTranscriber` | `DeepgramTranscriber` (nova-3) | `FasterWhisperTranscriber` (offline / on-prem) |
| `LLMProvider` | `GroqProvider` | `OllamaProvider` (offline demo, on-prem, rate-limit fallback) |
| `Embedder` | `LocalOnnxEmbedder` (bge-small-en-v1.5) | — already local |

`WavReplaySource` enters the pipeline at the identical point `DiscordVoiceSource` does. Integration tests, CI, and the demo fallback therefore exercise the real production path; there is no parallel mock pipeline to drift out of sync.

### 2.3 Pipeline modules

| Module | Signature | Pure? |
|---|---|---|
| `redactor` | `text → { clean, redactions[] }` | ✅ |
| `asrRepair` | `text → text` (fuzzy-corrects against entity dictionary) | ✅ |
| `normalizer` | `Entity[] → Entity[]` (canonicalise + dedupe) | ✅ |
| `rrf` | `rankedLists → ranked` (Reciprocal Rank Fusion) | ✅ |
| `regexExtractor` | `Segment[] → Entity[]` (baseline + degraded mode) | ✅ |
| `entityExtractor` | `Segment[] → Entity[]` (Groq 8B, Zod-constrained) | ✗ |
| `embedder` | `string[] → Float32Array[]` (local ONNX) | ✗ |
| `retriever` | `SituationQuery → Match[]` (hybrid SQL) | ✗ |
| `stateSuggester` | `IncidentContext → Suggestion \| null` (advisory) | ✗ |
| `postmortemGen` | `Incident → Postmortem` (Groq 70B) | ✗ |

Six of ten modules are pure functions, unit-testable with no network and no database. LLM dependence is isolated to three modules.

### 2.4 Latency budget

Measured from end-of-utterance to context rendered on screen.

| Stage | Budget |
|---|---|
| ASR finalisation (Deepgram nova-3) | 300 ms |
| Redis hop + redaction + ASR repair | 15 ms |
| NER (Groq `llama-3.1-8b-instant`, constrained schema) | 500 ms |
| Normalise + dedupe | 5 ms |
| Embed (bge-small, local CPU) | 15 ms |
| Hybrid retrieval (pgvector + FTS + RRF) | 50 ms |
| Socket emit + React render | 100 ms |
| **Total** | **≈ 1.0 s** |

Transcript text alone lands at ≈400 ms; entities and matches follow at ≈1.0 s. This is a prediction until §7.5 instrumentation converts it into a measurement.

**Consequence for batching.** NER fires per finalised segment when the queue is idle and coalesces adaptively only when segments arrive faster than the LLM drains. Fixed-window batching (e.g. every 5 s) would breach the 2 s target on its own. Queue depth is the backpressure signal; under load, entity *latency* degrades rather than entities being dropped.

---

## 3. Technology Decisions

### 3.1 Local versus hosted

| Component | Frequency | Placement | Rationale |
|---|---|---|---|
| Embeddings | Very high | **Local** (ONNX, bge-small, 384-dim) | ~10 ms on CPU, free, private, no rate limit — faster than any network round trip |
| Redaction | Every segment | **Local** (regex) | Must run before any egress |
| Retrieval | Per entity-set change | **Local** (Postgres) | It is a SQL query |
| Live NER | ~every 3–5 s | **Hosted** (Groq 8B) | Local 8B on CPU is 5–15 s per call — 5× over budget |
| Post-mortem generation | Once per incident | **Hosted** (Groq 70B) | Latency-insensitive; quality matters more |
| Streaming ASR | Continuous | **Hosted** (Deepgram) | CPU-only `faster-whisper` cannot hold real time on a shared vCPU |

Local for high-frequency, privacy-critical, small-model work; hosted for low-frequency, large-model reasoning. Every hosted component has a working local adapter behind its interface.

### 3.2 Stack

| Concern | Choice | Notes |
|---|---|---|
| Language | TypeScript (Node 20+), pnpm monorepo | Python used offline only, for eval metrics and corpus mining — never deployed |
| ASR | Deepgram `nova-3` streaming | Keyterm boosting seeded from the entity dictionary |
| LLM | Groq `llama-3.1-8b-instant` (NER), `llama-3.3-70b-versatile` (post-mortem) | Ollama adapter implemented and tested |
| Embeddings | `BAAI/bge-small-en-v1.5` via ONNX Runtime | 384-dim, ~130 MB, local |
| Datastore | Supabase Postgres + **pgvector** + `tsvector` + RLS | **Not** ChromaDB or FAISS |
| Queue / bus | Upstash Redis Streams | Also backs the Socket.io adapter |
| Transport | Socket.io + Redis adapter | Rooms scoped by `incidentId` |
| Frontend | React + Vite + Tailwind + Zustand | Layout B (§5) |
| Hosting | Fly.io (backend), Vercel (frontend) | **Not** Render free tier — it sleeps, and a sleeping demo is a failed demo |

**pgvector over ChromaDB/FAISS** deletes an entire v1 risk: keeping a vector index synchronised with a relational store. They become the same database and the same transaction. FAISS was never a viable candidate — it is a library, not a datastore.

### 3.3 Operating cost

| Item | Cost |
|---|---|
| Vercel (frontend) | $0 |
| Fly.io (always-on backend) | ~$5/mo |
| Supabase Postgres + pgvector (free tier) | $0 |
| Upstash Redis (free tier) | $0 |
| Groq (free tier at this volume) | $0 |
| Deepgram ($200 credit ≈ 750 h streaming) | $0 |
| **Total** | **≈ $5/month** |

---

## 4. Data Model and Retrieval

### 4.1 One retrieval surface

Seeded knowledge and earned knowledge are the same thing, distinguished only by provenance.

```sql
create type doc_source as enum ('MINED_PUBLIC','SYNTHETIC','AUTHORED','INCIDENT');

create table knowledge_docs (
  id uuid primary key,
  org_id uuid null,                 -- NULL = global seed corpus, readable by all orgs
  source doc_source not null,
  title text not null,
  symptoms text not null,
  root_cause text not null,
  resolution text not null,
  timeline jsonb,
  affected_services jsonb,
  source_url text,                  -- provenance for mined docs
  incident_id uuid null references incidents(id),
  created_at timestamptz not null default now()
);
```

Three consequences:

1. **Cold start stops being a special case.** A new organisation begins with the full mined public corpus already searchable.
2. **BE-D3 collapses into an `INSERT`.** "Persist the post-mortem and index it for future retrieval" becomes part of the closure transaction, so 100% documentation coverage is enforced by schema rather than by process.
3. **The demo becomes honest.** The match that fires on stage came from a real published post-mortem, not from a file written the night before.

**Corpus composition (target ≥ 200 docs at freeze):**

| Source | Target | Purpose |
|---|---|---|
| `MINED_PUBLIC` | ≥ 150 | Real public post-mortems (Cloudflare, GitHub, AWS post-event summaries, `danluu/post-mortems`, public Kubernetes/incident trackers). Backbone; defensible retrieval results. |
| `SYNTHETIC` | ~50 | LLM-generated variations and near-misses seeded from real docs. Provides volume for corpus-scale latency validation. |
| `AUTHORED` | ~10 | Hand-written, guarantees the demo scenario lands. Labelled as such — never presented as real. |

### 4.2 Chunking

```sql
create type chunk_kind as enum ('SYMPTOMS','ROOT_CAUSE','RESOLUTION','TIMELINE');

create table knowledge_chunks (
  id uuid primary key,
  doc_id uuid not null references knowledge_docs(id) on delete cascade,
  kind chunk_kind not null,
  text text not null,
  embedding vector(384) not null,
  tsv tsvector generated always as (to_tsvector('english', text)) stored
);
create index on knowledge_chunks using hnsw (embedding vector_cosine_ops);
create index on knowledge_chunks using gin (tsv);
```

**Match against `SYMPTOMS` and `ROOT_CAUSE`; return the doc's `resolution`.** A live war room produces symptoms; the engineer needs the fix back. Embedding a whole post-mortem blurs symptom description into remediation steps and degrades retrieval.

### 4.3 Three-signal hybrid retrieval

```sql
create table doc_entities (
  doc_id uuid not null references knowledge_docs(id) on delete cascade,
  type entity_type not null,
  canonical_value text not null,
  idf real not null,
  primary key (doc_id, type, canonical_value)
);
```

| Signal | Mechanism | Catches |
|---|---|---|
| Exact entity overlap | `doc_entities ∩ live entities`, weighted by IDF | `ERR_5011` in both — near-certain match; the signal embeddings are worst at |
| Lexical | `ts_rank_cd` over chunk `tsv` | Shared phrasing, partial identifiers |
| Semantic | pgvector cosine over chunk embedding | "the pool ran dry" ≈ "connection pool exhaustion" |

Fusion: **Reciprocal Rank Fusion**, `score = Σ 1 / (60 + rank_i)`. Chunk scores roll up to parent documents by max. Top-N returned with per-signal contributions attached, so a match is explainable rather than an opaque similarity number.

**IDF weighting matters.** `SERVICE_NAME: api-gateway` appearing in 200 documents is nearly uninformative; `ERROR_CODE: SQLSTATE-53300` appearing in two is close to diagnostic. IDF is computed at corpus ingest and refreshed when a closed incident is indexed.

### 4.4 The query

The retrieval query is a **rolling situation summary**, not an entity: the last ~60 s of finalised transcript plus the currently active entity set, embedded as one vector, with the entity set also driving the lexical and exact-overlap arms.

Triggered on **material entity-set change** or every 15 s, whichever comes first; debounced at 2 s.

*Material change* is defined as: at least one new canonical entity of type `ERROR_CODE`, `FILE_PATH`, or `API_ENDPOINT`; **or** at least two new canonical entities of any type. `SERVICE_NAME` alone does not trigger a re-query, because service names recur constantly and carry low IDF.

Embedding `ERR_5011` alone yields a vector with almost no semantic content. Embedding *"payment-svc returning ERR_5011, connection timeouts after the deploy, pool exhaustion suspected"* yields something nearest-neighbour search can work with.

### 4.5 Live-incident tables

```sql
create table incidents (
  id uuid primary key, org_id uuid not null,
  title text not null, severity text not null,
  state incident_state not null default 'DETECTED',
  consent_message_id text,          -- proof the recording notice was posted
  created_at timestamptz not null default now(),
  closed_at timestamptz, mttr_seconds integer
);

create table transcript_segments (
  id uuid primary key, incident_id uuid not null references incidents(id),
  external_id text not null,        -- ASR-provided segment id
  speaker text, text text not null, is_final boolean not null, ts timestamptz not null,
  unique (incident_id, external_id)                                   -- idempotency
);

create table entities (
  id uuid primary key, incident_id uuid not null references incidents(id),
  type entity_type not null, canonical_value text not null,
  raw_value text not null, confidence real,
  unique (incident_id, type, canonical_value)                         -- dedupe in schema
);

create table entity_mentions (
  id uuid primary key,
  entity_id uuid not null references entities(id) on delete cascade,
  segment_id uuid not null references transcript_segments(id),
  char_start integer not null, char_end integer not null
);

create table state_transitions (
  id uuid primary key, incident_id uuid not null references incidents(id),
  from_state incident_state, to_state incident_state not null,
  ts timestamptz not null default now(),
  actor uuid,                       -- the human who confirmed it
  was_suggested boolean not null default false
);

create table postmortems (
  id uuid primary key, incident_id uuid not null unique references incidents(id),
  summary text not null, timeline jsonb not null, root_cause text not null,
  action_items jsonb not null, affected_services jsonb not null, resolution text not null,
  generated_by text not null,       -- 'llm' | 'template_fallback'
  generated_at timestamptz not null default now()
);

create table redaction_log (
  id uuid primary key, incident_id uuid not null references incidents(id),
  segment_id uuid, kind text not null, count integer not null
);
```

Three additions over v1:

- **`entity_mentions`** — character offsets make inline transcript highlighting and click-to-jump possible without client-side rescanning, and give every entity an evidence trail for the eval harness.
- **The two `unique` constraints** — Redis Streams deliver at-least-once, so duplicates *will* arrive. `ON CONFLICT DO NOTHING` makes that a non-event. This is how the v1 NFR "idempotent writes" is actually implemented.
- **`redaction_log`** — records that a secret was found and its type, never its value.

### 4.6 Tenancy

Every org-scoped table carries `org_id` with RLS policies keyed to the JWT `org` claim. `knowledge_docs WHERE org_id IS NULL` are globally readable — the shared seed corpus. Incident-derived documents remain private to their organisation.

---

## 5. Data Flow

### 5.1 Incident start

```
POST /api/incidents
  → insert incident (state = DETECTED, org from JWT)
  → ingest-worker joins the designated Discord voice channel
  → bot posts "🔴 Recording & transcribing — ClauseTrace"; message id stored
  → create Redis stream incident:{id}:events
```

The consent notice is posted before the first byte of audio is captured, and its message id is persisted as proof of notice.

### 5.2 Live loop

```
per-speaker Opus → PCM 16 kHz → VAD gate → Deepgram WS
                                    │
        interim segment ────────────┤→ emit immediately (muted UI style)
                                    │  no LLM, no persistence
        final segment ──────────────┘
                                    ▼
                    redact → asrRepair → persist → emit
                                    ▼
                          NER (Groq 8B, Zod schema)
                                    ▼
                    normalize → upsert entities → emit new only
                                    ▼
                      [entity set changed materially?]
                                    ▼
          build situation query → embed → hybrid retrieve → emit matches
```

Interim segments never reach the LLM or the database — display only, replaced on finalisation. This alone reduces LLM call volume roughly fourfold. Retrieval is triggered by entity-set change rather than segment arrival, so discussion that surfaces no new entities produces no new queries.

### 5.3 Socket contract

Every server→client event carries a monotonic per-incident `seq` (the Redis Stream entry id).

```
client reconnects → incident:resync { incidentId, lastSeq }
   ├─ lastSeq within stream retention (24 h)
   │     → replay events from lastSeq → incident:replay:done
   └─ lastSeq absent or too old
         → incident:snapshot (full current state)
```

The client applies live events, replayed events, and snapshots through the **same reducer**, and all entity/segment events are upserts keyed by id. A duplicated replay is therefore idempotent on the client exactly as it is in Postgres. This resolves the v1 open risk "replaying versus re-fetching on reconnect."

**Server → client events**

| Event | Payload |
|---|---|
| `transcript:segment` | `{ incidentId, seq, segmentId, speaker, text, isFinal, ts }` |
| `entity:extracted` | `{ incidentId, seq, entityId, type, value, confidence, mentions[] }` |
| `match:historical` | `{ incidentId, seq, queryId, matches[] }` — replace semantics, not append |
| `incident:state` | `{ incidentId, seq, state, since, actor }` — authoritative |
| `state:suggested` | `{ incidentId, seq, suggestedState, rationale }` — **advisory only** |
| `pipeline:health` | `{ incidentId, seq, stage, status: OK\|DEGRADED\|DOWN, degradeLevel }` |
| `postmortem:ready` | `{ incidentId, seq, postmortemId }` |

**Client → server events:** `incident:subscribe`, `incident:resync`, `incident:setState`.

### 5.4 Degradation ladder

| Level | Trigger | Behaviour |
|---|---|---|
| 0 | Normal | Per-segment NER; retrieval on entity-set change |
| 1 | Queue depth > 10 | Coalesce segments into batched NER calls |
| 2 | Depth > 30 **or** incident token budget exceeded | Suspend retrieval queries; entities still extracted |
| 3 | Groq failing, or hard token budget reached | **`regexExtractor` takes over**; UI shows DEGRADED |
| 4 | ASR down | Transcript stops; incident and prior data remain live; UI shows DOWN |

Level 3 is doubly valuable: error codes, file paths, API endpoints, and known service names are all regex-matchable, so the product never fully stops working — **and the regex extractor is the eval baseline** (§7.2) that demonstrates the LLM is earning its place.

### 5.5 Closure

```
POST /api/incidents/:id/close
  → state = RESOLVED, closed_at set, mttr_seconds computed
  → bot leaves voice channel
  → enqueue post-mortem job (Redis)
       ├─ assemble: full transcript + entities + state history + top matches
       ├─ Groq 70B, Zod-constrained structured output
       ├─ invalid schema? → one repair retry → still invalid? → template fallback
       └─ single transaction:
            insert postmortems
            insert knowledge_docs (source='INCIDENT', org_id = incident.org_id)
            chunk → embed → insert knowledge_chunks
            extract → insert doc_entities → refresh IDF
  → emit postmortem:ready
```

The **template fallback** assembles a complete post-mortem deterministically from the transcript, entity list, state-transition history, and matched prior incidents. It is less eloquent; it is never absent. This is what converts "100% documentation coverage" from an aspiration into a guarantee that survives a third-party outage.

Because `knowledge_docs` is written in the same transaction, every closed incident is immediately retrievable by the next one. The corpus compounds by construction.

---

## 6. Security and Privacy

| Control | Implementation |
|---|---|
| **Redaction** | Regex scrub for AWS keys, JWTs, bearer tokens, private-key blocks, connection strings, emails, IP addresses, and card numbers — executed **before** text reaches Groq, Postgres, or any socket. Property-tested: no known secret shape may survive. |
| **Redaction audit** | `redaction_log` records kind and count only. Never the value. |
| **Consent** | Bot posts a recording notice on join, before capture; message id persisted on the incident. |
| **AuthN** | Supabase Auth (email + OAuth). |
| **AuthZ / tenancy** | `org_id` on every org-scoped table; RLS keyed to the JWT `org` claim. Seed corpus (`org_id IS NULL`) globally readable. |
| **Retention** | Configurable per organisation; default 90 days for raw transcripts, indefinite for post-mortems. Deletion cascades to chunks and embeddings. |
| **Egress control** | Setting `LLM_PROVIDER=ollama` and `ASR_PROVIDER=faster-whisper` yields a build in which no incident content leaves the deployment. |

The last row is not only a privacy control — it is the on-prem product story, and it is exercised continuously as the demo fallback rather than being untested contingency code.

---

## 7. Evaluation

### 7.1 Test layers

| Layer | Scope | Cost |
|---|---|---|
| **Unit** | `redactor`, `asrRepair`, `normalizer`, `rrf`, `regexExtractor`, frontend `applyEvent` | Pure functions; property-based tests apply |
| **Contract** | Groq / Deepgram / Ollama adapters against recorded HTTP fixtures | Record once, replay forever |
| **Integration** | `WavReplaySource` → full pipeline → assert emitted event sequence | Deterministic, CI-safe, exercises the production path |
| **E2E** | Playwright: replay a WAV, observe the dashboard, close the incident, assert the post-mortem renders | One test covering the full product loop |

A **nightly live-provider run** of the integration suite against real Groq and real Deepgram catches upstream API changes that fixtures would hide.

### 7.2 Entity extraction

Dataset: ~200 hand-annotated transcript segments with typed entity spans, split dev/test.

| Type | Metric | Target |
|---|---|---|
| `ERROR_CODE`, `SERVICE_NAME`, `FILE_PATH`, `API_ENDPOINT` | Precision / Recall / F1, exact span | F1 ≥ 0.90 |
| `STACK_TRACE` | Span overlap; IoU ≥ 0.5 counts as a hit | Reported, no fixed target |

Two rows are always reported together: the **`regexExtractor` baseline** and the **Groq 8B system**. The comparison demonstrates the LLM's contribution.

**Annotation protocol:** two annotators, with a 30-segment overlap so Cohen's κ can be reported.

### 7.3 Retrieval

Dataset: ~60 labelled query→relevant-document pairs. Reported as an ablation — the table below is the **output template**, populated during weeks 8–10 (§10):

| Configuration | Recall@5 | MRR | p95 latency |
|---|---|---|---|
| Vector only | *measured* | *measured* | *measured* |
| Lexical only | *measured* | *measured* | *measured* |
| Entity-overlap only | *measured* | *measured* | *measured* |
| Full hybrid RRF + IDF | *measured* | *measured* | ≤ 2 s (requirement) |

This ablation justifies the retrieval design rather than asserting it, and is the strongest single artefact the project produces.

### 7.4 ASR and post-mortem

**ASR:** ~20 clips with reference transcripts. Overall WER plus **technical-term recall** — of the known technical tokens spoken, how many survived. This is the evidence that retroactively answers whether Whisper fine-tuning was warranted.

**Post-mortem:** schema-validity rate (must be 100%, guaranteed by the fallback) plus an LLM-as-judge rubric over five criteria. **Judge scores are validated against ~10 human-rated samples with the agreement reported**; an unvalidated judge is a number without meaning.

### 7.5 Observability

One structured log line per pipeline stage: `{ incidentId, stage, durationMs, tokensIn, tokensOut, degradeLevel }`, aggregated to p50/p95 per stage. This is the only evidence that the §2.4 budget holds, and the resulting chart is a primary figure for the final report.

### 7.6 MTTR study

| | |
|---|---|
| Design | Between-subjects, 10–12 participants, 2 matched-difficulty scenarios, counterbalanced |
| Control | Same knowledge base plus a plain search box |
| Treatment | Full ClauseTrace |
| Primary measure | Time-to-first-relevant-prior-incident, timestamped from the event log |
| Secondary | SUS usability score; self-reported confidence |
| Reported | Mean, SD, n, effect size, **and stated limitations** — small n, non-expert participants, simulated incidents |

**The hypothesis and primary metric are pre-registered in a dated commit before the study runs.**

### 7.7 Reporting rule

The benchmark is frozen before tuning. Prompts are tuned on the dev split only; the test split is touched once, at the end. **Measured results are reported as measured.** The contribution is the method, the ablation, and the honest measurement — not the number.

---

## 8. Frontend Design

### 8.1 Layout B — transcript plus context rail

```
┌──────────────────────────────────────────────────────────────────┐
│ SEV-1  Checkout failures — payment-svc   14:32  [state stepper]  │
│                                                    ● Live  Close │
├───────────────────────────────────────┬──────────────────────────┤
│  LIVE TRANSCRIPT               (1.55) │  SEEN BEFORE       (1.6) │
│  inline entity highlighting           │  match cards             │
│  interim text muted                   ├──────────────────────────┤
│                                       │  ENTITIES · 7      (1.0) │
│                                       │  chips, grouped by type  │
└───────────────────────────────────────┴──────────────────────────┘
```

Hierarchy matches value. "Seen before" is the largest element because it is the product. Entities demote to chips — they are the means to a match, not the deliverable. State moves into the header, where a glance suffices.

Routes: `/`, `/incident/:id`, `/incident/:id/postmortem`, `/history`.

### 8.2 Three decisions that matter

**One event-sourced reducer, three entry points.** Live events, replayed events, and snapshots all flow through the same `applyEvent(state, event)`. Divergent code paths here produce bugs that appear only after a disconnect.

**Zustand with selector subscriptions — explicitly not React Context.** Context re-renders every consumer on every change, which is precisely the re-render storm the throttling requirement exists to prevent; an arriving entity would re-render the transcript. Selector subscriptions confine each event to the panel that cares.

**Buffer-then-flush.** The socket handler never calls `setState`. It pushes into a mutable ref buffer drained by a 100 ms interval into a single store update. Three segments and six entities in one tick become one render instead of nine.

### 8.3 Smaller decisions

| Concern | Decision |
|---|---|
| Inline highlighting | Driven by `entity_mentions` character offsets from the server. No client-side regex — client and server cannot disagree about what is an entity. |
| Long transcripts | Render the last 300 segments with a "load earlier" control. Not virtualisation: a 30-minute incident is ~400 segments, and a virtualiser is real complexity for a problem not yet present. |
| Entity-type drift | One `entityTypes.ts` exporting `{ color, glyph, label }` per type. Every legend, chip, and highlight reads from it. |
| Accessibility | Every entity carries a glyph and text label, never colour alone. AA contrast against the dark surface. Keyboard navigation for header actions. |
| Status | Socket state and `pipeline:health` merge into one pill — `Live` / `Degraded` / `Offline` — with a tooltip naming the failing stage. |
| State control | Header stepper is clickable by the Incident Commander. `state:suggested` renders as a soft pulse plus an inline confirm affordance. Non-modal, dismissible, never auto-advances. |
| Entity → match | Clicking a chip filters "Seen before" to matches sharing that entity and scrolls the transcript to its first mention. |
| Panel states | Loading, Empty, Live, Error, Stale — plus **Degraded**, shown when regex-fallback extraction is running. |
| Export | Markdown download plus copy-to-clipboard. No PDF. |

---

## 9. Scope

### 9.1 Cut from v1

| Item | Reason |
|---|---|
| **BE-M4** vector/relational sync | Eliminated by pgvector — same database, same transaction |
| **BE-M5** *automatic* state inference | Unreliable and visibly wrong on stage ("we're rolling back" said hypothetically flips the state). Replaced by human control with advisory LLM suggestion. |
| **BE-M6** Automated Root Cause Analysis | Undefined in v1 and ~90% overlapping with retrieval |
| **FE-14** tablet responsive layout | No demo or usage scenario requires it |
| **PDF export** | Half-week of renderer work; Markdown + clipboard covers the real workflow |
| **Whisper fine-tuning** | Requires a labelled corpus that does not exist; revisited only if §7.4 shows technical-term recall is the dominant error source |

### 9.2 Added

| Item | Reason |
|---|---|
| Redaction layer | Without it there is no security story at all |
| Eval harness + frozen benchmarks | Converts every claim into a result |
| Auth, tenancy, RLS | Cheapest single step from "student project" to "product" |
| Recording consent notice | Legally meaningful; one line of code |
| Corpus seeding pipeline | Solves cold start; makes the demo honest |
| `WavReplaySource` replay mode | Deterministic tests, CI without Discord, demo fallback |
| Per-stage latency instrumentation | The only evidence the 2 s budget holds |
| Per-incident token budget | Prevents rate-limit failure mid-demo |
| Regex baseline extractor | Degraded-mode floor **and** eval baseline |

### 9.3 Out of scope for v1

Real production telemetry/log correlation; SSO and fine-grained RBAC; multi-language transcription; auto-remediation; in-dashboard post-mortem editing; multi-incident split-screen; native mobile apps; audio waveform visualisation.

---

## 10. Delivery Plan

| Week | Work | Exit condition |
|---|---|---|
| **0** | Monorepo, CI, Supabase schema v1 + RLS, Upstash Redis, deploy empty `api` + `ingest-worker` to Fly.io | A live URL exists on day 3 |
| **1–2** | Walking skeleton: `WavReplaySource` → stub transcriber → Redis Stream → api consumer → Socket.io → React renders text | A WAV plays through and words appear in a deployed browser |
| **2–4** | *Parallel.* **A:** Deepgram adapter, Discord voice, per-speaker streams, consent notice, VAD. **B:** corpus mining, chunking, embedder, pgvector, hybrid RRF + IDF, `/api/search`. **C:** Layout B shell, Zustand store, buffer-flush, inline highlighting | Live Discord audio transcribes; `/api/search` returns real mined post-mortems in < 2 s |
| **4–6** | `redactor`, `asrRepair`, `normalizer`, Groq extractor, `regexExtractor`. Situation-query → live retrieval. **Benchmark annotation begins.** | Entities and matches appear live during a real call |
| **6–8** | Post-mortem generator + template fallback + `knowledge_docs` write-back. Auth/RLS/tenancy. Degradation ladder, health events, `seq` replay. Ollama and `faster-whisper` adapters | Close an incident → post-mortem exists → next incident retrieves it |
| **8–10** | Freeze benchmarks. Run eval harness, ablation, ASR analysis. Prompt tuning on dev split only. Latency instrumentation | Results tables populated with real numbers |
| **10–11** | Pre-register and run the MTTR study. Frontend polish, a11y, empty/error states, post-mortem viewer, export, history | Study data collected; UI complete |
| **12** | Rehearse demo, record fallback video, freeze code, write report | Done |

**Long poles — start early:** benchmark annotation (week 4, not week 8; unparallelisable at the end), corpus mining (week 2; everything downstream depends on it), Discord voice receive (working by week 3; the flakiest integration and unfixable under time pressure).

**Ownership:** audio ingest/ASR/Discord (1–2), NLP pipeline (1), corpus/retrieval/data/eval (1), frontend (2). The person who tunes retrieval must not be the only person who measures it — a second owner runs the test split.

### 10.1 Demo-day fallback ladder

Each level is one environment variable — the payoff for the §2.2 interfaces.

```
1. Live Discord call with teammates              ← the demo
2. Network/Discord fails → WavReplaySource       ← same pipeline, recorded audio
3. Groq rate-limits    → LLM_PROVIDER=ollama     ← local model
4. Total failure       → pre-recorded capture    ← recorded in week 11
```

### 10.2 Path toward a real product

In order, none requiring pipeline changes: a **Zoom RTMS / Google Meet adapter** behind `AudioSource`; a **Slack app** delivering matches into the incident channel; **PagerDuty and Jira hooks** for incident auto-creation and action-item write-out.

---

## 11. Ranked Risks

| # | Risk | Mitigation |
|---|---|---|
| 1 | **Corpus quality** — thin or repetitive mined docs make retrieval look bad regardless of code quality | Start week 2; ≥ 150 real documents before synthetic expansion |
| 2 | **Benchmark slips** — no benchmark means no claims, and evaluation collapses | Week 4 start; annotation is everyone's job |
| 3 | **Discord voice flakiness** — undocumented edge cases in per-speaker streams | Week 3 deadline; `WavReplaySource` always available |
| 4 | **Scope creep back toward BE-M5/M6** — cut features feel tempting around week 7 | Out of spec; re-adding requires an explicit recorded decision |
| 5 | **Groq free-tier limits during the study** | Token budget, Ollama fallback, run off-peak |
| 6 | **ASR technical-term errors** propagating into entity misses | Keyterm boosting, `asrRepair` dictionary, measured directly in §7.4 |

---

## 12. Acceptance Criteria

1. Live audio from a Discord voice channel is transcribed, entities extracted, and matches retrieved in real time, streamed to a deployed dashboard.
2. Measured end-to-end latency (utterance end → context on screen) has p95 ≤ 2 s, evidenced by per-stage instrumentation.
3. Entity extraction F1 is reported per type against the frozen test split, alongside the regex baseline and inter-annotator agreement.
4. Retrieval reports Recall@5, MRR, and p95 latency across the full four-configuration ablation.
5. Every closed incident produces a persisted, retrievable post-mortem — including when the LLM provider is unavailable.
6. A closed incident's post-mortem is retrievable as a match by a subsequent incident.
7. Redaction demonstrably prevents known secret patterns from reaching any external provider or the database.
8. The UI survives a forced socket disconnect and reconnect without a page reload or loss of incident context.
9. The MTTR study is pre-registered, executed, and reported with n, effect size, and stated limitations.
10. The system runs end-to-end with `LLM_PROVIDER=ollama` and `ASR_PROVIDER=faster-whisper`, with no incident content leaving the deployment.

---

## Appendix A — Decision Log

| Decision | Chosen | Rejected | Rationale |
|---|---|---|---|
| Target | Capstone first, product path preserved | Product-first | 12 weeks; grading is the near-term gate |
| Corpus | Mined real + synthetic + hand-authored | Purely synthetic | Honest demo; solves cold start; reusable for production |
| ASR | Off-the-shelf + biasing + repair | Fine-tuned Whisper | Labelled corpus does not exist; revisit only on evidence |
| LLM placement | Hybrid local/hosted | Fully local | Local 8B on CPU is 5–15 s/call — 5× over budget |
| Vector store | pgvector in Supabase | ChromaDB, FAISS | Eliminates dual-write sync; enables hybrid retrieval in one query |
| Bus | Redis Streams | Redis pub/sub | Pub/sub drops messages; three requirements depend on durability |
| Retrieval | 3-signal hybrid + RRF + IDF | Pure vector | Literal tokens are where embeddings fail |
| Incident state | Human-set, LLM-suggested | Auto-inferred | Auto-inference fails visibly and users want control |
| Frontend layout | B (transcript + context rail) | A (quad), C (feed) | A emphasises nothing; C demos poorly and drops dedicated surfaces |
| Frontend state | Zustand + selectors | React Context | Context re-renders all consumers — the exact failure to be avoided |
| Hosting | Fly.io | Render free tier | Free tier sleeps; a sleeping demo is a failed demo |

## Appendix B — Non-Blocking Recommendation

**Product name.** "ClauseTrace" signals legal or contract analysis; nothing in the system touches clauses. If the name is not fixed by submission requirements, renaming is free credibility. The name is retained for v1 and this document uses it throughout; a rename would be a find-and-replace plus a package rename, with no design impact.

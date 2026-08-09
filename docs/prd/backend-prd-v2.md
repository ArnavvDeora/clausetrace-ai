# ClauseTrace AI — Backend Product Requirements Document

**Document Owner:** Backend, AI/NLP & Audio Pipeline Team (Aditi Kapil, Arnav Deora, Naman Sangar, Kumar Kashish, Hardik Kumar)
**Project:** ClauseTrace AI — Intelligent Incident War Room
**Version:** 2.0 (supersedes v1.0, March 2026)
**Last Updated:** 9 August 2026
**Status:** Approved for implementation planning
**Authoritative design:** `docs/superpowers/specs/2026-08-09-clausetrace-design.md`

---

## 1. Overview

The ClauseTrace AI backend turns live War Room speech into structured, searchable, actionable technical knowledge. It ingests audio from an incident call, transcribes it in real time, redacts secrets before anything leaves the process, extracts technical entities, retrieves similar prior incidents from a cross-incident memory store, streams results to the frontend, and on closure generates a structured post-mortem that is itself indexed into that same memory store.

### 1.1 What changed in v2

v1 described the system accurately but was not buildable as specified. Six corrections define v2:

1. **Cold start is solved structurally.** The product ships with a seeded corpus of mined real-world public post-mortems. Closed incidents write into the same table, so memory compounds from day one rather than from month six.
2. **Every metric is now falsifiable** — a named measure, on a frozen dataset, with a stated method and a baseline to compare against.
3. **Retrieval is hybrid, not purely semantic.** Error codes and file paths are literal tokens where embeddings perform worst.
4. **Security exists.** Redaction, authentication, tenancy, retention, and recorded consent.
5. **Two scope items are cut**: Whisper fine-tuning and the undefined Automated Root Cause Analysis module.
6. **The vector store is pgvector inside Supabase**, which deletes the v1 vector/relational synchronisation risk entirely.

### 1.2 Goals

| Objective | v2 target |
|---|---|
| Real-time technical entity extraction | F1 ≥ 0.90 per type for `ERROR_CODE`, `SERVICE_NAME`, `FILE_PATH`, `API_ENDPOINT` on a frozen 200-segment annotated test split, reported against a regex baseline. `STACK_TRACE` reported by span overlap (IoU ≥ 0.5). |
| Cross-incident retrieval | Recall@5 and MRR on ~60 labelled query→document pairs, p95 latency ≤ 2 s, reported as a four-configuration ablation. |
| Real-time streaming | p95 end-to-end (utterance end → context on client) ≤ 2 s, evidenced by per-stage instrumentation. |
| Zero-loss documentation | 100% of closed incidents produce a persisted, retrievable post-mortem — **including when the LLM provider is unavailable**. |
| Reduced re-investigation time | Measured by a pre-registered, controlled study (n = 10–12) on time-to-first-relevant-prior-incident, reported with effect size and limitations. |

### 1.3 Non-goals

The backend renders no UI. It is not a general meeting-transcription product. It does not integrate with production telemetry, logs, metrics, or traces in v1. It does not execute remediation — it suggests, it does not act.

---

## 2. Architecture

Two deployable processes, not five layers. The distinction that matters is which process holds live connections.

```
┌──────────────────────────────────────────────────────────────┐
│  ingest-worker   (Node/TS · stateful · always-on · 1 replica)│
│    Discord voice ──┬─ per-speaker Opus → PCM 16 kHz mono     │
│     (or WAV file)  └─ VAD gate → Deepgram WS (one/speaker)   │
└──────────────────────────────┬───────────────────────────────┘
                               ▼   Redis Stream (durable, replayable)
┌──────────────────────────────────────────────────────────────┐
│  api   (Node/TS · stateless · N replicas)                    │
│    redact → extract(LLM) → normalize → embed(local)          │
│           → retrieve(hybrid) → persist → emit                │
│    Socket.io (Redis adapter) · REST API                      │
└───────────────┬───────────────────────────┬──────────────────┘
                ▼                           ▼
     Supabase Postgres              Groq (8B NER, 70B post-mortem)
     + pgvector + tsvector + RLS    Ollama adapter as fallback
```

`ingest-worker` owns Discord UDP voice connections and per-speaker ASR websockets; it cannot be freely scaled or restarted. `api` can. Redis **Streams** (not pub/sub) provide the durability and replay-from-offset that the zero-loss and reconnect requirements depend on.

**Discord provides per-speaker audio streams**, which yields speaker diarisation for free — a genuine advantage over mixed-audio sources, and the reason Discord remains the first ingestion adapter.

### 2.1 Provider interfaces

`AudioSource`, `AudioTranscriber`, `LLMProvider`, and `Embedder` are interfaces. Swapping implementations is a configuration change.

| Interface | v1 implementation | Alternate |
|---|---|---|
| `AudioSource` | `DiscordVoiceSource` | `WavReplaySource`; later `ZoomRtmsSource` |
| `AudioTranscriber` | `DeepgramTranscriber` (nova-3) | `FasterWhisperTranscriber` |
| `LLMProvider` | `GroqProvider` | `OllamaProvider` |
| `Embedder` | `LocalOnnxEmbedder` (bge-small-en-v1.5) | — already local |

---

## 3. Tech Stack and Constraints

| Concern | Choice |
|---|---|
| Language / runtime | TypeScript, Node 20+, pnpm monorepo. Python offline only (eval metrics, corpus mining) — never deployed. |
| ASR | Deepgram `nova-3` streaming, with keyterm boosting seeded from the entity dictionary |
| LLM | Groq `llama-3.1-8b-instant` (live NER), `llama-3.3-70b-versatile` (post-mortem); Ollama adapter implemented and tested |
| Embeddings | `BAAI/bge-small-en-v1.5` via ONNX Runtime, 384-dim, **local CPU** |
| Datastore | Supabase Postgres + pgvector + `tsvector` + Row Level Security |
| Queue / bus | Upstash Redis Streams (also the Socket.io adapter) |
| Transport | Socket.io, rooms scoped by `incidentId` |
| Hosting | Fly.io (always-on). **Not** a sleeping free tier. |

**Operating cost: ≈ $5/month.**

**Constraints**

- p95 semantic retrieval ≤ 2 s at corpus scale (≥ 200 documents).
- The transcription → entity → match path must be streaming, not batch. This is the core differentiator against post-call tools.
- No incident content may reach an external provider before passing the redaction stage.

### 3.1 Latency budget

| Stage | Budget |
|---|---|
| ASR finalisation | 300 ms |
| Redis hop + redaction + ASR repair | 15 ms |
| NER (Groq 8B, constrained schema) | 500 ms |
| Normalise + dedupe | 5 ms |
| Embed (local) | 15 ms |
| Hybrid retrieval | 50 ms |
| Socket emit + client render | 100 ms |
| **Total** | **≈ 1.0 s** |

NER fires per finalised segment when idle and coalesces adaptively only under load. Fixed-window batching would breach the target on its own.

---

## 4. Functional Requirements

### 4.1 Audio ingestion

| ID | Requirement | Priority |
|---|---|---|
| BE-A1 | Discord Listener Bot joins a designated War Room voice channel and captures per-speaker audio. | Must |
| BE-A2 | Stream captured audio to the ASR provider over WebSocket with low buffering latency. | Must |
| BE-A3 | Handle bot join/leave lifecycle tied to incident session create/close. | Must |
| BE-A4 | Tolerate audio gaps, silence, and reconnections without losing the session; log gaps visibly. | Must |
| BE-A5 | Associate every audio stream with an incident session ID and an organisation. | Must |
| BE-A6 | **Post a recording-and-transcription consent notice before capture begins; persist its message ID on the incident.** | Must |
| BE-A7 | **Provide `WavReplaySource`, which enters the pipeline at the identical point as live audio, for tests, CI, and demo fallback.** | Must |

### 4.2 Transcription and NLP

| ID | Requirement | Priority |
|---|---|---|
| BE-T1 | Transcribe streamed audio to text in near real time. | Must |
| BE-T2 | Emit interim and finalised transcript segments with timestamps and speaker labels. Interim segments are display-only — never persisted, never sent to the LLM. | Must |
| BE-T3 | Extract `ERROR_CODE`, `STACK_TRACE`, `FILE_PATH`, `API_ENDPOINT`, and `SERVICE_NAME` entities via a schema-constrained LLM call. | Must |
| BE-T4 | Meet the accuracy targets in §1.2, measured on the frozen test split against the regex baseline. | Must |
| BE-T5 | Attach confidence and character-offset source references (`entity_mentions`) to every entity. | Must |
| BE-T6 | De-duplicate and canonicalise entities within a session (`auth-svc`, `authsvc`, `auth service` → `auth-service`). Enforced by a unique constraint. | Must |
| BE-T7 | **Redact secrets and PII before any text reaches an external provider, the database, or a socket.** Log kind and count only, never values. | Must |
| BE-T8 | **Repair ASR output against the known-entity dictionary before extraction** (e.g. `cube CTL` → `kubectl`). | Must |
| BE-T9 | **Provide a deterministic regex + dictionary extractor** serving as both degraded-mode floor and evaluation baseline. | Must |

### 4.3 State-mapping and memory

| ID | Requirement | Priority |
|---|---|---|
| BE-M1 | Embed a rolling **situation summary** — last ~60 s of finalised transcript plus the active entity set — as the retrieval query. Not individual entities. Re-queried on material entity-set change (≥ 1 new `ERROR_CODE`/`FILE_PATH`/`API_ENDPOINT`, or ≥ 2 new entities of any type) or every 15 s, debounced at 2 s. | Must |
| BE-M2 | Return top-N similar historical documents with per-signal score contributions, p95 ≤ 2 s. | Must |
| BE-M3 | Store structured incident artefacts in Supabase PostgreSQL with idempotent writes. | Must |
| BE-M4 | *Removed.* Eliminated by pgvector — vectors and relational rows share one database and one transaction. | — |
| BE-M5 | Maintain incident state (`DETECTED → INVESTIGATING → MITIGATING → MONITORING → RESOLVED`). **State is set by a human; the LLM may emit a non-binding `state:suggested` event.** | Must |
| BE-M6 | *Removed.* Automated Root Cause Analysis was undefined and ~90% overlapping with retrieval. | — |
| BE-M7 | **Retrieve over a single `knowledge_docs` surface containing both the seeded public corpus and post-mortems from closed incidents.** | Must |
| BE-M8 | **Rank by three-signal hybrid retrieval** — IDF-weighted exact entity overlap, lexical `ts_rank_cd`, and pgvector cosine — fused by Reciprocal Rank Fusion. | Must |
| BE-M9 | **Provide a repeatable corpus ingestion pipeline** producing ≥ 200 documents (≥ 150 mined real, ~50 synthetic, ~10 hand-authored and labelled as such). | Must |

### 4.4 Presentation (real-time serving)

| ID | Requirement | Priority |
|---|---|---|
| BE-P1 | Stream transcript segments, entities, historical matches, and incident state over Socket.io, scoped by incident ID. | Must |
| BE-P2 | **Stamp every event with a monotonic per-incident `seq`.** On `incident:resync`, replay from the client's `lastSeq` when within retention (24 h), otherwise send a full snapshot. | Must |
| BE-P3 | Throttle and batch high-frequency emissions. | Must |
| BE-P4 | **Emit `pipeline:health` events reporting per-stage status and the current degradation level.** | Must |

### 4.5 Documentation

| ID | Requirement | Priority |
|---|---|---|
| BE-D1 | On closure, generate a structured post-mortem from the full transcript, entities, state history, and top matches. | Must |
| BE-D2 | Capture summary, timeline, root cause, action items, affected services, and resolution in a schema-validated shape. | Must |
| BE-D3 | Persist the post-mortem **and insert it into `knowledge_docs` in the same transaction**, chunked, embedded, and entity-indexed. | Must |
| BE-D4 | Expose the post-mortem via REST for viewing and export. | Must |
| BE-D5 | **On LLM failure, produce a deterministic template post-mortem** assembled from transcript, entities, state history, and matches. Coverage is never lost. | Must |

### 4.6 Security and tenancy

| ID | Requirement | Priority |
|---|---|---|
| BE-S1 | Supabase Auth for authentication. | Must |
| BE-S2 | `org_id` on every org-scoped table with RLS keyed to the JWT `org` claim. Seed corpus (`org_id IS NULL`) globally readable. | Must |
| BE-S3 | Configurable retention — default 90 days for raw transcripts, indefinite for post-mortems; deletion cascades to chunks and embeddings. | Must |
| BE-S4 | **A fully local configuration** (`LLM_PROVIDER=ollama`, `ASR_PROVIDER=faster-whisper`) in which no incident content leaves the deployment. | Must |

---

## 5. API Surface

### 5.1 REST

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/incidents` | Create an incident session; provision the listener bot; post consent notice |
| GET | `/api/incidents` | List/search incidents (query, filters, pagination) |
| GET | `/api/incidents/:id` | Fetch a single incident's full record |
| PATCH | `/api/incidents/:id/state` | Human-set state transition |
| POST | `/api/incidents/:id/close` | Close; trigger post-mortem generation |
| GET | `/api/incidents/:id/postmortem` | Retrieve the generated post-mortem |
| GET | `/api/incidents/:id/entities` | Retrieve extracted entities |
| POST | `/api/search` | Hybrid search over `knowledge_docs` |
| GET | `/api/health` | Per-stage pipeline health and degradation level |

### 5.2 Socket.io — server → client

| Event | Payload |
|---|---|
| `transcript:segment` | `{ incidentId, seq, segmentId, speaker, text, isFinal, ts }` |
| `entity:extracted` | `{ incidentId, seq, entityId, type, value, confidence, mentions[] }` |
| `match:historical` | `{ incidentId, seq, queryId, matches[] }` — replace semantics |
| `incident:state` | `{ incidentId, seq, state, since, actor }` — authoritative |
| `state:suggested` | `{ incidentId, seq, suggestedState, rationale }` — advisory only |
| `pipeline:health` | `{ incidentId, seq, stage, status, degradeLevel }` |
| `postmortem:ready` | `{ incidentId, seq, postmortemId }` |

### 5.3 Socket.io — client → server

`incident:subscribe`, `incident:resync` (`{ incidentId, lastSeq }`), `incident:setState`.

---

## 6. Data Model

Full DDL in the design spec, §4. Summary:

**Live incident:** `incidents`, `transcript_segments` (unique on `incident_id, external_id`), `entities` (unique on `incident_id, type, canonical_value`), `entity_mentions`, `state_transitions`, `postmortems`, `redaction_log`.

**Knowledge base:** `knowledge_docs` (`MINED_PUBLIC` | `SYNTHETIC` | `AUTHORED` | `INCIDENT`), `knowledge_chunks` (`SYMPTOMS` | `ROOT_CAUSE` | `RESOLUTION` | `TIMELINE`, with `vector(384)` + HNSW index and `tsvector` + GIN index), `doc_entities` (with IDF).

Retrieval matches against `SYMPTOMS` and `ROOT_CAUSE` chunks and returns each document's `resolution` — a war room produces symptoms, and the engineer needs the fix.

The two unique constraints implement idempotency: Redis Streams deliver at-least-once, so duplicates arrive by design and `ON CONFLICT DO NOTHING` makes them a non-event.

---

## 7. Non-Functional Requirements

- **Latency.** p95 utterance-end → client ≤ 2 s; p95 retrieval ≤ 2 s at ≥ 200-document corpus scale.
- **Accuracy.** As §1.2, on a frozen test split, reported alongside the regex baseline and inter-annotator agreement.
- **Throughput.** A continuous multi-speaker call without falling behind real time.
- **Reliability.** A defined degradation ladder rather than undefined failure:

| Level | Trigger | Behaviour |
|---|---|---|
| 0 | Normal | Per-segment NER; retrieval on entity-set change |
| 1 | Queue depth > 10 | Coalesce segments into batched NER calls |
| 2 | Depth > 30 or token budget exceeded | Suspend retrieval; entities still extracted |
| 3 | LLM failing / hard budget | `regexExtractor` takes over; UI shows DEGRADED |
| 4 | ASR down | Transcript stops; incident and prior data stay live; UI shows DOWN |

- **Scalability.** `api` is stateless and horizontally scalable behind the Redis Socket.io adapter; `ingest-worker` is single-replica per call by design.
- **Observability.** One structured log line per stage: `{ incidentId, stage, durationMs, tokensIn, tokensOut, degradeLevel }`, aggregated to p50/p95. This is the only evidence the latency budget holds.
- **Cost control.** Per-incident token budget triggering levels 2 and 3; retries with jittered backoff on provider throttling.

---

## 8. Development Phases

| Week | Work | Exit condition |
|---|---|---|
| 0 | Monorepo, CI, schema v1 + RLS, Redis, deploy empty services | A live URL exists on day 3 |
| 1–2 | Walking skeleton: replay source → stub ASR → stream → socket → browser | A WAV plays through and words appear, deployed |
| 2–4 | Deepgram + Discord voice ‖ corpus + pgvector + hybrid retrieval ‖ frontend shell | Live audio transcribes; `/api/search` returns real mined docs in < 2 s |
| 4–6 | Redaction, ASR repair, normalisation, Groq extractor, regex baseline, live retrieval. **Benchmark annotation begins.** | Entities and matches appear live during a real call |
| 6–8 | Post-mortem + fallback + corpus write-back; auth/RLS; degradation ladder; replay; Ollama and faster-whisper adapters | Close an incident → post-mortem exists → next incident retrieves it |
| 8–10 | Freeze benchmarks; run eval harness and ablation; tune on dev split only; instrumentation | Results tables populated with real numbers |
| 10–11 | Pre-register and run the MTTR study; polish | Study data collected |
| 12 | Rehearse, record fallback, freeze, write report | Done |

Ordering principle: **the thinnest end-to-end loop is deployed in week 1 and never allowed to break.** v1's plan deferred integration to Phase 3, which is where waterfall projects discover that nothing fits together.

**Long poles:** corpus mining (week 2), Discord voice receive (working by week 3), benchmark annotation (week 4).

---

## 9. Dependencies and Risks

| # | Risk | Mitigation |
|---|---|---|
| 1 | Corpus quality — thin or repetitive mined documents make retrieval look bad regardless of code | Start week 2; ≥ 150 real documents before synthetic expansion |
| 2 | Benchmark slips — without it, no claim can be made | Week 4 start; annotation is everyone's job; two annotators with κ reported |
| 3 | Discord voice-receive flakiness | Week 3 deadline; `WavReplaySource` always available |
| 4 | Groq/Deepgram availability and rate limits | Retries with backoff, token budget, Ollama and faster-whisper adapters, nightly live-provider integration run |
| 5 | ASR errors on technical jargon propagating into entity misses | Keyterm boosting, `asrRepair` dictionary, measured directly as technical-term recall |
| 6 | Scope creep back toward removed BE-M5 auto-inference and BE-M6 | Out of spec; re-adding requires an explicit recorded decision |

---

## 10. Acceptance Criteria

1. Live Discord audio is transcribed, entities extracted, and matches retrieved in real time and streamed to a deployed dashboard.
2. p95 end-to-end latency ≤ 2 s, evidenced by per-stage instrumentation.
3. Entity extraction F1 reported per type on the frozen test split, alongside the regex baseline and inter-annotator agreement.
4. Retrieval reports Recall@5, MRR, and p95 latency across the full four-configuration ablation.
5. Every closed incident produces a persisted, retrievable post-mortem — including with the LLM provider unavailable.
6. A closed incident's post-mortem is retrievable as a match by a subsequent incident.
7. Redaction demonstrably prevents known secret patterns from reaching any external provider or the database.
8. The MTTR study is pre-registered, executed, and reported with n, effect size, and stated limitations.
9. The system runs end-to-end with `LLM_PROVIDER=ollama` and `ASR_PROVIDER=faster-whisper`, with no incident content leaving the deployment.

---

## 11. Out of Scope (v1)

Production telemetry, log, metric, and trace correlation; SSO and fine-grained RBAC; multi-language transcription; auto-remediation; ingestion sources beyond Discord and file replay (Zoom, Meet, and Slack Huddles are the first post-v1 extensions, and slot in behind `AudioSource` without pipeline changes); Whisper fine-tuning, which is revisited only if measured technical-term recall shows it to be the dominant error source.

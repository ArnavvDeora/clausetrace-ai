# ClauseTrace AI — Phase 3: Memory (design addendum)

> **This is an addendum, not a replacement.** The retrieval architecture is already
> settled in [the design specification](2026-08-09-clausetrace-design.md) §4.1–4.5:
> the `knowledge_docs` DDL and corpus composition targets, the chunking scheme and
> indexes, the three-signal RRF + IDF fusion, and the situation query. Where this
> document and the design spec disagree, the design spec wins.
>
> Recorded here are the four decisions Phase 3 needs that §4 does not make, plus the
> module boundaries and testing strategy that follow from them.

**Predecessors:** Phase 1 (PR #13), Phase 2 (PR #26), Phase 2 cleanup (PR #27).

## Scope

Phase 3 delivers **offline memory plus a search surface**. It ends at
`POST /api/search`. The rolling situation query of §4.4 — debounce, material-change
detection, live re-query — belongs to Phase 4, which owns the live pipeline that
produces the entity set the query is built from.

| Unit | Responsibility | Depended on by |
|---|---|---|
| `packages/embed` | 384-dimension local ONNX embedding of a string | api (query vector), seed script (chunk vectors) |
| `packages/extract` | `regexExtractor` and the `entity_type` vocabulary | seed script now, live pipeline in Phase 4 |
| `scripts/mine-corpus.mjs` | URL list → structured corpus JSON | nothing; a script, never imported by a server |
| `scripts/seed-corpus.mjs` | corpus JSON → docs, chunks, entities, IDF | nothing |
| `db/migrations/003_knowledge.sql` | The §4.1–4.3 DDL | everything |
| `apps/api/src/retrieval/` | Three arms, RRF fusion, `POST /api/search` | the dashboard, in Phase 4 |

The embedder and the extractor are packages rather than api modules because the
offline scripts and the server process both need them. Mining is the opposite case:
it touches the network and an LLM, so it stays a script and no server imports it.

## Decision 1 — The corpus is mined, LLM-structured, and human-reviewed

A curated `fixtures/corpus-sources.json` drives `mine-corpus`: fetch each URL,
extract the main article text, and have Groq structure it into `title`, `symptoms`,
`root_cause`, `resolution`, and optional `timeline` and `affected_services`.

Rejected: heuristic structuring on headings — public post-mortems share no structure,
so coverage would be poor. Rejected: hand-annotation of 150 documents — the highest
quality and the slowest path, and it blocks every downstream retrieval task.

This pulls Groq forward from Phase 4. It appears **only in the miner script**, behind
a structurer port, so no test and no server process needs the credential.

## Decision 2 — `regexExtractor` moves into Phase 3

The exact-overlap arm needs `doc_entities` populated with typed, canonicalised
entities, and IDF computed over them. Rather than defer the arm to Phase 4, Phase 3
builds the deterministic extractor — `ERROR_CODE`, `FILE_PATH`, `API_ENDPOINT`,
`SERVICE_NAME`, `VERSION` — and runs it at corpus ingest.

Three things follow. The most distinctive retrieval claim in the spec is measurable
in Phase 3 rather than Phase 4. Phase 6's ablation baseline exists early, which is
where it is needed. And Phase 4 shrinks to adding the Groq extractor on top of a
working one, instead of building both.

## Decision 3 — The corpus is a committed artifact

`mine-corpus` writes one JSON file per document to `fixtures/corpus/`, and those
files are committed. `seed-corpus` is a separate step that loads them into Postgres.

Reproducibility is the reason: everyone and CI get byte-identical data, retrieval
numbers do not drift as web pages change or disappear, and ranking can be tested on
real documents. It is also the exact artifact Phase 6 annotates against — a benchmark
built on a corpus that shifts underneath it is not a benchmark.

**Only the structured summary and `source_url` are stored — never the verbatim
article.** That is what makes it defensible to keep 150 third-party post-mortems in
the repository.

Mining is incremental and idempotent: a URL whose file already exists is skipped
unless `--force` is passed. The human spot-check is the pull request diff — the
corpus arrives as reviewable JSON rather than as opaque database state.

## Decision 4 — The embedding model is baked into the image

A build step downloads the quantised all-MiniLM-L6-v2 ONNX model and copies it into
the Docker image; the embedder loads it from a local path.

Rejected: downloading on first use to a Fly volume — it needs a volume and a network
egress path, and the first query on every fresh machine pays a multi-second download
against a p95 ≤ 2 s budget. Rejected: Git LFS — a binary blob in the repository, and
LFS required in CI and on every clone.

## Retrieval

Three arms, each its own function over its own SQL, composed in TypeScript rather
than fused into a single query:

| Arm | Mechanism |
|---|---|
| entity | `doc_entities ∩ query entities`, scored `Σ IDF` |
| lexical | `ts_rank_cd` over chunk `tsv` |
| semantic | pgvector cosine over chunk `embedding`, via hnsw |

Each returns a ranked chunk list. Chunks roll up to their parent document by max
rank, and Reciprocal Rank Fusion (`k = 60`) combines the three rankings. Every match
carries its per-signal contributions, so a result is explainable rather than an
opaque similarity number.

Composing in TypeScript rather than SQL is what makes each arm independently
testable, and what turns Phase 6's four-configuration ablation into a config flag
instead of a rewrite.

IDF is computed over the corpus at seed time. `refreshIdf()` is exported for Phase 5,
which re-runs it when a closed incident is indexed.

`POST /api/search` takes `{ situationText, entities[], limit? }` and returns matches
carrying `docId`, `title`, `resolution`, `score`, per-signal contributions, and
`sourceUrl`. Zod parses the body; a malformed one is a 400.

## Testing

No test requires a network credential — the Phase 2 line holds.

| Unit | How it is tested |
|---|---|
| `embed` | Determinism for fixed input, dimension 384, and a paraphrase-beats-unrelated cosine sanity check |
| `extract` | Table-driven cases per entity type, including near-misses that must not match |
| Each retrieval arm | Against a real Postgres seeded from ~15 committed corpus documents |
| RRF fusion | A pure function, over synthetic rankings |
| `POST /api/search` | supertest against a real pool |
| `mine-corpus` | A local HTTP fixture server plus a fake structurer port — the fake-Deepgram-server pattern from Phase 2 |

## Definition of Done

- [ ] `pnpm test` green, no test requiring a credential
- [ ] `pnpm typecheck` and `pnpm -r build` clean; CI green on both jobs
- [ ] ≥ 150 `MINED_PUBLIC` documents committed under `fixtures/corpus/`, each with a `source_url`
- [ ] `seed-corpus` loads them into `knowledge_docs`, `knowledge_chunks`, and `doc_entities` with IDF computed
- [ ] `POST /api/search` returns ranked matches with per-signal contributions in under 2 s against the full corpus
- [ ] Each of the three arms can be disabled by configuration, ready for Phase 6's ablation

# ClauseTrace AI — Phase 6a: Evaluation harness and instrumentation (design addendum)

> **This is an addendum, not a replacement.** The evaluation methodology is specified
> in [the design specification](2026-08-09-clausetrace-design.md) §7: test layers in
> §7.1, entity extraction in §7.2, retrieval in §7.3, observability in §7.5, and the
> reporting rule in §7.7. Recorded here are the decisions §7 does not make.

**Predecessors:** Phases 1–5a (PRs #13 → #38).

## Scope

§7 is four subsystems. This addendum covers the first:

| Sub-project | Status |
|---|---|
| **6a — Harness, benchmark formats, instrumentation** | This document |
| 6b — ASR word error rate and technical-term recall (§7.4) | Later; needs recorded clips |
| 6c — Post-mortem LLM-as-judge (§7.4) | Later; needs ~10 human-rated samples to validate the judge |
| 6d — MTTR study (§7.6) | Phase 7; pre-registered before it runs |

6a delivers acceptance criteria 2, 3 and 4 — measured latency, entity F1 against a
frozen split with the regex baseline reported alongside, and the four-configuration
retrieval ablation.

## Decision 1 — benchmark segments are written, and said to be

§7.2 assumes ~200 hand-annotated transcript segments. There are no recorded war-room
calls: the only speech in the repository is a fifteen-second demo fixture.

**The team writes realistic incident dialogue**, seeded by the post-mortems already
mined, and annotates the spans. Deriving segments from the mined prose instead would
measure the extractor on the wrong distribution — written prose is not speech, and an
F1 from it would not transfer to a live call.

Synthetic data is honest when it is labelled as such. §7.7 already requires stated
limitations, so "segments are author-written, not transcribed from real incidents"
goes in the report next to the number. What it costs in external validity it returns
in a frozen benchmark that exists this week rather than after a scheduling exercise.

## Decision 2 — the benchmark is committed JSONL

`fixtures/benchmark/segments.jsonl` and `fixtures/benchmark/queries.jsonl`, one record
per line, committed to the repository.

JSONL because it diffs line by line: an annotation change is reviewable in a pull
request the way a corpus document is, rather than arriving as an opaque blob. Every
record carries `split` and `annotator`, which is what makes the dev/test discipline
and Cohen's κ computable at all.

## Decision 3 — the reporting rule is enforced, not trusted

§7.7 requires the benchmark frozen before tuning, prompts tuned on the dev split, and
the test split touched once at the end.

The harness scores **dev by default and refuses the test split unless `--final` is
passed**. Each final run appends a dated line to `fixtures/benchmark/test-runs.log`.

If the test split is touched five times, the log says so and the report has to say so
too. A discipline that depends on remembering is a discipline that quietly lapses
under deadline, and this one decides whether the headline numbers mean anything.

## Decision 4 — scoring is pure, and tested against hand-computed answers

Every metric is a pure function over labelled data: precision, recall and F1 on exact
spans; IoU ≥ 0.5 for `STACK_TRACE`; Recall@5 and MRR; Cohen's κ.

Each is tested against an example worked out by hand, not against its own output. A
scoring bug does not announce itself — it silently invalidates every number in the
report, including the ablation that §7.3 calls the strongest artefact the project
produces.

## Decision 5 — the ablation reuses the retrieval code

`RetrievalConfig` already switches arms on and off; that was the reason Phase 3
composed the three arms in TypeScript rather than fusing them into one query. The
runner executes the four §7.3 configurations through the existing `search()` and
prints the table. No retrieval code is written for evaluation, so the thing measured
is the thing that ships.

## Components

| File | Responsibility |
|---|---|
| `packages/eval/src/entities.ts` | Precision, recall, F1, span matching, IoU |
| `packages/eval/src/retrieval.ts` | Recall@k, MRR |
| `packages/eval/src/agreement.ts` | Cohen's κ over the overlap set |
| `packages/eval/src/dataset.ts` | JSONL loading, schema, split filtering |
| `scripts/eval-entities.mjs` | Extractor scores, regex baseline beside the LLM |
| `scripts/eval-retrieval.mjs` | The four-configuration ablation table |
| `scripts/latency-report.mjs` | p50/p95 per stage from a log file |
| `packages/shared/src/stage.ts` | `timeStage` — one structured line per stage |
| `docs/benchmark-annotation.md` | The annotation protocol, so writing can start now |

`packages/eval` is a package rather than a script so the scoring functions are unit
tested. The scripts are thin entrypoints over built output, the same shape as
`mine-corpus.mjs` and `seed-corpus.mjs`.

## Instrumentation

`timeStage(stage, incidentId, fn)` wraps a pipeline stage, emits
`{ msg: 'stage', incidentId, stage, durationMs, degradeLevel }` on completion, and
returns the result. Applied to the stages §2.4 budgets: redaction and repair,
extraction, retrieval, embedding.

Token counts are in §7.5's line format but are not emitted here: only the Groq
adapters know them, and threading them through every stage for two call sites would
buy less than it costs. That is a deliberate omission, recorded here so the report
does not claim a column it never filled.

`scripts/latency-report.mjs` reads a log file, groups by stage, and prints p50, p95
and count — the §2.4 evidence and a primary figure.

## Testing

- Every metric against a hand-computed example, including the degenerate cases:
  no predictions, no gold spans, and a partial overlap that must not count as exact.
- Dataset loading rejects a malformed record rather than skipping it, for the same
  reason the corpus loader does: a benchmark quietly short two segments produces a
  number nobody can reproduce.
- The `--final` guard is tested: scoring the test split without it fails.
- `timeStage` is tested for the value it returns, the line it emits, and that a
  throwing stage still emits before propagating.

## Definition of Done

- [ ] `pnpm eval:entities` prints precision, recall and F1 per type, with the regex
      baseline and the LLM extractor side by side
- [ ] `pnpm eval:retrieval` prints the §7.3 ablation table across all four configurations
- [ ] Both refuse the test split unless `--final` is passed, and log when it is used
- [ ] Cohen's κ is reported over the overlap set
- [ ] `pnpm latency:report` prints p50/p95 per stage from a captured log
- [ ] `docs/benchmark-annotation.md` is complete enough for annotation to start without
      asking a question
- [ ] `pnpm test` green; no test requires a credential

## Out of scope

ASR word error rate and technical-term recall, the post-mortem judge and its human
validation, the MTTR study, and the benchmark content itself — the harness ships
empty and the team fills it.

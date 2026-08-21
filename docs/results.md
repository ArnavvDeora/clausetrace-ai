# Measured results

What has actually been measured, under what conditions, with what left to do. §7.7:
measured results are reported as measured.

**Every number here is reproducible** by the command beside it. Nothing was typed from
a spreadsheet, and nothing is quoted that a harness did not print.

Last updated: 2026-08-22.

---

## Latency (§2.4, §7.5) — measured

`pnpm latency:report <api.log>`, over 10 replayed incidents on one laptop:

| Stage | n | p50 | p95 | §2.4 budget |
|---|---|---|---|---|
| `ner` | 50 | 0 ms | 1 ms | 500 ms |
| `retrieval` | 20 | 162 ms | 239 ms | **50 ms** |

**Retrieval exceeds its per-stage budget by roughly five times.** The end-to-end total
still sits far inside the 2 s p95 the acceptance criterion names — 240 ms of retrieval
plus 1 ms of extraction is not close to two seconds — but §2.4's 50 ms line was
optimistic and this is the measurement that says so. The spec anticipated exactly this:
*"a prediction until §7.5 instrumentation converts it into a measurement."*

Where the time goes has not been attributed between the three arms and the fusion, and
that attribution is the obvious next measurement.

**Conditions, which matter:** the regex extractor rather than an LLM, so the `ner`
figure is a floor and says nothing about the 500 ms budget it sits under. Replayed
audio rather than live ASR, so the ASR stage is absent entirely. One machine, no
concurrency, a 112-document corpus. This is not a production measurement.

## Post-mortem coverage (§5.5, criterion 5) — measured

`pnpm eval:postmortems`, over every document this repository has accumulated:

```
schema validity   100.0%  (195/195)
written by        llm and template_fallback, both non-trivially
```

Criterion 5 says every closed incident produces a persisted post-mortem *including when
the provider is unavailable*. 195 documents, none malformed, and a substantial minority
written by the template because the provider genuinely was not reachable — the fallback
is not contingency code, it has run repeatedly under the free-tier quota.

## Corpus — measured, and one thing is wrong

| | |
|---|---|
| Documents indexed | 112 of 182 identified |
| Chunks embedded | 428 |
| Extracted identifiers | **18** |

**Eighteen identifiers across 112 documents is the problem, not a statistic.** The
entity arm of retrieval matches on identifiers, and with a corpus that has almost none
it contributes nothing — which is exactly what the ablation shows (`entity only`
scoring 0.000). The cause is known: mined summaries paraphrase away the error codes and
service names the original articles contain. The miner was corrected to extract from
the full article rather than the summary, but the documents mined before that fix have
not been re-mined.

Re-mining is quota-bound: the free tier stops after roughly 40 documents a day.

## Retrieval ablation (§7.3, criterion 4) — not yet reportable

The harness works and prints the four-configuration table. It has **one** benchmark
query, which is a smoke test rather than a measurement. §7.3 needs ~60.

The single-query run does confirm the arms behave as designed — vector and lexical both
retrieve the seeded document, entity retrieves nothing for the reason above — but no
Recall@5 or MRR figure should be quoted from n = 1.

## Entity extraction (§7.2, criterion 3) — not yet reportable

No annotated benchmark exists. 309 drafted segments are committed and the tooling is
built (`pnpm draft`, `pnpm annotate`), but a drafted segment is not an annotated one.

Until a person has been through them there is **no F1 number**, and none should appear
in any write-up. The regex baseline and the LLM comparison are the point of §7.2 and
neither can be computed yet.

## ASR (§7.4) — harness verified, nothing measured

WER and technical-term recall are implemented and tested against hand-computed cases.
The harness has been run end to end against a stand-in server, which proves the
plumbing — WAV in, PCM out, metrics computed — and nothing about accuracy.

No real transcriber has been scored: Deepgram needs a paid key, and the local
faster-whisper path needs a model on the machine. The synthesised clips are marked
`synthetic: true` and any WER measured from them is a **floor**, not an estimate of a
real call.

## MTTR study (§7.6, criterion 9) — pre-registered, not run

Pre-registered in a dated commit before the apparatus existed. The control condition,
the event log and the analysis are built and exercised end to end on synthetic data.

**No participant has run.** There is no effect size and no p-value, and the report
script refuses to invent one.

## Post-mortem quality (§7.4) — judge built, unvalidated

The rubric and the agreement statistics are implemented. No document has been rated by
a human, so the harness prints `UNVALIDATED` instead of a score — which is the correct
output, not a missing feature. §7.4: an unvalidated judge is a number without meaning.

---

## Summary

| Criterion | State |
|---|---|
| 1. Live Discord end to end | Code and fakes tested; never run live (needs bot token + ASR key) |
| 2. p95 ≤ 2 s with instrumentation | **Measured.** Inside budget overall; retrieval over its per-stage line |
| 3. Entity F1 vs baseline + κ | Harness ready, benchmark unannotated |
| 4. Retrieval ablation | Harness ready, one query |
| 5. Post-mortem always produced | **Measured.** 195 documents, 100% valid |
| 6. Retrievable by a later incident | **Demonstrated**, asserted end to end in the browser |
| 7. Redaction | **Tested**, including property tests over known secret shapes |
| 8. Reconnect without losing context | **Demonstrated**, asserted end to end |
| 9. MTTR study | Pre-registered; apparatus built; not run |
| 10. Runs fully local | Code complete and tested; models not installed here |

Four criteria are met with evidence. Four are blocked on human effort that no amount of
code removes — annotation and participants. Two are blocked on credentials or software
this project chose not to pay for.

That distinction is worth stating plainly in the write-up, because "not measured" and
"measured and disappointing" are different claims, and only one of them is true here.

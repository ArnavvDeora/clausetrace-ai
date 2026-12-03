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

Attributed per arm below: the semantic arm is ~174 ms and the lexical ~140 ms, running
concurrently, so the stage costs roughly the slower of the two.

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

## Corpus — measured

| | |
|---|---|
| Documents indexed | 177 mined of 182 identified (5 are dead links or unparseable) |
| Chunks embedded | 428+ |
| Identifiers | 135 across mined documents, 0.76 each |

Only 47 of 177 mined documents contain a single regex-matchable identifier. See the
ablation section below: this is a property of published post-mortems rather than a
defect in the miner, and it is why the entity arm scores zero.

`scripts/backfill-identifiers.mjs` re-extracts identifiers from every article with **no
LLM and no quota** — identifiers were always produced by the regex extractor, and the
only thing a full re-mine spends tokens on is regenerating summaries that are already
good.

## Retrieval ablation (§7.3, criterion 4) — measured, and still underpowered

`pnpm eval:retrieval`, 23 dev-split queries, **177-document corpus**:

| Configuration | R@1 | R@3 | R@5 | MRR | p95 | arm p95 (e/l/s) |
|---|---|---|---|---|---|---|
| vector only | 0.957 | 1.000 | 1.000 | 0.971 | 235 ms | 3 / 3 / 189 |
| lexical only | 0.957 | 1.000 | 1.000 | 0.978 | 356 ms | 1 / 353 / 0 |
| entity only | 0.000 | 0.000 | 0.000 | 0.000 | 1 ms | 0 / 0 / 0 |
| full hybrid | **1.000** | 1.000 | 1.000 | **1.000** | 520 ms | 13 / 470 / 475 |

### The result is not stable, and that is the finding

The same ablation, run three times at three corpus sizes:

| Corpus | vector MRR | lexical MRR | hybrid MRR |
|---|---|---|---|
| 130 documents | 0.971 | 0.978 | **1.000** |
| 134 documents | 0.949 | 0.978 | 0.978 (tie) |
| 177 documents | 0.971 | 0.978 | **1.000** |

The hybrid is never worse than the best single arm and is better in two of three runs —
but "better" is **one query out of 23** each time, and it disappeared entirely when the
corpus grew by four documents. At this sample size the ablation cannot demonstrate that
the three-signal design earns its complexity. That is the honest statement, and it is
not the one the architecture section of the spec assumes.

An earlier version of this document read the 130-document run as *"§4's argument for
RRF, measured"*. It was not; it was one query.

What would settle it: §7.3's ~60 queries rather than 23, several relevant documents per
query rather than one, and a corpus where the answer is not findable by three of four
configurations at k = 5.

### Latency: the lexical arm is the cost, and it scales with speech

At 177 documents the lexical arm reached **1048 ms p95** before it was bounded. The
database is not the problem — the same query plan runs in 0.5 ms — the cost is
`ts_rank_cd`, which must score every matching chunk and cannot be indexed. An
unbounded OR query over a 47-term situation asks it to rank most of the corpus.

Measured on the dev split, capping the query:

| Cap | lexical MRR | hybrid MRR |
|---|---|---|
| 20 terms | 0.678 | 0.949 |
| 30 terms | 0.828 | 0.978 |
| 45 terms | 0.978 | 1.000 |
| uncapped (~47) | 0.978 | 1.000 |

**Capping is not a free latency fix.** Every setting low enough to save meaningful time
costs recall, so the cap ships at 45 — where it barely binds — as a bound on the tail
rather than as a tuning knob. `situationText` is windowed to sixty seconds, and a room
talking quickly can put far more than 47 distinct terms in that window; the cap stops
that case and does not pretend to fix the p95 above.

One thing the cap did show clearly: at 30 terms the lexical arm loses 15 points of MRR
and **the hybrid loses two**. The arms are complementary under degradation, which is a
better argument for fusion than the one-query difference above — though it is still a
single benchmark at n = 23.

### The entity arm is inert, and more mining will not fix it

| Source | Documents | Identifiers | Per document |
|---|---|---|---|
| Mined public post-mortems | 177 | 135 | **0.76** |
| Self-generated incident post-mortems | 1 | 4 | **4.00** |

Only 47 of 177 mined documents contain a single regex-matchable technical identifier.
This was diagnosed earlier as documents mined before an extractor fix, and that was
wrong: re-extracting identifiers from every article — no LLM, no quota, just the regex
over the full text — moved the total from 149 to 101, because a *tightened* extractor
correctly rejected false positives like `edge-case` and `re-auth`.

The real cause is the corpus itself. **Public post-mortems are written for outsiders.**
They say "elevated error rates in our storage layer", not "ERR_5011 in payment-svc".
The identifiers the entity arm matches on are precisely what a company redacts before
publishing.

That reframes the arm rather than condemning it: at 4.0 identifiers per document
against 0.57, **the entity arm is a mechanism for retrieving your own history, not the
internet's** — and the write-back loop, where a closed incident's post-mortem is indexed
with the identifiers people actually said out loud, is where it earns its place. That is
a testable claim and it is not yet tested: it needs a benchmark of queries against
self-generated incidents, which needs incidents.

### How these queries were built

Each is a run of drafted dialogue about one corpus incident, with that incident as the
single relevant document — **known-item retrieval**: "given a paraphrase of document D,
find D". A query that retrieves a genuinely relevant *other* document is scored as a
miss, so recall is a lower bound. One query is hand-written; the other 38 are generated
and carry `derivedFrom` so nobody reads them as human-authored.

The test split (16 queries) has not been touched (§7.7).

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
| 4. Retrieval ablation | **Measured**, and underpowered: the hybrid matches but does not beat lexical alone |
| 5. Post-mortem always produced | **Measured.** 195 documents, 100% valid |
| 6. Retrievable by a later incident | **Demonstrated**, asserted end to end in the browser |
| 7. Redaction | **Tested**, including property tests over known secret shapes |
| 8. Reconnect without losing context | **Demonstrated**, asserted end to end |
| 9. MTTR study | Pre-registered; apparatus built; not run |
| 10. Runs fully local | Code complete and tested; models not installed here |

Five criteria are met with evidence. Three are blocked on human effort that no amount
of code removes — annotation and study participants. Two are blocked on credentials or
software this project chose not to pay for.

That distinction is worth stating plainly in the write-up, because "not measured" and
"measured and disappointing" are different claims, and only one of them is true here.

## Call 1 replay with an attached design doc (Stage 4, 2026-12-03)

`node --env-file=.env scripts/eval-call.mjs --glossary fixtures/eval-v2/call1/glossary.json [--recommend] [--doc fixtures/eval-v2/call1/design-doc.md]`, model `openai/gpt-oss-120b` (the default; `GROQ_MODEL` was not set, as printed in the run output).

What is modelled: as in production, the repair dictionary is team terms + built-in keyterms only. The attached document's terms are listed but **not applied**: in production they only bias Deepgram's keyterms, and Deepgram keyterm biasing is not modelled on a text transcript. The notes call carries document passages only when it is also recommending (as live), so `--doc` turns recommendations on and `--recommend` turns them on without a document, which makes (a) the fair baseline. After every notes update the real conflict checker runs against the document, and what it flags becomes the live conflicts that drive the passage queries (the fixture has no agenda, so with no conflict yet the query falls back to the meeting title, as in production).

| | base (no recs, no doc) | (a) recs, no doc | (b1) recs + doc | (b2) recs + doc |
|---|---|---|---|---|
| decisions recall (final) | 80% (4/5) | 80% (4/5) | 80% (4/5) | 100% (5/5) |
| action items recall | 100% | 100% | 100% | 100% |
| owners accuracy | 67% (2/3) | 67% (2/3) | 100% (3/3) | 100% (3/3) |
| junk bullets | 0 | 0 | 0 | 0 |
| checklist terms in repaired transcript | 100% | 100% | 100% | 100% |
| glossary terms in final notes | 7/8 | 6/8 | 6/8 | 7/8 |
| passages sent (max per notes call) | n/a | n/a | 1 | 1 |
| conflicts found vs the doc | n/a | n/a | 1 | 1 |
| rate-limit waits / failed updates | 5 / 0 | 1 / 1 | 6 / 0 | 9 / 3 |

Conflicts: (b1) `contradicts · design doc · Tokens · Access tokens expire in one hour and refresh tokens last thirty days`; (b2) `updates · design doc · Tokens · Access tokens will expire in one hour and refresh tokens will last thirty days`. The Redis TTL conflict (60 s vs 300 s) was not found in either run. Failed updates are Groq `400 json_validate_failed` replies (the model returned invalid JSON), not 429s; 429s were waited out and no run was stopped by one.

These are single live runs on a free model, and differences of one item (20 points on 5 decisions, 33 on 3 owners) are within run-to-run noise. Against (a), decision recall did not drop in either (b) run, so the passage block is not shown to distract the notes call in this replay; it is also not shown to help.

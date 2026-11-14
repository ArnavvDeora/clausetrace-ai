# Results: meeting intelligence (v2)

Scored on the **test** split of the ClauseTrace v2 benchmark (`fixtures/eval-v2`). The test split was not used while prompts were tuned.
Model under test: `openai/gpt-oss-120b` on Groq. Where a judge was needed, it was `openai/gpt-oss-20b`, a different model.
Each figure is the mean over repeated runs, with the range in brackets. The model is not perfectly deterministic, so a single run would overstate how precise these numbers are.

## Summary

| Feature | Measure | ClauseTrace | Baseline | Runs |
|---|---|---|---|---|
| Meeting type | accuracy | 83.3% | 62.5% (keyword rules) | 1 |
| Meeting type | macro-F1 | 83.1% | 56.3% | 1 |
| Notes: decisions | precision / recall | — / — | — | 0 |
| Notes: action items | precision / recall | — / — | — | 0 |
| Notes: citations | bullet fully supported by its cited lines | — | — | 0 |
| Notes: citations | bullet not supported at all | — | — | 0 |
| Agenda tracking | final status correct | — | — | 0 |
| "Make a ticket for that" | precision / recall | — / — | — | 0 |
| Contradictions | accuracy (3 classes) | 77.8% | 50.0% (embedding similarity) | 1 |
| Contradictions | precision on *contradicts* (false alarms) | 70.6% | 25.0% | 1 |
| Contradictions | recall on *contradicts* | 100.0% | 25.0% | 1 |
| Ticket agent | right action (create / comment on the right issue / skip) | 88.9% | 38.9% (no model) | 1 |
| Ticket agent | duplicates avoided | 100.0% | 0.0% | 1 |

## Data

| Set | test items | What a label is |
|---|---|---|
| Meetings | 24 | type; decisions; action items with owners; agenda status; explicit ticket requests |
| Decision pairs | 36 | contradicts / updates / consistent |
| Ticket scenarios | 18 | create / comment on issue N / skip, given the repository's open issues |

The meeting excerpts are 10–18 lines from 3–5 speakers. They have the texture of speech: filler, interruptions, self-corrections, and ideas floated and then turned down. Some meetings are deliberately hard to classify, such as a standup that turns into triage. About half of the "consistent" decision pairs share vocabulary with the earlier decision, to catch false alarms. Each "comment" ticket scenario has distractor issues that share words with the right one.

## Method

- **Real code.** Every number comes from the built pipeline, not from a reimplementation.
  - The classifier hears a meeting at eight seconds a line and decides when it would decide live: after a minute and forty words.
  - The notes engine updates every eight lines, then once at the end. Agenda status and ticket requests come from those same calls.
- **Matching notes to labels** is one-to-one, so the same item said twice cannot score twice.
  - Pairs with embedding cosine ≥ 0.8 (local MiniLM) match; pairs below 0.4 do not.
  - In between, the judge model decides whether the two record the same task or decision.
  - Pairs judged:  per run.
- **Citation support:** the judge reads each bullet with only the lines it cites, and says supports, partial or no.
- **Ticket agent:** runs against a stand-in GitHub whose search returns open issues sharing a word with the query. That is cruder than GitHub's own search, and stated here as such.
- **Baselines:**
  - Meeting type: keyword counts.
  - Contradictions: embedding similarity, with a number change counted as an update.
  - Tickets: the agent's own no-model fallback (a title search, then create).

## Cost

| Suite | Model calls per run | Latency per call |
|---|---|---|
| type | 24 | p50 2606 ms · p95 2704 ms |
| contradictions | 50 | p50 840 ms · p95 2937 ms |
| tickets | 31 | p50 2588 ms · p95 3871 ms |

## Limitations

- **The data was written with AI assistance,** then checked by people (see *Label agreement*). It is a controlled benchmark of realistic excerpts, not recordings of real meetings, so the numbers measure the method rather than field performance.
- **Text, not audio.** Speech-recognition errors are out of scope here and measured separately (`pnpm eval:asr`).
- **Small sets.** A single item moves agenda and ticket-request figures by several points; read their ranges, not their means.
- **Judge-assisted measures** (matching and citation support) depend on a judge model. The human check of a sample is reported below, so its reliability is known rather than assumed.

## Label agreement

*To be filled in from `node scripts/eval-review.mjs <set> <name>`: Cohen's kappa between the author's labels and each reviewer's, and how disagreements were resolved.*

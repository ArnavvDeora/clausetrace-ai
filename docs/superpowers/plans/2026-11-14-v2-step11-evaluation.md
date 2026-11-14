# v2 step 11: measuring the meeting intelligence

**Goal.** The report's results chapter has numbers that can be defended: each AI feature, measured on labelled data, against a baseline. The data is split dev/test, so prompts can be tuned on dev while test is scored once.

## Datasets (`fixtures/eval-v2/`)

All are JSONL, with one object per line. Every item has `id` (unique string) and `split` (`"dev"` or `"test"`, about 40% dev and 60% test).

### `meetings.jsonl`: 40 meeting excerpts, 10 per type

```json
{
  "id": "m01", "split": "test",
  "type": "incident" | "standup" | "planning" | "brainstorm",
  "title": "Checkout errors on payments",
  "agenda": ["optional", "agenda items"],
  "lines": [{ "id": "l1", "speaker": "Priya", "text": "..." }],
  "gold": {
    "decisions": ["Roll back the payments deploy"],
    "actionItems": [{ "text": "Arun writes the post-mortem", "owner": "Arun" }],
    "agendaStatus": { "agenda item text": "pending" | "discussed" | "decided" },
    "ticketRequests": ["text of an action item someone explicitly asked to file as a ticket"]
  },
  "ambiguity": "optional note when the type is arguable"
}
```

- **Excerpt shape:**
  - 10–18 lines from 3–5 speakers.
  - The speech is natural: fillers, interruptions, people correcting themselves, mixed topics.
- **Gold labels:**
  - Decisions are things the group actually settled.
  - Action items are commitments with an owner where one was named.
  - Ideas floated and rejected are neither.
- **Optional parts:**
  - About 12 meetings carry an `agenda`, with `agendaStatus` for every item. At least one item per meeting is never reached.
  - About 8 meetings contain an explicit "make a ticket for that" request, listed in `ticketRequests`.
- **Ambiguous type:** about 6 meetings are hard to classify, such as a standup that turns into planning. `type` holds the best label and `ambiguity` explains why.

### `contradictions.jsonl`: 60 decision pairs

```json
{ "id": "c01", "split": "test",
  "earlier": "Sessions are stored in Redis with a one hour expiry",
  "decision": "Sessions will be stored in Postgres",
  "gold": "contradicts" | "updates" | "consistent",
  "why": "a different option for the same question" }
```

- **Mix:** about 20 of each relation.
- **Contradicts:** a different option for the same question.
- **Updates:** the same choice with a changed detail (number, date, scope).
- **Consistent:** agrees, or concerns something else. About half of these share vocabulary with the earlier decision, to catch false alarms.

### `tickets.jsonl`: 30 ticket scenarios

```json
{ "id": "t01", "split": "test",
  "item": { "text": "Dev builds the session expiry handling", "owner": "Dev" },
  "lines": [{ "speaker": "Dev", "text": "..." }],
  "existing": [{ "number": 7, "title": "...", "body": "..." }],
  "gold": { "action": "create" | "comment" | "skip", "number": 7 } }
```

- **Mix:** about 12 create, 12 comment (exactly one existing issue covers the item, alongside 1–3 distractors that share words), and 6 skip (not work: a reminder to think, a social note).

## Metrics (`packages/eval/src/meetings.ts`, pure and unit-tested)

- **Meeting type:**
  - Accuracy, macro-F1 and the confusion matrix.
  - Baseline: keyword rules.
- **Notes:**
  - Precision and recall for decisions and for action items. Generated bullets are matched one-to-one to gold items by embedding similarity (local MiniLM, cosine of at least 0.6, greedy).
  - Citation support: a judge model (`openai/gpt-oss-20b`, a different model from the one under test) rates each bullet's cited lines as supports, partial or no. The report gives the support rate, with a human audit of a 30-bullet sample (weighted kappa against the judge).
  - Guard drop rate.
- **Contradictions:**
  - Accuracy, and per-class precision/recall/F1.
  - The headline is **precision on contradicts**, because a false alarm interrupts the room.
  - Baseline: embedding similarity plus a negation cue, with no model.
- **Agenda:** final-status accuracy per item.
- **Tickets:**
  - Action accuracy, duplicate avoidance (comment cases handled without a create), and a wrong-number rate.
  - Baseline: the no-model fallback.
- **Every run:** model calls, p50/p95 latency, and the provider used.

## Runner

`pnpm eval:v2 <type|notes|contradictions|agenda|tickets|all> [--split dev|test] [--final]` writes `docs/eval/results-v2/<suite>-<split>.json` and a Markdown table. Test needs `--final`, through the existing guard.

## Label review

`scripts/eval-review.mjs <dataset>` shows each item to a teammate, who confirms or changes the gold label. Agreement (Cohen's kappa) between author and reviewer goes in the report, and disagreements are resolved before the final test run.

## Honesty

The data is AI-authored, then reviewed by people, and it isn't real meetings. The report says that, and treats the numbers as a controlled benchmark rather than field performance.

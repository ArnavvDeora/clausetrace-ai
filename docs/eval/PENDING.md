# Pending evaluation runs

The evaluation code and datasets are finished. These runs are still outstanding.

## Blocked: needs a Groq payment method (or a day's wait per run)

Groq's free tier allows about 200,000 tokens a day for `openai/gpt-oss-120b`.
- One notes run on the test split needs more than that. On 2026-11-14, 110 of its 134 calls failed. That run is kept as `results-v2/invalid-notes-test-ratelimited.json` and is not reported.
- The other suites each fit in a day.

| Run | Command | Status |
|---|---|---|
| Notes, test, run 1 | `node --env-file=../../.env scripts/eval-v2.mjs notes --split test --final` | **to redo** |
| All suites, test, run 2 | `... eval-v2.mjs <suite> --split test --final --run 2` | to do |
| All suites, test, run 3 | `... --run 3` | to do |

When they are done:
1. Run `node scripts/eval-report.mjs --split test` to regenerate `docs/eval/results-v2.md`.
2. Delete the invalid file.

## Blocked: needs teammates

- `node scripts/eval-review.mjs <meetings|contradictions|tickets> <name>`: label agreement (Cohen's kappa) for the *Label agreement* section.
- `node scripts/eval-judge-audit.mjs <name>`: human check of the judge, run after the notes test run is redone.

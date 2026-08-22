# What is left, in order

Every remaining task needs a person or a credential. The code is done; this is the
running order for the parts that are not code.

Tick these off in the repo as you go.

---

## 0. Tonight — 20 minutes, everyone

The two things that block everything else are both waiting on people, and both can
start in the next twenty minutes.

### 0a. Split the mining across five free accounts

The corpus is at **130 of 182**, and one free Groq key mines roughly 25–40 documents a
day before the quota stops it. On one key the corpus finishes in two days and the
*re-mine* takes four more — nearly a week.

On five keys it finishes tomorrow.

Each person, once:

1. Sign up at <https://console.groq.com> (free, no card).
2. Create an API key.
3. In their own clone: `echo "GROQ_API_KEY=gsk_..." > .env`
4. Run `pnpm mine`

Whoever finishes first commits the new `fixtures/corpus/*.json` files. Already-mined
URLs are skipped, so overlapping runs waste a little quota but break nothing.

**You do not need a re-mine for the identifiers.** That was the earlier advice and it
was wrong. Identifiers are produced by the regex extractor from the article, not by the
model — the only thing `pnpm mine --force` spends quota on is regenerating summaries
that are already fine. This costs nothing and takes two minutes:

```bash
pnpm backfill:identifiers --all   # re-reads every article, no LLM
pnpm seed:corpus
pnpm eval:retrieval
```

It has already been run. The result is in [results.md](results.md) and it is not the
one anybody expected: only 32 of 130 mined post-mortems contain a single matchable
identifier, because published post-mortems are written for outsiders and say "elevated
error rates in our storage layer" rather than "ERR_5011 in payment-svc". More mining
will not change that.

**Done when:** `ls fixtures/corpus/*.json | wc -l` is 182. Do not expect the
`entity only` row to move; see above for why, and what would actually test that arm.

### 0b. Start annotating

This is the long pole. The project's own spec flags it: *"week 4, not week 8;
unparallelisable at the end."* 309 drafted segments are already committed and waiting.

Each person, 40 segments, about 45 minutes:

```bash
pnpm annotate --annotator <your-name> --split dev
```

You are shown one line at a time. Type what you see:

```
> SERVICE_NAME payment-svc
  ✓ SERVICE_NAME 23–34
> ERROR_CODE ERR_5011
  ✓ ERROR_CODE 47–55
> done
```

`none` if the line has nothing, `undo` to remove the last mark, `skip` to leave it,
`quit` to stop — everything saved stays saved.

Read [benchmark-annotation.md](benchmark-annotation.md) first, especially the span
rules. `payment-svc` is a `SERVICE_NAME`; "the payment service" is not.

**Done when:** `wc -l fixtures/benchmark/segments.jsonl` is around 200.

---

## 1. Tomorrow — the agreement set

Cohen's κ needs thirty segments annotated by **two** people independently. Without it
the benchmark is one person's opinion rather than a measurement, and §7.2 requires the
figure.

Two people, 30 segments each, about 30 minutes:

```bash
pnpm annotate --annotator <your-name> --split dev --overlap
```

That mode shows only segments somebody else has already done, and refuses to show you
your own. **Do not compare notes first**, and do not resolve disagreements afterwards —
κ is reported, not negotiated.

Then:

```bash
pnpm eval:entities
```

**Done when:** the κ line reads `κ = 0.xxx over 30 doubly-annotated segments` — and
whatever number it is, that is the number that goes in the report.

---

## 2. Tomorrow — rate ten post-mortems by hand

The judge is built and prints `UNVALIDATED` until a human has rated the same documents.
One person, 30 minutes.

```bash
pnpm eval:postmortems --judge      # scores them, needs a Groq key
```

Then open ten of them and score each on the five criteria yourself, 1–5, using the
questions the judge was given (they are in `packages/eval/src/judge.ts`, and asking a
different question than the judge was asked would make the agreement meaningless).

Write `fixtures/benchmark/postmortem-human.jsonl`, one per line:

```json
{"id":"<incident uuid>","scores":{"accuracy":4,"completeness":5,"actionability":3,"clarity":4,"grounding":5}}
```

Re-run `pnpm eval:postmortems --judge`.

**Done when:** it prints a weighted κ instead of `UNVALIDATED`.

---

## 3. This week — the MTTR study

Ten to twelve participants. It is the only remaining acceptance criterion with no
evidence at all, and scheduling people is the slow part — **book them before you feel
ready**.

Read [mttr-study-protocol.md](mttr-study-protocol.md) fully first; it is short, and
half of it is about what would make the study worthless.

Once, before the first participant:

```bash
pnpm db:up && pnpm -r build
pnpm seed:corpus
pnpm study:relevance      # registers the correct answers, before anyone runs
```

Per participant, alternating condition by arrival:

```bash
pnpm study:session --participant p07 --condition control --scenario A
# hand them the URL it prints, say nothing for five minutes
pnpm study:session --finish <id> --confidence 4 --sus 72.5
```

At the end:

```bash
pnpm study:report --export
```

**Done when:** the report prints n, means, Cohen's d with an interval, and a p-value.
Report what it prints — including a null result. The limitations are already registered
in [the pre-registration](mttr-study-preregistration.md) and belong beside any number
you quote.

---

## 4. This week — the two credential-blocked criteria

Both are code-complete and untested against the real thing. Neither is on the critical
path; do them if someone has an afternoon.

### 4a. Criterion 1 — live Discord audio

Needs a Discord bot token and a Deepgram key (Deepgram gives $200 of free credit at
signup, which is far more than this needs).

```bash
# .env
DEEPGRAM_API_KEY=...
DISCORD_BOT_TOKEN=...
DISCORD_GUILD_ID=...
```

Invite the bot with **Connect**, **Speak** and **Send Messages**, then:

```bash
node scripts/live-check.mjs path/to/real-speech.wav     # verify Deepgram first
AUDIO_SOURCE=discord ASR_PROVIDER=deepgram node apps/ingest-worker/dist/index.js
```

**Done when:** somebody talks in the voice channel and the words appear in the browser.

### 4b. Criterion 10 — the fully local build

```bash
winget install Ollama.Ollama && ollama pull llama3.1:8b && ollama serve
docker run --rm -p 8000:8000 ghcr.io/speaches-ai/speaches:latest-cpu

LLM_PROVIDER=ollama node apps/api/dist/index.js
ASR_PROVIDER=faster-whisper AUDIO_SOURCE=wav REPLAY_WAV=fixtures/incident-checkout.wav \
  node apps/ingest-worker/dist/index.js
```

Then the ASR evaluation can finally produce a number:

```bash
pnpm clips                              # synthesises clips from the drafts
ASR_PROVIDER=faster-whisper pnpm eval:asr
```

**Done when:** the api's startup line reads
`{"msg":"ner configured","provider":"ollama","endpoint":"http://127.0.0.1:11434/v1"}`
and a replayed WAV transcribes with nothing hosted configured.

Leave `NER_PROVIDER` unset. An 8B model on a laptop CPU takes seconds per call against
a 500 ms budget, and the pipeline will sit at degrade level 1–2 for the whole call.

---

## 5. Last — the test split, once

Only after everything above is done and no prompt or threshold will be touched again:

```bash
pnpm eval:entities --split test --final
pnpm eval:retrieval --split test --final
```

The harness refuses without `--final`, and every use is dated in
`fixtures/benchmark/test-runs.log`. §7.7: the test split is touched **once**, at the
end. If a number disappoints, that is the result.

---

## The order matters

| | Task | Who | Blocks |
|---|---|---|---|
| 0a | Split the mining | everyone, 5 min each | the entity arm, criterion 4 |
| 0b | Annotate 40 each | everyone, 45 min | criterion 3 |
| 1 | The agreement set | two people, 30 min | κ, criterion 3 |
| 2 | Rate ten post-mortems | one person, 30 min | the judge figure |
| 3 | The MTTR study | everyone + participants | criterion 9 |
| 4 | Credentials | one person each | criteria 1 and 10 |
| 5 | The test split | one person, 5 min | the report |

Steps 0a and 0b are the ones that cannot be compressed later. Everything else can be
done in a day when it comes to it; annotation and participants cannot.

Current state of every criterion is in [results.md](results.md), which separates what
has been measured from what has not — and that distinction is worth keeping in the
write-up, because "not measured" and "measured and disappointing" are different claims.

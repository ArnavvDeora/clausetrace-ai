# Benchmark annotation

The harness is built and empty. This is how to fill it.

## What we are measuring

Two things, and they need different data:

- **Entity extraction** (§7.2) — `fixtures/benchmark/segments.jsonl`. Target: F1 ≥ 0.90
  for `ERROR_CODE`, `SERVICE_NAME`, `FILE_PATH` and `API_ENDPOINT`. `STACK_TRACE` is
  reported by overlap, with no target.
- **Retrieval** (§7.3) — `fixtures/benchmark/queries.jsonl`. Reported as a
  four-configuration ablation.

## The workflow

```bash
pnpm draft                                    # once, by one person
pnpm annotate --annotator <your-name> --split dev
```

`pnpm draft` reads the mined corpus and has a model write war-room dialogue for each
incident. `pnpm annotate` shows you one line at a time; you type what you see:

```
[12/40]  Priya

  okay checkout is down, payment-svc is throwing ERR_5011

> SERVICE_NAME payment-svc
  ✓ SERVICE_NAME 23–34
> ERROR_CODE ERR_5011
  ✓ ERROR_CODE 47–55
> done
```

You name the value; the tool finds the offsets. Commands are `<TYPE> <value>`, `undo`,
`none` (nothing in this segment), `skip`, `done`, `quit`. Everything saved stays saved,
so stopping halfway through is fine.

Target: ~200 segments, ~40 each across five people.

## Where the segments come from, and why they arrive unmarked

We have no recordings of real war rooms, so a model writes them from real post-mortems.
This is synthetic data and the report says so.

**The drafting tool marks no entities, and that is deliberate rather than unfinished.**
A benchmark whose labels were suggested by a system is a benchmark that system scores
well on: prime the annotator with the regex extractor's output and regex F1 rises,
prime them with the LLM's and the LLM's rises, and in both cases the number measures
agreement with a tool rather than correctness. §7.2 exists to compare those two
extractors, and the comparison is worth nothing if either of them wrote the answer key.

Generating the *text* is a different matter — the text is the input, the labels are the
measurement. Marking spans in dialogue a model wrote is the same work you would do on a
real transcript.

## Segment format

You should not need to write these by hand — `pnpm annotate` produces them — but this
is what it writes, one JSON object per line:

```json
{"id":"seg-0001","text":"okay checkout is down, payment-svc is throwing ERR_5011","split":"dev","annotator":"example","entities":[{"type":"SERVICE_NAME","start":23,"end":34,"value":"payment-svc"},{"type":"ERROR_CODE","start":47,"end":55,"value":"ERR_5011"}]}
```

- `start` and `end` are character offsets into `text`, end-exclusive. Check them:
  `node -e "const t='...'; console.log(t.slice(START, END))"` must print exactly the value.
- `split` is `dev` or `test`. Aim for roughly 70/30. **Decide the split when you write
  the segment**, not after seeing a score.
- `annotator` is your name, and it is what makes agreement measurable.

## What counts as a span

- **ERROR_CODE** — `ERR_5011`, `SQLSTATE-53300`, `HTTP 503`. The code only, not the
  words around it.
- **SERVICE_NAME** — `payment-svc`, `pg-primary`, `checkout-api`. A named component,
  not a description: "the payment service" is not a span.
- **FILE_PATH** — `src/db/pool.ts`. Needs a real extension.
- **API_ENDPOINT** — `POST /api/checkout`. Verb and path together.
- **STACK_TRACE** — the frame, e.g. `at Object.connect (/app/pool.js:42:15)`.

Mark what was *said*. If someone says "err five oh one one", that is not an
`ERROR_CODE` span — and the fact that ASR mangles it is exactly what §7.4 measures.

## The overlap set, and why it exists

**Thirty segments must be annotated by two people, under the same id.** That set is
the only reason we can report Cohen's κ, and a benchmark without an agreement figure
is one reviewer's opinion rather than a measurement.

```bash
pnpm annotate --annotator <your-name> --split dev --overlap
```

That mode shows only segments somebody else has already done, and refuses to show you
your own — agreement with yourself is not agreement.

Annotate independently. Do not compare first, and do not resolve disagreements before
the number is computed: κ is reported, not negotiated.

## Queries

```json
{"id":"q-0001","split":"dev","situationText":"checkout is returning errors and the connection pool looks exhausted, postgres connections keep timing out after the deploy","entities":[{"type":"ERROR_CODE","canonicalValue":"ERR_5011"}],"relevant":["https://incident.io/blog/clouds-caches-and-connection-conundrums"]}
```

`relevant` holds `source_url` values from `fixtures/corpus/`. Pick a real incident from
the corpus, then write the situation an engineer would be describing when that document
would help them. A url that is not in the corpus scores zero for every configuration
and measures nothing, so paste it from the document you chose. Target: ~60 queries.

## Running it

```bash
pnpm eval:entities      # dev split, regex baseline plus the LLM if a key is set
pnpm eval:retrieval     # the four-configuration ablation
```

The test split is refused unless you pass `--final`, and every final run is dated in
`fixtures/benchmark/test-runs.log`. That is deliberate: §7.7 says the test split is
touched once, at the end, and the log is what makes the claim checkable.

## The rule that matters

Freeze the benchmark before tuning anything. Tune on dev. Touch test once. Report what
you measured, including the numbers you did not like — the contribution is the method
and the honest measurement, not the number.

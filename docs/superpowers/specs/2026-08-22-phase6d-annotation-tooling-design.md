# Phase 6d — Annotation tooling

**Status:** design
**Spec sections:** §7.2 (entity benchmark), §7.7 (freeze discipline), §11 risk 2 ("benchmark slips")

## The problem

The benchmark is empty and it blocks three acceptance criteria. The guide
([docs/benchmark-annotation.md](../../benchmark-annotation.md)) asks five people to
write roughly 200 segments of plausible war-room dialogue and mark every entity span
in them, by hand, computing character offsets with `node -e`.

Two of those three tasks are slow for the wrong reasons:

- **Writing dialogue is creative work** and takes far longer than the marking. An
  annotator staring at a blank line is not producing labels.
- **Computing offsets is arithmetic.** It is not a judgement call — `ERR_5011` either
  is or is not at character 24 — and hand-computing it is where the errors and most of
  the minutes go.

What is genuinely human is the middle: deciding *that* `payment-svc` is a service name
and `the payment service` is not.

## What this builds, and what it deliberately does not

Two tools, and a boundary between them that is the whole design:

1. **`pnpm draft`** — reads the mined corpus and asks an LLM to write war-room dialogue
   for each incident. It produces segments with **no entities marked at all**.
2. **`pnpm annotate`** — shows an annotator one segment at a time. They type
   `ERROR_CODE ERR_5011`; the tool finds the span, checks it is unambiguous, and
   records the offsets.

**The drafting tool must not pre-mark spans, and this is not a shortcut left
untaken.** A benchmark whose labels were suggested by a system is a benchmark that
system scores well on — prime the annotator with regex output and regex F1 rises, prime
them with the LLM's output and the LLM's rises, and in both cases the number measures
agreement with the tool rather than correctness. The comparison between the two
extractors is the entire point of §7.2, and it is only meaningful if neither wrote the
answer key.

Generating the *text* carries no such problem. The text is the input; the labels are
the measurement. An annotator marking spans in prose a model wrote is doing exactly the
work they would do on a real transcript.

That distinction goes in the guide in those words, because the next person to look at
this will reasonably ask why the pre-marking step is missing.

## Drafting

For each corpus document, the model is given the title, symptoms, root cause and
resolution, and asked for six to ten lines of dialogue between named engineers — as
speech, with false starts and interruptions, keeping technical identifiers exactly as
written.

Output is `fixtures/benchmark/drafts.jsonl`, one segment per line, with `entities: []`
and no `split`. Drafts are **not** the benchmark: nothing reads them but the annotation
tool, and a draft becomes a benchmark segment only when a person has been through it.

Paced at one request every fifteen seconds and resumable, like the miner — the free
tier allows four a minute and the run is long. Already-drafted documents are skipped,
so a quota stop resumes rather than restarts.

## Annotating

```
[12/40]  aditi

  okay checkout is down, payment-svc is throwing ERR_5011

> SERVICE_NAME payment-svc
  ✓ 23–34
> ERROR_CODE ERR_5011
  ✓ 47–55
> done
```

The machine computes offsets; the annotator decides labels. Commands are `<TYPE>
<value>`, `undo`, `none` (the segment contains nothing), `skip`, `done`, and `quit`.

**A value that appears twice in the segment is rejected** rather than guessed at — the
annotator disambiguates by including surrounding text, and `pool.ts in db/pool.ts` is
exactly the case a silent first-match would get wrong.

**A value that does not appear at all is rejected**, with the text reprinted. That is
usually a typo, and a span that does not match its text is a corrupt benchmark record
that would silently count as a false negative against every system forever.

The split is assigned by the tool, not chosen: `--split dev` or `--split test`, so an
annotator cannot decide after seeing a score which pile a segment belongs in (§7.7).

**The overlap set** — `--overlap` annotates segments already annotated by someone else,
which is how Cohen's κ becomes measurable. The tool refuses to show an annotator their
own previous work in that mode, because agreement with yourself is not agreement.

## Interfaces

```ts
// packages/eval
export interface Located { start: number; end: number; }
export type LocateResult =
  | { ok: true; span: Located }
  | { ok: false; reason: 'not_found' | 'ambiguous' };

export function locate(text: string, value: string): LocateResult;
export function parseCommand(line: string): ParsedCommand;   // typed union
export function toSegment(...): BenchmarkSegment;
```

The CLI is a shell over those. Everything with a decision in it is a pure function with
tests; the terminal loop is the part that cannot be unit-tested and therefore contains
as little as possible.

## Testing

- **`locate`** — finds a value; reports `ambiguous` when it appears twice; reports
  `not_found` when it does not appear; is case-sensitive, because `ERR` and `err` are
  different strings and the transcript is what was said; handles a value at position
  zero and at the very end.
- **`parseCommand`** — every command, including malformed input; a type that is not an
  entity type is rejected by name; a value containing spaces survives (`POST /api/pay`).
- **`toSegment`** — produces a record `BenchmarkSegmentSchema` accepts; carries the
  annotator and the split; refuses to build one with an unusable span.
- **The draft output** — every drafted line parses as a segment with no entities; ids
  are unique across a resumed run.

## Out of scope

A browser annotation UI. The queries file — those need someone to read a corpus
document and imagine the call, which no tool makes faster. Adjudication of
disagreements: κ is reported, not resolved, because resolving disagreements before
measuring them is how an agreement figure becomes meaningless.

# Phase 5c — Backpressure and the degradation ladder

**Status:** design
**Spec sections:** §2.4 (latency budget, "consequence for batching"), §5.4 (degradation ladder), §5.3 (`pipeline:health`)

## The problem, which is not the one the ladder describes

`startConsumer` awaits enrichment inside the read loop:

```ts
deps.onEvent(event);          // transcript broadcast — fast
await deps.enrich?.(event);   // extraction + retrieval — slow
await ackEntry(...);          // next entry not read until this returns
```

The comment above it is right that extraction must never sit in front of the
transcript, and for *this* segment it does not. But the next segment's transcript
waits for this segment's enrichment. With the regex extractor that costs a
millisecond and nobody notices. With a 500 ms LLM call and a retrieval query behind
it, a room talking quickly falls steadily further behind: the transcript's 400 ms
budget is breached not by the transcript path but by the one behind it.

§2.4 already names the design that fixes it — "queue depth is the backpressure
signal" — and §5.4 describes what to do at each depth. Neither exists. There is no
queue, so there is no depth, so every level of the ladder is unreachable. The
`degradeLevel` field in `pipeline:health` has only ever carried `0` or `1`, and the
`1` means "the regex extractor is configured", not "the system is under load".

## The design

Enrichment moves off the read loop into a queue with one worker. The consume loop
pushes and returns; the worker drains and decides, from the depth it sees, how much
work each segment gets.

```
consume loop ──push──▶ [queue] ──▶ worker ──▶ enrich(segments, policy)
     │                    │
  broadcast            depth ──▶ level ──▶ pipeline:health
```

### The levels

| Level | Trigger | Behaviour |
|---|---|---|
| 0 | depth ≤ 10 | One segment per extraction call; retrieval on entity change |
| 1 | depth > 10 | Coalesce: drain up to 10 waiting segments into one extraction call |
| 2 | depth > 30 | Coalesce, and suspend retrieval — entities keep flowing |
| 3 | the extractor failed repeatedly | Regex takes over permanently; level 3 is sticky |

Level 4 (ASR down) belongs to the ingest worker, which owns the transcriber, and is
out of scope here.

**Why coalescing helps at all.** The extractor interface already takes an array, and
one call with ten segments costs roughly one call's latency rather than ten. That is
the entire mechanism: under load, entity *latency* degrades and no entity is dropped,
which is exactly the trade §2.4 asks for. Fixed-window batching is rejected there and
rejected here — the worker batches only what is already waiting, so an idle room
still gets per-segment extraction at level 0.

**Why level 2 suspends retrieval rather than entities.** Entities are what the
transcript highlights and what the entity panel shows; they are cheap and local once
extraction has run. Retrieval is a database round trip per query and its results
replace wholesale, so a suspended query costs the room nothing it can see except
staleness in one panel. Dropping entities instead would visibly break the transcript.

**Why level 3 is sticky.** A provider that failed three times in a row will fail the
fourth; flapping between providers mid-incident would make the entity stream
inconsistent — the same phrase extracted differently either side of a retry — and the
UI would flicker between OK and DEGRADED. Once regex takes over it keeps the incident.
A new incident gets a fresh extractor, because the failure may have been transient and
each incident is a new decision.

**The token budget half of §5.4's level 2 is deferred.** Regex is the live extractor
on the free tier, so no incident spends tokens on NER today; a budget counter would be
untested code guarding a path nothing takes. It arrives with the LLM extractor in the
live path, not before.

### What the room sees

Every level change emits `pipeline:health` with the new `degradeLevel` — including the
change *back down*, which today's code cannot express because it announces degradation
once and never recovers. A status pill that can go red and never green is a pill
nobody trusts.

`status` maps as: level 0 → `OK`, levels 1–3 → `DEGRADED`. `DOWN` is reserved for
level 4, whose owner is the ingest worker.

## Interfaces

```ts
// packages/shared — the ladder, so the api and the worker agree on the numbers
export function levelForDepth(depth: number): 0 | 1 | 2;
export const COALESCE_LIMIT = 10;

// apps/api/src/pipeline/queue.ts
export interface EnrichmentQueue {
  enqueue(event: TranscriptSegmentEvent): void;
  depth(): number;
  level(): number;
  /** Resolves when the queue has drained. Tests await it instead of sleeping. */
  idle(): Promise<void>;
  stop(): Promise<void>;
}
export function startEnrichmentQueue(deps: {
  enrich: (events: TranscriptSegmentEvent[], policy: { retrieval: boolean }) => Promise<void>;
  onLevel?: (level: number) => void;
  onError?: (err: unknown) => void;
}): EnrichmentQueue;
```

`Enricher.enrich` becomes `enrich(segments: TranscriptSegmentEvent[], policy)`, taking
an array. One segment is the array of length one, so level 0 is not a special case in
the code — only in the numbers.

## Testing

- **`levelForDepth`** — the boundaries exactly: 10 is level 0, 11 is level 1, 30 is
  level 1, 31 is level 2. Off-by-one here silently changes when the system degrades.
- **The queue** — enqueue returns before enrichment runs (the whole point); a batch
  arrives as one call when several are waiting; the batch is capped at
  `COALESCE_LIMIT`; a failing enrichment does not stop the worker; `idle()` resolves
  after the last item.
- **Levels** — `onLevel` fires on change only, not per item; it fires on the way down
  too.
- **The enricher** — a two-segment batch produces entities for both, with the right
  segment ids on the mentions; `policy.retrieval: false` extracts and emits entities
  but runs no search.
- **The consumer** — the read loop does not await enrichment: a consumer whose
  enrichment never resolves still broadcasts the next segment.

That last test is the one that matters. It is the bug this phase exists to fix, and
without it the fix could regress in a refactor with nothing to catch it.

## Out of scope

Level 4 and the ingest worker's transcriber health. Local providers (Ollama,
faster-whisper) for acceptance criterion 10 — that is a separate phase, and it needs
software installed on the machine that runs it rather than only code.

# ClauseTrace AI — Phase 4: NLP pipeline (design addendum)

> **This is an addendum, not a replacement.** The module signatures are settled in
> [the design specification](2026-08-09-clausetrace-design.md) §2.3, the latency budget
> in §2.4, the situation query in §4.4, the live-incident tables in §4.5, the socket
> contract in §5.3, and the redaction requirement in §6. Recorded here are the
> decisions those sections do not make.

**Predecessors:** Phase 1 (PR #13), Phase 2 (PR #26, #27), Phase 3 (PR #28, #29),
Layout B (PR #31), corpus free-tier work (PR #30).

## Where the pipeline runs

In the api's stream consumer, between reading a Redis entry and broadcasting it. The
worker stays purely about audio; the pipeline needs the database and the socket, and
both live in the api.

```
redact → asrRepair → persist segment → extract → normalise
   → persist entities + mentions → emit entity:extracted
   → maybe situation query → search() → emit match:historical
```

**Redaction comes first, before persistence and before the socket.** §6 requires it
before text reaches Groq, Postgres *or* any socket, and today's consumer persists raw
ASR text. So this changes the existing flow: what is stored, what the operator reads,
and what an entity offset refers to are all the redacted text. Interim segments are
redacted too — they are never persisted, but they do reach the browser.

## Decision 1 — regex extraction is the live default

§2.4 budgets 500 ms for LLM entity extraction per finalised segment. On Groq's free
tier the model allows roughly four requests a minute, and a live call produces
finalised segments far faster than that. Batching to fit would push end-to-end latency
an order of magnitude past the 2 s target that Phase 6 measures.

**`regexExtractor` therefore runs live, and `GroqEntityExtractor` is selected by
`NER_PROVIDER=groq` when a paid key exists.** Both implement one port, so the choice
is configuration rather than a code path.

This is not a workaround; it is the spec's own degradation ladder (§5.4). When regex
is live the pipeline emits `pipeline:health` with `stage: 'ner', status: 'DEGRADED'`,
which the status pill and the panel banners built in Layout B already render. The
fallback becomes the honest default rather than untested contingency code — the
property §6 relies on when it calls egress control "exercised continuously".

The Groq extractor is still built and fully tested in this phase, against a fake HTTP
server speaking the chat-completions protocol, exactly as the corpus structurer is. No
test spends quota.

## Decision 2 — offsets are computed on redacted text

Redaction rewrites the text, so an offset taken before it is meaningless afterwards.
Extraction runs on the redacted string, mentions carry offsets into that string, and
the browser highlights the same string it renders. The alternative — mapping offsets
back through the redaction — buys nothing, because the original text is exactly what
must never leave the process.

## Decision 3 — mentions translate segment identity on the way out

`entity_mentions.segment_id` references `transcript_segments.id`, the database key.
The socket contract's `mentions[].segmentId` is the ASR external id, which is what the
browser stores segments under. Emission translates between them.

Both are called "segment id" and getting them backwards would not throw: highlighting
would simply never match, on a code path nobody watches during a demo. The
translation is asserted by test.

## Schema — migration 005

Three of §4.5's tables do not exist yet: `entities`, `entity_mentions`, and
`redaction_log`. `state_transitions` and `postmortems` belong to Phase 5 and are not
created here.

`redaction_log` records the incident, the kind of secret and a count. Never the value —
a log that stores what it redacted is not a redaction.

## Components

| File | Responsibility |
|---|---|
| `packages/nlp/src/redactor.ts` | `redact(text) → { clean, redactions }` |
| `packages/nlp/src/asr-repair.ts` | `repair(text, dictionary) → text` |
| `packages/nlp/src/normalizer.ts` | `normalise(entities) → entities` |
| `packages/nlp/src/situation.ts` | `shouldQuery(state, arrivals, now)`, `situationText(...)` |
| `packages/nlp/src/extractors/regex.ts` | `RegexEntityExtractor` over `packages/extract` |
| `packages/nlp/src/extractors/groq.ts` | `GroqEntityExtractor`, Zod-constrained |
| `db/migrations/005_live_entities.sql` | `entities`, `entity_mentions`, `redaction_log` |
| `apps/api/src/db/entities.ts` | Persist entities and mentions; read the active set |
| `apps/api/src/pipeline/enrich.ts` | The ordered pipeline above, called by the consumer |

A new `packages/nlp` rather than api modules: six of these are pure functions, and
Phase 6's eval harness will import them directly to score extraction against the
frozen benchmark without standing up a server.

## The situation query

Pure, and exactly §4.4. A material change is at least one new canonical entity of type
`ERROR_CODE`, `FILE_PATH` or `API_ENDPOINT`, **or** at least two new canonical entities
of any type. `SERVICE_NAME` alone never triggers one, because service names recur
constantly and carry low IDF. A query also fires every 15 s regardless, and everything
is debounced at 2 s.

The query text is the last ~60 s of finalised transcript plus the active entity values,
which is what `search()` already expects.

## Testing

- **`redactor` is property-tested**, as §6 requires: generated AWS keys, JWTs, bearer
  tokens, private-key blocks, connection strings, emails, IP addresses and card numbers,
  each embedded in randomised surrounding text, with the assertion that no generated
  secret survives in `clean`. The generators are a few lines each — no new dependency,
  and the requirement is encoded directly rather than approximated by examples.
- `asrRepair`, `normalizer` and the situation-query logic are pure unit tests.
- `GroqEntityExtractor` runs against a fake chat-completions server; no test needs a
  credential.
- The consumer wiring is tested against a real Postgres and Redis, in its own url
  namespace, following the isolation rule Layout B established.

## Definition of Done

- [ ] No known secret shape survives redaction, and nothing reaches Postgres, Groq or
      a socket before the redactor has run
- [ ] `redaction_log` records kind and count, and never a value
- [ ] Entities and mentions persist, and `entity:extracted` carries the ASR segment id
- [ ] The transcript highlights entities from server offsets, end to end
- [ ] A material entity change triggers retrieval and `match:historical` reaches the rail
- [ ] `NER_PROVIDER=groq` selects the LLM extractor; regex is the default and reports
      `pipeline:health` DEGRADED while it is
- [ ] `pnpm test` and `pnpm e2e` green; no test requires a credential

## Out of scope

`stateSuggester` and `state:suggested`, post-mortem generation, corpus write-back, and
the degradation ladder beyond the NER stage — all Phase 5. The interactive state
stepper waits on Phase 5's endpoint, as recorded in the Layout B addendum.

# Demo runbook

One command, four minutes, no credentials, no network.

```bash
pnpm demo
```

It checks the services, migrates, indexes any newly mined corpus documents, starts the
api and the dashboard, opens an incident, opens your browser, and replays a recorded
war-room call into it. Ctrl-C stops everything.

## Before you present

Do this once, the night before — not five minutes beforehand:

```bash
pnpm install
pnpm -r build
pnpm models          # ~90 MB, downloads the local embedding model
pnpm db:up           # Postgres + Redis in Docker
pnpm demo            # full dry run
node scripts/demo-check.mjs
```

`demo-check` prints what the run actually produced. You want to see five segments and
four entities. If it prints zero segments, something is wrong and you have a night to
fix it rather than an audience.

Leave Docker running overnight. `pnpm db:up` again in the morning if you rebooted.

## The four minutes

**1. Open with the problem, not the product.** "An incident starts. Five people join a
call. Somebody has seen this exact failure before — six months ago, in a post-mortem
nobody remembers writing. That knowledge exists and is unreachable while it matters."

**2. Run `pnpm demo` and let the transcript play.** Say nothing for the first ten
seconds; let them watch words appear. Then point at the **highlighted spans** —
`payment-svc`, `ERR_5011`, `pg-primary`, `db/pool.ts` — and say those were extracted
live, not matched against a list of things we knew about in advance.

**3. Point at the rail.** "Nobody searched for this." The matches come from **108 real
post-mortems** mined from Cloudflare, GitHub, incident.io and others, retrieved by
three signals — entity overlap, keyword, and meaning — fused together. Say the number:
**retrieval lands in about 150 ms** against a two-second budget.

**4. Click an entity chip.** Every mention of that entity lights up in the transcript.
This is the one interaction that makes the connection obvious without explanation.

**5. Click MITIGATING on the stepper.** Note that the step does not move until the
server confirms — one authoritative path, so two people in the same room never see
different states.

**6. Turn wi-fi off. Wait for the pill to go Offline. Turn it back on.**

This is the strongest moment in the demo and it is worth the twenty seconds of silence.
The room comes back whole — transcript, entities, matches, state — with no page reload.
Say what it means: an engineer whose laptop sleeps mid-incident does not lose the room.

**7. Click "Close incident."** A post-mortem is written and indexed. Say the part that
matters: **the next incident can retrieve this one.** The system learns from the calls
it sits in.

## Questions you will get

**"Is that real speech recognition?"** Not in this run — it is a recorded call replayed
through the real pipeline, which is level 2 of our fallback ladder. The Deepgram
adapter is built and tested; it needs a key we have not spent money on. Everything
after the transcript is real: extraction, retrieval, the corpus, the post-mortem.

**"Is the corpus real?"** Yes — 108 public post-mortems, mined and summarised, with
source links. 182 URLs identified; the rest are waiting on a free-tier rate limit.

**"What happens when the LLM is down?"** Show the status pill tooltip: it names a
degrade level. The regex extractor takes over, the room keeps working, and the pill
says so rather than pretending. That fallback is also our evaluation baseline.

**"Does our data leave the building?"** Not if you set two environment variables. The
api prints where transcript text goes at startup. In this run it says
`none — nothing leaves this process`.

**"How do you know it works?"** 752 automated tests, five end-to-end browser tests, and
an evaluation harness that reports entity F1 against a regex baseline with
inter-annotator agreement. The benchmark is being annotated now — we will not quote a
number we have not measured.

## If something breaks

| Symptom | Do this |
|---|---|
| `Postgres is not reachable` | `pnpm db:up`, wait ten seconds, retry |
| `the api is not built` | `pnpm -r build` |
| Port already in use | Close the old `pnpm demo`; on Windows `netstat -ano \| findstr :8080` then `taskkill /PID <pid> /F` |
| Transcript empty after 30 s | Ctrl-C, `pnpm demo` again — the consumer starts on subscribe |
| Everything is broken | `pnpm demo --no-replay` and talk through the empty room; the rail's empty states are deliberate and presentable |

**The last resort:** record a screen capture of a successful run tonight. A demo that
fails in front of an audience costs more than ten minutes of recording costs now.

## What not to claim

Say "we have not measured that yet" rather than estimating. Specifically:

- No entity F1 number exists yet — the benchmark is unannotated.
- The latency figures are from synthetic replay on one laptop, not a study.
- The MTTR claim is the hypothesis this project tests, not a result.

The method and the honesty are the contribution. A number you cannot defend is worse
than no number, and the first question after an unsupported claim is always the one
you cannot answer.

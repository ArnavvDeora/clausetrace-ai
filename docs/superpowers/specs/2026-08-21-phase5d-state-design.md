# Phase 5d — Incident state and reconnect fidelity

**Status:** design
**Spec sections:** §5.3 (socket contract), Appendix A ("Incident state — human-set, LLM-suggested"), Acceptance criterion 8

## The problem

Two gaps, and they are the same gap seen from two ends.

The `StateStepper` in the browser reports a state nobody can change. `incident:setState`
is named in §5.3 as a client→server event and does not exist; `incidents.state` has been
`DETECTED` for every incident this system has ever run. The Incident Commander is the
one person the product exists to serve, and the one control they are given is inert.

The other end: `incident:resync` replays transcript segments and nothing else. A
commander whose laptop sleeps for ninety seconds reconnects into a war room with the
full transcript, no entities, no matches, and a state stepper that has silently reverted
to whatever the store was initialised with. Acceptance criterion 8 — "survives a forced
socket disconnect and reconnect without a page reload or loss of incident context" — is
not met, and the failure is invisible: the screen looks fine, it is just wrong.

## What this phase builds

1. `incident:setState` — the commander drives the state; it persists and broadcasts.
2. A transition ledger, so `since` is a fact rather than a guess, and so the Phase 7
   MTTR study has time-in-state to analyse.
3. Resync that restores the whole room: state, entities, matches, transcript.
4. `state:suggested` — advisory, never authoritative.

## 1. The state model

`incidents.state` stays the current value: one indexed read, no aggregation, and the
column is already there. Beside it, an append-only ledger:

```sql
create table if not exists incident_state_transitions (
  id          uuid primary key default gen_random_uuid(),
  incident_id uuid not null references incidents(id) on delete cascade,
  state       incident_state not null,
  actor       text,
  at          timestamptz not null default now()
);
```

Current-value column plus append-only ledger is duplication, and it is the right
duplication: the read path wants one column and the study wants every transition. They
are written in one transaction, so they cannot disagree.

`since` is the `at` of the most recent transition, falling back to `incidents.created_at`
— an incident that has never transitioned has been `DETECTED` since it was created,
which is true and needs no backfill.

**Which transitions are legal?** All of them. The stepper's order is a narrative, not a
constraint: incidents go back to `INVESTIGATING` from `MITIGATING` when the fix does not
hold, and a commander who has to fight the UI about it will stop updating the state
entirely — at which point every number the study derives from state is fiction. The one
rule enforced is that `RESOLVED` is terminal in the sense §5.5 already established:
closure writes the post-mortem, and re-opening is out of scope for this phase. Setting a
state that is already current is accepted and recorded as a no-op — it broadcasts
nothing, because a duplicate broadcast would make every connected client re-render for
an event that changed nothing.

## 2. `incident:setState`

Client → server: `{ incidentId, state, actor }`.

Validated with Zod at the socket boundary like every other payload. On success the
server writes the transition and broadcasts `incident:state` to the room — including
back to the sender, which is deliberate: the sender applies the state through the same
reducer as everyone else, so there is exactly one code path that changes state on a
client and it is the authoritative one. Optimistic local update would create a second
path that can disagree with the server, which is the bug this design exists to avoid.

An unknown incident, an invalid state, or a malformed payload emits `incident:error`
with a reason. The client shows the stepper reverting, because it never moved.

## 3. `state:suggested` — advisory only

The spec says LLM-suggested, and the free-tier reality is four requests a minute shared
with entity extraction. So the suggester is a **rule over the transcript**, named for
what it is: `suggestStateFromTranscript`. Phrases that indicate a transition —
"rolling back", "deployed the fix", "mitigated", "watching the graphs", "back to normal"
— map to a suggested state with the matched phrase as the rationale.

This is the same shape as the regex extractor beside the Groq one: an honest degraded
path that ships, measured against the better one later rather than promised. The event
is advisory in the strongest sense — the store records it as a hint next to the stepper
and **never** changes `state` from it. A suggestion that moved the state would be
auto-inference, which Appendix A rejected on the grounds that it fails visibly and
commanders want control.

## 4. Resync restores the room

`incident:resync { incidentId, lastSeq }` currently replays segments. It will replay,
in order:

1. `incident:state` — current state, `since`, last actor
2. `entity:extracted` — every active entity, with mentions
3. `match:historical` — the most recent match set, if any
4. `transcript:segment` — segments after `lastSeq`, as today
5. `incident:replay:done { incidentId, count }`

State, entities and matches are sent **whole, regardless of `lastSeq`**. They are small,
bounded by the incident rather than by time, and every one of them is an upsert or a
replace on the client — so sending them again is free and sending them conditionally
would mean maintaining a second, subtler correctness argument for the case where the
client has some of them. Segments stay incremental because a long call is not small.

This is the §5.3 snapshot branch and the replay branch collapsed into one path. The spec
distinguishes them by whether `lastSeq` is within retention; in practice the distinction
only ever applied to segments, which already handle `lastSeq: null` by replaying from the
start. One path is one thing to keep correct.

The client applies replayed events through the same reducer as live events — already
true, and the store's own comment says so. What changes on the client is only that
`match:historical` and `incident:state` now arrive during replay, which the reducer
already handles because it cannot tell the difference.

## 5. The stepper becomes a control

`StateStepper` takes an `onSelect` callback. Each step becomes a button; the current step
is `aria-current="step"` as it already is. Clicking emits `incident:setState`. The step
does not move until the server says so.

A pending state — clicked, not yet acknowledged — is shown as such, because a control
that appears to do nothing for 200 ms reads as broken. The pending marker clears when the
authoritative event arrives, or on `incident:error`.

The suggestion, when one exists, appears beside the stepper as "suggested:
MITIGATING — 'rolling back the deploy'", with the rationale, and a click applies it as a
normal `setState`. Showing the rationale is what makes it a suggestion rather than an
oracle: the commander can see it matched a phrase and judge it.

## Testing

- **Ledger** — a transition writes both the column and the ledger row, in one
  transaction; `since` comes from the ledger; a no-op transition does not broadcast.
- **Socket** — `setState` broadcasts to the room; an invalid payload emits
  `incident:error` and writes nothing; resync emits state, entities, matches and
  segments in that order, and `incident:replay:done` last.
- **Suggester** — pure and table-driven: phrase in, suggestion out, including the
  negative cases ("we thought about rolling back" should not fire — it is hypothetical).
  This is the part most likely to be wrong, so it gets the most cases.
- **Store** — `state:suggested` never changes `state`; `incident:state` always does;
  a replayed duplicate is idempotent.
- **e2e** — the existing reconnect test asserts the transcript survives; it will assert
  entities, matches and state survive too. That test is acceptance criterion 8.

## Out of scope

Re-opening a resolved incident. Per-user actor identity — `actor` is a free-text string
until Phase 5b brings auth, and recording it as one now means the ledger does not need a
migration when it does. An LLM suggester; the rule-based one ships and the comparison is
a later phase's measurement, not this one's promise.

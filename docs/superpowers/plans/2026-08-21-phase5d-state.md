# Phase 5d — Incident state and reconnect fidelity: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Incident Commander drives the incident state, and a reconnecting browser gets the whole room back — state, entities, matches and transcript.

**Architecture:** `incidents.state` keeps the current value; an append-only `incident_state_transitions` ledger records every change with its actor and time, written in the same transaction. `incident:setState` arrives over the socket, persists, and broadcasts `incident:state` to the room including the sender — one authoritative path, no optimistic local update. `incident:resync` replays state, entities and matches whole, then segments after `lastSeq`. A rule-based suggester emits `state:suggested`, which is advisory and never moves the state.

**Tech Stack:** Postgres 16, socket.io, Zod at every boundary, Zustand on the client, Vitest, Playwright.

## Global Constraints

- TypeScript 5.5 strict; Node 20 floor (CI runs 20.20.2 — no API newer than Node 20)
- Every socket payload is parsed through a Zod schema before it is trusted
- Migrations are append-only and numbered; `schema_migrations` applies each once
- The client applies live, replayed and snapshot events through the same reducer
- No credential is required by any test

---

### Task 1: The transition ledger

**Files:**
- Create: `db/migrations/007_state_transitions.sql`
- Create: `apps/api/src/db/state.ts`
- Test: `apps/api/test/db/state.test.ts`

**Interfaces:**
- Produces:
  - `interface StateChange { state: IncidentState; since: string; actor: string | null; changed: boolean }`
  - `async function setIncidentState(pool, incidentId, state, actor): Promise<StateChange>`
  - `async function currentState(pool, incidentId): Promise<StateChange | null>`
  - `async function stateHistory(pool, incidentId): Promise<Array<{ state, actor, at }>>`

- [ ] **Step 1: Write the failing test** — `apps/api/test/db/state.test.ts`

Cases: a transition updates `incidents.state`; it writes one ledger row; `since` is the
ledger row's time, not `now()` at read; a repeat of the current state reports
`changed: false` and writes no row; `currentState` on an incident that never transitioned
reports `DETECTED` since `created_at`; `stateHistory` returns rows oldest first;
`currentState` on an unknown incident returns `null`; a transition to an unknown incident
id rejects rather than silently doing nothing.

- [ ] **Step 2: Run it, watch it fail** — `npx vitest run apps/api/test/db/state.test.ts`
- [ ] **Step 3: Write the migration and `state.ts`** — one transaction per transition:
      `update incidents set state = $2 where id = $1` and
      `insert into incident_state_transitions (incident_id, state, actor)`.
- [ ] **Step 4: Run it, watch it pass**
- [ ] **Step 5: Commit** — `feat: incident state transitions with an append-only ledger`

---

### Task 2: The rule-based suggester

**Files:**
- Create: `packages/nlp/src/state-suggest.ts`
- Modify: `packages/nlp/src/index.ts`
- Test: `packages/nlp/test/state-suggest.test.ts`

**Interfaces:**
- Produces:
  - `interface StateSuggestion { state: IncidentState; rationale: string }`
  - `function suggestStateFromTranscript(text: string): StateSuggestion | null`

- [ ] **Step 1: Write the failing test** — table-driven, and heavier on negatives than
      positives. Positives: "we're rolling back the deploy" → `MITIGATING`;
      "error rate is back to normal, just watching the graphs" → `MONITORING`;
      "okay, calling it resolved" → `RESOLVED`; "still digging into the logs" →
      `INVESTIGATING`. Negatives that must return `null`: "we thought about rolling
      back" (hypothetical), "should we roll back?" (a question), "the rollback last
      week caused this" (past incident), plain chatter. Also: the rationale is the
      phrase that matched, and matching is case-insensitive.
- [ ] **Step 2: Run it, watch it fail**
- [ ] **Step 3: Write the suggester** — ordered rules, most-specific first; a
      hypothetical/interrogative guard applied before the phrase rules.
- [ ] **Step 4: Run it, watch it pass**
- [ ] **Step 5: Commit** — `feat: rule-based incident state suggestions`

---

### Task 3: The socket contract

**Files:**
- Modify: `packages/shared/src/events.ts`, `apps/api/src/socket/gateway.ts`
- Test: `packages/shared/test/events.test.ts`, `apps/api/test/socket/gateway.test.ts`

**Interfaces:**
- Produces:
  - `SetStateRequestSchema` — `{ incidentId: uuid, state: IncidentState, actor: string | null }`
  - `StateSuggestedEventSchema` — `{ type: 'state:suggested', incidentId, seq, suggestedState, rationale }`, added to `ServerEventSchema`
  - `GatewayDeps.onSetState?: (req) => Promise<void>`

- [ ] **Step 1: Write the failing schema test** — `state:suggested` parses through the
      union; a payload missing `rationale` is rejected; `SetStateRequestSchema` rejects a
      non-uuid incident id and an unknown state.
- [ ] **Step 2: Write the failing gateway test** — `incident:setState` with a valid
      payload reaches the handler; with an invalid one it emits `incident:error` and the
      handler is never called; a handler that throws emits `incident:error` rather than
      taking the socket down; resync emits `incident:state`, then entities, then matches,
      then segments, then `incident:replay:done`.
- [ ] **Step 3: Run both, watch them fail**
- [ ] **Step 4: Extend the schemas and the gateway** — resync gains a
      `snapshot(incidentId)` dep returning `{ state, entities, matches }`, so the gateway
      stays a transport and the query lives in `db/`.
- [ ] **Step 5: Run both, watch them pass**
- [ ] **Step 6: Commit** — `feat: incident:setState and a resync that restores the room`

---

### Task 4: Wiring in the server

**Files:**
- Modify: `apps/api/src/server.ts`, `apps/api/src/pipeline/enrich.ts`
- Test: `apps/api/test/server.test.ts` (or the existing integration suite)

**Interfaces:**
- Consumes: `setIncidentState`, `currentState`, `suggestStateFromTranscript`, the gateway deps
- Produces: a wired `onSetState`, a wired `snapshot`, and `state:suggested` emitted from enrichment

- [ ] **Step 1: Write the failing test** — enrichment emits `state:suggested` when a
      segment contains a transition phrase, and does not when it does not; the emitted
      event carries the incident id and a `seq`.
- [ ] **Step 2: Run it, watch it fail**
- [ ] **Step 3: Wire it** — the suggester runs on the prepared (redacted, repaired) text
      of final segments only, beside entity extraction.
- [ ] **Step 4: Run the api suite, watch it pass**
- [ ] **Step 5: Commit** — `feat: suggest a state from the transcript, advisory only`

---

### Task 5: The stepper becomes a control

**Files:**
- Modify: `apps/web/src/components/StateStepper.tsx`, `apps/web/src/store/incidentStore.ts`, `apps/web/src/socket/client.ts`, `apps/web/src/components/IncidentHeader.tsx`
- Test: `apps/web/test/StateStepper.test.tsx`, `apps/web/test/incidentStore.test.ts`

**Interfaces:**
- Produces:
  - `StateStepper({ current, pending, suggestion, onSelect })`
  - store: `suggestion: StateSuggestion | null`, `pendingState: IncidentState | null`
  - `setIncidentState(incidentId, state)` on the socket client

- [ ] **Step 1: Write the failing component test** — each step is a button; clicking
      calls `onSelect` with that state; the current step is `aria-current="step"`; a
      pending state is marked and the current one still reads as current; with no
      `onSelect` the steps are not buttons (the read-only case still renders).
- [ ] **Step 2: Write the failing store test** — `state:suggested` sets `suggestion` and
      leaves `state` alone; `incident:state` sets `state` and clears `pendingState`;
      a replayed duplicate `incident:state` is idempotent.
- [ ] **Step 3: Run both, watch them fail**
- [ ] **Step 4: Implement**
- [ ] **Step 5: Run the web suite, watch it pass**
- [ ] **Step 6: Commit** — `feat: the commander drives the incident state`

---

### Task 6: Acceptance criterion 8, end to end

**Files:**
- Modify: `apps/e2e/tests/*.spec.ts`
- Modify: `docs/superpowers/specs/2026-08-09-clausetrace-design.md` (tick criterion 8 if the spec tracks status)

- [ ] **Step 1: Extend the reconnect test** — after a forced socket disconnect and
      reconnect, assert the transcript, the entities, the matches and the state all
      survive without a page reload.
- [ ] **Step 2: Run it, watch it fail on the parts that do not survive yet**
- [ ] **Step 3: Fix whatever it catches**
- [ ] **Step 4: Run the whole suite** — `pnpm -r build && pnpm typecheck && pnpm test`
- [ ] **Step 5: Commit and open the PR**

---

## Definition of Done

- [ ] A commander can move the incident through every state from the browser, and the
      change is persisted, broadcast, and recorded in the ledger with an actor and a time
- [ ] `since` is read from the ledger; an incident that never transitioned reports its
      creation time
- [ ] `state:suggested` appears with its rationale and never changes the state by itself
- [ ] A forced disconnect and reconnect restores state, entities, matches and transcript
      with no page reload — acceptance criterion 8
- [ ] `pnpm test` green; no test requires a credential

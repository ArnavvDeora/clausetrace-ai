# ClauseTrace AI — Frontend Product Requirements Document

**Document Owner:** Frontend & UI/UX Team (Kumar Kashish, Hardik Kumar)
**Project:** ClauseTrace AI — Intelligent Incident War Room
**Version:** 2.0 (supersedes v1.0, March 2026)
**Last Updated:** 9 August 2026
**Status:** Approved for implementation planning
**Authoritative design:** `docs/superpowers/specs/2026-08-09-clausetrace-design.md`

---

## 1. Overview

The ClauseTrace AI frontend is the live operator surface during a production incident. It renders the streaming transcript of the call, the technical entities extracted from it, matched historical incidents with the fixes that worked, the evolving incident state, and the auto-generated post-mortem on closure.

It is a presentation and interaction layer only. It holds no business logic for transcription, extraction, or search; it consumes data pushed over Socket.io and renders REST responses. The design priority is **glanceability under pressure** — an on-call engineer must absorb critical state in seconds while actively diagnosing a fault.

### 1.1 What changed in v2

**The four-quadrant mission-control layout is replaced.** Four panels of equal visual weight emphasise nothing: the actual answer — *"we have seen this before, here is the fix"* — occupied the same real estate as a list of chips. v2 adopts **Layout B: transcript plus a context rail** in which "Seen before" is the dominant element, entities demote to chips, and incident state moves into the header.

Also changed: state is now human-controlled with an advisory AI suggestion rather than auto-advancing; reconnect behaviour is a precise `seq`-based contract rather than an open risk; a Degraded panel state is added; tablet responsiveness and PDF export are cut.

### 1.2 Goals

- Display live transcription, extracted entities, matched historical fixes, and incident state in one interface, with visual hierarchy matching value hierarchy.
- Render an incoming event within ~100 ms of receipt so the UI is never the bottleneck in the 2-second end-to-end budget.
- Survive disconnection and reconnection without a page reload or loss of incident context.
- Provide a readable post-mortem viewer with Markdown export.

### 1.3 Non-goals

The frontend does not capture or process audio, run inference, or perform search. No native mobile app. No tablet-optimised layout in v1.

---

## 2. Target Users

| Persona | Role in War Room | Primary need from the UI |
|---|---|---|
| **On-call Engineer** (primary) | Actively diagnosing | Hands-free context: matched prior fixes without manual searching |
| **Incident Commander** | Coordinates response | Incident state, timeline, scope — and **direct control of state transitions** |
| **Observer / SRE** | Provides telemetry context | Read-only transcript and entities |
| **Post-incident Reviewer** | Reads/writes the post-mortem | Complete, exportable report |

---

## 3. Tech Stack and Constraints

| Concern | Choice | Rationale |
|---|---|---|
| Framework | React 18 + Vite | — |
| Styling | Tailwind CSS | Utility-first; no component library needed |
| **State** | **Zustand with selector subscriptions** | **Explicitly not React Context.** Context re-renders every consumer on every change — precisely the re-render storm FE-13 exists to prevent. An arriving entity would re-render the transcript. |
| Real-time | Socket.io client | — |
| HTTP | `fetch` | — |
| Hosting | Vercel, CI/CD on push to main | — |
| Browsers | Latest 2 versions of Chrome, Edge, Firefox; Safari best-effort | — |

**Constraint:** the UI must stay responsive under a continuous stream of transcript and entity events. All streaming updates are buffered and flushed on a fixed interval — never one `setState` per event.

---

## 4. Information Architecture

```
/                          → Landing / active-incidents list
/incident/:id              → Live War Room Dashboard (primary screen)
/incident/:id/postmortem   → Post-mortem report viewer
/history                   → Searchable list of past incidents
```

---

## 5. Screens and Panels

### 5.1 War Room Dashboard — Layout B

```
┌──────────────────────────────────────────────────────────────────┐
│ SEV-1  Checkout failures — payment-svc   14:32  [state stepper]  │
│                                                    ● Live  Close │
├───────────────────────────────────────┬──────────────────────────┤
│  LIVE TRANSCRIPT               (1.55) │  SEEN BEFORE       (1.6) │
│  · inline entity highlighting         │  · match cards           │
│  · interim text muted                 │  · similarity + fix      │
│  · auto-scroll, pause on manual       ├──────────────────────────┤
│                                       │  ENTITIES · 7      (1.0) │
│                                       │  chips grouped by type   │
└───────────────────────────────────────┴──────────────────────────┘
```

Numbers are flex ratios. **"Seen before" is the single largest element on screen because it is the product.** Entities are the means to a match, not the deliverable, so they render as compact chips.

**Live Transcript.** Streams newest-at-bottom with auto-scroll and a pause affordance when the user scrolls up. Each segment shows speaker and timestamp. Entities are highlighted inline, colour-coded with a glyph and label. Interim ASR text renders muted and is replaced on finalisation.

**Seen Before.** Top-N matched historical incidents. Each card shows title, similarity score, date, root-cause summary, and the resolution that worked, plus which signal drove the match (e.g. *"shares ERR_5011"*) — so a result is explainable rather than an opaque number. "View full incident" opens the source post-mortem in a side drawer.

**Entities.** Live, de-duplicated chips grouped by type with a legend. Clicking a chip filters "Seen before" to matches sharing that entity and scrolls the transcript to its first mention.

**Header.** Incident ID/title, severity, live elapsed clock, the state stepper, a single system-status pill, and Close Incident. The **state stepper is clickable by the Incident Commander**; a `state:suggested` event renders as a soft pulse on the next step with an inline confirm affordance — non-modal, dismissible, and it never auto-advances.

### 5.2 Post-Mortem Viewer

Renders summary, timeline, root cause, action items, affected services, and resolution. Clearly labelled as auto-generated, with the source incident linked and the generation method shown (LLM or deterministic fallback). Markdown export and copy-to-clipboard. Read-only in v1.

### 5.3 Incident History

Searchable, filterable list of past incidents by service, date range, entity, and severity — the human-facing entry point to the same knowledge base the AI queries. Seeded public documents are visually distinguished from the organisation's own incidents.

### 5.4 Landing / Active Incidents

Lists active War Room sessions. "New Incident" creates a session and provisions the listener bot.

---

## 6. Functional Requirements

| ID | Requirement | Priority |
|---|---|---|
| FE-01 | Maintain a Socket.io connection scoped to the active incident; show live connection status. | Must |
| FE-02 | Render streaming transcript segments in order with timestamps and speaker labels; interim text muted and replaced on finalisation. | Must |
| FE-03 | Highlight entities inline **using `entity_mentions` character offsets supplied by the server**. No client-side regex — client and server cannot disagree about what is an entity. | Must |
| FE-04 | Maintain a live, de-duplicated entity panel grouped by type. | Must |
| FE-05 | Display top-N historical matches with similarity, resolution, and **the signal that drove the match**. | Must |
| FE-06 | Clicking an entity filters matches and scrolls the transcript to its first mention. | Should |
| FE-07 | Render the state stepper with current state, time-in-state, and transition history. | Must |
| FE-08 | **Allow the Incident Commander to set state directly**; render `state:suggested` as a non-blocking confirm affordance that never auto-advances. | Must |
| FE-09 | Provide "Close Incident", which requests post-mortem generation and navigates to the report when ready. | Must |
| FE-10 | Render the post-mortem with Markdown export and copy-to-clipboard. | Must |
| FE-11 | Provide searchable, filterable incident history backed by REST. | Should |
| FE-12 | Auto-scroll the transcript with a pause-on-manual-scroll affordance. | Should |
| FE-13 | **Buffer socket events in a mutable ref and flush on a 100 ms interval into a single store update.** Never `setState` per event. | Must |
| FE-14 | **Apply live events, replayed events, and snapshots through a single `applyEvent` reducer**; all events are upserts keyed by id, so replay is idempotent. | Must |
| FE-15 | **On reconnect, send `incident:resync` with `lastSeq`** and handle both replay and snapshot responses through the same reducer. No page reload, no lost context. | Must |
| FE-16 | **Merge socket status and `pipeline:health` into one status pill** — `Live` / `Degraded` / `Offline` — with a tooltip naming the failing stage. | Must |
| FE-17 | **Centralise entity-type presentation in one `entityTypes.ts`** exporting `{ color, glyph, label }`; every legend, chip, and highlight reads from it. | Must |
| FE-18 | Render the last 300 transcript segments with a "load earlier" control. | Should |

**Note on numbering:** v2 renumbers this table from scratch — a given ID does *not* refer to the same requirement as in v1. In particular, v1's FE-14 (tablet responsive layout) is **removed**, and the v2 FE-14 above is an unrelated new requirement.

*Removed from v1:* the tablet responsive layout (v1 FE-14) and PDF export (part of v1 FE-09). Markdown plus clipboard covers the real workflow — pasting into Confluence, Notion, or a Slack thread.

---

## 7. Non-Functional Requirements

- **Latency.** Render an incoming event within ~100 ms of receipt.
- **Responsiveness.** No UI freeze under sustained streaming. A burst of three segments and six entities in one tick produces one render, not nine.
- **Accessibility.** Entity types carry a glyph and text label, never colour alone. AA contrast against the dark surface. Keyboard navigation for header actions.
- **Resilience.** Connection loss is visible and recoverable without a page reload.
- **Performance.** Initial dashboard load under ~3 s; Lighthouse performance ≥ 80.
- **Maintainability.** Adding an entity type is a one-file change (FE-17).

---

## 8. UI States

Every data panel handles six states explicitly:

| State | Presentation |
|---|---|
| **Loading** | Skeleton while initial data loads or the socket connects |
| **Empty** | "No entities extracted yet." / "No similar incidents found." |
| **Live** | Actively updating with a subtle live indicator |
| **Degraded** | *(new in v2)* Regex-fallback extraction is running; results are lower quality and the panel says so |
| **Error** | Backend or socket error with a retry affordance — never a blank panel |
| **Stale / Reconnecting** | Last-known data dimmed, with reconnect status |

The Degraded state exists because the backend has a defined degradation ladder. Honesty about reduced quality beats silently showing worse results.

---

## 9. Data Contracts

Exact schemas are owned by the backend PRD. Every server→client event carries a monotonic per-incident `seq`.

```jsonc
// transcript:segment
{ "incidentId": "…", "seq": "1718040000123-0", "segmentId": "…",
  "speaker": "string|null", "text": "…", "isFinal": true, "ts": "ISO-8601" }

// entity:extracted
{ "incidentId": "…", "seq": "…", "entityId": "…",
  "type": "ERROR_CODE|STACK_TRACE|FILE_PATH|API_ENDPOINT|SERVICE_NAME",
  "value": "…", "confidence": 0.0,
  "mentions": [{ "segmentId": "…", "charStart": 0, "charEnd": 0 }] }

// match:historical  — replace semantics, not append
{ "incidentId": "…", "seq": "…", "queryId": "…",
  "matches": [{ "docId": "…", "title": "…", "similarity": 0.0,
                "rootCause": "…", "resolution": "…", "date": "ISO-8601",
                "signals": ["entity:ERR_5011", "semantic"],
                "source": "MINED_PUBLIC|SYNTHETIC|AUTHORED|INCIDENT" }] }

// incident:state — authoritative, human-set
{ "incidentId": "…", "seq": "…",
  "state": "DETECTED|INVESTIGATING|MITIGATING|MONITORING|RESOLVED",
  "since": "ISO-8601", "actor": "userId" }

// state:suggested — advisory only, never auto-applied
{ "incidentId": "…", "seq": "…", "suggestedState": "MITIGATING", "rationale": "…" }

// pipeline:health
{ "incidentId": "…", "seq": "…", "stage": "asr|ner|retrieval",
  "status": "OK|DEGRADED|DOWN", "degradeLevel": 0 }
```

**Client → server:** `incident:subscribe`, `incident:resync` (`{ incidentId, lastSeq }`), `incident:setState`.

**REST:** `GET /api/incidents/:id/postmortem`, `GET /api/incidents?query=…`, `PATCH /api/incidents/:id/state`.

---

## 10. Dependencies and Risks

| Risk | Mitigation |
|---|---|
| Backend availability blocks frontend progress | Develop against a mock socket server emitting the §9 contracts, driven by a recorded event log from the backend's replay pipeline — so the mock is generated from real output rather than hand-written |
| Stream volume from a fast-talking War Room | FE-13 buffer-and-flush; validated during week 4–6 integration |
| Entity-type drift between backend and frontend | FE-17 centralised config; the type enum is shared from one package |
| Reconnect correctness | Resolved by contract: `seq`-based replay or snapshot, one reducer, idempotent upserts (FE-14, FE-15) |
| Layout B under-serving the state map | State lives in the header where a glance suffices; full transition history is available in the side drawer |

---

## 11. Acceptance Criteria

1. The dashboard renders live transcription with correctly highlighted entities during a simulated incident call.
2. Historical matches appear and update as entities are extracted, each showing the signal that produced it, within the latency budget.
3. The state stepper reflects backend transitions in real time, and the Incident Commander can set state directly; suggestions never auto-advance.
4. A forced socket disconnect and reconnect leaves no gap and no duplicate in the transcript, without a page reload.
5. Under a simulated burst of 20 events in one tick, the profiler shows a single render pass per flush interval.
6. With the backend in degraded mode, panels display the Degraded state rather than silently showing lower-quality results.
7. Closing an incident produces and displays a complete post-mortem with working Markdown export.
8. Entity highlights meet AA contrast and are distinguishable without colour.

---

## 12. Out of Scope (v1)

In-dashboard post-mortem editing; multi-incident split-screen; native mobile apps; live audio waveform visualisation; fine-grained RBAC UI; tablet-optimised layout; PDF export.

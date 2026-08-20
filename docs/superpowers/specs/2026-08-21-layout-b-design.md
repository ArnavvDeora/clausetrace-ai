# ClauseTrace AI — Layout B frontend shell (design addendum)

> **This is an addendum, not a replacement.** The layout, its hierarchy and its
> smaller decisions are settled in [the design specification](2026-08-09-clausetrace-design.md)
> §8.1–8.3, and the socket contract in §5.3. Recorded here are the decisions §8 does
> not make: what is real today versus structural, how the panels are decomposed, and
> a defect in the entity vocabulary that has to be fixed first.

**Predecessors:** Phase 1 (PR #13), Phase 2 (PR #26, #27), Phase 3 (PR #28).

## The problem this solves

The frontend is still the Phase 1 minimum: a header strip and one transcript panel.
The spec's §10 delivery plan has the Layout B stream running in parallel with weeks
2–4, and it is the only one of the three streams with nothing built. Phase 4 pushes
entities and matches over the socket; if it arrives before the panels exist, it has
nowhere to render and the wiring gets invented under time pressure.

## Prerequisite — the entity vocabulary diverged

The design spec §7.2, both PRDs and `packages/shared/src/events.ts` define five entity
types: `ERROR_CODE`, `STACK_TRACE`, `FILE_PATH`, `API_ENDPOINT`, `SERVICE_NAME`.

Phase 3 introduced a second, conflicting vocabulary in `packages/extract` and in the
`entity_type` Postgres enum: it dropped `STACK_TRACE` and added `VERSION`. That was an
oversight during Phase 3, not a decision — the existing enum in `shared` was never
consulted.

**Resolution: the spec's five types win.** `VERSION` goes, `STACK_TRACE` arrives.
Phase 6 reports F1 per type against a frozen benchmark, so an unplanned sixth type is
measurement cost the evaluation never budgeted for, and a version string almost always
co-occurs with the service or deploy that carries the real signal.

This must land **before the corpus is seeded**. `doc_entities` rows carry the enum, so
fixing it afterwards means a migration plus a full re-embed and re-seed.

`packages/shared` becomes the single source of the vocabulary; `packages/extract`
imports it rather than declaring its own.

## What is real, and what is structural

The rail's data arrives in Phase 4. Nothing is invented to fill it: the panels render
honest empty states, and the reducer contract they read from is the deliverable.

| Real today | Structural, filled later |
|---|---|
| Transcript rendering, interim styling, reconnect replay | Match cards (Phase 4 retrieval) |
| Incident metadata and elapsed clock (`GET /api/incidents/:id`) | Entity chips (Phase 4 extraction) |
| Close (`POST /api/incidents/:id/close`) | Inline highlighting offsets (Phase 4 `entity_mentions`) |
| Connection half of the status pill | `pipeline:health` half of the pill (Phase 5) |

**The state stepper is display-only.** It renders the five states with the current one
marked, and is not clickable. There is no state-transition endpoint until Phase 5, and
a control that silently does nothing is worse than one that does not yet invite the
click. It becomes interactive when the endpoint exists.

## Components

One responsibility per file, every one reading the store through a selector
subscription — §8.2's reason for choosing Zustand over Context is that an arriving
entity must not re-render the transcript, and that only holds if panels subscribe
narrowly.

| File | Responsibility |
|---|---|
| `src/entityTypes.ts` | `{ color, glyph, label }` per entity type |
| `src/components/IncidentHeader.tsx` | Severity, title, elapsed clock, stepper, status pill, Close |
| `src/components/StateStepper.tsx` | The five states, current one marked |
| `src/components/StatusPill.tsx` | `Live` / `Degraded` / `Offline`, tooltip naming the failing stage |
| `src/components/HighlightedText.tsx` | `(text, mentions) → spans`; plain text when mentions are empty |
| `src/panels/PanelShell.tsx` | Loading / Empty / Error / Stale / Degraded presentation |
| `src/panels/MatchesPanel.tsx` | "Seen before" match cards — the dominant element |
| `src/panels/EntitiesPanel.tsx` | Chips grouped by type |
| `src/panels/TranscriptPanel.tsx` | Extended: highlighting, last-300 window, "load earlier" |

`entityTypes.ts` exists so that legend, chip and highlight cannot drift apart, per
§8.3. Every consumer reads colour, glyph and label from it; none hard-codes a type.

## Store

The existing `applyEvent` reducer and buffer-flush stay exactly as they are. New
slices are added alongside `segments`:

- `incident: { title, severity, state, createdAt } | null` — loaded once over HTTP
- `entities: Entity[]` — Phase 4
- `matches: Match[]` — Phase 4
- `mentionsBySegment: Record<string, Mention[]>` — Phase 4
- `health: 'live' | 'degraded' | 'offline'` — socket state now, merged with
  `pipeline:health` in Phase 5

Adding the slices now is what lets Phase 4 be a wiring change rather than a
restructuring. Each is empty until something fills it, and each panel's Empty state is
the truthful rendering of that.

## Rendering decisions

**The transcript renders the last 300 segments** with a "load earlier" control, per
§8.3 — not virtualisation. A thirty-minute incident is roughly 400 segments, and a
virtualiser is real complexity for a problem that is not present.

**Highlighting is a pure function over server-provided offsets.** `HighlightedText`
takes the segment text and its mentions and returns spans. No client-side regex: the
client and the server must not be able to disagree about what is an entity. With no
mentions it returns the text unchanged, which is exactly today's behaviour.

## Testing

- `HighlightedText` — pure-function tests including adjacent spans, overlapping spans,
  offsets past the end of the text, and the empty case
- Each panel — one test per state it can be in
- `IncidentHeader` — the elapsed clock, and that Close calls the endpoint
- `entityTypes` — every type in the shared schema has an entry, so adding a type to the
  vocabulary without giving it a colour and glyph fails the suite
- Accessibility asserted rather than assumed: every chip carries a glyph and a text
  label, never colour alone; header actions are keyboard-reachable
- The existing Playwright spec is updated for the new DOM

## Out of scope

Routing stays as it is. The spec lists four routes, but three of them are Phase 5 and
Phase 7 pages that do not exist; introducing a router for a single page would also
churn the e2e contract for no gain. It arrives with the second page.

Also out: the post-mortem viewer, history, export, entity-click filtering (it needs
matches and mentions to filter), and the interactive stepper.

## Definition of Done

- [ ] The `entity_type` enum, `packages/extract` and `packages/shared` agree on the
      spec's five types, with `packages/shared` as the source
- [ ] Layout B renders per §8.1: header, transcript, and a context rail whose "Seen
      before" panel is the largest element
- [ ] Every panel renders its Loading, Empty, Error, Stale and Degraded states
- [ ] Elapsed clock and incident metadata come from the API; Close closes the incident
- [ ] `pnpm test` and `pnpm e2e` green; no colour-only information

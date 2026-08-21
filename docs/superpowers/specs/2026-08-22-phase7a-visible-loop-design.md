# Phase 7a — Making the loop visible

**Status:** design
**Spec sections:** §8 (Layout B), §10 delivery week 10–11 ("post-mortem viewer, export, entity-click filtering"), acceptance criterion 6

## Three things the product does that nobody can see

**1. Entity chips are inert.** The rail lists what was extracted; clicking one does
nothing. The connection between "ERR_5011 appears in the entity panel" and "here is
where somebody said it" has to be made by the reader, scanning a transcript that is
already 300 lines long. The demo runbook I wrote yesterday tells the presenter to
click a chip and watch the transcript respond — a claim that is currently false, which
is how I found this.

**2. The post-mortem is invisible.** Closing an incident writes a document, indexes it,
and emits `postmortem:ready` with an id. The browser stores the id and renders nothing.
The single most valuable artefact the system produces cannot be read by the person who
just produced it.

**3. The loop cannot be demonstrated.** Acceptance criterion 6 — "a closed incident's
post-mortem is retrievable as a match by a subsequent incident" — is the whole thesis,
it is implemented, it is tested, and there is no way to *show* it without opening a
database. A claim you can only demonstrate through psql is a claim an audience takes on
faith.

## 1. Entity focus

Clicking a chip focuses that entity. Focus is one entity at a time, and clicking the
focused chip clears it.

While focused:

- every mention of it in the transcript keeps its colour and gains a ring;
- every *other* mention drops to the surrounding text's colour;
- segments containing no mention of it dim to roughly a third opacity, rather than
  being removed.

Dimming rather than filtering is the decision worth arguing. A filtered transcript
loses the thing a transcript is for: what was said *around* the error. An engineer
looking at `ERR_5011` wants the sentence before it, which a filter hides and a dim
keeps one glance away. It also means nothing moves — the reader's place on screen
survives the click, and a list that reflows under a click is a list people stop
clicking.

The focused entity is store state, not component state, because both the transcript
and the rail need it and they are not neighbours.

## 2. The post-mortem viewer

`GET /api/incidents/:id/postmortem` returns the stored document or 404. The dashboard
shows a **"Post-mortem ready"** button in the header when `postmortem:ready` arrives or
when the fetch on load finds one, and the button opens a dialog rendering: summary,
symptoms, root cause, resolution, timeline, action items, affected services, and how it
was generated.

**`generated_by` is shown, not hidden.** A document written by the template fallback
says so. The alternative is a reader who cannot tell a model's summary from a
mechanical one, and the whole §5.5 argument for the fallback is that coverage is
guaranteed while quality is honest about itself.

**Copy as Markdown**, not download. A viewer's sandbox can block a download and a
war room pastes into Slack anyway. One button, one clipboard write, no file.

The dialog is a `<dialog>` element with `aria-modal`, closable on Escape, focus moved
to it on open and restored on close. It is a modal because a post-mortem is read after
the incident, not alongside it — this is the one place where taking the whole screen is
right.

## 3. The loop, on screen

`pnpm demo --second` opens a *new* incident and replays a second call that describes
the same failure in different words. The first incident's post-mortem — written minutes
earlier, indexed into `knowledge_docs` — comes back in the "Seen before" rail with
`source: INCIDENT` rather than `MINED_PUBLIC`.

The rail already renders a source; it will label an incident-sourced match distinctly
so the difference is legible from across a room. That label is the demo: *this one did
not come from the internet, it came from us, twenty minutes ago.*

This needs a second script fixture — a short call about the same connection-pool
failure, worded differently enough that lexical overlap alone would not retrieve it.
The entity arm and the semantic arm are what should find it, which is also the argument
for the hybrid design.

## Interfaces

```ts
// store
focusedEntityId: string | null;
focusEntity(entityId: string | null): void;   // same id twice clears

// api client
fetchPostmortem(apiUrl, incidentId): Promise<Postmortem | null>;

// GET /api/incidents/:id/postmortem → 200 with the document, or 404
```

## Testing

- **Focus** — a click focuses; a second click on the same chip clears; focusing a
  different chip replaces; the store is the only source of truth.
- **Transcript under focus** — a segment with a mention of the focused entity is not
  dimmed; one without it is; the text of every segment is unchanged either way (no
  filtering, no truncation).
- **The endpoint** — returns the document for an incident that has one, 404 for one
  that does not, 404 for an unknown incident id.
- **The dialog** — renders every field including `generated_by`; Escape closes it;
  it is `aria-modal`; the copy button writes Markdown containing the root cause.
- **The header** — no button before a post-mortem exists; a button after
  `postmortem:ready` arrives; a button on load when one already exists.
- **The loop** — an e2e that closes one incident, opens a second, replays the second
  call, and asserts a match labelled as coming from a previous incident appears.

That last test is acceptance criterion 6, and it is the first time it will have been
asserted end to end rather than at the database.

## Out of scope

Incident history and a landing page listing past incidents. Editing a post-mortem.
PDF or file export. Filtering the matches rail by entity — the rail holds five items
and filtering five things is a feature nobody asked for.

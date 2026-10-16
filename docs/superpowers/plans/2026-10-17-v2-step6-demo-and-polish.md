# v2 Step 6 — Demo Story, Dashboard Polish, Landing Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- **Polish:** the dashboard reads well on a projector.
- **Landing page:** opening the app without a link explains the product and lists recent meetings.
- **Demo story:** `pnpm demo:story` replays a three-meeting story that exercises every feature with no Discord, as the presenter's main path or as the backup when the live call fails.

**Architecture:** Changes in the web app, plus one list endpoint in the api and a story runner in `scripts/`:
- **Polish:** citations from notes to transcript run through one store field (`highlightedSegmentIds`).
- **Landing page:** reads a new `GET /api/meetings` list.
- **Story runner:** `scripts/demo-story.mjs` is called by `demo.mjs --story`. It opens three untyped meetings in one org, replays a scripted call into each with the existing worker, lets notes and classification run, closes each one so memory is written, and pauses for the presenter between meetings.

**Tech Stack:** React, Tailwind, Zustand, Express, Node scripts, vitest, Playwright.

**Spec:** §7 (dashboard), §11 (demo plan), §9 (`pnpm demo --replay`).

## Global Constraints

- The story's three meetings are created **without a type**, so the classifier names each one on screen. Each script is long enough for that: at least 60 s of talk and 40 words.
- The story works with `ASR_PROVIDER=stub` and any configured LLM; with no LLM it still runs, without notes.
- Nothing in the polish changes server behaviour except the list endpoint and the `meetingId` added to match events.
- Every changed component keeps or extends its tests; e2e (6 tests) must stay green.
- Run tests from the repo root, with `pnpm db:up` first and `pnpm -r build` before cross-package runs.

## File map

| File | Status | Responsibility |
|---|---|---|
| `apps/api/src/db/meetings.ts`, `server.ts` (+ tests) | modify | `listMeetings`, `GET /api/meetings` |
| `packages/shared/src/events.ts`, `apps/api/src/pipeline/enrich.ts` | modify | `meetingId` on historical matches |
| `apps/web/src/store/meetingStore.ts` (+ test) | modify | `highlightedSegmentIds`, `highlightSegments` |
| `apps/web/src/panels/NotesSections.tsx`, `TranscriptPanel.tsx`, `MatchesPanel.tsx`, `components/MeetingHeader.tsx`, `App.tsx`, `tailwind.config.js` (+ tests) | modify | polish |
| `apps/web/src/speakers.ts` (+ test) | create | speaker colour |
| `apps/web/src/Landing.tsx` (+ test), `apps/web/src/api.ts` | create/modify | landing page |
| `scripts/make-fixture-wav.mjs` | modify | duration and path arguments |
| `fixtures/story/{1-planning,2-standup,3-planning}.script.json` | create | the story |
| `scripts/demo-story.mjs`, `scripts/demo.mjs`, `package.json`, `docs/demo.md` | create/modify | the runner |

---

### Task 1: Notes cite the transcript

**Interfaces — Produces:**
- Store: `highlightedSegmentIds: string[]` (initially `[]`) and `highlightSegments(ids: string[]): void`. The same ids again clears the highlight; the chip is its own toggle, like `focusEntity`.
- `NotesSections` bullets become buttons that call `highlightSegments(b.segmentIds)`, with `aria-pressed` set while their ids are highlighted.
- Transcript rows whose `segmentId` is highlighted get `data-highlighted="true"` and a ring. The first one scrolls into view (`scrollIntoView?.({ block: 'center', behavior: 'smooth' })`, optional-chained because jsdom lacks it).

- [ ] **Step 1: Failing tests.**
  - `meetingStore.test.ts`: `highlightSegments(['s1','s2'])` sets them; calling it again with the same ids clears them.
  - `NotesPanel.test.tsx`: clicking the bullet "Use Postgres" highlights `['s1']`, and its button has `aria-pressed="true"`.
  - `TranscriptPanel.test.tsx`: with `highlightedSegmentIds: ['s2']`, the row for `s2` has `data-highlighted="true"`, and the row for `s1` has `"false"`.
- [ ] **Step 2: Implement.**
  - **Store:**

```ts
  highlightSegments(ids) {
    // The bullet is its own toggle: pressing it again clears what it lit up.
    set((state) => ({
      highlightedSegmentIds:
        state.highlightedSegmentIds.join('|') === ids.join('|') ? [] : ids,
    }));
  },
```

  - **`NotesSections`:** each `<li>` content becomes:

```tsx
<button
  type="button"
  aria-pressed={pressed}
  onClick={() => highlight(b.segmentIds)}
  className={`w-full rounded px-2 py-1 text-left hover:bg-ink-chip ${pressed ? 'bg-signal-info/15 ring-1 ring-signal-info/50' : ''}`}
>
  …existing text and owner chip…
</button>
```

    Here `pressed` is `highlighted.join('|') === b.segmentIds.join('|')`, read from the store. Wrap the whole component in `px-4 py-3`, and give `<ul>` `list-none`. Each bullet gets a leading `•` span in `text-fg-faint`. This fixes the missing padding.
  - **`TranscriptPanel`:** read `highlightedSegmentIds`. Add `data-highlighted`, and when true add `rounded bg-signal-info/10 ring-1 ring-signal-info/40`. Then:

```ts
  const firstHighlighted = highlighted[0];
  useEffect(() => {
    if (firstHighlighted === undefined) return;
    document
      .querySelector(`[data-segment-id="${CSS.escape(firstHighlighted)}"]`)
      ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [firstHighlighted]);
```

    Add `data-segment-id={s.segmentId}` to each row. jsdom has `CSS.escape`; if not, use the raw id, since segment ids contain no quotes.
- [ ] **Step 3: Verify and commit** `feat(web): every note points at the lines it came from`.

### Task 2: A transcript that reads like a conversation

**Interfaces — Produces:** `speakerColour(name: string | null): string`, which returns one of 6 Tailwind text classes, stable per name.

- [ ] **Step 1: Failing tests.**
  - `speakers.test.ts`: the same name always gets the same class; `null` gets `text-fg-ghost`; six common names (`Priya`, `Dev`, `Arun`, `Sam`, `Mei`, `Jo`) use at least 4 different classes.
  - `TranscriptPanel.test.tsx`: when a new final segment arrives and the scroll container is at the bottom, `scrollTop` becomes `scrollHeight`. When the reader has scrolled up (more than 120 px from the bottom), `scrollTop` is left alone. Fake the geometry with `Object.defineProperty` on the container's `scrollHeight`, `clientHeight` and `scrollTop`; the container is the `role="log"` element's `parentElement`.
- [ ] **Step 2: Implement** `apps/web/src/speakers.ts`:

```ts
const PALETTE = [
  'text-sky-300', 'text-amber-300', 'text-emerald-300',
  'text-fuchsia-300', 'text-orange-300', 'text-cyan-300',
];

/** Stable per name, so a speaker keeps their colour for the whole meeting and the next. */
export function speakerColour(name: string | null): string {
  if (name === null) return 'text-fg-ghost';
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}
```

  In `TranscriptPanel`, replace the speaker label's `text-fg-ghost` with `speakerColour(s.speaker)`. Add auto-scroll:

```ts
  const logRef = useRef<HTMLDivElement>(null);
  const lastId = segments.at(-1)?.segmentId;
  useEffect(() => {
    const scroller = logRef.current?.parentElement;
    if (!scroller) return;
    // Follow the conversation unless the reader has scrolled up to reread it.
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
    if (nearBottom) scroller.scrollTop = scroller.scrollHeight;
  }, [lastId, segments.length]);
```

  Put `ref={logRef}` on the `role="log"` div. Check whether the six colour classes clash with the theme by running `grep -n "safelist\|content" apps/web/tailwind.config.js`. They appear literally in `speakers.ts`, so Tailwind's content scan finds them as long as `src/**/*.ts` is in `content`. Add it if only `tsx` is listed.
- [ ] **Step 3: Verify and commit** `feat(web): speakers in colour, and a transcript that follows the conversation`.

### Task 3: Memory cards — one per memory, and visibly arriving

**Interfaces — Produces:**
- `HistoricalMatchSchema` gains `meetingId: z.string().nullable().optional()`; enrichment sends `m.meetingId`.
- In `MatchesPanel`, `dedupe(matches)` drops a `MEETING` match whose `meetingId` matches a `DECISION` match's `meetingId`. The decision is the more precise memory of the same meeting.
- Tailwind gets an `arrive` animation (fade in and rise 6 px over 350 ms), used on match cards, contradiction cards and open items.

- [ ] **Step 1: Failing tests.**
  - `MatchesPanel.test.tsx`: given a `MEETING` match and a `DECISION` match with the same `meetingId`, one card renders and it is the decision. Given different `meetingId`s, two render.
  - `enrich.test.ts`: the emitted match carries `meetingId` from the search result. The fake returns `meetingId: null` today; set it to `'m-old'` for one match.
- [ ] **Step 2: Implement.** `tailwind.config.js` `theme.extend`:

```js
      keyframes: {
        arrive: { '0%': { opacity: '0', transform: 'translateY(6px)' }, '100%': { opacity: '1', transform: 'none' } },
      },
      animation: { arrive: 'arrive 350ms ease-out both' },
```

  Add `animate-arrive` to `MatchCard`'s `<article>`, to `Contradictions`' `<article>` and to `OpenItems`' `<li>`. In `MatchesPanel`:

```ts
/** A decision is the precise memory of a meeting; the meeting's own card would repeat it. */
export function dedupe(matches: HistoricalMatch[]): HistoricalMatch[] {
  const decided = new Set(
    matches.filter((m) => m.source === 'DECISION' && m.meetingId).map((m) => m.meetingId),
  );
  return matches.filter((m) => !(m.source === 'MEETING' && m.meetingId && decided.has(m.meetingId)));
}
```

  Apply `dedupe` where the panel reads `matches` from the store.
- [ ] **Step 3: Verify and commit** `feat: one card per memory, and cards that visibly arrive`.

### Task 4: A header for people, and room for notes

- [ ] **Step 1: Failing tests.**
  - `MeetingHeader.test.tsx`:
    - the header no longer shows the meeting id as text; it is in the title's `title` attribute;
    - it shows `Started HH:MM` from `meeting.createdAt`, in local time (assert against `new Date(createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })`).
  - `App.test.tsx`:
    - when `meetingType` is `planning`, the `Entities` region is absent;
    - when it is `incident`, or not yet known, it is present.
- [ ] **Step 2: Implement.**
  - **Header:** replace the id `<span>` under the title with `Started ${time}`, and set `title={meetingId}` on the `<h1>`.
  - **`App.tsx`:** read `meetingType` and set `showEntities = meetingType === null || meetingType.type === 'incident'`. When false, the third column holds only `NotesPanel` (`flex-1`); when true, keep notes above entities.
- [ ] **Step 3: Verify and commit** `feat(web): a human header, and the whole column for notes outside incidents`.

### Task 5: The landing page

**Interfaces — Produces:**
- `listMeetings(pool, orgId, limit = 20)` returns `MeetingListItem[]`, newest first. A `MeetingListItem` is `{ id, title, type, createdAt, closedAt, summary }`. `summary` is the first sentence of `meeting_summaries.summary`, or of `postmortems.summary`, or `null`.
- `GET /api/meetings?orgId=<uuid>` uses `orgOf(req)` first. An invalid org gives 400.
- Web: `fetchMeetings(apiUrl, orgId)`, and `Landing({ orgId })`, rendered by `App` when there is no `?meeting=`. `orgId` comes from `?org=` or else `import.meta.env.VITE_ORG_ID`.

- [ ] **Step 1: Failing tests.**
  - `test/db/meetings.test.ts`: two meetings in a fresh org, one with a summary written via `writeSummary`. `listMeetings` returns both newest first, with that one's `summary` being its first sentence.
  - `meetings-endpoint.test.ts`: `GET /api/meetings?orgId=` returns the list; `?orgId=nope` gives 400.
  - `Landing.test.tsx`:
    - with no org, it shows the product promise and "run `/clausetrace join` in Discord";
    - with an org and a mocked `fetchMeetings` (via `vi.mock('../src/api.js', …)`), it lists each meeting as a link to `/?meeting=<id>`, with its type label and summary.
- [ ] **Step 2: Implement.**

`listMeetings`:

```ts
export async function listMeetings(pool: Pool, orgId: string, limit = 20) {
  const { rows } = await pool.query(
    `select m.id, m.title, m.type, m.created_at, m.closed_at,
            coalesce(s.summary, p.summary) as summary
       from meetings m
       left join meeting_summaries s on s.meeting_id = m.id
       left join postmortems p on p.meeting_id = m.id
      where m.org_id = $1
      order by m.created_at desc
      limit $2`,
    [orgId, limit],
  );
  // The first sentence is what a list can carry; the rest is one click away.
  const first = (text: string | null) => (text ? (text.match(/^.*?[.!?](\s|$)/)?.[0] ?? text).trim() : null);
  return rows.map((r) => ({
    id: r.id as string, title: r.title as string, type: r.type as PlaybookId,
    createdAt: new Date(r.created_at).toISOString(),
    closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
    summary: first(r.summary as string | null),
  }));
}
```

The endpoint goes in `server.ts`, inside `if (deps.pool)`, before `app.post('/api/meetings', …)`. It follows the `GET /api/action-items` pattern.

`Landing.tsx`:
- **Hero:** "Your team's memory, in the meeting." followed by three short lines:
  - it takes notes in any call, cited to what was said;
  - while you talk, it brings back what you decided before and warns when you are about to contradict it;
  - ask it anything your team has discussed.
- **Then** "Start: run `/clausetrace join` in a Discord voice channel."
- **When `orgId` is known:** a "Recent meetings" list. Each row is a link with the title, a type chip (`PLAYBOOKS[type].label`), a local date, an "open" marker when `closedAt` is null, and the summary line.
- **Style:** match the dashboard's dark theme tokens.

`App.tsx`: when `MEETING_ID === ''`, render `<Landing orgId={ORG_ID} />` instead of the header and panels. Remove `NoMeeting`. Update `App.test.tsx`'s "prompts for a meeting when the url names none" to assert the landing promise text instead.

- [ ] **Step 3: Verify and commit** `feat: a front door — what ClauseTrace is, and the team's recent meetings`.

### Task 6: The demo story

**Files:** `scripts/make-fixture-wav.mjs`, `fixtures/story/*.script.json`, `scripts/demo-story.mjs`, `scripts/demo.mjs`, `package.json`, `docs/demo.md`.

- [ ] **Step 1: Longer audio.** In `make-fixture-wav.mjs`, read `process.argv[2]` as the output path (default `fixtures/incident-checkout.wav`) and `process.argv[3]` as the duration in ms (default `15000`). Update the header comment.

- [ ] **Step 2: The three scripts.** All of them use the replay-script format from `fixtures/incident-checkout.script.json`:
  - one `isFinal: true` line per utterance;
  - `externalId`s prefixed per meeting (`p`, `u`, `q`);
  - 3 to 4 s apart;
  - the last cue at 85 to 95 s.

  1. **`1-planning.script.json` "Auth service planning"** (Priya, Dev, Arun, Mei).
     - **Opening:** the team weighs where sessions should live. Postgres means a database hit on every request; Redis already runs the rate limiter.
     - **Decision:** sessions live in Redis with a one-hour expiry.
     - **Action items:** Dev writes the session store by Friday; Arun adds a Redis memory alarm.
     - **Open question:** whether refresh tokens rotate.
     - **Length:** about 24 lines.
  2. **`2-standup.script.json` "Wednesday standup"** (same people). Each person gives done, doing and blocked:
     - Dev: the session store is half done, blocked on the Redis connection pool size;
     - Arun: the memory alarm is done;
     - Mei: the login page redesign;
     - Priya: reviews.
     - **Length:** about 20 lines.
  3. **`3-planning.script.json` "Login rework"** (same people).
     - **The contradiction:** Mei proposes keeping sessions in Postgres "so the login service has one less dependency", and the room agrees and decides it. The contradiction card fires.
     - **The reversal:** later, someone says "hang on, didn't we decide Redis for this?". They reconsider and decide to keep Redis, but double the expiry to two hours (an update).
     - **Action item:** Mei updates the design doc.
     - **Length:** about 22 lines.

  Write natural, short spoken sentences, not prose. Each decision is said with "we decided" or "let's go with", as people say them.

- [ ] **Step 3: The runner** `scripts/demo-story.mjs`. It exports `runStory(opts)` and also runs standalone when the api and web are already up.

```js
// Plays the three-meeting demo story: each meeting is opened untyped (so the
// classifier names it on screen), replayed, left long enough for notes and memory to
// land, then closed so the next meeting can remember it.
//   node scripts/demo-story.mjs [--auto]   (api and web already running)
export async function runStory({ apiUrl, webUrl, orgId, openUrl, auto, log }) { … }
```

`runStory` works through the three meetings in order. For each one it:
1. `POST /api/meetings` with `{ orgId, title }` and no type, then `POST …/consume`;
2. calls `openUrl(`${webUrl}/?meeting=${id}`)`;
3. replays the script with `node apps/ingest-worker/dist/index.js` (with `MEETING_ID`, `AUDIO_SOURCE=wav`, `ASR_PROVIDER=stub`, `REPLAY_WAV=fixtures/story/story.wav`, `REPLAY_SCRIPT`);
4. waits 40 s, which covers the last notes update and the classifier;
5. prints what to point at:
   - meeting 1: "the type chip, the notes filling in, decisions and owners";
   - meeting 2: "open items from meeting 1 at the top";
   - meeting 3: "the ⚠ contradiction card; then type in Ask: *why did we choose Redis for sessions?*";
6. unless `auto`, waits for Enter (`readline`);
7. `POST …/close`, then polls `GET /api/meetings/:id/summary` until it returns 200 (90 s maximum) before the next meeting, so that meeting's memory exists.

At the end it opens `${webUrl}/?org=${orgId}` (the landing page with all three meetings).

When run standalone, `orgId` comes from `ensureOrg(pool, 'demo-story')`, and `openUrl` uses the same opener `demo.mjs` uses.

`demo.mjs`:
- add `const story = argv.includes('--story');`;
- in that mode, generate `fixtures/story/story.wav` (100 s) with `make-fixture-wav.mjs` if it is missing;
- after the api and web are up, call `runStory({ apiUrl: API_URL, webUrl: WEB_URL, orgId: await ensureOrg(pool, 'demo-story'), openUrl, auto: argv.includes('--auto'), log: say })` instead of steps 4 to 6.

`package.json`: `"demo:story": "node --env-file-if-exists=.env scripts/demo.mjs --story"`.

`docs/demo.md`: add a section "The story (no Discord needed)" giving the three meetings, what to say and point at in each, and that it is also the fallback if the live call fails.

- [ ] **Step 4: Verify.**
  - Run `node --check` on every script.
  - With the real model configured, run `pnpm demo:story --auto` against a throwaway database. Then check:
    - the meetings are classified (planning, standup, planning);
    - meeting 3 raised a contradiction;
    - three summaries exist;
    - the landing page lists all three.
  - Run `pnpm test` and e2e.

- [ ] **Step 5: Commit** `feat: pnpm demo:story — three meetings that show everything, with no Discord`.

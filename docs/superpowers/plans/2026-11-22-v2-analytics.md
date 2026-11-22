# Meeting analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Team insights page (and two read-only endpoints) showing how much a team meets, what it decides, whether it follows through, how often conflicts are caught, who talks, and what it keeps naming — from stored data, with no model call.

**Architecture:** SQL in `apps/api/src/db/analytics.ts` reads one team's meetings in a window; pure functions in `apps/api/src/analytics/compute.ts` turn rows into the response (shares, weeks, rates). `apps/api/src/routes/analytics.ts` mounts `GET /api/analytics` and `GET /api/meetings/:id/analytics`. The web adds a `?view=insights` route rendering stat tiles, three single-series SVG/CSS bar charts, a topics list and a meetings table.

**Tech Stack:** TypeScript, Express, pg (plain SQL), Vitest + supertest (api), React 18 + Tailwind + Testing Library (web), lucide-react icons.

**Spec:** `docs/superpowers/specs/2026-11-22-v2-analytics-design.md` — the response shapes and definitions there are binding.

## Global Constraints

- No model call, no new dependency, no new migration.
- Response shapes, field names and definitions exactly as in the spec's API section.
- Window: `days` integer clamped to 1..365, default 30; meetings with `created_at >= current_date - (days - 1)`; `from` = that date, `to` = `current_date`, both `YYYY-MM-DD`.
- Words: whitespace tokens of `is_final` lines only; blank text counts 0. Null speaker → `"Unknown"`.
- Minutes: `closed_at − created_at`, else last final line `ts − created_at`, else 0; `Math.round(seconds / 60)`, never negative.
- Speakers: top 8 by words, the rest folded into one `"Others"` row (its `meetings` is `null`); shares sum to 1 ± rounding; sorted by words desc.
- Topics: entities named in ≥ 2 meetings in the window, top 10 by meetings desc then value asc.
- byWeek: Monday-start weeks covering `from..to`, oldest first, empty weeks included with zeros.
- byType: only types present, most meetings first, ties by type asc.
- meetings list: newest first, at most 50 (totals still count every meeting in the window).
- `completionRate` = done / total, `null` when total is 0. Overdue = open and `due < current_date`.
- Tenancy: org from the token (`orgOf(req)`), else `?orgId=`; invalid → 400 `{error:'invalid_org'}`. Another team's meeting → 404 `{error:'not_found'}`.
- Web: text uses text tokens (`text-fg`, `text-fg-mid`, `text-fg-faint`), bars use `bg-signal-info` / `fill` of the same token; one hue, no legend; every chart also has an accessible list/table; no chart library.
- Files the parallel "recommendations" work is editing must NOT be touched: `apps/web/src/api.ts`, `apps/web/src/Landing.tsx`, `apps/web/src/views/MeetingView.tsx`, `apps/web/src/store/meetingStore.ts`, `apps/web/src/socket/client.ts`, `packages/shared/src/events.ts`, `apps/api/src/index.ts`, `apps/api/src/socket/gateway.ts`, `apps/api/src/db/snapshot.ts`, `apps/api/src/db/meetings.ts`, `apps/api/src/pipeline/notes.ts`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Web tests: run from an uppercase `E:` path in PowerShell (lowercase `e:` loads React twice).

---

### Task 1: Analytics computation and SQL

**Files:**
- Create: `apps/api/src/analytics/compute.ts`
- Create: `apps/api/src/db/analytics.ts`
- Test: `apps/api/test/analytics/compute.test.ts`, `apps/api/test/db/analytics.test.ts`

**Interfaces — Produces (exact):**

```ts
// apps/api/src/analytics/compute.ts
export interface WeekRow { weekStart: string; meetings: number; decisions: number; conflicts: number }
export interface SpeakerRow { speaker: string; words: number; share: number; meetings: number | null }
export interface MeetingStat {
  id: string; title: string; type: string; startedAt: string; minutes: number; speakers: number;
  decisions: number; actionItems: number; conflicts: number; topSpeakerShare: number | null;
}
export interface TeamAnalytics {
  days: number; from: string; to: string;
  totals: { meetings: number; minutes: number; decisions: number; conflicts: number;
            actionItems: { total: number; open: number; done: number; overdue: number } };
  completionRate: number | null;
  byWeek: WeekRow[];
  byType: Array<{ type: string; meetings: number }>;
  speakers: SpeakerRow[];
  topics: Array<{ type: string; value: string; meetings: number }>;
  meetings: MeetingStat[];
}
export interface MeetingAnalytics {
  meetingId: string; minutes: number;
  speakers: Array<{ speaker: string; words: number; share: number; lines: number }>;
  decisions: number; actionItems: { total: number; open: number; done: number }; conflicts: number;
  agenda: { total: number; pending: number; discussed: number; decided: number } | null;
}
export const TOP_SPEAKERS = 8;
export const MAX_MEETINGS = 50;
export function clampDays(raw: unknown): number;                  // 1..365, default 30, rounds
export function wholeMinutes(seconds: number | null): number;      // max(0, round(s/60)); null → 0
export function mondayOf(isoDate: string): string;                // 'YYYY-MM-DD' → that week's Monday
export function fillWeeks(rows: WeekRow[], from: string, to: string): WeekRow[];
export function topSpeakers(rows: Array<{ speaker: string; words: number; meetings: number }>, top?: number): SpeakerRow[];
export function completionRate(done: number, total: number): number | null;
export function byType(types: string[]): Array<{ type: string; meetings: number }>;

// apps/api/src/db/analytics.ts
export async function readTeamAnalytics(pool: Pool, orgId: string, days: number): Promise<TeamAnalytics>;
export async function readMeetingAnalytics(pool: Pool, meetingId: string): Promise<MeetingAnalytics | null>; // null: no such meeting
```

**Behaviour of the pure functions (test each):**
- `clampDays`: `undefined`/`'abc'`/`NaN` → 30; `0` → 1; `1000` → 365; `'7'` → 7; `7.6` → 8.
- `wholeMinutes`: `null` → 0; `-5` → 0; `89` → 1; `90` → 2 (Math.round); `3600` → 60.
- `mondayOf('2026-11-22')` (a Sunday) → `'2026-11-16'`; `mondayOf('2026-11-16')` → `'2026-11-16'`. Use UTC date arithmetic only.
- `fillWeeks(rows, '2026-11-01', '2026-11-22')` → weeks `2026-10-26, 11-02, 11-09, 11-16`; a week present in `rows` keeps its counts; missing weeks are zeros; output oldest first.
- `topSpeakers`: sorts by words desc (ties by name asc); computes `share = words / totalWords` (0 when total is 0); with more than `top` (default 8) rows, the rest become one `{ speaker: 'Others', words: sum, share: sum/total, meetings: null }` appended last; with ≤ top rows no Others row.
- `completionRate(0, 0)` → null; `(5, 8)` → 0.625.
- `byType(['planning','standup','planning'])` → `[{type:'planning',meetings:2},{type:'standup',meetings:1}]`; ties by type asc.

**SQL (in `db/analytics.ts`), all filtered to `m.org_id = $1 and m.created_at >= (current_date - ($2::int - 1))`:**

```sql
-- words of one line, used everywhere below
case when btrim(t.text) = '' then 0 else array_length(regexp_split_to_array(btrim(t.text), '\s+'), 1) end
```

1. Meetings (all in window, newest first), each with: `id, title, type, created_at`,
   `extract(epoch from coalesce(m.closed_at, (select max(t.ts) from transcript_segments t where t.meeting_id = m.id and t.is_final)) - m.created_at) as seconds`,
   counts of `decisions`, `action_items`, `memory_conflicts` by `meeting_id`,
   `speakers` = count of distinct `coalesce(speaker,'Unknown')` over final lines with words > 0,
   `top_words` = max words of any one speaker, `all_words` = total words (for `topSpeakerShare` = top/all, null when all = 0).
2. Action items through the window's meetings: `count(*)`, `count(*) filter (where status='open')`, `... 'done'`, `... (where status='open' and due < current_date)`.
3. Speakers: `coalesce(t.speaker,'Unknown')`, sum of words, `count(distinct t.meeting_id)`, final lines only, words > 0 summed (exclude speakers with 0 words).
4. Topics: `entities e` joined to the window's meetings, `group by e.type, e.canonical_value having count(distinct e.meeting_id) >= 2 order by count desc, e.canonical_value asc limit 10`.
5. Weekly counts are computed in TS from query 1 (meeting `created_at` → `mondayOf`), summing meetings, decisions, conflicts; then `fillWeeks`.

`readTeamAnalytics` returns `from`/`to` as computed by Postgres (`select (current_date - ($1::int - 1))::text as from, current_date::text as to`) so the window and the label agree. Totals count every meeting in the window; `meetings` is sliced to `MAX_MEETINGS`.

`readMeetingAnalytics(pool, id)`: null when `select 1 from meetings where id = $1` is empty (validate `id` is a UUID first; non-UUID → null). Speakers: per speaker words and line count (final lines, words > 0), `share` = words/total, sorted words desc then name. Decisions/conflicts counts; action items total/open/done. Agenda: from `readAgenda(pool, id)` in `./briefs.js` (`AgendaItem.status` is `'pending' | 'discussed' | 'decided'`); `null` when the agenda is empty.

**DB test (`test/db/analytics.test.ts`)** — follow `test/db/conflicts.test.ts` setup (`createPool`, `runMigrations`, `createOrg` with a random name). Build in org A: two meetings (types `planning`, `standup`) with final lines via `insertSegment` (`src/db/segments.js`; fields `meetingId, externalId, speaker, text, isFinal, ts, seq`), one interim line (must not count), notes + `saveOutcomes` (`src/db/notes.js`) giving decisions and action items (one with owner), an entity via `upsertEntities` (`src/db/entities.js`) named in both meetings, `closeMeeting` on one. Org B: one meeting with lines. Assert for org A: `totals.meetings === 2`, words/shares from the final lines only, `topics` contains the shared entity with `meetings: 2`, `byType` order, `byWeek` covers the window with the current week non-zero, org B's speaker absent. `readMeetingAnalytics` for a meeting with an agenda (`saveAgenda` from `src/db/briefs.js`) returns the agenda counts; an unknown UUID returns null. Clean up org rows in `afterAll` like other db tests.

- [ ] **Step 1:** Write `test/analytics/compute.test.ts` covering every bullet above; run `npx vitest run test/analytics` in `apps/api` — FAIL (module missing).
- [ ] **Step 2:** Implement `compute.ts`; run — PASS.
- [ ] **Step 3:** Write `test/db/analytics.test.ts`; run — FAIL.
- [ ] **Step 4:** Implement `db/analytics.ts`; run both — PASS. Run `pnpm --filter @clausetrace/api typecheck`.
- [ ] **Step 5:** Commit `feat(api): team and meeting analytics from stored meetings, no model call`.

---

### Task 2: Analytics endpoints

**Files:**
- Create: `apps/api/src/routes/analytics.ts`
- Modify: `apps/api/src/server.ts` (one import, one mount line beside `mountGraphRoutes(app, { pool, orgOf });`)
- Test: `apps/api/test/analytics-endpoint.test.ts`

**Interfaces — Consumes:** `readTeamAnalytics`, `readMeetingAnalytics`, `clampDays` (Task 1); `getMeeting(pool, id)` from `../db/meetings.js` returns `{ orgId, … } | null`.

```ts
// apps/api/src/routes/analytics.ts
import type { Express, Request } from 'express';
import type { Pool } from 'pg';
import { clampDays } from '../analytics/compute.js';
import { readMeetingAnalytics, readTeamAnalytics } from '../db/analytics.js';
import { getMeeting } from '../db/meetings.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read-only, computed from what is stored: no model is called. */
export function mountAnalyticsRoutes(app: Express, d: { pool: Pool; orgOf: (req: Request) => string | null }): void {
  app.get('/api/analytics', (req, res) => {
    const orgId = d.orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
    if (!UUID.test(orgId)) {
      res.status(400).json({ error: 'invalid_org' });
      return;
    }
    void readTeamAnalytics(d.pool, orgId, clampDays(req.query.days))
      .then((a) => res.json(a))
      .catch((err) => {
        console.error(JSON.stringify({ msg: 'analytics failed' }), err);
        res.status(500).json({ error: 'analytics_failed' });
      });
  });

  // Same rule as GET /api/meetings/:id: another team's meeting is "not found", not "forbidden".
  app.get('/api/meetings/:id/analytics', (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    void (async () => {
      const meeting = await getMeeting(d.pool, id);
      const org = d.orgOf(req);
      if (meeting === null || (org !== null && meeting.orgId !== org)) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const a = await readMeetingAnalytics(d.pool, id);
      if (a === null) res.status(404).json({ error: 'not_found' });
      else res.json(a);
    })().catch((err) => {
      console.error(JSON.stringify({ msg: 'meeting analytics failed' }), err);
      res.status(500).json({ error: 'analytics_failed' });
    });
  });
}
```

In `server.ts`: `import { mountAnalyticsRoutes } from './routes/analytics.js';` next to the graph import, and `mountAnalyticsRoutes(app, { pool, orgOf });` on the line after `mountGraphRoutes(app, { pool, orgOf });`. Check `/api/meetings/:id/analytics` is not shadowed by an earlier route (Express matches in order; `/api/meetings/:id` does not match the longer path, so placement is free).

**Tests** (follow `test/graph-endpoint.test.ts`: `createServer({ pool })`, supertest): 200 with `totals.meetings >= 1` and `days: 30` for a team with one meeting; `?days=7` → `days: 7`; no org → 400; per-meeting 200 with `meetingId`; unknown UUID → 404; `not-a-uuid` → 404. Tenancy: build the server with `authSecret` and a token for org B (see `test/auth.test.ts` for how a token is minted with `signJwt` and sent as `Authorization: Bearer`), request org A's meeting analytics → 404.

- [ ] **Step 1:** Write the endpoint test — FAIL.
- [ ] **Step 2:** Create the route file, mount it — PASS. Typecheck.
- [ ] **Step 3:** Commit `feat(api): GET /api/analytics and /api/meetings/:id/analytics`.

---

### Task 3: Team insights page

**Files:**
- Create: `apps/web/src/analytics/api.ts` — types mirroring the spec's `/api/analytics` response (copy `TeamAnalytics` and friends from Task 1's interfaces) and
  `fetchTeamAnalytics(apiUrl: string, orgId: string, days: number): Promise<TeamAnalytics>`. Do NOT edit `src/api.ts`. Fetch with `apiFetch(url)` from `src/auth.ts` (it adds the bearer token and announces a 401), exactly as `fetchMeetings` in `src/api.ts` does: `const res = await apiFetch(\`${apiUrl}/api/analytics?orgId=${orgId}&days=${days}\`)`, then throw `new Error('fetch analytics failed: ' + res.status)` when `!res.ok` (import `expectOk` from `src/api.ts` instead if it is exported — importing is fine, editing is not).
- Create: `apps/web/src/analytics/charts.tsx` — `StatTile`, `WeeklyBars`, `HorizontalBars`.
- Create: `apps/web/src/views/InsightsView.tsx` — `export function InsightsView({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element`.
- Test: `apps/web/test/InsightsView.test.tsx`

**Page, top to bottom (all copy as written):**
1. Heading `Team insights`; subline `From your meetings in the last {days} days. Nothing here is generated by a model.`
2. Window selector: a `role="group"` labelled `Time window` with three buttons `7 days`, `30 days`, `90 days` (`aria-pressed` on the active one); default 30; changing it refetches with that `days`.
3. Stat tiles row (responsive grid, 2 columns on phones, 3 on md, 6 on xl). Each tile: label (text-fg-mid, 12px), value (text-fg-bright, 28px, tabular-nums), optional note (text-fg-faint):
   - `Meetings` — totals.meetings
   - `Hours met` — (totals.minutes / 60) to one decimal
   - `Decisions` — totals.decisions
   - `Action items done` — `{done} of {total}`, note `{round(rate*100)}% completed` or `No action items yet`
   - `Overdue` — actionItems.overdue
   - `Conflicts caught` — totals.conflicts, note `with earlier decisions or documents`
4. Two-column (md+) section:
   - `Meetings per week` — `WeeklyBars` over `byWeek` (vertical bars, height ∝ meetings, a bar with 0 meetings shows only the baseline). X labels: day-month of `weekStart` (e.g. `16 Nov`), shown for every bar when ≤ 8 weeks, else every other. Each bar is a focusable element with `aria-label="Week of 16 Nov: 3 meetings, 7 decisions, 1 conflict"` and a hover/focus tooltip with the same text.
   - `Meetings by type` — `HorizontalBars` over `byType`: each row `type` label left, bar, count right.
5. `Share of words` — `HorizontalBars` over `speakers`, value shown as `31%`; caption `Share of the words spoken in the transcript, not time.`
6. `What the team keeps naming` — list of topics: value (mono), type in words (`SERVICE_NAME` → `service`, `ERROR_CODE` → `error code`, `API_ENDPOINT` → `endpoint`, `FILE_PATH` → `file`, `STACK_TRACE` → `stack trace`), `in {n} meetings`. Hidden when empty.
7. `Meetings` table: columns Meeting (link: an `<a>` built with `linkProps({ view: 'meeting', meetingId })` from `src/nav.js`), Type, Date (`d MMM`), Minutes, Speakers, Decisions, Action items, Conflicts, Top speaker (`42%` or `—`).
8. States: loading text `Loading insights…`; error `Could not load insights.` with a `Try again` button; empty (`totals.meetings === 0`) → `No meetings in the last {days} days.` instead of sections 3–7.

**Chart specs (from the dataviz rules):** one hue — bars `bg-signal-info` (CSS bars) or `fill-signal-info`/`currentColor` with `text-signal-info` (SVG); 2px gap between adjacent bars; bar ends rounded 4px at the data end, square at the baseline; recessive baseline (`border-edge`); values and labels in text tokens, never the bar colour; no legend (one series, heading names it); `HorizontalBars` rows are a `<ul>` with each `<li>` readable as `"{label}: {value}"`; `WeeklyBars` also renders a visually hidden `<table>` (class `sr-only`) of week, meetings, decisions, conflicts.

**Tests** (stub `fetch` like `test/GraphView.test.tsx`, a fixture `TeamAnalytics` with 2 meetings, 3 weeks, 2 types, 2 speakers, 1 topic):
- renders the six tiles with values (`Action items done` shows `5 of 8` and `63% completed`);
- the weekly chart exposes `Week of …` labels; the speakers list reads `Priya: 60%`;
- the table links each meeting to `?meeting=<id>` (href contains `meeting=`);
- clicking `7 days` refetches with `days=7` in the URL and marks it pressed;
- empty state text when `totals.meetings` is 0; error state shows `Try again`, and clicking it refetches.

- [ ] **Step 1:** Write the test — FAIL.
- [ ] **Step 2:** Implement api, charts, view — PASS (run from uppercase `E:` in PowerShell: `Set-Location E:\clausetrace-ai\.worktrees\v2-analytics; npx vitest run apps/web/test/InsightsView.test.tsx`). Run `pnpm --filter @clausetrace/web typecheck`.
- [ ] **Step 3:** Commit `feat(web): Team insights page`.

---

### Task 4: Route, navigation and docs

**Files:**
- Modify: `apps/web/src/nav.ts` — add `| { view: 'insights' }` to `Route`; `parseRoute`: `params.get('view') === 'insights'` → `{ view: 'insights' }` (check it beside the documents check); `hrefFor`: `if (route.view === 'insights') next.set('view', 'insights');`; update the doc comment's list with `?view=insights  team insights`.
- Modify: `apps/web/src/App.tsx` — import `BarChart3` from `lucide-react` and `InsightsView`; in the view switch add a branch before the Landing fallback:
  `route.view === 'insights' ? (orgId === null ? <NeedsTeam what="team insights" /> : <InsightsView apiUrl={API_URL} orgId={orgId} />)`;
  in `MobileBar`'s `items` add `{ route: { view: 'insights' }, label: 'Team insights', icon: BarChart3 }` after the graph entry.
- Modify: `apps/web/src/shell/Sidebar.tsx` — in `NAV` add `{ route: { view: 'insights' }, label: 'Team Insights', icon: BarChart3 }` after Knowledge Graph (import `BarChart3`).
- Modify: `README.md` — after the "Documents and the team graph" section add `## Team insights` (copy below).
- Test: `apps/web/test/nav.test.ts` (parse and href round-trip, `org` kept), `apps/web/test/App.test.tsx` (with `?view=insights&org=<uuid>` and a stubbed fetch, the `Team insights` heading renders; the sidebar has a `Team Insights` link with `aria-current="page"`).

README copy:

```markdown
## Team insights

`/?view=insights`, linked from the sidebar, shows how a team meets over the last 7, 30 or
90 days: meetings per week and by type, hours met, decisions made, action items done and
overdue, conflicts caught, each speaker's share of the words spoken, and the identifiers
the team keeps naming. Everything is counted from what ClauseTrace already stores; no
model is called. `GET /api/analytics?days=30` returns the same figures as JSON, and
`GET /api/meetings/:id/analytics` one meeting's.

Share of words is not talk time: transcript lines carry no duration, so time spoken and
interruptions are not measured.
```

- [ ] **Step 1:** Write/extend the two tests — FAIL.
- [ ] **Step 2:** Implement — PASS. Run the whole web suite and typecheck.
- [ ] **Step 3:** Commit `feat(web): Team insights in the sidebar and phone bar` (README in the same commit).

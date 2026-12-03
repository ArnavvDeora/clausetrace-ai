# Stage 2: Tasks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every action item a meeting produces becomes a task assigned to a real team member (or left unassigned), editable by the team, shown on a Tasks page, on the meeting page, in the pre-meeting brief and in Team Insights, as specified in section "2. Tasks" of `docs/superpowers/specs/2026-12-02-accounts-tasks-context-design.md`.

**Architecture:** A new `tasks` table (`db/migrations/019_tasks.sql`) becomes the **single store** for action items: the live notes save, the close pass and the voice-ticket flow all write it through one reconcile function (`syncMeetingTasks` / `ensureTask` in `apps/api/src/db/tasks.ts`), which maps each notes bullet to an existing task with a pure matcher (exact wording → same item → shared cited line) and keys it by `(meeting_id, notes_key)`. `action_items` is copied into `tasks` once by the migration and then frozen: `db/actions.ts` keeps its exported names and shapes but reads and writes `tasks`, so the ticket agent, snapshot, graph, analytics and brief keep working without a second source of truth. New REST routes (`routes/tasks.ts`) apply the role matrix (Viewers may change only the status of their own tasks), and a per-team socket room carries `task:update` so open pages refetch.

**Tech Stack:** TypeScript 5.5, Node 20, Express 4.19, Socket.io 4.7, Postgres 16, zod 3.23, React 18.3 + Vite 5 + Tailwind 3 + Zustand 4.5, Vitest 2.1 + supertest 7 + Testing Library, Playwright 1.47.

## Global Constraints

- Branch `tasks` is cut from `accounts` (HEAD 647183b) in its own worktree `E:\clausetrace-ai\.worktrees\tasks`. It is merged after `accounts`, after the 2026-12-05 demo. Nothing deploys before then.
- Migration file is exactly `db/migrations/019_tasks.sql`. Additive only: no existing table, column or policy is altered or dropped. RLS policy on `org_id` like 011/016/018.
- `tasks` columns (spec, verbatim): id, org_id, title, assignee_user_id null, due_date date null, due_phrase text null, status enum `open|in_progress|done`, meeting_id null, segment_ids text[], github_issue_url null, source enum `meeting|manual`, notes_key text null (the stable key of the action item it mirrors), edited_by_user boolean default false, created_by user_id null, created_at, updated_at. (Plus `owner_text`, `notes_text`, `github_issue_number`: see Decisions.)
- "Migration copies existing `action_items` into `tasks` once (owner matched as below)."
- "Every action item from live notes and the close pass upserts a task by `(meeting_id, notes_key)`. Voice ticket requests create the task with the issue link (merging with the notes bullet, as today)."
- "Owner text is matched case-insensitively against member names and aliases in the meeting's team: exactly one match → assigned; none or several → unassigned."
- "Once `edited_by_user` is true, later notes updates never overwrite title, assignee, due date or status."
- "Members can add manual tasks."
- Endpoints (verbatim): `GET /api/tasks?assignee=me|<id>|none&status=&meeting=`, `POST /api/tasks`, `PATCH /api/tasks/:id`, `DELETE /api/tasks/:id`. "Socket event `task:update` per team so open pages refresh."
- Role matrix row (verbatim): "Create/edit tasks | Owner ✓ | Admin ✓ | Member ✓ | Viewer: change status of own tasks only". Reading tasks is a read like any other: every role.
- "Forbidden actions return 403 with a reason the UI shows"; disallowed controls are hidden or disabled with a tooltip.
- Screens (verbatim): "Tasks page with tabs My tasks (overdue first, then due date), Team tasks (filters: person, status, meeting), Unassigned; inline edit of status, assignee, due date; link to the source meeting line. Meeting page action items show assignee and status and edit the same task. The pre-meeting brief lists open tasks per person. Team Insights counts done/overdue from tasks."
- Fixed cross-stage interface names (`shared-contract.md`): `apps/api/src/db/tasks.ts` exports `matchAssignee(pool, orgId, ownerText): Promise<string | null>` and `openTasksByPerson(pool, orgId): Promise<Array<{ userId: string | null; name: string | null; tasks: Array<{ id: string; title: string; dueDate: string | null }> }>>`; socket event name `task:update`.
- No new npm package anywhere in this stage.
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Web tests run only from the uppercase drive in PowerShell: `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/...` (a lowercase `e:` cwd breaks React with a null `useState`).
- After changing anything in `packages/*`, rebuild: `pnpm -r --filter "./packages/*" --filter "./apps/*" build` (a stale `dist` shows up as "has no exported member" in the web typecheck).
- Api DB tests need Postgres on localhost:5433: run `docker compose up -d` first.

---

## Decisions made while planning

1. **`tasks` replaces `action_items` as the one store; `action_items` is frozen after the copy.** Two tables kept in sync would diverge on status and assignee (the meeting page, analytics and brief would disagree); the migration is still additive because `action_items` is left in place, unread and unwritten, for rollback.
2. **`db/actions.ts` keeps its exported names and return shapes** (`openActionItems`, `setActionItemStatus`, `ensureActionItem`, `meetingActionItems`, `setIssue`) but queries `tasks`. The ticket agent, snapshot, brief and `/api/action-items` keep working with no change to their callers.
3. **`notes_key` is concretely the bullet's content-token signature at first sight**: `notesKey(text)` = the sorted, de-duplicated `contentTokens(text)` from `pipeline/similar.ts` joined by a space (falling back to the lower-cased trimmed text when no content word remains), suffixed `#2`, `#3`… only if that key is already taken in the meeting. It is set once when the task is created and **never recomputed**. Deterministic, so a redelivered close of the same notes finds the same key.
4. **A reworded bullet maps to the same task through a pure matcher, not through the key.** `pairBullets` (in `pipeline/task-match.ts`) runs three global passes over the meeting's meeting-sourced tasks, each task claimed at most once per notes version: (a) exact match on the task's last bullet wording `notes_text`; (b) `sameItem(notes_text, bullet)`; (c) a shared cited segment id **and** either the task already has a GitHub issue or `similarity ≥ 0.3`. This is the existing close-pass twin rule (exact / overlapping segmentIds / `sameItem`) generalised to every task; the similarity floor stops two different items cited on the same line from swapping tasks, and is waived for filed tasks so the I4 voice-ticket case ("The 502 on the Razorpay webhook" ↔ "Fix the Nginx proxy timeout…", similarity 0.29) keeps merging.
5. **Added columns `notes_text`, `owner_text`, `github_issue_number`.** `notes_text` is the latest bullet wording (what the matcher and the meeting page match on, even after a user retitles the task); `owner_text` keeps the owner as said (shown for unassigned tasks, used by the graph's person nodes and the brief); `github_issue_number` is needed by the ticket agent's `filedInMeeting` and the snapshot's `ticket:filed` replay.
6. **Owner matching also accepts a member's first name.** Notes owners are spoken first names ("Kabir"), members' names are full names ("Kabir Shah"); a candidate matches on full name, first word of name, or any alias, case-insensitively and trimmed; still "exactly one distinct member → assigned". Disabled users are never matched.
7. **Live notes create tasks immediately; the close pass deletes orphans.** Each live notes save (`saveNotes` now returns whether it stored) runs `syncMeetingTasks(final: false)`, which never deletes. At close, `syncMeetingTasks(final: true)` deletes meeting tasks no final bullet maps to **only if** not edited by a user, without an issue, still `open`, and not created by a voice ticket (`notes_key` prefix `voice:`) — this preserves today's behaviour that only bullets present in the final notes become items.
8. **Notes never write `status`.** Status is a person's (or the old `/api/action-items` "mark done"); any user edit (PATCH, or the old endpoint) sets `edited_by_user = true`. After that a notes update only refreshes `notes_text` and `segment_ids` (the mapping), never title, assignee, owner_text, due or status.
9. **Concurrency:** every reconcile runs in one transaction under `pg_advisory_xact_lock(hashtext('tasks:' || meeting_id))`, so the live sync, the close pass and a voice ticket for the same meeting cannot create twins.
10. **Copied rows** get `notes_key = 'legacy:' || action_items.id`, `source = 'meeting'`, `status` copied (`open`/`done`), `due_date` from `action_items.due`, the issue number/url, and an assignee from the same matching rule written in SQL. The copy is a SQL function `copy_action_items_to_tasks()` called once by the migration and idempotent, so a test can call it again. `closed_in_meeting` is not carried (written but never read anywhere).
11. **`task:update` payload** is `{ type, orgId, meetingId | null, taskIds, action: 'upsert' | 'delete' }`; pages refetch rather than patch. It goes to a new socket room `team:<orgId>` (joined at handshake by every authenticated principal) and, when the task has a meeting, also to that meeting's room, so the meeting page (and development mode, which has no principal) refreshes too.
12. **Viewer rule on `PATCH /api/tasks/:id`:** allowed only when the body has no key but `status` and the task's `assignee_user_id` is the Viewer's own user id; otherwise 403 `{ error: 'forbidden', reason: 'Viewers can change the status of their own tasks only.' }`. POST and DELETE use `requireRole('member')`. Legacy links act as Member (Stage 1), so they can edit.
13. **Assignee changes are validated**: `assigneeUserId` must be a current member of the team, else 400 `invalid_assignee`. A removed member's tasks keep their assignee (shown by name) until someone reassigns them — the spec is silent and silently unassigning would hide work.
14. **`GET /api/tasks` order**: not-done first, then `due_date` ascending with no date last, then newest. This makes "overdue first, then due date" true on My tasks (an overdue date is the smallest). `assignee=me` needs an account; a link or development caller gets 400 `no_user` with a reason.
15. **Analytics keep their response shape** (`totals.actionItems`, `completionRate`, per-meeting `actionItems`) so the Insights page is unchanged; counts now come from `tasks`: team totals are tasks of the team created in the window (manual tasks included), per-meeting counts are tasks with that `meeting_id`; "open" means `open` or `in_progress`; overdue means not done and `due_date < current_date`.
16. **Brief**: `Brief` gains an optional `openTasks` (optional so stored briefs still parse), filled from `openTasksByPerson`, at most 8 people × 5 tasks, unassigned last; it is set on every brief, including the "empty" one. The LLM sources keep using `openActionItems` (now from tasks).
17. **E2E "meeting replay"** is a stored-notes replay, not an audio replay: notes need a model, which e2e does not have. `scripts/replay-notes.mjs` writes notes versions through the real `saveNotes` + `syncMeetingTasks`, then closes through `closeMeeting` + `saveOutcomes` — the same functions the live and close paths call.
18. **Meeting page mapping**: an action-item bullet shows the task whose `notesText` equals the bullet text (the reconcile writes the latest wording there), fetched with `GET /api/tasks?meeting=<id>` and refetched on `task:update`. A closed meeting's frozen summary (SummaryDialog) does not show task controls.

---

## File Structure

| Path | Action | Single responsibility |
|---|---|---|
| `db/migrations/019_tasks.sql` | create | `task_status`/`task_source` enums, `tasks` table + indexes + RLS, `copy_action_items_to_tasks()` and its one call |
| `packages/shared/src/tasks.ts` | create | `TASK_STATUSES`, `TaskSchema`/`Task`, `TaskUpdateEventSchema`, `PersonTasksSchema` |
| `packages/shared/src/events.ts` | modify | `BriefSchema.openTasks` (optional) |
| `packages/shared/src/index.ts` | modify | export `./tasks.js` |
| `apps/api/src/pipeline/task-match.ts` | create | pure `notesKey`, `pairBullets` (bullet → task mapping) |
| `apps/api/src/db/tasks.ts` | create | every SQL statement on `tasks`: matching, CRUD, list, `openTasksByPerson`, `syncMeetingTasks`, `ensureTask`, `setTaskIssue`, `syncEvents` |
| `apps/api/src/db/actions.ts` | modify | same exports, now on `tasks` |
| `apps/api/src/db/notes.ts` | modify | `saveNotes` returns boolean; `saveOutcomes` reconciles tasks |
| `apps/api/src/db/analytics.ts`, `db/meetings.ts`, `db/graph.ts` | modify | count/read `tasks` |
| `apps/api/src/pipeline/ticket-service.ts` | modify | announce the task after filing |
| `apps/api/src/pipeline/brief.ts` | modify | `openTasks` dep and field |
| `apps/api/src/routes/tasks.ts` | create | `/api/tasks` routes and the Viewer rule |
| `apps/api/src/server.ts` | modify | mount task routes, `onTaskChanged` dep, `/api/action-items` PATCH announces |
| `apps/api/src/socket/gateway.ts` | modify | `team:<orgId>` room, `broadcastTask` |
| `apps/api/src/index.ts` | modify | wire live sync, close, tickets, brief and routes to `broadcastTask` |
| `scripts/replay-notes.mjs`, `fixtures/tasks-replay.notes.json` | create | stored-notes replay for e2e and manual checks |
| `apps/web/src/tasksApi.ts` | create | typed fetches for `/api/tasks` |
| `apps/web/src/socket/tasks.ts` | create | `connectTaskSocket` |
| `apps/web/src/components/TaskControls.tsx` | create | inline status / assignee / due controls with role rules |
| `apps/web/src/views/TasksView.tsx` | create | Tasks page (three tabs, filters) |
| `apps/web/src/nav.ts`, `shell/Sidebar.tsx`, `App.tsx` | modify | `?view=tasks` route and nav entry |
| `apps/web/src/panels/NotesSections.tsx`, `panels/NotesPanel.tsx` | modify | action items show and edit their task |
| `apps/web/src/panels/BriefCard.tsx` | modify | "Open tasks" per person |
| `e2e/tasks.spec.ts` | create | owner → invite → accept → replay → My tasks |
| `README.md`, `docs/deploy.md` | modify | tasks notes, deploy check |

Tests: `packages/shared/test/tasks.test.ts`, `apps/api/test/db/tasks-migration.test.ts`, `apps/api/test/pipeline/task-match.test.ts`, `apps/api/test/db/tasks.test.ts`, `apps/api/test/db/tasks-sync.test.ts`, `apps/api/test/tasks/tasks-endpoints.test.ts`, `apps/api/test/socket/tasks-socket.test.ts`, plus updates to existing api tests listed in Tasks 5–6, and web tests `apps/web/test/TaskControls.test.tsx`, `TasksView.test.tsx`, `NotesSections.test.tsx`, `BriefCard.test.tsx`, `nav.test.ts`.

---

## Task 1: Migration `019_tasks.sql` and shared task types

**Files:**
- Create: `db/migrations/019_tasks.sql`
- Create: `packages/shared/src/tasks.ts`
- Modify: `packages/shared/src/index.ts`, `packages/shared/src/events.ts` (BriefSchema, ~line 270)
- Test: `apps/api/test/db/tasks-migration.test.ts`, `packages/shared/test/tasks.test.ts`

**Interfaces:**
- Consumes: Stage 1 `users`, `memberships(user_id, org_id, role, aliases)`; `action_items` (011 + 015).
- Produces: table `tasks` (columns in Global Constraints + `owner_text`, `notes_text`, `github_issue_number`); SQL function `copy_action_items_to_tasks() returns int`; from `@clausetrace/shared`: `TASK_STATUSES`, `TaskStatus`, `TaskSchema`, `Task`, `TaskUpdateEventSchema`, `TaskUpdateEvent`, `PersonTasksSchema`, `PersonTasks`; `Brief.openTasks?: PersonTasks[]`.

- [ ] **Step 0: Create the worktree**

```powershell
Set-Location E:\clausetrace-ai
git worktree add .worktrees/tasks -b tasks accounts
Set-Location E:\clausetrace-ai\.worktrees\tasks
pnpm install
docker compose up -d
```

- [ ] **Step 1: Write the failing migration test**

`apps/api/test/db/tasks-migration.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { makeMember } from '../helpers/accounts.js';

let pool: Pool;
let orgId: string;
let meetingId: string;
let kabir: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'tasks-migration');
  meetingId = await createMeeting(pool, { orgId, title: 'Old meeting', severity: 'SEV-3' });
  kabir = (await makeMember(pool, orgId, 'member', { name: 'Kabir Shah' })).userId;
  const riya1 = await makeMember(pool, orgId, 'member', { name: 'Riya Sen' });
  const riya2 = await makeMember(pool, orgId, 'member', { name: 'Riya Kapoor' });
  void riya1;
  void riya2;
  await pool.query(
    `insert into action_items (org_id, meeting_id, text, owner, due, status, segment_ids, issue_number, issue_url) values
       ($1, $2, 'Fix the 502', 'kabir', '2026-11-01', 'done', '{s1}', 7, 'https://github.com/a/b/issues/7'),
       ($1, $2, 'Write the runbook', 'Riya', null, 'open', '{s2}', null, null),
       ($1, $2, 'Ask legal', 'Nobody Here', null, 'open', '{s3}', null, null)`,
    [orgId, meetingId],
  );
});
afterAll(async () => {
  await pool.end();
});

describe('019_tasks', () => {
  it('copies every action item once, matching owners like live notes do', async () => {
    await pool.query('select copy_action_items_to_tasks()');
    await pool.query('select copy_action_items_to_tasks()');
    const { rows } = await pool.query(
      `select title, owner_text, assignee_user_id, due_date::text as due_date, status::text as status,
              segment_ids, github_issue_number, github_issue_url, source::text as source, notes_text,
              notes_key like 'legacy:%' as legacy, edited_by_user
         from tasks where meeting_id = $1 order by title`,
      [meetingId],
    );
    expect(rows).toEqual([
      expect.objectContaining({ title: 'Ask legal', owner_text: 'Nobody Here', assignee_user_id: null, status: 'open' }),
      expect.objectContaining({
        title: 'Fix the 502',
        assignee_user_id: kabir, // first name, any case
        due_date: '2026-11-01',
        status: 'done',
        segment_ids: ['s1'],
        github_issue_number: 7,
        github_issue_url: 'https://github.com/a/b/issues/7',
        source: 'meeting',
        notes_text: 'Fix the 502',
        legacy: true,
        edited_by_user: false,
      }),
      // Two Riyas: several matches leave it unassigned.
      expect.objectContaining({ title: 'Write the runbook', owner_text: 'Riya', assignee_user_id: null }),
    ]);
  });

  it('keys a meeting task once per (meeting_id, notes_key)', async () => {
    const insert = () =>
      pool.query(
        `insert into tasks (org_id, meeting_id, title, notes_key, source) values ($1, $2, 'x', 'dup key', 'meeting')`,
        [orgId, meetingId],
      );
    await insert();
    await expect(insert()).rejects.toMatchObject({ code: '23505' });
  });

  it('isolates tasks by team under RLS', async () => {
    const { rows } = await pool.query(
      `select count(*)::int as n from pg_policies where tablename = 'tasks' and policyname = 'tasks_org_isolation'`,
    );
    expect(rows[0].n).toBe(1);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/db/tasks-migration.test.ts`
Expected: FAIL — `function copy_action_items_to_tasks() does not exist`.

- [ ] **Step 3: Write the migration**

`db/migrations/019_tasks.sql`:

```sql
-- Tasks (spec 2026-12-02 §2). Additive: action_items is copied once, then left unread
-- and unwritten (tasks is the one store from here on; see the stage 2 plan, Decisions).
do $$ begin
  create type task_status as enum ('open', 'in_progress', 'done');
exception when duplicate_object then null; end $$;
do $$ begin
  create type task_source as enum ('meeting', 'manual');
exception when duplicate_object then null; end $$;

create table if not exists tasks (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references orgs(id) on delete cascade,
  title                text not null check (length(btrim(title)) > 0),
  assignee_user_id     uuid null references users(id) on delete set null,
  -- The owner as the notes said it ("Kabir"), kept when no member matched.
  owner_text           text null,
  due_date             date null,
  due_phrase           text null,
  status               task_status not null default 'open',
  meeting_id           uuid null references meetings(id) on delete cascade,
  segment_ids          text[] not null default '{}',
  github_issue_number  int null,
  github_issue_url     text null,
  source               task_source not null default 'manual',
  -- Set once, when the task is created from a bullet; never recomputed.
  notes_key            text null,
  -- The bullet's latest wording: what a reworded bullet and the meeting page match on.
  notes_text           text null,
  edited_by_user       boolean not null default false,
  created_by           uuid null references users(id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create unique index if not exists tasks_meeting_notes_key_idx on tasks (meeting_id, notes_key) where notes_key is not null;
create index if not exists tasks_org_status_idx on tasks (org_id, status);
create index if not exists tasks_org_assignee_idx on tasks (org_id, assignee_user_id);

alter table tasks enable row level security;
drop policy if exists tasks_org_isolation on tasks;
create policy tasks_org_isolation on tasks
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);

-- The same owner rule as db/tasks.ts matchAssignee: full name, first name or alias,
-- case-insensitive; exactly one member, else null.
create or replace function copy_action_items_to_tasks() returns int language plpgsql as $$
declare n int;
begin
  insert into tasks (org_id, meeting_id, title, owner_text, assignee_user_id, due_date, status, segment_ids,
                     github_issue_number, github_issue_url, source, notes_key, notes_text, created_at, updated_at)
  select a.org_id, a.meeting_id, a.text, a.owner,
         (select (array_agg(distinct m.user_id))[1]
            from memberships m join users u on u.id = m.user_id
           where m.org_id = a.org_id and u.disabled_at is null
             and a.owner is not null and btrim(a.owner) <> ''
             and (lower(btrim(u.name)) = lower(btrim(a.owner))
                  or lower(split_part(btrim(u.name), ' ', 1)) = lower(btrim(a.owner))
                  or exists (select 1 from unnest(m.aliases) al where lower(btrim(al)) = lower(btrim(a.owner))))
          having count(distinct m.user_id) = 1),
         a.due, a.status::task_status, a.segment_ids, a.issue_number, a.issue_url,
         'meeting', 'legacy:' || a.id, a.text, a.created_at, a.created_at
    from action_items a
   where not exists (select 1 from tasks t where t.meeting_id = a.meeting_id and t.notes_key = 'legacy:' || a.id);
  get diagnostics n = row_count;
  return n;
end $$;

select copy_action_items_to_tasks();
```

- [ ] **Step 4: Run the migration test to see it pass**

Run: `pnpm vitest run apps/api/test/db/tasks-migration.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Write the failing shared-types test**

`packages/shared/test/tasks.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { BriefSchema, TaskSchema, TaskUpdateEventSchema } from '../src/index.js';

const task = {
  id: '3f8a1c2e-0000-4000-8000-000000000001',
  title: 'Fix the 502',
  assigneeUserId: null,
  assigneeName: null,
  ownerText: 'Kabir',
  dueDate: '2026-12-10',
  duePhrase: 'by Friday',
  status: 'in_progress',
  meetingId: null,
  meetingTitle: null,
  segmentIds: ['s1'],
  githubIssueNumber: null,
  githubIssueUrl: null,
  source: 'meeting',
  notesText: 'Fix the 502',
  editedByUser: false,
  createdAt: '2026-12-03T10:00:00.000Z',
  updatedAt: '2026-12-03T10:00:00.000Z',
};

describe('task types', () => {
  it('accepts a task and refuses an unknown status', () => {
    expect(TaskSchema.parse(task)).toEqual(task);
    expect(TaskSchema.safeParse({ ...task, status: 'blocked' }).success).toBe(false);
  });

  it('describes a task:update for a team', () => {
    const e = { type: 'task:update', orgId: task.id, meetingId: null, taskIds: [task.id], action: 'delete' };
    expect(TaskUpdateEventSchema.parse(e)).toEqual(e);
  });

  it('keeps old briefs valid and carries open tasks per person on new ones', () => {
    const brief = {
      topic: 't', headline: 'h', points: [], openQuestions: [], notCovered: [], suggestedAgenda: [], sources: [], generatedBy: 'empty',
    };
    expect(BriefSchema.safeParse(brief).success).toBe(true);
    const withTasks = { ...brief, openTasks: [{ userId: null, name: null, tasks: [{ id: 'a', title: 'x', dueDate: null }] }] };
    expect(BriefSchema.parse(withTasks).openTasks).toHaveLength(1);
  });
});
```

Run: `pnpm vitest run packages/shared/test/tasks.test.ts`
Expected: FAIL — `TaskSchema` is not exported.

- [ ] **Step 6: Write the shared types**

`packages/shared/src/tasks.ts`:

```ts
import { z } from 'zod';

export const TASK_STATUSES = ['open', 'in_progress', 'done'] as const;
export const TaskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** One task, as /api/tasks returns it. */
export const TaskSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  assigneeUserId: z.string().uuid().nullable(),
  assigneeName: z.string().nullable(),
  /** The owner as the notes said it, kept when no member matched. */
  ownerText: z.string().nullable(),
  dueDate: IsoDate.nullable(),
  duePhrase: z.string().nullable(),
  status: TaskStatusSchema,
  meetingId: z.string().uuid().nullable(),
  meetingTitle: z.string().nullable(),
  segmentIds: z.array(z.string()),
  githubIssueNumber: z.number().int().nullable(),
  githubIssueUrl: z.string().nullable(),
  source: z.enum(['meeting', 'manual']),
  /** The notes bullet's latest wording: how the meeting page finds a bullet's task. */
  notesText: z.string().nullable(),
  editedByUser: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof TaskSchema>;

/** Sent to the team's room (and the meeting's): open pages refetch. */
export const TaskUpdateEventSchema = z.object({
  type: z.literal('task:update'),
  orgId: z.string().uuid(),
  meetingId: z.string().uuid().nullable(),
  taskIds: z.array(z.string().uuid()),
  action: z.enum(['upsert', 'delete']),
});
export type TaskUpdateEvent = z.infer<typeof TaskUpdateEventSchema>;

/** Open tasks grouped by person, for the brief. `userId: null` is the unassigned group. */
export const PersonTasksSchema = z.object({
  userId: z.string().uuid().nullable(),
  name: z.string().nullable(),
  tasks: z.array(z.object({ id: z.string(), title: z.string(), dueDate: z.string().nullable() })),
});
export type PersonTasks = z.infer<typeof PersonTasksSchema>;
```

`packages/shared/src/index.ts`: add `export * from './tasks.js';`.

`packages/shared/src/events.ts`: add `import { PersonTasksSchema } from './tasks.js';` at the top, and inside `BriefSchema` after `sources`:

```ts
  /** Open tasks per person (stage 2). Optional: briefs stored before it still parse. */
  openTasks: z.array(PersonTasksSchema).optional(),
```

- [ ] **Step 7: Run, build, commit**

Run: `pnpm vitest run packages/shared/test/tasks.test.ts apps/api/test/db/tasks-migration.test.ts`
Expected: PASS.
Run: `pnpm -r --filter "./packages/*" --filter "./apps/*" build`
Expected: exit 0.

```bash
git add db/migrations/019_tasks.sql packages/shared/src/tasks.ts packages/shared/src/index.ts packages/shared/src/events.ts packages/shared/test/tasks.test.ts apps/api/test/db/tasks-migration.test.ts
git commit -m "feat(db): tasks table, one-time copy of action items, shared task types

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 2: The bullet → task matcher (`notesKey`, `pairBullets`)

**Files:**
- Create: `apps/api/src/pipeline/task-match.ts`
- Test: `apps/api/test/pipeline/task-match.test.ts`

**Interfaces:**
- Consumes: `contentTokens`, `sameItem`, `similarity` from `apps/api/src/pipeline/similar.ts`.
- Produces: `notesKey(text: string): string`; `interface TaskCandidate { id: string; text: string; segmentIds: string[]; filed: boolean }`; `pairBullets(tasks: TaskCandidate[], bullets: Array<{ text: string; segmentIds: string[] }>): Map<number, string>` (bullet index → task id); `SEGMENT_MATCH = 0.3`.

- [ ] **Step 1: Write the failing test**

`apps/api/test/pipeline/task-match.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { notesKey, pairBullets, type TaskCandidate } from '../../src/pipeline/task-match.js';

const t = (id: string, text: string, segmentIds: string[], filed = false): TaskCandidate => ({ id, text, segmentIds, filed });

describe('notesKey', () => {
  it('is the sorted content words, so word order and filler do not change it', () => {
    expect(notesKey('Kabir to fix the 502 on checkout')).toBe('502 checkout fix kabir');
    expect(notesKey('fix the 502 on checkout, Kabir')).toBe('502 checkout fix kabir');
  });
  it('falls back to the trimmed text when no content word is left', () => {
    expect(notesKey('  To Do  ')).toBe('to do');
  });
});

describe('pairBullets', () => {
  it('maps an unchanged bullet by its exact wording', () => {
    const map = pairBullets([t('a', 'Write the runbook', ['s1'])], [{ text: 'Write the runbook', segmentIds: ['s9'] }]);
    expect(map.get(0)).toBe('a');
  });

  it('maps a reworded bullet that cites the same line to the same task', () => {
    const map = pairBullets(
      [t('a', 'Mira to draft the rollout checklist', ['s1'])],
      [{ text: 'Draft the rollout checklist for the launch', segmentIds: ['s1', 's4'] }],
    );
    expect(map.get(0)).toBe('a');
  });

  it('maps the same item said differently even with no shared line', () => {
    const map = pairBullets([t('a', 'Fix the login timeout bug', ['s1'])], [{ text: 'Fix the login timeout bug today', segmentIds: ['s7'] }]);
    expect(map.get(0)).toBe('a');
  });

  it('does not give one line’s second, different item the first item’s task', () => {
    const map = pairBullets(
      [t('a', 'Fix the 502 on checkout', ['s1'])],
      [
        { text: 'Write the postmortem for finance', segmentIds: ['s1'] },
        { text: 'Fix the 502 on checkout', segmentIds: ['s1'] },
      ],
    );
    expect(map.get(1)).toBe('a');
    expect(map.has(0)).toBe(false);
  });

  it('joins a voice-filed task to its bullet by the shared line alone (I4)', () => {
    const map = pairBullets(
      [t('filed', 'The 502 on the Razorpay webhook', ['c1-35'], true)],
      [{ text: 'Fix the Nginx proxy timeout for the Razorpay webhook', segmentIds: ['c1-34', 'c1-35'] }],
    );
    expect(map.get(0)).toBe('filed');
  });

  it('claims each task once', () => {
    const map = pairBullets(
      [t('a', 'Write the runbook', ['s1'])],
      [{ text: 'Write the runbook', segmentIds: ['s1'] }, { text: 'Write the runbook', segmentIds: ['s1'] }],
    );
    expect([...map.values()]).toEqual(['a']);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/pipeline/task-match.test.ts`
Expected: FAIL — cannot find module `task-match.js`.

- [ ] **Step 3: Implement**

`apps/api/src/pipeline/task-match.ts`:

```ts
import { contentTokens, sameItem, similarity } from './similar.js';

/**
 * A bullet's stable key: its content words, sorted. Set once when its task is made and
 * never recomputed, so a later rewording keeps the task (the matcher finds it), and a
 * redelivered close of the same notes finds the same key.
 */
export function notesKey(text: string): string {
  const words = [...contentTokens(text)].sort();
  return words.length > 0 ? words.join(' ') : text.trim().toLowerCase();
}

export interface TaskCandidate {
  id: string;
  /** The task's latest bullet wording (notes_text), or its title. */
  text: string;
  segmentIds: string[];
  /** Has a GitHub issue: the voice-ticket twin rule (I4) needs only a shared line. */
  filed: boolean;
}

/** A shared cited line is enough only when the two also look like the same work. */
export const SEGMENT_MATCH = 0.3;

/**
 * Which existing task each bullet of a notes version is. Three passes over every
 * bullet, strongest first, so an exact match anywhere beats a looser one; each task
 * is claimed at most once. A bullet with no entry is new work.
 */
export function pairBullets(
  tasks: TaskCandidate[],
  bullets: Array<{ text: string; segmentIds: string[] }>,
): Map<number, string> {
  const out = new Map<number, string>();
  const claimed = new Set<string>();
  const pass = (fits: (task: TaskCandidate, bullet: { text: string; segmentIds: string[] }) => boolean): void => {
    bullets.forEach((b, i) => {
      if (out.has(i)) return;
      const task = tasks.find((c) => !claimed.has(c.id) && fits(c, b));
      if (task !== undefined) {
        out.set(i, task.id);
        claimed.add(task.id);
      }
    });
  };
  pass((c, b) => c.text === b.text);
  pass((c, b) => sameItem(c.text, b.text));
  pass(
    (c, b) =>
      c.segmentIds.some((id) => b.segmentIds.includes(id)) && (c.filed || similarity(c.text, b.text) >= SEGMENT_MATCH),
  );
  return out;
}
```

- [ ] **Step 4: Run it to see it pass**

Run: `pnpm vitest run apps/api/test/pipeline/task-match.test.ts`
Expected: PASS (8 tests). If "same item said differently" fails because `today` is a stop word making the two token sets equal, that is the intended pass (b) result; if it fails otherwise, print `similarity(...)` and adjust the test wording, not `SAME_ITEM`.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/pipeline/task-match.ts apps/api/test/pipeline/task-match.test.ts
git commit -m "feat(api): notes_key and the bullet-to-task matcher

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 3: Task data layer (matching, CRUD, lists, open tasks by person)

**Files:**
- Create: `apps/api/src/db/tasks.ts`
- Test: `apps/api/test/db/tasks.test.ts`

**Interfaces:**
- Consumes: `Db` type (`Pool | PoolClient`) from `apps/api/src/db/accounts.ts`; `Task`, `TaskStatus`, `PersonTasks` from `@clausetrace/shared`.
- Produces (all in `apps/api/src/db/tasks.ts`):
  - `matchAssignee(db: Db, orgId: string, ownerText: string): Promise<string | null>`
  - `isMember(db: Db, orgId: string, userId: string): Promise<boolean>`
  - `interface TaskFilter { assignee?: string | 'none'; status?: TaskStatus; meetingId?: string }`
  - `listTasks(db: Db, orgId: string, filter?: TaskFilter): Promise<Task[]>`
  - `getTask(db: Db, orgId: string, id: string): Promise<Task | null>`
  - `interface NewTask { title: string; assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus; meetingId?: string | null }`
  - `createTask(db: Db, orgId: string, input: NewTask, createdBy: string | null): Promise<Task>`
  - `interface TaskPatch { title?: string; assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus }`
  - `updateTask(db: Db, orgId: string, id: string, patch: TaskPatch): Promise<Task | null>` (sets `edited_by_user = true`)
  - `deleteTask(db: Db, orgId: string, id: string): Promise<Task | null>` (the deleted row)
  - `openTasksByPerson(pool: Db, orgId: string): Promise<PersonTasks[]>`
  - `TASK_SELECT` (SQL fragment) and `toTask(row)` (used by Task 4)

- [ ] **Step 1: Write the failing test**

`apps/api/test/db/tasks.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { setMemberAliases } from '../../src/db/accounts.js';
import {
  createTask, deleteTask, getTask, isMember, listTasks, matchAssignee, openTasksByPerson, updateTask,
} from '../../src/db/tasks.js';
import { makeMember } from '../helpers/accounts.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;
let kabir: string;
let riya: string;
let meetingId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'tasks-db');
  otherOrg = await createOrg(pool, 'tasks-db-other');
  meetingId = await createMeeting(pool, { orgId, title: 'Planning', severity: 'SEV-3' });
  kabir = (await makeMember(pool, orgId, 'member', { name: 'Kabir Shah' })).userId;
  riya = (await makeMember(pool, orgId, 'viewer', { name: 'Riya Sen' })).userId;
  await setMemberAliases(pool, orgId, riya, ['Speaker 2']);
  await makeMember(pool, orgId, 'member', { name: 'Dev Patel' });
  await makeMember(pool, orgId, 'member', { name: 'Dev Rao' });
  await makeMember(pool, otherOrg, 'member', { name: 'Zara Other' });
});
afterAll(async () => {
  await pool.end();
});

describe('matchAssignee (owner matching)', () => {
  it('assigns exactly one match by full name, first name or alias, in any case', async () => {
    expect(await matchAssignee(pool, orgId, 'Kabir Shah')).toBe(kabir);
    expect(await matchAssignee(pool, orgId, '  kabir ')).toBe(kabir);
    expect(await matchAssignee(pool, orgId, 'speaker 2')).toBe(riya);
  });
  it('leaves none unassigned', async () => {
    expect(await matchAssignee(pool, orgId, 'Nobody')).toBeNull();
    expect(await matchAssignee(pool, orgId, '')).toBeNull();
    expect(await matchAssignee(pool, orgId, 'Zara')).toBeNull(); // another team's member
  });
  it('leaves several unassigned', async () => {
    expect(await matchAssignee(pool, orgId, 'Dev')).toBeNull();
  });
  it('never matches a disabled user', async () => {
    const gone = await makeMember(pool, orgId, 'member', { name: 'Omar Gone' });
    await pool.query('update users set disabled_at = now() where id = $1', [gone.userId]);
    expect(await matchAssignee(pool, orgId, 'Omar')).toBeNull();
  });
});

describe('task CRUD', () => {
  it('creates a manual task, edits it (marking it user-edited) and deletes it', async () => {
    const t = await createTask(pool, orgId, { title: 'Book the venue', assigneeUserId: kabir, dueDate: '2026-12-20' }, kabir);
    expect(t).toMatchObject({ title: 'Book the venue', assigneeUserId: kabir, assigneeName: 'Kabir Shah', dueDate: '2026-12-20', status: 'open', source: 'manual', editedByUser: false });
    const u = await updateTask(pool, orgId, t.id, { status: 'in_progress', dueDate: null });
    expect(u).toMatchObject({ status: 'in_progress', dueDate: null, editedByUser: true });
    expect(await getTask(pool, otherOrg, t.id)).toBeNull();
    expect(await updateTask(pool, otherOrg, t.id, { status: 'done' })).toBeNull();
    expect((await deleteTask(pool, orgId, t.id))?.id).toBe(t.id);
    expect(await getTask(pool, orgId, t.id)).toBeNull();
  });

  it('knows who is a member of the team', async () => {
    expect(await isMember(pool, orgId, kabir)).toBe(true);
    expect(await isMember(pool, otherOrg, kabir)).toBe(false);
  });
});

describe('listTasks', () => {
  it('filters by assignee, unassigned, status and meeting; not-done first, then due date', async () => {
    const late = await createTask(pool, orgId, { title: 'Late', assigneeUserId: kabir, dueDate: '2020-01-01' }, null);
    const soon = await createTask(pool, orgId, { title: 'Soon', assigneeUserId: kabir, dueDate: '2099-01-01' }, null);
    const undated = await createTask(pool, orgId, { title: 'Undated', assigneeUserId: kabir }, null);
    const done = await createTask(pool, orgId, { title: 'Done', assigneeUserId: kabir, dueDate: '2019-01-01', status: 'done' }, null);
    const loose = await createTask(pool, orgId, { title: 'Loose', meetingId }, null);

    expect((await listTasks(pool, orgId, { assignee: kabir })).map((t) => t.id)).toEqual([late.id, soon.id, undated.id, done.id]);
    expect((await listTasks(pool, orgId, { assignee: 'none' })).map((t) => t.id)).toContain(loose.id);
    expect((await listTasks(pool, orgId, { assignee: 'none' })).every((t) => t.assigneeUserId === null)).toBe(true);
    expect((await listTasks(pool, orgId, { status: 'done' })).map((t) => t.id)).toEqual([done.id]);
    const inMeeting = await listTasks(pool, orgId, { meetingId });
    expect(inMeeting.map((t) => t.id)).toEqual([loose.id]);
    expect(inMeeting[0]!.meetingTitle).toBe('Planning');
    expect(await listTasks(pool, otherOrg)).toEqual([]);
  });
});

describe('openTasksByPerson', () => {
  it('groups open tasks by person, named, unassigned last, done left out', async () => {
    const org = await createOrg(pool, 'tasks-db-brief');
    const a = await makeMember(pool, org, 'member', { name: 'Asha' });
    await createTask(pool, org, { title: 'A2', assigneeUserId: a.userId }, null);
    await createTask(pool, org, { title: 'A1', assigneeUserId: a.userId, dueDate: '2026-12-05' }, null);
    await createTask(pool, org, { title: 'Done', assigneeUserId: a.userId, status: 'done' }, null);
    await createTask(pool, org, { title: 'Nobody’s' }, null);
    const groups = await openTasksByPerson(pool, org);
    expect(groups.map((g) => [g.name, g.tasks.map((t) => t.title)])).toEqual([
      ['Asha', ['A1', 'A2']],
      [null, ['Nobody’s']],
    ]);
    expect(groups[0]).toMatchObject({ userId: a.userId, tasks: [{ dueDate: '2026-12-05' }, { dueDate: null }] });
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/db/tasks.test.ts`
Expected: FAIL — cannot find module `db/tasks.js`.

- [ ] **Step 3: Implement**

`apps/api/src/db/tasks.ts`:

```ts
import type { Pool } from 'pg';
import type { PersonTasks, Task, TaskStatus } from '@clausetrace/shared';
import type { Db } from './accounts.js';

/** Every column a Task needs, with the assignee's name and the meeting's title. */
export const TASK_SELECT = `
  select t.id, t.title, t.assignee_user_id, u.name as assignee_name, t.owner_text,
         t.due_date::text as due_date, t.due_phrase, t.status::text as status,
         t.meeting_id, m.title as meeting_title, t.segment_ids, t.github_issue_number, t.github_issue_url,
         t.source::text as source, t.notes_text, t.edited_by_user, t.created_at, t.updated_at
    from tasks t
    left join users u on u.id = t.assignee_user_id
    left join meetings m on m.id = t.meeting_id`;

export function toTask(r: Record<string, unknown>): Task {
  return {
    id: r.id as string,
    title: r.title as string,
    assigneeUserId: (r.assignee_user_id as string | null) ?? null,
    assigneeName: (r.assignee_name as string | null) ?? null,
    ownerText: (r.owner_text as string | null) ?? null,
    dueDate: (r.due_date as string | null) ?? null,
    duePhrase: (r.due_phrase as string | null) ?? null,
    status: r.status as TaskStatus,
    meetingId: (r.meeting_id as string | null) ?? null,
    meetingTitle: (r.meeting_title as string | null) ?? null,
    segmentIds: (r.segment_ids as string[]) ?? [],
    githubIssueNumber: (r.github_issue_number as number | null) ?? null,
    githubIssueUrl: (r.github_issue_url as string | null) ?? null,
    source: r.source as 'meeting' | 'manual',
    notesText: (r.notes_text as string | null) ?? null,
    editedByUser: r.edited_by_user as boolean,
    createdAt: new Date(r.created_at as string).toISOString(),
    updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}

/**
 * The member a spoken owner names: full name, first name or alias, case-insensitive.
 * Exactly one member, or null — a guess between two people is worse than no assignee.
 * Same rule as copy_action_items_to_tasks() in 019_tasks.sql.
 */
export async function matchAssignee(db: Db, orgId: string, ownerText: string): Promise<string | null> {
  const owner = ownerText.trim();
  if (owner === '') return null;
  const { rows } = await db.query<{ user_id: string }>(
    `select distinct m.user_id
       from memberships m join users u on u.id = m.user_id
      where m.org_id = $1 and u.disabled_at is null
        and (lower(btrim(u.name)) = lower($2)
             or lower(split_part(btrim(u.name), ' ', 1)) = lower($2)
             or exists (select 1 from unnest(m.aliases) al where lower(btrim(al)) = lower($2)))`,
    [orgId, owner],
  );
  return rows.length === 1 ? rows[0]!.user_id : null;
}

export async function isMember(db: Db, orgId: string, userId: string): Promise<boolean> {
  const { rowCount } = await db.query('select 1 from memberships where org_id = $1 and user_id = $2', [orgId, userId]);
  return (rowCount ?? 0) > 0;
}

export interface TaskFilter {
  /** A user id, or 'none' for unassigned. */
  assignee?: string | 'none';
  status?: TaskStatus;
  meetingId?: string;
}

/** Not done first, then soonest due (overdue is soonest), undated last, newest first. */
const ORDER = `order by (t.status = 'done'), t.due_date asc nulls last, t.created_at desc`;

export async function listTasks(db: Db, orgId: string, filter: TaskFilter = {}): Promise<Task[]> {
  const where = ['t.org_id = $1'];
  const params: unknown[] = [orgId];
  if (filter.assignee === 'none') where.push('t.assignee_user_id is null');
  else if (filter.assignee !== undefined) {
    params.push(filter.assignee);
    where.push(`t.assignee_user_id = $${params.length}`);
  }
  if (filter.status !== undefined) {
    params.push(filter.status);
    where.push(`t.status = $${params.length}::task_status`);
  }
  if (filter.meetingId !== undefined) {
    params.push(filter.meetingId);
    where.push(`t.meeting_id = $${params.length}`);
  }
  const { rows } = await db.query(`${TASK_SELECT} where ${where.join(' and ')} ${ORDER}`, params);
  return rows.map(toTask);
}

export async function getTask(db: Db, orgId: string, id: string): Promise<Task | null> {
  const { rows } = await db.query(`${TASK_SELECT} where t.org_id = $1 and t.id = $2`, [orgId, id]);
  return rows[0] ? toTask(rows[0]) : null;
}

export interface NewTask {
  title: string;
  assigneeUserId?: string | null;
  dueDate?: string | null;
  status?: TaskStatus;
  meetingId?: string | null;
}

export async function createTask(db: Db, orgId: string, input: NewTask, createdBy: string | null): Promise<Task> {
  const { rows } = await db.query<{ id: string }>(
    `insert into tasks (org_id, title, assignee_user_id, due_date, status, meeting_id, source, created_by)
     values ($1, $2, $3, $4, coalesce($5::task_status, 'open'), $6, 'manual', $7) returning id`,
    [orgId, input.title.trim(), input.assigneeUserId ?? null, input.dueDate ?? null, input.status ?? null, input.meetingId ?? null, createdBy],
  );
  return (await getTask(db, orgId, rows[0]!.id))!;
}

export interface TaskPatch {
  title?: string;
  assigneeUserId?: string | null;
  dueDate?: string | null;
  status?: TaskStatus;
}

/** A person's edit: from now on the notes never overwrite what they set. */
export async function updateTask(db: Db, orgId: string, id: string, patch: TaskPatch): Promise<Task | null> {
  const sets = ['edited_by_user = true', 'updated_at = now()'];
  const params: unknown[] = [orgId, id];
  const set = (column: string, value: unknown, cast = ''): void => {
    params.push(value);
    sets.push(`${column} = $${params.length}${cast}`);
  };
  if (patch.title !== undefined) set('title', patch.title.trim());
  if (patch.assigneeUserId !== undefined) set('assignee_user_id', patch.assigneeUserId);
  if (patch.dueDate !== undefined) set('due_date', patch.dueDate, '::date');
  if (patch.status !== undefined) set('status', patch.status, '::task_status');
  const { rowCount } = await db.query(`update tasks set ${sets.join(', ')} where org_id = $1 and id = $2`, params);
  return (rowCount ?? 0) > 0 ? getTask(db, orgId, id) : null;
}

export async function deleteTask(db: Db, orgId: string, id: string): Promise<Task | null> {
  const before = await getTask(db, orgId, id);
  if (before === null) return null;
  await db.query('delete from tasks where org_id = $1 and id = $2', [orgId, id]);
  return before;
}

/** What each person still has open, for the brief. Unassigned work comes last. */
export async function openTasksByPerson(pool: Db | Pool, orgId: string): Promise<PersonTasks[]> {
  const { rows } = await pool.query<{ id: string; title: string; due_date: string | null; assignee_user_id: string | null; name: string | null }>(
    `select t.id, t.title, t.due_date::text as due_date, t.assignee_user_id, u.name
       from tasks t left join users u on u.id = t.assignee_user_id
      where t.org_id = $1 and t.status <> 'done'
      order by (t.assignee_user_id is null), lower(coalesce(u.name, '')), t.assignee_user_id,
               t.due_date asc nulls last, t.created_at`,
    [orgId],
  );
  const groups: PersonTasks[] = [];
  for (const r of rows) {
    let g = groups.at(-1);
    if (g === undefined || g.userId !== r.assignee_user_id) {
      g = { userId: r.assignee_user_id, name: r.assignee_user_id === null ? null : r.name, tasks: [] };
      groups.push(g);
    }
    g.tasks.push({ id: r.id, title: r.title, dueDate: r.due_date });
  }
  return groups;
}
```

- [ ] **Step 4: Run it to see it pass**

Run: `pnpm vitest run apps/api/test/db/tasks.test.ts`
Expected: PASS. (If `setMemberAliases` has a different parameter order in `db/accounts.ts`, follow its signature there.)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/tasks.ts apps/api/test/db/tasks.test.ts
git commit -m "feat(api): task data layer, owner matching and open tasks by person

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 4: Reconciling notes and voice tickets into tasks (`syncMeetingTasks`, `ensureTask`)

**Files:**
- Modify: `apps/api/src/db/tasks.ts`
- Test: `apps/api/test/db/tasks-sync.test.ts`

**Interfaces:**
- Consumes: `notesKey`, `pairBullets` (Task 2); `matchAssignee`, `getTask`, `TASK_SELECT`, `toTask` (Task 3); `NoteBullet` from `@clausetrace/shared`.
- Produces:
  - `interface TaskSync { orgId: string; meetingId: string; upserted: string[]; deleted: string[]; created: number }`
  - `syncMeetingTasks(pool: Pool, meetingId: string, bullets: NoteBullet[], opts: { final: boolean }): Promise<TaskSync>`
  - `ensureTask(pool: Pool, meetingId: string, item: { text: string; owner?: string | null; segmentIds: string[] }): Promise<{ task: Task; sync: TaskSync }>`
  - `setTaskIssue(db: Db, id: string, number: number, url: string): Promise<void>`
  - `syncEvents(sync: TaskSync): TaskUpdateEvent[]` (0–2 events: one upsert, one delete)

- [ ] **Step 1: Write the failing test**

`apps/api/test/db/tasks-sync.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import type { NoteBullet } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { ensureTask, listTasks, setTaskIssue, syncEvents, syncMeetingTasks, updateTask } from '../../src/db/tasks.js';
import { makeMember } from '../helpers/accounts.js';

let pool: Pool;
let orgId: string;
let mira: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'tasks-sync');
  mira = (await makeMember(pool, orgId, 'member', { name: 'Mira Mate' })).userId;
});
afterAll(async () => {
  await pool.end();
});

const meeting = () => createMeeting(pool, { orgId, title: 'Sync', severity: 'SEV-3' });
const b = (text: string, segmentIds: string[], owner: string | null = null, due?: NoteBullet['due']): NoteBullet => ({
  text, segmentIds, owner, ...(due ? { due } : {}),
});

describe('syncMeetingTasks', () => {
  it('creates one task per bullet, assigned when the owner matches, with the due date said', async () => {
    const m = await meeting();
    const sync = await syncMeetingTasks(pool, m, [
      b('Mira to draft the rollout checklist', ['s1'], 'mira', { phrase: 'by Friday', date: '2026-12-05' }),
      b('Ask legal about the DPA', ['s2'], 'Somebody Else'),
    ], { final: false });
    expect(sync).toMatchObject({ orgId, meetingId: m, created: 2, deleted: [] });
    const tasks = await listTasks(pool, orgId, { meetingId: m });
    expect(tasks.map((t) => [t.title, t.assigneeUserId, t.ownerText, t.dueDate, t.duePhrase, t.source])).toEqual([
      ['Mira to draft the rollout checklist', mira, 'mira', '2026-12-05', 'by Friday', 'meeting'],
      ['Ask legal about the DPA', null, 'Somebody Else', null, null, 'meeting'],
    ]);
  });

  it('keeps a reworded bullet on the same task and updates its wording', async () => {
    const m = await meeting();
    await syncMeetingTasks(pool, m, [b('Mira to draft the rollout checklist', ['s1'], 'Mira')], { final: false });
    const [before] = await listTasks(pool, orgId, { meetingId: m });
    const sync = await syncMeetingTasks(pool, m, [b('Draft the rollout checklist for the launch', ['s1', 's4'], 'mira mate')], { final: false });
    const after = await listTasks(pool, orgId, { meetingId: m });
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before!.id, title: 'Draft the rollout checklist for the launch', notesText: 'Draft the rollout checklist for the launch', assigneeUserId: mira });
    expect([...after[0]!.segmentIds].sort()).toEqual(['s1', 's4']);
    expect(sync.created).toBe(0);
    expect(sync.upserted).toEqual([before!.id]);
  });

  it('never overwrites title, assignee, due date or status once a person edited the task', async () => {
    const m = await meeting();
    await syncMeetingTasks(pool, m, [b('Write the runbook', ['s1'], null)], { final: false });
    const [t] = await listTasks(pool, orgId, { meetingId: m });
    await updateTask(pool, orgId, t!.id, { title: 'Runbook v2', assigneeUserId: mira, dueDate: '2026-12-24', status: 'in_progress' });
    await syncMeetingTasks(pool, m, [b('Write the runbook', ['s1', 's2'], 'Somebody', { phrase: 'tomorrow', date: '2026-12-04' })], { final: true });
    const [after] = await listTasks(pool, orgId, { meetingId: m });
    expect(after).toMatchObject({ id: t!.id, title: 'Runbook v2', assigneeUserId: mira, dueDate: '2026-12-24', status: 'in_progress', editedByUser: true });
    expect([...after!.segmentIds].sort()).toEqual(['s1', 's2']);
  });

  it('keeps the same key, and so the same task, when the same close runs twice', async () => {
    const m = await meeting();
    const bullets = [b('Fix the 502 on checkout', ['s1'], 'Mira')];
    await syncMeetingTasks(pool, m, bullets, { final: true });
    const again = await syncMeetingTasks(pool, m, bullets, { final: true });
    expect(again.created).toBe(0);
    expect(await listTasks(pool, orgId, { meetingId: m })).toHaveLength(1);
    const { rows } = await pool.query('select notes_key from tasks where meeting_id = $1', [m]);
    expect(rows[0].notes_key).toBe('502 checkout fix');
  });

  it('drops, at close only, a live task the final notes no longer have, unless someone touched or filed it', async () => {
    const m = await meeting();
    await syncMeetingTasks(pool, m, [b('Reversed idea', ['s1']), b('Edited idea', ['s2']), b('Filed idea', ['s3'])], { final: false });
    const tasks = await listTasks(pool, orgId, { meetingId: m });
    const id = (title: string) => tasks.find((t) => t.title === title)!.id;
    await updateTask(pool, orgId, id('Edited idea'), { status: 'in_progress' });
    await setTaskIssue(pool, id('Filed idea'), 9, 'https://github.com/a/b/issues/9');
    const live = await syncMeetingTasks(pool, m, [], { final: false });
    expect(live.deleted).toEqual([]);
    const final = await syncMeetingTasks(pool, m, [], { final: true });
    expect(final.deleted).toEqual([id('Reversed idea')]);
    expect((await listTasks(pool, orgId, { meetingId: m })).map((t) => t.title).sort()).toEqual(['Edited idea', 'Filed idea']);
  });

  it('turns a sync into task:update events', () => {
    const sync = { orgId, meetingId: '3f8a1c2e-0000-4000-8000-000000000002', upserted: ['3f8a1c2e-0000-4000-8000-000000000003'], deleted: [], created: 1 };
    expect(syncEvents(sync)).toEqual([{ type: 'task:update', orgId, meetingId: sync.meetingId, taskIds: sync.upserted, action: 'upsert' }]);
    expect(syncEvents({ ...sync, upserted: [] })).toEqual([]);
  });
});

describe('ensureTask (voice tickets)', () => {
  it('creates the task once, and the later notes bullet joins it instead of adding a second (I4)', async () => {
    const m = await meeting();
    const first = await ensureTask(pool, m, { text: 'The 502 on the Razorpay webhook', owner: null, segmentIds: ['c1-35'] });
    const again = await ensureTask(pool, m, { text: 'The 502 on the Razorpay webhook', owner: null, segmentIds: ['c1-35'] });
    expect(again.task.id).toBe(first.task.id);
    await setTaskIssue(pool, first.task.id, 7, 'https://github.com/acme/app/issues/7');
    await syncMeetingTasks(pool, m, [
      b('Fix the Nginx proxy timeout for the Razorpay webhook', ['c1-34', 'c1-35'], 'Kabir'),
      b('Build the refresh token flow', ['c1-13'], 'Riya'),
    ], { final: true });
    const tasks = await listTasks(pool, orgId, { meetingId: m });
    expect(tasks).toHaveLength(2);
    expect(tasks.find((t) => t.githubIssueNumber === 7)).toMatchObject({
      id: first.task.id, title: 'Fix the Nginx proxy timeout for the Razorpay webhook', ownerText: 'Kabir',
      githubIssueUrl: 'https://github.com/acme/app/issues/7',
    });
  });

  it('does not let two concurrent writers create twins', async () => {
    const m = await meeting();
    await Promise.all([
      ensureTask(pool, m, { text: 'Rotate the keys', segmentIds: ['s1'] }),
      syncMeetingTasks(pool, m, [b('Rotate the keys', ['s1'])], { final: false }),
      ensureTask(pool, m, { text: 'Rotate the keys', segmentIds: ['s1'] }),
    ]);
    expect(await listTasks(pool, orgId, { meetingId: m })).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/db/tasks-sync.test.ts`
Expected: FAIL — `syncMeetingTasks` is not exported.

- [ ] **Step 3: Implement (append to `apps/api/src/db/tasks.ts`)**

Add imports at the top: `import type { PoolClient } from 'pg';`, `import type { NoteBullet, TaskUpdateEvent } from '@clausetrace/shared';`, `import { notesKey, pairBullets } from '../pipeline/task-match.js';`.

```ts
export interface TaskSync {
  orgId: string;
  meetingId: string;
  /** Tasks created or changed by this pass. */
  upserted: string[];
  deleted: string[];
  created: number;
}

interface MeetingTaskRow {
  id: string;
  title: string;
  notes_key: string | null;
  notes_text: string | null;
  segment_ids: string[];
  github_issue_url: string | null;
}

/** One writer per meeting at a time: the live sync, the close pass and a voice ticket. */
async function inMeetingLock<T>(
  pool: Pool,
  meetingId: string,
  fn: (client: PoolClient, orgId: string, existing: MeetingTaskRow[]) => Promise<T>,
): Promise<T | null> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [`tasks:${meetingId}`]);
    const m = await client.query<{ org_id: string }>('select org_id from meetings where id = $1', [meetingId]);
    if (m.rows[0] === undefined) {
      await client.query('rollback');
      return null;
    }
    const { rows } = await client.query<MeetingTaskRow>(
      `select id, title, notes_key, notes_text, segment_ids, github_issue_url
         from tasks where meeting_id = $1 and source = 'meeting' order by created_at, id`,
      [meetingId],
    );
    const out = await fn(client, m.rows[0].org_id, rows);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const candidates = (rows: MeetingTaskRow[]) =>
  rows.map((r) => ({ id: r.id, text: r.notes_text ?? r.title, segmentIds: r.segment_ids, filed: r.github_issue_url !== null }));

function freeKey(base: string, used: Set<string>): string {
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
  used.add(key);
  return key;
}

/**
 * The bullet's wording and cited lines always; its title, owner, assignee and due only
 * while no person has edited the task. Status is never the notes' to set.
 */
async function applyBullet(client: PoolClient, orgId: string, taskId: string, bullet: NoteBullet): Promise<void> {
  const owner = bullet.owner?.trim() || null;
  const assignee = owner === null ? null : await matchAssignee(client, orgId, owner);
  await client.query(
    `update tasks set
        notes_text = $2,
        segment_ids = (select array(select distinct unnest(segment_ids || $3::text[]))),
        title = case when edited_by_user then title else $2 end,
        owner_text = case when edited_by_user or $4::text is null then owner_text else $4 end,
        assignee_user_id = case when edited_by_user or $4::text is null then assignee_user_id else $5::uuid end,
        due_phrase = case when edited_by_user or $6::text is null then due_phrase else $6 end,
        due_date = case when edited_by_user or $6::text is null then due_date else $7::date end,
        updated_at = now()
      where id = $1`,
    [taskId, bullet.text, bullet.segmentIds, owner, assignee, bullet.due?.phrase ?? null, bullet.due?.date ?? null],
  );
}

async function insertBullet(client: PoolClient, orgId: string, meetingId: string, bullet: NoteBullet, key: string): Promise<string> {
  const owner = bullet.owner?.trim() || null;
  const assignee = owner === null ? null : await matchAssignee(client, orgId, owner);
  const { rows } = await client.query<{ id: string }>(
    `insert into tasks (org_id, meeting_id, title, notes_text, notes_key, owner_text, assignee_user_id,
                        due_phrase, due_date, segment_ids, source)
     values ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, 'meeting') returning id`,
    [orgId, meetingId, bullet.text, key, owner, assignee, bullet.due?.phrase ?? null, bullet.due?.date ?? null, bullet.segmentIds],
  );
  return rows[0]!.id;
}

/**
 * Every action item of a notes version becomes (or stays) a task, keyed by
 * (meeting_id, notes_key). `final` is the close pass: only then may a task the notes
 * dropped be deleted, and only if nobody touched it, it has no issue, it is still open
 * and no voice ticket made it.
 */
export async function syncMeetingTasks(
  pool: Pool,
  meetingId: string,
  bullets: NoteBullet[],
  opts: { final: boolean },
): Promise<TaskSync> {
  const result = await inMeetingLock(pool, meetingId, async (client, orgId, existing) => {
    const pairs = pairBullets(candidates(existing), bullets);
    const used = new Set(existing.map((e) => e.notes_key).filter((k): k is string => k !== null));
    const upserted: string[] = [];
    let created = 0;
    for (const [i, bullet] of bullets.entries()) {
      const taskId = pairs.get(i);
      if (taskId !== undefined) {
        await applyBullet(client, orgId, taskId, bullet);
        upserted.push(taskId);
      } else {
        upserted.push(await insertBullet(client, orgId, meetingId, bullet, freeKey(notesKey(bullet.text), used)));
        created++;
      }
    }
    let deleted: string[] = [];
    if (opts.final) {
      const { rows } = await client.query<{ id: string }>(
        `delete from tasks
          where meeting_id = $1 and source = 'meeting' and not edited_by_user and github_issue_url is null
            and status = 'open' and notes_key not like 'voice:%' and not (id = any($2::uuid[]))
          returning id`,
        [meetingId, upserted],
      );
      deleted = rows.map((r) => r.id);
    }
    return { orgId, meetingId, upserted, deleted, created };
  });
  return result ?? { orgId: '', meetingId, upserted: [], deleted: [], created: 0 };
}

/**
 * "Make a ticket for that": the task the issue hangs on, made now rather than at close.
 * It joins an existing task for the same work; its key says a voice ticket made it.
 */
export async function ensureTask(
  pool: Pool,
  meetingId: string,
  item: { text: string; owner?: string | null; segmentIds: string[] },
): Promise<{ task: Task; sync: TaskSync }> {
  const result = await inMeetingLock(pool, meetingId, async (client, orgId, existing) => {
    const bullet: NoteBullet = { text: item.text, segmentIds: item.segmentIds, owner: item.owner ?? null };
    const match = pairBullets(candidates(existing), [bullet]).get(0);
    let id = match;
    let created = 0;
    if (id === undefined) {
      const used = new Set(existing.map((e) => e.notes_key).filter((k): k is string => k !== null));
      id = await insertBullet(client, orgId, meetingId, bullet, freeKey(`voice:${notesKey(item.text)}`, used));
      created = 1;
    }
    const task = (await getTask(client, orgId, id))!;
    return { task, sync: { orgId, meetingId, upserted: created === 1 ? [id] : [], deleted: [], created } };
  });
  if (result === null) throw new Error(`meeting ${meetingId} not found`);
  return result;
}

export async function setTaskIssue(db: Db, id: string, number: number, url: string): Promise<void> {
  await db.query('update tasks set github_issue_number = $2, github_issue_url = $3, updated_at = now() where id = $1', [id, number, url]);
}

export function syncEvents(sync: TaskSync): TaskUpdateEvent[] {
  if (sync.orgId === '') return [];
  const events: TaskUpdateEvent[] = [];
  if (sync.upserted.length > 0) events.push({ type: 'task:update', orgId: sync.orgId, meetingId: sync.meetingId, taskIds: sync.upserted, action: 'upsert' });
  if (sync.deleted.length > 0) events.push({ type: 'task:update', orgId: sync.orgId, meetingId: sync.meetingId, taskIds: sync.deleted, action: 'delete' });
  return events;
}
```

- [ ] **Step 4: Run it to see it pass**

Run: `pnpm vitest run apps/api/test/db/tasks-sync.test.ts apps/api/test/db/tasks.test.ts apps/api/test/pipeline/task-match.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/tasks.ts apps/api/test/db/tasks-sync.test.ts
git commit -m "feat(api): reconcile notes bullets and voice tickets into tasks

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 5: Make `tasks` the one store (actions, notes save, close pass, ticket service)

**Files:**
- Modify: `apps/api/src/db/actions.ts` (whole file), `apps/api/src/db/notes.ts` (`saveNotes`, `saveOutcomes`), `apps/api/src/pipeline/ticket-service.ts`, `apps/api/src/server.ts` (`PATCH /api/action-items/:id`, ~line 742)
- Test: modify `apps/api/test/db/actions.test.ts`, `apps/api/test/db/notes.test.ts`, `apps/api/test/db/tickets.test.ts`, `apps/api/test/auth.test.ts` (~line 160), `apps/api/test/tickets-endpoint.test.ts`

**Interfaces:**
- Consumes: Tasks 3–4 (`ensureTask`, `setTaskIssue`, `syncMeetingTasks`, `TaskSync`).
- Produces:
  - `saveNotes(...): Promise<boolean>` (true when this version was stored)
  - `saveOutcomes(pool, meetingId): Promise<{ decisions: number; actionItems: number; tasks: TaskSync | null }>`
  - `setActionItemStatus(pool, id, status, closedInMeeting?, orgId?): Promise<{ orgId: string; meetingId: string | null } | null>`
  - `createTicketService` deps gain `onTaskChanged?: (e: TaskUpdateEvent) => void`
  - `OpenActionItem`, `MeetingActionItem`, `openActionItems`, `meetingActionItems`, `ensureActionItem`, `setIssue` unchanged in name and shape.

- [ ] **Step 1: Change the existing tests to read `tasks`**

In `apps/api/test/db/notes.test.ts`, the "stores the final decisions and action items once" test becomes:

```ts
    expect(await saveOutcomes(pool, id)).toMatchObject({ decisions: 1, actionItems: 1 });
    expect(await saveOutcomes(pool, id)).toMatchObject({ decisions: 0, actionItems: 0 });
    const { rows } = await pool.query(
      `select owner_text as owner, status::text as status, segment_ids from tasks where meeting_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ owner: 'Priya', status: 'open', segment_ids: ['s2'] }]);
```

and add, in the same file:

```ts
  it('says whether it stored the version, so only a stored version syncs tasks', async () => {
    const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
    expect(await saveNotes(pool, id, 2, notes('newer'))).toBe(true);
    expect(await saveNotes(pool, id, 1, notes('older'))).toBe(false);
  });

  it('writes nothing to the frozen action_items table any more', async () => {
    const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
    await saveNotes(pool, id, 1, notes('Use Postgres'));
    await saveOutcomes(pool, id);
    const { rows } = await pool.query('select count(*)::int as n from action_items where meeting_id = $1', [id]);
    expect(rows[0].n).toBe(0);
  });
```

The I4 test in the same file stays as written (it goes through `ensureActionItem`, `setIssue`, `saveOutcomes`, `meetingActionItems`) and must keep passing.

In `apps/api/test/auth.test.ts` (~line 160) replace the direct `action_items` insert and read with `tasks`:

```ts
      `insert into tasks (org_id, meeting_id, title, source) values ($1, $2, 'ship it', 'meeting') returning id`,
...
    const after = await pool.query('select status::text as status from tasks where id = $1', [rows[0].id]);
```

In `apps/api/test/db/actions.test.ts` add:

```ts
  it('marks a task done through the old endpoint’s function, as a person’s edit', async () => {
    const m = await createMeeting(pool, { orgId, title: 'Done one', severity: 'SEV-3' });
    await saveNotes(pool, m, 1, { action_items: [{ text: 'Close the loop', segmentIds: ['s1'], owner: null }] });
    await saveOutcomes(pool, m);
    const { rows } = await pool.query('select id from tasks where meeting_id = $1', [m]);
    expect(await setActionItemStatus(pool, rows[0].id, 'done', undefined, orgId)).toEqual({ orgId, meetingId: m });
    const after = await pool.query('select status::text as status, edited_by_user from tasks where id = $1', [rows[0].id]);
    expect(after.rows[0]).toEqual({ status: 'done', edited_by_user: true });
    expect(await setActionItemStatus(pool, '3f8a1c2e-0000-4000-8000-0000000000ff', 'done')).toBeNull();
  });
```

Wherever these test files assert `setActionItemStatus(...)` resolves `true`/`false`, change to `not.toBeNull()` / `toBeNull()`.

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run apps/api/test/db/notes.test.ts apps/api/test/db/actions.test.ts apps/api/test/auth.test.ts`
Expected: FAIL — rows still go to `action_items`; `saveNotes` returns undefined.

- [ ] **Step 3: Rewrite `apps/api/src/db/actions.ts` on top of `tasks`**

```ts
import type { Pool } from 'pg';
import { ensureTask, setTaskIssue } from './tasks.js';

export interface OpenActionItem {
  id: string;
  text: string;
  owner: string | null;
  meetingId: string;
  meetingTitle: string;
  createdAt: string;
}

/** What the team said it would do and has not yet done, newest first (from tasks). */
export async function openActionItems(pool: Pool, orgId: string, limit = 20): Promise<OpenActionItem[]> {
  const { rows } = await pool.query(
    `select t.id, t.title, coalesce(u.name, t.owner_text) as owner, t.meeting_id, m.title as meeting_title, t.created_at
       from tasks t join meetings m on m.id = t.meeting_id
       left join users u on u.id = t.assignee_user_id
      where t.org_id = $1 and t.status <> 'done'
      order by t.created_at desc
      limit $2`,
    [orgId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    text: r.title,
    owner: r.owner,
    meetingId: r.meeting_id,
    meetingTitle: r.meeting_title,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/**
 * The old "mark done" (OpenItems panel). A person's edit like any other. Null when no
 * such task is visible, so the caller can answer 404. `closedInMeeting` is accepted for
 * the old body and no longer stored: nothing ever read it.
 */
export async function setActionItemStatus(
  pool: Pool,
  id: string,
  status: 'open' | 'done',
  _closedInMeeting?: string,
  orgId: string | null = null,
): Promise<{ orgId: string; meetingId: string | null } | null> {
  const { rows } = await pool.query<{ org_id: string; meeting_id: string | null }>(
    `update tasks set status = $2::task_status, edited_by_user = true, updated_at = now()
      where id = $1 and ($3::uuid is null or org_id = $3::uuid)
      returning org_id, meeting_id`,
    [id, status, orgId],
  );
  return rows[0] ? { orgId: rows[0].org_id, meetingId: rows[0].meeting_id } : null;
}

export interface MeetingActionItem {
  id: string;
  /** The bullet's wording (how the room finds the bullet to link), else the title. */
  text: string;
  owner: string | null;
  segmentIds: string[];
  issue: { number: number; url: string } | null;
}

const toItem = (r: Record<string, unknown>): MeetingActionItem => ({
  id: r.id as string,
  text: ((r.notes_text as string | null) ?? r.title) as string,
  owner: (r.owner_text as string | null) ?? null,
  segmentIds: (r.segment_ids as string[]) ?? [],
  issue:
    r.github_issue_number === null || r.github_issue_url === null
      ? null
      : { number: r.github_issue_number as number, url: r.github_issue_url as string },
});

/** A ticket asked for mid-meeting needs its task now: see ensureTask. */
export async function ensureActionItem(
  pool: Pool,
  meetingId: string,
  item: { text: string; owner?: string | null; segmentIds: string[] },
): Promise<MeetingActionItem> {
  const { task } = await ensureTask(pool, meetingId, item);
  return toItem({
    id: task.id, title: task.title, notes_text: task.notesText, owner_text: task.ownerText, segment_ids: task.segmentIds,
    github_issue_number: task.githubIssueNumber, github_issue_url: task.githubIssueUrl,
  });
}

export async function setIssue(pool: Pool, id: string, number: number, url: string): Promise<void> {
  await setTaskIssue(pool, id, number, url);
}

export async function meetingActionItems(pool: Pool, meetingId: string): Promise<MeetingActionItem[]> {
  const { rows } = await pool.query(
    `select id, title, notes_text, owner_text, segment_ids, github_issue_number, github_issue_url
       from tasks where meeting_id = $1 and source = 'meeting' order by created_at, id`,
    [meetingId],
  );
  return rows.map(toItem);
}
```

- [ ] **Step 4: `saveNotes` and `saveOutcomes` in `apps/api/src/db/notes.ts`**

Replace the imports' `sameItem` line with `import { syncMeetingTasks, type TaskSync } from './tasks.js';`. `saveNotes` keeps its SQL and returns `(r.rowCount ?? 0) > 0`:

```ts
/** The `where` makes a late, slower update a no-op; the result says whether it stored. */
export async function saveNotes(pool: Pool, meetingId: string, version: number, notes: MeetingNotes): Promise<boolean> {
  const r = await pool.query(
    `insert into meeting_notes (meeting_id, version, notes) values ($1, $2, $3::jsonb)
     on conflict (meeting_id) do update
       set version = excluded.version, notes = excluded.notes, updated_at = now()
       where meeting_notes.version < excluded.version`,
    [meetingId, version, JSON.stringify(notes)],
  );
  return (r.rowCount ?? 0) > 0;
}
```

`saveOutcomes` keeps the decisions loop and replaces everything after it (the `filed` query, twin loop and `action_items` insert) with:

```ts
  // Action items are tasks: the same reconcile the live notes use, with orphan cleanup
  // (stage 2 plan, Decisions 4 and 7). The voice-ticket twin rule lives in pairBullets.
  const tasks = await syncMeetingTasks(pool, meetingId, stored.notes.action_items ?? [], { final: true });
  return { decisions, actionItems: tasks.created, tasks };
```

with the signature `Promise<{ decisions: number; actionItems: number; tasks: TaskSync | null }>` and the early return `return { decisions: 0, actionItems: 0, tasks: null };`.

- [ ] **Step 5: Ticket service announces the task; the old PATCH announces too**

In `apps/api/src/pipeline/ticket-service.ts` add to the deps type:

```ts
  /** A task was made or got its issue: the team's open pages refetch. */
  onTaskChanged?: (event: TaskUpdateEvent) => void;
```

(import `TaskUpdateEvent` from `@clausetrace/shared`), and after `setIssue(...)` inside `fileOnce`:

```ts
    deps.onTaskChanged?.({ type: 'task:update', orgId: meeting.orgId, meetingId, taskIds: [row.id], action: 'upsert' });
```

Also call it right after `ensureActionItem` when the returned row has no issue yet (the task may be new): place the same line immediately after `const row = await ensureActionItem(...)`.

In `apps/api/src/server.ts`, the `PATCH /api/action-items/:id` handler becomes:

```ts
      void setActionItemStatus(pool, req.params.id, parsed.data.status, parsed.data.meetingId, orgOf(req))
        .then((hit) => {
          if (hit === null) {
            res.status(404).json({ error: 'not_found' });
            return;
          }
          deps.onTaskChanged?.({ type: 'task:update', orgId: hit.orgId, meetingId: hit.meetingId, taskIds: [req.params.id], action: 'upsert' });
          res.status(204).end();
        })
        .catch(() => res.status(500).json({ error: 'update_failed' }));
```

and add to `ServerDeps` (after `onMemberRemoved`):

```ts
  /** A task changed through the api: index.ts tells the team's open pages. */
  onTaskChanged?: (event: TaskUpdateEvent) => void;
```

(import `type TaskUpdateEvent` from `@clausetrace/shared`).

- [ ] **Step 6: Run the touched suites**

Run: `pnpm vitest run apps/api/test/db/notes.test.ts apps/api/test/db/actions.test.ts apps/api/test/db/tickets.test.ts apps/api/test/auth.test.ts apps/api/test/tickets-endpoint.test.ts apps/api/test/db/snapshot.test.ts apps/api/test/close-endpoint.test.ts`
Expected: PASS. Then `pnpm --filter @clausetrace/api typecheck` — expected exit 0 (fix any `saveNotes` caller that relied on `void`; `index.ts`'s `save:` keeps compiling because `Promise<boolean>` is assignable where the engine awaits it — if the engine type is `Promise<void>`, wrap as `async (v, n) => { await saveNotes(...) }` for now; Task 8 replaces it).

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/db/actions.ts apps/api/src/db/notes.ts apps/api/src/pipeline/ticket-service.ts apps/api/src/server.ts apps/api/test
git commit -m "refactor(api): tasks are the one store for action items; action_items is frozen

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 6: Insights, meeting list and graph read tasks

**Files:**
- Modify: `apps/api/src/db/analytics.ts` (lines ~41, ~61-66, ~148-150), `apps/api/src/db/meetings.ts` (~195), `apps/api/src/db/graph.ts` (~33)
- Test: modify `apps/api/test/db/analytics.test.ts` (~167-168), `apps/api/test/db/meetings.test.ts` (~157), `apps/api/test/graph-endpoint.test.ts` if it inserts `action_items`

**Interfaces:**
- Consumes: `tasks` table.
- Produces: unchanged response shapes (`TeamAnalytics.totals.actionItems { total, open, done, overdue }`, `MeetingAnalytics` counts, `MeetingListItem.actionItems`, graph `action` nodes with `owner` and `status`).

- [ ] **Step 1: Point the tests at tasks and add the new cases**

`apps/api/test/db/analytics.test.ts` lines ~167-168 become:

```ts
    await pool.query("update tasks set status = 'done' where meeting_id = $1 and title = 'Done one'", [recent]);
    await pool.query("update tasks set due_date = current_date - 3 where meeting_id = $1 and title = 'Late one'", [recent]);
```

and add a test in the team-analytics `describe`:

```ts
  it('counts done and overdue from tasks: in progress is open, manual tasks count, done is never overdue', async () => {
    const org = await createOrg(pool, 'analytics-tasks');
    await createMeeting(pool, { orgId: org, title: 'Any', severity: 'SEV-3' });
    await pool.query(
      `insert into tasks (org_id, title, status, due_date, source) values
         ($1, 'a', 'in_progress', current_date - 1, 'manual'),
         ($1, 'b', 'done', current_date - 5, 'manual'),
         ($1, 'c', 'open', null, 'manual')`,
      [org],
    );
    const a = await readTeamAnalytics(pool, org, 30);
    expect(a.totals.actionItems).toEqual({ total: 3, open: 2, done: 1, overdue: 1 });
  });
```

`apps/api/test/db/meetings.test.ts` ~157 becomes:

```ts
    await pool.query(`insert into tasks (org_id, meeting_id, title, source) values ($1, $2, 'Patch retry.ts', 'meeting')`, [org, id]);
```

In `apps/api/test/graph-endpoint.test.ts`, replace any `insert into action_items (… text, owner …)` with `insert into tasks (org_id, meeting_id, title, owner_text, source) values (…, 'meeting')` (search the file for `action_items`; if it seeds through `saveOutcomes`, no change).

- [ ] **Step 2: Run to see the new analytics test fail**

Run: `pnpm vitest run apps/api/test/db/analytics.test.ts apps/api/test/db/meetings.test.ts apps/api/test/graph-endpoint.test.ts`
Expected: FAIL — counts read `action_items`.

- [ ] **Step 3: Change the queries**

`apps/api/src/db/analytics.ts`:
- line ~41: `(select count(*) from tasks a where a.meeting_id = m.id) as action_items,`
- the team totals query (~61-66) becomes:

```ts
    pool.query(
      `select count(*) as total,
              count(*) filter (where a.status <> 'done') as open,
              count(*) filter (where a.status = 'done') as done,
              count(*) filter (where a.status <> 'done' and a.due_date < current_date) as overdue
         from tasks a
        where a.org_id = $1 and a.created_at >= (current_date - ($2::int - 1))`,
      [orgId, days],
    ),
```

- the meeting head (~148-150):

```sql
            (select count(*) from tasks a where a.meeting_id = m.id) as total,
            (select count(*) from tasks a where a.meeting_id = m.id and a.status <> 'done') as open,
            (select count(*) from tasks a where a.meeting_id = m.id and a.status = 'done') as done
```

`apps/api/src/db/meetings.ts` ~195: `(select count(*) from tasks a where a.meeting_id = m.id) as action_items,`

`apps/api/src/db/graph.ts` ~33:

```ts
      `select t.id, t.meeting_id, t.title as text, coalesce(u.name, t.owner_text) as owner,
              case when t.status = 'done' then 'done' else 'open' end as status
         from tasks t left join users u on u.id = t.assignee_user_id
        where t.org_id = $1 and t.meeting_id is not null and t.created_at >= ${since}`,
```

- [ ] **Step 4: Run to see them pass**

Run: `pnpm vitest run apps/api/test/db/analytics.test.ts apps/api/test/db/meetings.test.ts apps/api/test/graph-endpoint.test.ts apps/api/test/analytics-endpoint.test.ts apps/api/test/db/memory.test.ts apps/api/test/pipeline/closure.test.ts`
Expected: PASS. Then confirm nothing reads the frozen table: `git grep -n "from action_items\|into action_items\|update action_items" apps/api/src` — expected: no output.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/analytics.ts apps/api/src/db/meetings.ts apps/api/src/db/graph.ts apps/api/test
git commit -m "feat(api): Team Insights, meeting list and graph count tasks

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 7: `/api/tasks` routes and the Viewer rule

**Files:**
- Create: `apps/api/src/routes/tasks.ts`
- Modify: `apps/api/src/server.ts` (mount next to `mountDocumentRoutes`, ~line 733)
- Test: `apps/api/test/tasks/tasks-endpoints.test.ts`

**Interfaces:**
- Consumes: `requireRole`, `principalOf` (Stage 1 `auth/roles.ts`); Task 3 functions; `getMeeting` from `db/meetings.ts`; `ServerDeps.onTaskChanged` (Task 5).
- Produces: `mountTaskRoutes(app, { pool, orgOf, announce? })`; `VIEWER_OWN_STATUS` message; HTTP: `GET /api/tasks` → `Task[]`; `POST /api/tasks` → 201 `Task`; `PATCH /api/tasks/:id` → 200 `Task`; `DELETE /api/tasks/:id` → 204. Errors: 400 `invalid_org` | `invalid_body` | `invalid_query` | `invalid_assignee` | `no_user`; 403 `{ error: 'forbidden', reason }`; 404 `not_found`.

- [ ] **Step 1: Write the failing test (every role-matrix cell for tasks, plus isolation)**

`apps/api/test/tasks/tasks-endpoints.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { Pool } from 'pg';
import type { TaskUpdateEvent } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { createTask } from '../../src/db/tasks.js';
import { signJwt } from '../../src/auth/jwt.js';
import type { Role } from '../../src/auth/roles.js';
import { createServer } from '../../src/server.js';
import { VIEWER_OWN_STATUS } from '../../src/routes/tasks.js';
import { makeMember, TEST_SECRET, type TestMember } from '../helpers/accounts.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const ROLES: Role[] = ['viewer', 'member', 'admin', 'owner'];
const who = {} as Record<Role, TestMember>;
const announced: TaskUpdateEvent[] = [];
let pool: Pool;
let orgA: string;
let orgB: string;
let meeting: string;
let app: Express;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'tasks-http-a');
  orgB = await createOrg(pool, 'tasks-http-b');
  meeting = await createMeeting(pool, { orgId: orgA, title: 'Tasks', severity: 'SEV-3' });
  for (const role of ROLES) who[role] = await makeMember(pool, orgA, role, { name: `Pat ${role}` });
  app = createServer({ pool, authSecret: TEST_SECRET, allowLinks: false, onTaskChanged: (e) => announced.push(e) });
});
afterAll(async () => {
  await pool.end();
});

const as = (role: Role) => ({ authorization: `Bearer ${who[role].token}` });
const fresh = (assignee: string | null = null) => createTask(pool, orgA, { title: 'Seeded', assigneeUserId: assignee }, null);
const MEMBER_ONLY = { error: 'forbidden', reason: 'This needs the Member role or higher.' };

describe('tasks role matrix', () => {
  for (const role of ROLES) {
    const writer = role !== 'viewer';

    it(`read tasks: ${role} is allowed`, async () => {
      await request(app).get('/api/tasks').set(as(role)).expect(200);
    });

    it(`create a task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const res = await request(app).post('/api/tasks').set(as(role)).send({ title: 'Book the venue', meetingId: meeting });
      if (writer) {
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ title: 'Book the venue', source: 'manual', meetingId: meeting });
      } else {
        expect(res.status).toBe(403);
        expect(res.body).toEqual(MEMBER_ONLY);
      }
    });

    it(`edit someone else's task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh(who.owner.userId);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ title: 'Renamed', dueDate: '2026-12-31' });
      if (writer) expect(res.body).toMatchObject({ title: 'Renamed', dueDate: '2026-12-31', editedByUser: true });
      else expect(res.body).toEqual({ error: 'forbidden', reason: VIEWER_OWN_STATUS });
      expect(res.status).toBe(writer ? 200 : 403);
    });

    it(`change the status of someone else's task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh(who.owner.userId);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ status: 'done' });
      expect(res.status).toBe(writer ? 200 : 403);
    });

    it(`change the status of an unassigned task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh(null);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ status: 'in_progress' });
      expect(res.status).toBe(writer ? 200 : 403);
    });

    it(`change the status of own task: ${role} is allowed`, async () => {
      const t = await fresh(who[role].userId);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ status: 'in_progress' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('in_progress');
    });

    it(`edit more than the status of own task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh(who[role].userId);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ status: 'done', assigneeUserId: null });
      expect(res.status).toBe(writer ? 200 : 403);
    });

    it(`delete a task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh();
      const res = await request(app).delete(`/api/tasks/${t.id}`).set(as(role));
      expect(res.status).toBe(writer ? 204 : 403);
      if (!writer) expect(res.body).toEqual(MEMBER_ONLY);
    });
  }
});

describe('tasks queries and validation', () => {
  it('filters by me, a person, none, status and meeting', async () => {
    const mine = await fresh(who.member.userId);
    const loose = await fresh(null);
    const me = await request(app).get('/api/tasks?assignee=me').set(as('member')).expect(200);
    expect(me.body.every((t: { assigneeUserId: string }) => t.assigneeUserId === who.member.userId)).toBe(true);
    expect(me.body.map((t: { id: string }) => t.id)).toContain(mine.id);
    const byId = await request(app).get(`/api/tasks?assignee=${who.member.userId}`).set(as('viewer')).expect(200);
    expect(byId.body.map((t: { id: string }) => t.id)).toContain(mine.id);
    const none = await request(app).get('/api/tasks?assignee=none').set(as('viewer')).expect(200);
    expect(none.body.map((t: { id: string }) => t.id)).toContain(loose.id);
    await request(app).get('/api/tasks?status=done').set(as('viewer')).expect(200);
    await request(app).get(`/api/tasks?meeting=${meeting}`).set(as('viewer')).expect(200);
    await request(app).get('/api/tasks?status=blocked').set(as('viewer')).expect(400);
    await request(app).get('/api/tasks?assignee=bob').set(as('viewer')).expect(400);
  });

  it('refuses an assignee who is not in the team, and an empty patch', async () => {
    const outsider = await makeMember(pool, orgB, 'member');
    const t = await fresh();
    const bad = await request(app).patch(`/api/tasks/${t.id}`).set(as('member')).send({ assigneeUserId: outsider.userId });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_assignee');
    await request(app).patch(`/api/tasks/${t.id}`).set(as('member')).send({}).expect(400);
    await request(app).post('/api/tasks').set(as('member')).send({ title: '   ' }).expect(400);
  });

  it('says why a link cannot ask for "my" tasks', async () => {
    const on = createServer({ pool, authSecret: TEST_SECRET, allowLinks: true });
    const link = signJwt({ org: orgA, sub: 'link', role: 'viewer' }, TEST_SECRET, 3600);
    const res = await request(on).get('/api/tasks?assignee=me').set('authorization', `Bearer ${link}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('no_user');
  });

  it('announces every change to the team', async () => {
    announced.length = 0;
    const created = await request(app).post('/api/tasks').set(as('member')).send({ title: 'Announce me' }).expect(201);
    await request(app).patch(`/api/tasks/${created.body.id}`).set(as('member')).send({ status: 'done' }).expect(200);
    await request(app).delete(`/api/tasks/${created.body.id}`).set(as('member')).expect(204);
    expect(announced.map((e) => [e.orgId, e.taskIds, e.action])).toEqual([
      [orgA, [created.body.id], 'upsert'],
      [orgA, [created.body.id], 'upsert'],
      [orgA, [created.body.id], 'delete'],
    ]);
  });
});

describe('tasks cross-team isolation', () => {
  it('hides team A’s tasks from team B’s Owner behind a 404', async () => {
    const outsider = await makeMember(pool, orgB, 'owner');
    const t = await fresh();
    const h = { authorization: `Bearer ${outsider.token}` };
    expect((await request(app).get('/api/tasks').set(h).expect(200)).body).toEqual([]);
    await request(app).patch(`/api/tasks/${t.id}`).set(h).send({ status: 'done' }).expect(404);
    await request(app).delete(`/api/tasks/${t.id}`).set(h).expect(404);
    await request(app).post('/api/tasks').set(h).send({ title: 'x', meetingId: meeting }).expect(404);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/tasks/tasks-endpoints.test.ts`
Expected: FAIL — cannot find module `routes/tasks.js`.

- [ ] **Step 3: Implement the routes**

`apps/api/src/routes/tasks.ts`:

```ts
import type { Express, Request } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { TASK_STATUSES, type Task, type TaskUpdateEvent } from '@clausetrace/shared';
import { principalOf, requireRole } from '../auth/roles.js';
import { getMeeting } from '../db/meetings.js';
import { createTask, deleteTask, getTask, isMember, listTasks, updateTask, type TaskFilter } from '../db/tasks.js';

export const VIEWER_OWN_STATUS = 'Viewers can change the status of their own tasks only.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Fields = {
  title: z.string().trim().min(1).max(500),
  assigneeUserId: z.string().uuid().nullable(),
  dueDate: IsoDate.nullable(),
  status: z.enum(TASK_STATUSES),
};
const CreateSchema = z.object({
  title: Fields.title,
  assigneeUserId: Fields.assigneeUserId.optional(),
  dueDate: Fields.dueDate.optional(),
  status: Fields.status.optional(),
  meetingId: z.string().uuid().nullable().optional(),
  orgId: z.string().optional(),
});
const PatchSchema = z
  .object({
    title: Fields.title.optional(),
    assigneeUserId: Fields.assigneeUserId.optional(),
    dueDate: Fields.dueDate.optional(),
    status: Fields.status.optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0);

export function mountTaskRoutes(
  app: Express,
  d: { pool: Pool; orgOf: (req: Request) => string | null; announce?: (event: TaskUpdateEvent) => void },
): void {
  /** The token's team; in development, with no token, the query's or the body's. */
  const orgFor = (req: Request): string | null => {
    const fromReq = typeof req.query.orgId === 'string' ? req.query.orgId : typeof req.body?.orgId === 'string' ? req.body.orgId : '';
    const org = d.orgOf(req) ?? fromReq;
    return UUID.test(org) ? org : null;
  };
  const tell = (task: Pick<Task, 'id' | 'meetingId'>, orgId: string, action: TaskUpdateEvent['action']): void => {
    try {
      d.announce?.({ type: 'task:update', orgId, meetingId: task.meetingId, taskIds: [task.id], action });
    } catch (err) {
      console.error(JSON.stringify({ msg: 'task announce failed' }), err);
    }
  };

  app.get('/api/tasks', requireRole('viewer'), (req, res) => {
    const orgId = orgFor(req);
    if (orgId === null) return void res.status(400).json({ error: 'invalid_org' });
    const filter: TaskFilter = {};
    const { assignee, status, meeting } = req.query;
    if (typeof assignee === 'string' && assignee !== '') {
      if (assignee === 'me') {
        const me = principalOf(req)?.userId ?? null;
        if (me === null) return void res.status(400).json({ error: 'no_user', reason: 'Sign in with your account to see your own tasks.' });
        filter.assignee = me;
      } else if (assignee === 'none') filter.assignee = 'none';
      else if (UUID.test(assignee)) filter.assignee = assignee;
      else return void res.status(400).json({ error: 'invalid_query' });
    }
    if (typeof status === 'string' && status !== '') {
      const s = Fields.status.safeParse(status);
      if (!s.success) return void res.status(400).json({ error: 'invalid_query' });
      filter.status = s.data;
    }
    if (typeof meeting === 'string' && meeting !== '') {
      if (!UUID.test(meeting)) return void res.status(400).json({ error: 'invalid_query' });
      filter.meetingId = meeting;
    }
    void listTasks(d.pool, orgId, filter)
      .then((tasks) => res.json(tasks))
      .catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.post('/api/tasks', requireRole('member'), (req, res) => {
    const parsed = CreateSchema.safeParse(req.body);
    const orgId = orgFor(req);
    if (orgId === null) return void res.status(400).json({ error: 'invalid_org' });
    if (!parsed.success) return void res.status(400).json({ error: 'invalid_body' });
    const body = parsed.data;
    void (async () => {
      if (body.meetingId) {
        const m = await getMeeting(d.pool, body.meetingId);
        if (m === null || m.orgId !== orgId) return void res.status(404).json({ error: 'not_found' });
      }
      if (body.assigneeUserId && !(await isMember(d.pool, orgId, body.assigneeUserId))) {
        return void res.status(400).json({ error: 'invalid_assignee', reason: 'That person is not in this team.' });
      }
      const task = await createTask(
        d.pool,
        orgId,
        { title: body.title, assigneeUserId: body.assigneeUserId ?? null, dueDate: body.dueDate ?? null, ...(body.status ? { status: body.status } : {}), meetingId: body.meetingId ?? null },
        principalOf(req)?.userId ?? null,
      );
      tell(task, orgId, 'upsert');
      res.status(201).json(task);
    })().catch(() => res.status(500).json({ error: 'create_failed' }));
  });

  // No requireRole here: a Viewer may change the status of their own task (spec role matrix).
  app.patch('/api/tasks/:id', (req, res) => {
    const parsed = PatchSchema.safeParse(req.body);
    const orgId = orgFor(req);
    if (orgId === null) return void res.status(400).json({ error: 'invalid_org' });
    if (!parsed.success || !UUID.test(req.params.id)) return void res.status(400).json({ error: 'invalid_body' });
    const patch = parsed.data;
    void (async () => {
      const task = await getTask(d.pool, orgId, req.params.id);
      if (task === null) return void res.status(404).json({ error: 'not_found' });
      const p = principalOf(req);
      if (p !== null && p.role === 'viewer') {
        const statusOnly = Object.keys(patch).every((k) => k === 'status');
        if (!statusOnly || task.assigneeUserId === null || task.assigneeUserId !== p.userId) {
          return void res.status(403).json({ error: 'forbidden', reason: VIEWER_OWN_STATUS });
        }
      }
      if (patch.assigneeUserId && !(await isMember(d.pool, orgId, patch.assigneeUserId))) {
        return void res.status(400).json({ error: 'invalid_assignee', reason: 'That person is not in this team.' });
      }
      const updated = await updateTask(d.pool, orgId, task.id, patch);
      if (updated === null) return void res.status(404).json({ error: 'not_found' });
      tell(updated, orgId, 'upsert');
      res.json(updated);
    })().catch(() => res.status(500).json({ error: 'update_failed' }));
  });

  app.delete('/api/tasks/:id', requireRole('member'), (req, res) => {
    const orgId = orgFor(req);
    if (orgId === null) return void res.status(400).json({ error: 'invalid_org' });
    if (!UUID.test(req.params.id)) return void res.status(400).json({ error: 'invalid_id' });
    void deleteTask(d.pool, orgId, req.params.id)
      .then((gone) => {
        if (gone === null) return void res.status(404).json({ error: 'not_found' });
        tell(gone, orgId, 'delete');
        res.status(204).end();
      })
      .catch(() => res.status(500).json({ error: 'delete_failed' }));
  });
}
```

In `apps/api/src/server.ts`, next to `mountDocumentRoutes(...)`:

```ts
    mountTaskRoutes(app, { pool, orgOf, ...(deps.onTaskChanged ? { announce: deps.onTaskChanged } : {}) });
```

with `import { mountTaskRoutes } from './routes/tasks.js';`.

- [ ] **Step 4: Run it to see it pass, plus the Stage 1 matrix**

Run: `pnpm vitest run apps/api/test/tasks/tasks-endpoints.test.ts apps/api/test/accounts/role-matrix.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/routes/tasks.ts apps/api/src/server.ts apps/api/test/tasks/tasks-endpoints.test.ts
git commit -m "feat(api): /api/tasks with the role matrix (Viewers: status of own tasks only)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 8: `task:update` per team, and the live/close/ticket wiring

**Files:**
- Modify: `apps/api/src/socket/gateway.ts` (connection handler ~line 126; returned object ~line 254; `Gateway` interface ~line 68)
- Modify: `apps/api/src/index.ts` (notes engine `save:` ~line 210; `onMeetingClosed` body ~lines 405-430; tickets creation ~line 325; `createServer` deps ~line 470)
- Test: `apps/api/test/socket/tasks-socket.test.ts`

**Interfaces:**
- Consumes: `TaskUpdateEvent`; `syncMeetingTasks`, `syncEvents`, `TaskSync` (Task 4); `saveNotes(): Promise<boolean>`, `saveOutcomes().tasks` (Task 5); `ServerDeps.onTaskChanged`, ticket-service `onTaskChanged` (Task 5).
- Produces: `Gateway.broadcastTask(event: TaskUpdateEvent): void`; room name `team:<orgId>`.

- [ ] **Step 1: Write the failing socket test**

`apps/api/test/socket/tasks-socket.test.ts` (same setup as `accounts-socket.test.ts`):

```ts
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { TaskUpdateEvent } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { attachGateway } from '../../src/socket/gateway.js';
import { createAuthenticator } from '../../src/auth/session.js';
import { createSocketAuth } from '../../src/auth/socket.js';
import { makeMember, TEST_SECRET } from '../helpers/accounts.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let pool: Pool;
let url: string;
let gateway: ReturnType<typeof attachGateway>;
let orgA: string;
let orgB: string;
let meetingA: string;
const httpServer = createHttpServer();
const open: Socket[] = [];

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'tasks-socket-a');
  orgB = await createOrg(pool, 'tasks-socket-b');
  meetingA = await createMeeting(pool, { orgId: orgA, title: 'Socket tasks', severity: 'SEV-3' });
  const authenticator = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
  gateway = attachGateway(httpServer, {
    pool,
    onSetState: async () => undefined,
    snapshot: async () => ({ state: null, entities: [], matches: null, notes: null, meetingType: null, contradictions: [] }),
    ...createSocketAuth(pool, authenticator),
  });
  await new Promise<void>((r) => httpServer.listen(0, r));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});
afterAll(async () => {
  for (const s of open) s.close();
  await gateway.close();
  httpServer.close();
  await pool.end();
});

async function connected(token: string): Promise<Socket> {
  const s = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false, auth: { token } });
  open.push(s);
  await new Promise((r) => s.once('connect', r));
  return s;
}

describe('task:update', () => {
  it('reaches every member of the team, once, and nobody in another team', async () => {
    const viewer = await connected((await makeMember(pool, orgA, 'viewer')).token);
    const outsider = await connected((await makeMember(pool, orgB, 'owner')).token);
    // Also in the meeting room: must still get the event only once.
    viewer.emit('meeting:subscribe', { meetingId: meetingA });
    await new Promise((r) => viewer.once('meeting:subscribed', r));
    const got: TaskUpdateEvent[] = [];
    const leaked: TaskUpdateEvent[] = [];
    viewer.on('task:update', (e: TaskUpdateEvent) => got.push(e));
    outsider.on('task:update', (e: TaskUpdateEvent) => leaked.push(e));
    const event: TaskUpdateEvent = { type: 'task:update', orgId: orgA, meetingId: meetingA, taskIds: ['3f8a1c2e-0000-4000-8000-000000000010'], action: 'upsert' };
    gateway.broadcastTask(event);
    await new Promise((r) => setTimeout(r, 200));
    expect(got).toEqual([event]);
    expect(leaked).toEqual([]);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/socket/tasks-socket.test.ts`
Expected: FAIL — `gateway.broadcastTask is not a function`.

- [ ] **Step 3: Implement the team room**

In `apps/api/src/socket/gateway.ts`:
- `Gateway` interface gains:

```ts
  /** To the whole team (and the task's meeting room, for development's unsigned sockets). */
  broadcastTask(event: TaskUpdateEvent): void;
```

- after `const userRoom = …`: `const teamRoom = (orgId: string): string => \`team:${orgId}\`;`
- in the connection handler, after the user-room join: `if (principal) void socket.join(teamRoom(principal.orgId));`
- in the returned object:

```ts
    broadcastTask(event) {
      // One emit to the union of rooms: a socket in both gets it once.
      const rooms = event.meetingId ? [teamRoom(event.orgId), event.meetingId] : [teamRoom(event.orgId)];
      io.to(rooms).emit('task:update', event);
    },
```

(import `type TaskUpdateEvent` from `@clausetrace/shared`).

- [ ] **Step 4: Wire `index.ts`**

Add imports: `import { syncEvents, syncMeetingTasks, type TaskSync } from './db/tasks.js';`, `import type { TaskUpdateEvent } from '@clausetrace/shared';`. Near `broadcast` (~line 141):

```ts
/** gateway is assigned before the server takes requests; tasks change only after that. */
const broadcastTask = (event: TaskUpdateEvent): void => gateway.broadcastTask(event);
const announceSync = (sync: TaskSync | null): void => {
  if (sync !== null) for (const e of syncEvents(sync)) broadcastTask(e);
};
```

Notes engine `save:` (~line 210) becomes:

```ts
          // A stored version's action items become tasks now, so My tasks fills during the call.
          save: async (version, notes) => {
            if (!(await saveNotes(pool, meetingId, version, notes))) return;
            await syncMeetingTasks(pool, meetingId, notes.action_items ?? [], { final: false })
              .then(announceSync)
              .catch((err: unknown) => console.error(JSON.stringify({ msg: 'task sync failed', meetingId }), err));
          },
```

In `onMeetingClosed`, both `saveOutcomes` calls announce: the stale path becomes `void saveOutcomes(pool, meetingId).then((saved) => announceSync(saved.tasks)).catch(…)`, and the main chain's `.then((saved) => console.log(…))` becomes:

```ts
    .then((saved) => {
      announceSync(saved.tasks);
      console.log(JSON.stringify({ msg: 'outcomes saved', meetingId, decisions: saved.decisions, actionItems: saved.actionItems }));
    })
```

Ticket service creation (~line 325): add `onTaskChanged: broadcastTask,` to its deps. `createServer({...})` (~line 470): add `onTaskChanged: broadcastTask,`.

- [ ] **Step 5: Run the socket and api suites, typecheck**

Run: `pnpm vitest run apps/api/test/socket apps/api/test/server.test.ts apps/api/test/close-endpoint.test.ts`
Expected: PASS.
Run: `pnpm --filter @clausetrace/api typecheck`
Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/socket/gateway.ts apps/api/src/index.ts apps/api/test/socket/tasks-socket.test.ts
git commit -m "feat(api): task:update per team; live notes, close and tickets announce tasks

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 9: The pre-meeting brief lists open tasks per person

**Files:**
- Modify: `apps/api/src/pipeline/brief.ts` (`BriefDeps`, `base`), `apps/api/src/index.ts` (`createBriefer` ~line 332), `apps/web/src/panels/BriefCard.tsx`
- Test: `apps/api/test/pipeline/brief.test.ts`, `apps/web/test/BriefCard.test.tsx`

**Interfaces:**
- Consumes: `openTasksByPerson(pool, orgId)` (Task 3); `Brief.openTasks?: PersonTasks[]` (Task 1).
- Produces: `BriefDeps.openTasks?: (orgId: string) => Promise<PersonTasks[]>`; `BRIEF_TASK_LIMITS = { people: 8, perPerson: 5 }`.

- [ ] **Step 1: Write the failing api test**

Append to `apps/api/test/pipeline/brief.test.ts` (reuse its `ORG`, `material` and deps builder):

```ts
describe('open tasks per person', () => {
  it('lists each person’s open tasks, capped, unassigned last, even when nothing else is known', async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, dueDate: null }));
    const briefer = createBriefer({
      llm: null,
      material: async () => ({ summaries: [], openQuestions: [], notCovered: [] }),
      openItems: async () => [],
      decisions: async () => [],
      openTasks: async () => [
        { userId: '3f8a1c2e-0000-4000-8000-000000000021', name: 'Asha', tasks: many },
        { userId: null, name: null, tasks: [{ id: 'u1', title: 'Nobody’s', dueDate: '2026-12-05' }] },
      ],
    });
    const brief = await briefer.brief({ orgId: ORG, topic: 'Launch' });
    expect(brief.generatedBy).toBe('empty');
    expect(brief.openTasks).toEqual([
      { userId: '3f8a1c2e-0000-4000-8000-000000000021', name: 'Asha', tasks: many.slice(0, 5) },
      { userId: null, name: null, tasks: [{ id: 'u1', title: 'Nobody’s', dueDate: '2026-12-05' }] },
    ]);
  });

  it('still briefs when the task lookup fails', async () => {
    const briefer = createBriefer({
      llm: null,
      material: async () => ({ summaries: [], openQuestions: [], notCovered: [] }),
      openItems: async () => [],
      decisions: async () => [],
      openTasks: async () => Promise.reject(new Error('db down')),
    });
    expect((await briefer.brief({ orgId: ORG, topic: 'x' })).openTasks).toEqual([]);
  });
});
```

Run: `pnpm vitest run apps/api/test/pipeline/brief.test.ts`
Expected: FAIL — `openTasks` is undefined.

- [ ] **Step 2: Implement in `apps/api/src/pipeline/brief.ts`**

Add `import type { PersonTasks } from '@clausetrace/shared';`, and to `BriefDeps`:

```ts
  /** Open tasks grouped by person (stage 2). Absent: the brief has no task list. */
  openTasks?: (orgId: string) => Promise<PersonTasks[]>;
```

Below `LIMITS`:

```ts
/** Enough to see who owes what before the meeting, short enough to read. */
export const BRIEF_TASK_LIMITS = { people: 8, perPerson: 5 } as const;
```

In `brief()`, extend the `Promise.all` with a fourth entry `deps.openTasks ? deps.openTasks(orgId).catch(() => []) : Promise.resolve(undefined)` destructured as `people`, and change `base` to:

```ts
      const openTasks =
        people === undefined
          ? undefined
          : people.slice(0, BRIEF_TASK_LIMITS.people).map((p) => ({ ...p, tasks: p.tasks.slice(0, BRIEF_TASK_LIMITS.perPerson) }));
      const base = { topic, sources, notCovered: notCovered.map((a) => a.text), ...(openTasks ? { openTasks } : {}) };
```

(Every return already spreads `base`, so the empty, template and llm briefs all carry it.)

In `apps/api/src/index.ts` `createBriefer({...})` add `openTasks: (orgId) => openTasksByPerson(pool, orgId),` and import `openTasksByPerson` from `./db/tasks.js`.

Run: `pnpm vitest run apps/api/test/pipeline/brief.test.ts apps/api/test/brief-endpoint.test.ts`
Expected: PASS.

- [ ] **Step 3: Write the failing web test**

Append to `apps/web/test/BriefCard.test.tsx`:

```tsx
  it('lists open tasks per person, unassigned last, with due dates', () => {
    render(
      <BriefCard
        brief={{
          ...brief,
          openTasks: [
            { userId: 'u1', name: 'Asha', tasks: [{ id: 'a', title: 'Ship the login page', dueDate: '2026-12-05' }] },
            { userId: null, name: null, tasks: [{ id: 'b', title: 'Ask legal', dueDate: null }] },
          ],
        }}
        hasAgenda={false}
        onUseAgenda={async () => {}}
      />,
    );
    const section = screen.getByRole('region', { name: 'Open tasks' });
    expect(section).toHaveTextContent('Asha');
    expect(section).toHaveTextContent('Ship the login page · due 2026-12-05');
    expect(section).toHaveTextContent('Unassigned');
    expect(section).toHaveTextContent('Ask legal');
  });
```

Run (PowerShell): `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/test/BriefCard.test.tsx`
Expected: FAIL — no region "Open tasks".

- [ ] **Step 4: Render it in `apps/web/src/panels/BriefCard.tsx`**

After `<List title="Not covered last time" … />`:

```tsx
          {brief.openTasks !== undefined && brief.openTasks.length > 0 && (
            <section aria-label="Open tasks">
              <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-label text-fg-faint">Open tasks</h3>
              <ul className="flex flex-col gap-1.5">
                {brief.openTasks.map((p) => (
                  <li key={p.userId ?? 'unassigned'} className="text-[13px] text-fg-body">
                    <span className="font-medium text-fg-bright">{p.name ?? 'Unassigned'}</span>
                    <ul className="ml-3 list-disc">
                      {p.tasks.map((t) => (
                        <li key={t.id}>{t.dueDate ? `${t.title} · due ${t.dueDate}` : t.title}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          )}
```

Also render this block when `brief.generatedBy === 'empty'` (the whole `open && generatedBy !== 'empty'` wrapper hides it otherwise): move the block just after the wrapper's closing `)}` guarded by `brief.generatedBy === 'empty' &&` — or simpler, place it outside the wrapper guarded only by `open`. Use the latter.

Run: `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/test/BriefCard.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/pipeline/brief.ts apps/api/src/index.ts apps/api/test/pipeline/brief.test.ts apps/web/src/panels/BriefCard.tsx apps/web/test/BriefCard.test.tsx
git commit -m "feat: the pre-meeting brief lists open tasks per person

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 10: Web task api, task socket and inline task controls

**Files:**
- Create: `apps/web/src/tasksApi.ts`, `apps/web/src/socket/tasks.ts`, `apps/web/src/components/TaskControls.tsx`
- Test: `apps/web/test/TaskControls.test.tsx`

**Interfaces:**
- Consumes: `Task`, `TaskStatus`, `TaskUpdateEvent` from `@clausetrace/shared`; `apiFetch`, `authToken` from `apps/web/src/auth.ts`; `useSession`, `useCan`, `ROLE_LABEL` from `apps/web/src/session.ts`; `ApiError` from `accountsApi.ts`; `TeamMember` (`userId`, `name`) from `accountsApi.ts`.
- Produces:
  - `fetchTasks(apiUrl: string, q: { orgId?: string; assignee?: string; status?: TaskStatus; meeting?: string }): Promise<Task[]>`
  - `createTaskApi(apiUrl, body: { title: string; assigneeUserId?: string | null; dueDate?: string | null; meetingId?: string | null; orgId?: string }): Promise<Task>`
  - `patchTask(apiUrl, id, patch: { title?: string; assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus }, orgId?: string): Promise<Task>`
  - `deleteTaskApi(apiUrl, id, orgId?): Promise<void>`
  - `connectTaskSocket(url: string, onUpdate: (e: TaskUpdateEvent) => void): () => void`
  - `taskPermission(task: Task, ctx: { status: SessionStatus; role: Role | null; userId: string | null }): { edit: Permission; status: Permission }`
  - `<TaskControls task members onChange />` (`onChange(patch) => Promise<void>`)
  - `STATUS_LABEL: Record<TaskStatus, string>` = `{ open: 'Open', in_progress: 'In progress', done: 'Done' }`

- [ ] **Step 1: Write the failing test**

`apps/web/test/TaskControls.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Task } from '@clausetrace/shared';
import { TaskControls, taskPermission } from '../src/components/TaskControls.js';
import { useSession } from '../src/session.js';

const task: Task = {
  id: '3f8a1c2e-0000-4000-8000-000000000031', title: 'Ship it', assigneeUserId: 'u-viewer', assigneeName: 'Vee',
  ownerText: 'Vee', dueDate: '2026-12-05', duePhrase: 'by Friday', status: 'open', meetingId: null, meetingTitle: null,
  segmentIds: [], githubIssueNumber: null, githubIssueUrl: null, source: 'meeting', notesText: 'Ship it',
  editedByUser: false, createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z',
};
const members = [
  { userId: 'u-viewer', name: 'Vee' },
  { userId: 'u-member', name: 'Mo' },
];
const signedIn = (role: 'viewer' | 'member', userId: string) =>
  useSession.setState({ status: 'user', role, user: { id: userId, email: 'x@y.z', name: 'X' } as never });

beforeEach(() => useSession.setState({ status: 'open', role: null, user: null }));

describe('taskPermission', () => {
  it('lets a Viewer change only the status of their own task', () => {
    const own = taskPermission(task, { status: 'user', role: 'viewer', userId: 'u-viewer' });
    expect(own.status.allowed).toBe(true);
    expect(own.edit).toEqual({ allowed: false, reason: 'Viewers can change the status of their own tasks only.' });
    const other = taskPermission(task, { status: 'user', role: 'viewer', userId: 'someone' });
    expect(other.status.allowed).toBe(false);
  });
  it('lets a Member and a legacy link edit everything', () => {
    expect(taskPermission(task, { status: 'user', role: 'member', userId: 'u-member' }).edit.allowed).toBe(true);
    expect(taskPermission(task, { status: 'link', role: null, userId: null }).edit.allowed).toBe(true);
  });
});

describe('TaskControls', () => {
  it('edits status, assignee and due date inline', async () => {
    signedIn('member', 'u-member');
    const onChange = vi.fn(async () => {});
    render(<TaskControls task={task} members={members} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Status of Ship it'), { target: { value: 'in_progress' } });
    fireEvent.change(screen.getByLabelText('Assignee of Ship it'), { target: { value: 'u-member' } });
    fireEvent.change(screen.getByLabelText('Due date of Ship it'), { target: { value: '' } });
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));
    expect(onChange.mock.calls).toEqual([[{ status: 'in_progress' }], [{ assigneeUserId: 'u-member' }], [{ dueDate: null }]]);
  });

  it('shows a Viewer the status of their own task as editable and the rest disabled with a reason', () => {
    signedIn('viewer', 'u-viewer');
    render(<TaskControls task={task} members={members} onChange={async () => {}} />);
    expect(screen.getByLabelText('Status of Ship it')).toBeEnabled();
    const assignee = screen.getByLabelText('Assignee of Ship it');
    expect(assignee).toBeDisabled();
    expect(assignee).toHaveAttribute('title', 'Viewers can change the status of their own tasks only.');
    expect(screen.getByLabelText('Due date of Ship it')).toBeDisabled();
  });

  it('shows the said owner when nobody in the team matched', () => {
    signedIn('member', 'u-member');
    render(<TaskControls task={{ ...task, assigneeUserId: null, assigneeName: null, ownerText: 'Kabir' }} members={members} onChange={async () => {}} />);
    expect(screen.getByRole('option', { name: 'Unassigned (said: Kabir)' })).toBeInTheDocument();
  });

  it('shows the api’s reason when an edit is refused', async () => {
    signedIn('member', 'u-member');
    const onChange = vi.fn(async () => Promise.reject(new Error('That person is not in this team.')));
    render(<TaskControls task={task} members={members} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Status of Ship it'), { target: { value: 'done' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('That person is not in this team.');
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/test/TaskControls.test.tsx`
Expected: FAIL — cannot find module `TaskControls.js`.

- [ ] **Step 3: Implement**

`apps/web/src/tasksApi.ts`:

```ts
import type { Task, TaskStatus } from '@clausetrace/shared';
import { apiFetch } from './auth.js';
import { ApiError } from './accountsApi.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

/** The api's own words when it gives them (a 403's reason). */
async function read<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { reason?: string; error?: string };
    throw new ApiError(body.reason ?? body.error ?? `Request failed (${res.status})`, res.status);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const withOrg = (path: string, orgId?: string): string =>
  orgId ? `${path}${path.includes('?') ? '&' : '?'}orgId=${encodeURIComponent(orgId)}` : path;

export async function fetchTasks(
  apiUrl: string,
  q: { orgId?: string; assignee?: string; status?: TaskStatus; meeting?: string } = {},
): Promise<Task[]> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) params.set(k, v);
  const qs = params.toString();
  return read(await apiFetch(`${apiUrl}/api/tasks${qs ? `?${qs}` : ''}`));
}

export async function createTaskApi(
  apiUrl: string,
  body: { title: string; assigneeUserId?: string | null; dueDate?: string | null; meetingId?: string | null; orgId?: string },
): Promise<Task> {
  return read(await apiFetch(`${apiUrl}/api/tasks`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }));
}

export async function patchTask(
  apiUrl: string,
  id: string,
  patch: { title?: string; assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus },
  orgId?: string,
): Promise<Task> {
  return read(await apiFetch(withOrg(`${apiUrl}/api/tasks/${id}`, orgId), { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch) }));
}

export async function deleteTaskApi(apiUrl: string, id: string, orgId?: string): Promise<void> {
  return read(await apiFetch(withOrg(`${apiUrl}/api/tasks/${id}`, orgId), { method: 'DELETE' }));
}
```

`apps/web/src/socket/tasks.ts`:

```ts
import { io } from 'socket.io-client';
import { TaskUpdateEventSchema, type TaskUpdateEvent } from '@clausetrace/shared';
import { authToken } from '../auth.js';

/** The team's task changes, for pages that list tasks. Returns the disconnect. */
export function connectTaskSocket(url: string, onUpdate: (e: TaskUpdateEvent) => void): () => void {
  const token = authToken();
  const socket = io(url, { transports: ['websocket'], ...(token ? { auth: { token } } : {}) });
  socket.on('task:update', (raw: unknown) => {
    const parsed = TaskUpdateEventSchema.safeParse(raw);
    if (parsed.success) onUpdate(parsed.data);
  });
  return () => {
    socket.close();
  };
}
```

`apps/web/src/components/TaskControls.tsx`:

```tsx
import { useState, type JSX } from 'react';
import { TASK_STATUSES, type Task, type TaskStatus } from '@clausetrace/shared';
import { permission, useSession, type Permission, type Role, type SessionStatus } from '../session.js';

export const STATUS_LABEL: Record<TaskStatus, string> = { open: 'Open', in_progress: 'In progress', done: 'Done' };
const VIEWER_OWN_STATUS = 'Viewers can change the status of their own tasks only.';

/** Mirrors the api's rule (routes/tasks.ts): the api enforces, this only explains. */
export function taskPermission(
  task: Task,
  ctx: { status: SessionStatus; role: Role | null; userId: string | null },
): { edit: Permission; status: Permission } {
  const member = permission(ctx.status, ctx.role, 'member');
  if (member.allowed) return { edit: member, status: member };
  const own = ctx.userId !== null && task.assigneeUserId === ctx.userId;
  return {
    edit: { allowed: false, reason: VIEWER_OWN_STATUS },
    status: own ? { allowed: true, reason: '' } : { allowed: false, reason: VIEWER_OWN_STATUS },
  };
}

type Patch = { assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus };

const field =
  'rounded-full border border-edge-btn bg-ink-panel px-2 py-0.5 text-[11px] text-fg-mid disabled:cursor-not-allowed disabled:opacity-50';

/** Status, assignee and due date of one task, edited where it is shown. */
export function TaskControls({
  task,
  members,
  onChange,
}: {
  task: Task;
  /** The team; empty when it is not known (development). */
  members: Array<{ userId: string; name: string }>;
  onChange: (patch: Patch) => Promise<void>;
}): JSX.Element {
  const status = useSession((s) => s.status);
  const role = useSession((s) => s.role);
  const userId = useSession((s) => s.user?.id ?? null);
  const can = taskPermission(task, { status, role, userId });
  const [error, setError] = useState<string | null>(null);
  const send = (patch: Patch): void => {
    setError(null);
    void onChange(patch).catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not save.'));
  };
  const unassigned = task.ownerText ? `Unassigned (said: ${task.ownerText})` : 'Unassigned';
  const known = members.some((m) => m.userId === task.assigneeUserId);

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <select
        aria-label={`Status of ${task.title}`}
        className={field}
        value={task.status}
        disabled={!can.status.allowed}
        title={can.status.allowed ? undefined : can.status.reason}
        onChange={(e) => send({ status: e.target.value as TaskStatus })}
      >
        {TASK_STATUSES.map((s) => (
          <option key={s} value={s}>{STATUS_LABEL[s]}</option>
        ))}
      </select>
      <select
        aria-label={`Assignee of ${task.title}`}
        className={field}
        value={task.assigneeUserId ?? ''}
        disabled={!can.edit.allowed}
        title={can.edit.allowed ? undefined : can.edit.reason}
        onChange={(e) => send({ assigneeUserId: e.target.value === '' ? null : e.target.value })}
      >
        <option value="">{unassigned}</option>
        {!known && task.assigneeUserId !== null && <option value={task.assigneeUserId}>{task.assigneeName ?? 'Former member'}</option>}
        {members.map((m) => (
          <option key={m.userId} value={m.userId}>{m.name}</option>
        ))}
      </select>
      <input
        type="date"
        aria-label={`Due date of ${task.title}`}
        className={field}
        value={task.dueDate ?? ''}
        disabled={!can.edit.allowed}
        title={can.edit.allowed ? (task.duePhrase ?? undefined) : can.edit.reason}
        onChange={(e) => send({ dueDate: e.target.value === '' ? null : e.target.value })}
      />
      {error !== null && (
        <span role="alert" className="text-[11px] text-signal-bad">{error}</span>
      )}
    </span>
  );
}
```

(If `SessionUser` in `accountsApi.ts` names its id field differently than `id`, use that field in the `userId` selector and in the test's `signedIn`.)

- [ ] **Step 4: Run it to see it pass**

Run: `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/test/TaskControls.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/tasksApi.ts apps/web/src/socket/tasks.ts apps/web/src/components/TaskControls.tsx apps/web/test/TaskControls.test.tsx
git commit -m "feat(web): task api, task socket and inline task controls

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 11: Tasks page (My tasks, Team tasks, Unassigned)

**Files:**
- Create: `apps/web/src/views/TasksView.tsx`
- Modify: `apps/web/src/nav.ts` (`Route`, `QUERY_VIEWS`, header comment), `apps/web/src/shell/Sidebar.tsx` (`NAV`), `apps/web/src/App.tsx` (view switch, ~line 165)
- Test: `apps/web/test/TasksView.test.tsx`, `apps/web/test/nav.test.ts`

**Interfaces:**
- Consumes: Task 10 (`fetchTasks`, `patchTask`, `createTaskApi`, `connectTaskSocket`, `TaskControls`, `STATUS_LABEL`); `useSession`, `loadMembers`, `useCan` from `session.ts`; `hrefFor` from `nav.ts`.
- Produces: `<TasksView apiUrl orgId />`; route `{ view: 'tasks' }` ↔ `?view=tasks`; pure `sortMine(tasks: Task[], today: string): Task[]`.

- [ ] **Step 1: Write the failing tests**

`apps/web/test/nav.test.ts` — add:

```ts
  it('routes ?view=tasks to the Tasks page and back', () => {
    expect(parseRoute('?view=tasks')).toEqual({ view: 'tasks' });
    expect(hrefFor({ view: 'tasks' })).toBe('/?view=tasks');
  });
```

`apps/web/test/TasksView.test.tsx`:

```tsx
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { Task } from '@clausetrace/shared';
import { TasksView, sortMine } from '../src/views/TasksView.js';
import { useSession } from '../src/session.js';
import { stubApi, json } from './stubApi.js';

vi.mock('../src/socket/tasks.js', () => ({ connectTaskSocket: () => () => undefined }));

const ORG = '11111111-1111-4111-8111-111111111111';
const base: Task = {
  id: '', title: '', assigneeUserId: 'me', assigneeName: 'Me', ownerText: null, dueDate: null, duePhrase: null,
  status: 'open', meetingId: null, meetingTitle: null, segmentIds: [], githubIssueNumber: null, githubIssueUrl: null,
  source: 'manual', notesText: null, editedByUser: false, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
};
const t = (id: string, over: Partial<Task>): Task => ({ ...base, id: `3f8a1c2e-0000-4000-8000-0000000000${id}`, title: id, ...over });

beforeEach(() => {
  useSession.setState({ status: 'user', role: 'member', user: { id: 'me', email: 'me@x.y', name: 'Me' } as never, members: [] });
});

describe('sortMine', () => {
  it('puts overdue first, then by due date, undated after, done last', () => {
    const list = [
      t('10', { title: 'undated' }),
      t('11', { title: 'later', dueDate: '2026-12-20' }),
      t('12', { title: 'overdue', dueDate: '2026-11-01' }),
      t('13', { title: 'done', dueDate: '2026-10-01', status: 'done' }),
    ];
    expect(sortMine(list, '2026-12-03').map((x) => x.title)).toEqual(['overdue', 'later', 'undated', 'done']);
  });
});

describe('TasksView', () => {
  it('shows My tasks, marks overdue, and links a task to its meeting line', async () => {
    stubApi({
      'GET /api/tasks': () =>
        json([t('20', { title: 'Fix the 502', dueDate: '2020-01-01', meetingId: '3f8a1c2e-0000-4000-8000-000000000099', meetingTitle: 'Planning', segmentIds: ['s7'] })]),
      'GET /api/members': () => json([]),
    });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    const row = await screen.findByRole('listitem', { name: 'Fix the 502' });
    expect(within(row).getByText('Overdue')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Planning' })).toHaveAttribute('href', expect.stringContaining('meeting=3f8a1c2e-0000-4000-8000-000000000099'));
    expect(within(row).getByRole('link', { name: 'Planning' })).toHaveAttribute('href', expect.stringContaining('#line=s7'));
  });

  it('asks the api for my, unassigned and filtered team tasks', async () => {
    const spy = stubApi({ 'GET /api/tasks': () => json([]), 'GET /api/members': () => json([{ userId: 'u2', name: 'Mo', email: 'm@x.y', role: 'member', aliases: [] }]) });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('assignee=me'))).toBe(true));
    fireEvent.click(screen.getByRole('tab', { name: 'Unassigned' }));
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('assignee=none'))).toBe(true));
    fireEvent.click(screen.getByRole('tab', { name: 'Team tasks' }));
    fireEvent.change(await screen.findByLabelText('Filter by status'), { target: { value: 'done' } });
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('status=done'))).toBe(true));
    fireEvent.change(screen.getByLabelText('Filter by person'), { target: { value: 'u2' } });
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('assignee=u2'))).toBe(true));
  });

  it('lets a Member add a manual task and disables it for a Viewer with a reason', async () => {
    const spy = stubApi({ 'GET /api/tasks': () => json([]), 'GET /api/members': () => json([]), 'POST /api/tasks': () => json(t('30', { title: 'Book the venue' }), 201) });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    fireEvent.change(screen.getByLabelText('New task'), { target: { value: 'Book the venue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await waitFor(() => expect(spy.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));

    useSession.setState({ role: 'viewer' });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    const add = screen.getAllByRole('button', { name: 'Add task' }).at(-1)!;
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('title', "Your role (Viewer) can't do this. Ask an Admin.");
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/test/TasksView.test.tsx apps/web/test/nav.test.ts`
Expected: FAIL — no `TasksView`; `parseRoute('?view=tasks')` is home.

- [ ] **Step 3: Route and nav**

`apps/web/src/nav.ts`: add `| { view: 'tasks' }` to `Route`, `'tasks'` to `QUERY_VIEWS` (`['documents', 'insights', 'tasks', 'team', 'profile', 'signin']`), and ` *   ?view=tasks      the team's tasks` to the header comment.

`apps/web/src/shell/Sidebar.tsx` `NAV`: insert after Home `{ route: { view: 'tasks' }, label: 'Tasks', icon: ListTodo },` and add `ListTodo` to the `lucide-react` import.

`apps/web/src/App.tsx`: before the `route.view === 'team'` branch:

```tsx
          ) : route.view === 'tasks' ? (
            orgId === null ? <NeedsTeam what="your tasks" /> : <TasksView apiUrl={API_URL} orgId={orgId} />
```

with `import { TasksView } from './views/TasksView.js';`.

- [ ] **Step 4: The page**

`apps/web/src/views/TasksView.tsx`:

```tsx
import { useCallback, useEffect, useState, type JSX } from 'react';
import { TASK_STATUSES, type Task, type TaskStatus } from '@clausetrace/shared';
import { TaskControls, STATUS_LABEL } from '../components/TaskControls.js';
import { connectTaskSocket } from '../socket/tasks.js';
import { createTaskApi, fetchTasks, patchTask } from '../tasksApi.js';
import { loadMembers, useCan, useSession } from '../session.js';
import { hrefFor } from '../nav.js';

type Tab = 'mine' | 'team' | 'unassigned';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'mine', label: 'My tasks' },
  { id: 'team', label: 'Team tasks' },
  { id: 'unassigned', label: 'Unassigned' },
];

const today = (): string => new Date().toISOString().slice(0, 10);
const isOverdue = (t: Task, day: string): boolean => t.status !== 'done' && t.dueDate !== null && t.dueDate < day;

/** My tasks: overdue first, then by due date, undated after, done last. */
export function sortMine(tasks: Task[], day: string): Task[] {
  const rank = (t: Task): number => (t.status === 'done' ? 3 : isOverdue(t, day) ? 0 : t.dueDate !== null ? 1 : 2);
  return [...tasks].sort((a, b) => rank(a) - rank(b) || (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
}

export function TasksView({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const status = useSession((s) => s.status);
  const members = useSession((s) => s.members) ?? [];
  const canAdd = useCan('member');
  const [tab, setTab] = useState<Tab>(status === 'user' ? 'mine' : 'team');
  const [person, setPerson] = useState('');
  const [statusFilter, setStatusFilter] = useState<TaskStatus | ''>('');
  const [meeting, setMeeting] = useState('');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const load = useCallback(() => {
    const q =
      tab === 'mine'
        ? { assignee: 'me' }
        : tab === 'unassigned'
          ? { assignee: 'none' }
          : { ...(person ? { assignee: person } : {}), ...(statusFilter ? { status: statusFilter } : {}), ...(meeting ? { meeting } : {}) };
    fetchTasks(apiUrl, { orgId, ...q })
      .then((list) => {
        setTasks(list);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load tasks.'));
  }, [apiUrl, orgId, tab, person, statusFilter, meeting]);

  useEffect(load, [load]);
  useEffect(() => connectTaskSocket(apiUrl, () => load()), [apiUrl, load]);
  useEffect(() => {
    if (status === 'user' || status === 'link') void loadMembers().catch(() => undefined);
  }, [status]);

  const day = today();
  const shown = tab === 'mine' ? sortMine(tasks, day) : tasks;
  const meetings = [...new Map(tasks.filter((t) => t.meetingId).map((t) => [t.meetingId!, t.meetingTitle ?? 'Meeting'])).entries()];
  const memberOptions = members.map((m) => ({ userId: m.userId, name: m.name || m.email }));

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 p-6">
      <h1 className="text-[18px] font-semibold text-fg-bright">Tasks</h1>
      <div role="tablist" className="flex gap-2">
        {TABS.filter((x) => x.id !== 'mine' || status === 'user').map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={tab === x.id}
            onClick={() => setTab(x.id)}
            className={`rounded-full px-3 py-1 text-[13px] ${tab === x.id ? 'bg-ink-chip text-fg-bright' : 'text-fg-mid hover:bg-ink-chip'}`}
          >
            {x.label}
          </button>
        ))}
      </div>

      {tab === 'team' && (
        <div className="flex flex-wrap gap-2 text-[13px]">
          <select aria-label="Filter by person" value={person} onChange={(e) => setPerson(e.target.value)} className="rounded-lg border border-edge-btn bg-ink-panel px-2 py-1">
            <option value="">Everyone</option>
            <option value="none">Unassigned</option>
            {memberOptions.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
          </select>
          <select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as TaskStatus | '')} className="rounded-lg border border-edge-btn bg-ink-panel px-2 py-1">
            <option value="">Any status</option>
            {TASK_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <select aria-label="Filter by meeting" value={meeting} onChange={(e) => setMeeting(e.target.value)} className="rounded-lg border border-edge-btn bg-ink-panel px-2 py-1">
            <option value="">Any meeting</option>
            {meetings.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
        </div>
      )}

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim() === '') return;
          const assignee = tab === 'mine' ? (useSession.getState().user?.id ?? null) : null;
          void createTaskApi(apiUrl, { title: draft.trim(), assigneeUserId: assignee, orgId })
            .then(() => {
              setDraft('');
              load();
            })
            .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not add the task.'));
        }}
      >
        <input aria-label="New task" value={draft} onChange={(e) => setDraft(e.target.value)} disabled={!canAdd.allowed} placeholder="Add a task" className="flex-1 rounded-lg border border-edge-btn bg-ink-panel px-3 py-1.5 text-[13px]" />
        <button type="submit" disabled={!canAdd.allowed} title={canAdd.allowed ? undefined : canAdd.reason} className="rounded-full border border-edge-btn px-3 py-1 text-[13px] disabled:opacity-50">
          Add task
        </button>
      </form>

      {error !== null && <p role="alert" className="text-[13px] text-signal-bad">{error}</p>}
      {shown.length === 0 && error === null && <p className="text-[13px] text-fg-faint">Nothing here.</p>}

      <ul className="flex flex-col gap-2">
        {shown.map((t) => (
          <li key={t.id} aria-label={t.title} className="flex flex-col gap-1 rounded-xl bg-ink-chip p-2.5">
            <div className="flex items-start justify-between gap-2">
              <span className={`text-[13px] ${t.status === 'done' ? 'text-fg-faint line-through' : 'text-fg-body'}`}>{t.title}</span>
              {isOverdue(t, day) && <span className="rounded-full bg-signal-bad/15 px-2 text-[11px] text-signal-bad">Overdue</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-faint">
              <TaskControls task={t} members={memberOptions} onChange={(patch) => patchTask(apiUrl, t.id, patch, orgId).then(load)} />
              {t.meetingId !== null && (
                <a
                  href={`${hrefFor({ view: 'meeting', meetingId: t.meetingId })}${t.segmentIds[0] ? `#line=${encodeURIComponent(t.segmentIds[0])}` : ''}`}
                  className="underline hover:text-fg-mid"
                >
                  {t.meetingTitle ?? 'Meeting'}
                </a>
              )}
              {t.githubIssueUrl && <a href={t.githubIssueUrl} className="underline">#{t.githubIssueNumber}</a>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 5: Make `#line=<segmentId>` open the cited line**

In `apps/web/src/views/MeetingView.tsx`, add an effect after the socket effect (~line 96) so the Tasks page link lands on the line:

```tsx
  // A link from the Tasks page names the line a task came from: light it up once.
  useEffect(() => {
    const line = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('line');
    if (line) useMeetingStore.getState().highlightSegments([line]);
  }, [meetingId]);
```

(`highlightSegments` is the store action `NotesSections` already uses; `parseRoute` reads only `invite`/`reset` from the fragment, so `#line=` does not change the route.) Add to `apps/web/test/nav.test.ts`: `expect(parseRoute('?meeting=abc', '#line=s7')).toEqual({ view: 'meeting', meetingId: 'abc' });`.

- [ ] **Step 6: Run them to see them pass**

Run: `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/test/TasksView.test.tsx apps/web/test/nav.test.ts apps/web/test/Sidebar.test.tsx apps/web/test/App.test.tsx`
Expected: PASS (update a Sidebar snapshot/label list if it enumerates nav items).

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/views/TasksView.tsx apps/web/src/views/MeetingView.tsx apps/web/src/nav.ts apps/web/src/shell/Sidebar.tsx apps/web/src/App.tsx apps/web/test/TasksView.test.tsx apps/web/test/nav.test.ts apps/web/test/Sidebar.test.tsx
git commit -m "feat(web): Tasks page with My tasks, Team tasks and Unassigned

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 12: Meeting page action items show and edit their task

**Files:**
- Modify: `apps/web/src/panels/NotesSections.tsx` (props; action-item owner chip ~lines 133-152), `apps/web/src/panels/NotesPanel.tsx`
- Test: `apps/web/test/NotesSections.test.tsx`, `apps/web/test/NotesPanel.test.tsx`

**Interfaces:**
- Consumes: `TaskControls` (Task 10), `fetchTasks`, `patchTask` (Task 10), `connectTaskSocket` (Task 10), `useSession`, `loadMembers`.
- Produces: `NotesSections` optional props `tasks?: Task[]`, `members?: Array<{ userId: string; name: string }>`, `editTask?: (task: Task, patch: Partial<Pick<Task, 'assigneeUserId' | 'dueDate' | 'status'>>) => Promise<void>`; `NotesPanel` optional props `apiUrl?: string`, `meetingId?: string`, `orgId?: string`.

- [ ] **Step 1: Write the failing tests**

Append to `apps/web/test/NotesSections.test.tsx` (reuse its playbook/sections setup; if none fits, use `PLAYBOOKS.planning` and the sections below):

```tsx
  it('shows each action item’s task, and edits that same task', async () => {
    const editTask = vi.fn(async () => {});
    const task = {
      id: '3f8a1c2e-0000-4000-8000-000000000041', title: 'Draft the checklist', assigneeUserId: 'u1', assigneeName: 'Mira Mate',
      ownerText: 'Mira', dueDate: null, duePhrase: null, status: 'open' as const, meetingId: null, meetingTitle: null,
      segmentIds: ['s1'], githubIssueNumber: null, githubIssueUrl: null, source: 'meeting' as const,
      notesText: 'Mira to draft the checklist', editedByUser: false, createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z',
    };
    render(
      <NotesSections
        playbook={PLAYBOOKS.planning}
        sections={{ action_items: [{ text: 'Mira to draft the checklist', segmentIds: ['s1'], owner: 'Mira' }] }}
        tasks={[task]}
        members={[{ userId: 'u1', name: 'Mira Mate' }]}
        editTask={editTask}
      />,
    );
    expect(screen.getByLabelText('Assignee of Draft the checklist')).toHaveValue('u1');
    fireEvent.change(screen.getByLabelText('Status of Draft the checklist'), { target: { value: 'done' } });
    await waitFor(() => expect(editTask).toHaveBeenCalledWith(task, { status: 'done' }));
  });

  it('keeps the plain owner chip for a bullet with no task yet', () => {
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={{ action_items: [{ text: 'Brand new', segmentIds: ['s2'], owner: 'Kabir' }] }} tasks={[]} />);
    expect(screen.getByText('Kabir')).toBeInTheDocument();
  });
```

Append to `apps/web/test/NotesPanel.test.tsx`:

```tsx
  it('loads the meeting’s tasks so its action items can be edited', async () => {
    const spy = stubApi({ 'GET /api/tasks': () => json([]), 'GET /api/members': () => json([]) });
    render(<NotesPanel apiUrl="http://api" meetingId="3f8a1c2e-0000-4000-8000-000000000042" />);
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('meeting=3f8a1c2e-0000-4000-8000-000000000042'))).toBe(true));
  });
```

(add `import { stubApi, json } from './stubApi.js';` and `vi.mock('../src/socket/tasks.js', () => ({ connectTaskSocket: () => () => undefined }));` at the top if not present).

- [ ] **Step 2: Run them to see them fail**

Run: `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/test/NotesSections.test.tsx apps/web/test/NotesPanel.test.tsx`
Expected: FAIL — unknown props; no task controls.

- [ ] **Step 3: `NotesSections` renders the task**

Add to the props (destructure with defaults `tasks = []`, `members = []`):

```tsx
  /** The meeting's tasks; an action item shows the one whose notesText is its wording. */
  tasks?: Task[];
  members?: Array<{ userId: string; name: string }>;
  /** Absent (frozen summary): the plain owner chip is shown. */
  editTask?: (task: Task, patch: { assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus }) => Promise<void>;
```

Import `type Task, type TaskStatus` from `@clausetrace/shared` and `TaskControls` from `../components/TaskControls.js`. Before `return`, build `const taskByText = new Map(tasks.filter((t) => t.notesText !== null).map((t) => [t.notesText!, t]));`. In the `isAction &&` fragment (the owner chip and due chip), wrap:

```tsx
                          {isAction && (() => {
                            const task = taskByText.get(b.text);
                            if (task !== undefined && editTask !== undefined) {
                              return <TaskControls task={task} members={members} onChange={(patch) => editTask(task, patch)} />;
                            }
                            return (
                              <>
                                {/* the existing owner chip and due chip, unchanged */}
                              </>
                            );
                          })()}
```

keeping the existing `<span>` owner chip and `{due !== undefined && …}` block verbatim inside the fragment.

- [ ] **Step 4: `NotesPanel` loads and edits the tasks**

Add props `apiUrl?: string; meetingId?: string; orgId?: string;` and inside the component:

```tsx
  const [tasks, setTasks] = useState<Task[]>([]);
  const members = useSession((s) => s.members) ?? [];
  const status = useSession((s) => s.status);
  const loadTasks = useCallback(() => {
    if (!apiUrl || !meetingId) return;
    void fetchTasks(apiUrl, { meeting: meetingId, ...(orgId ? { orgId } : {}) }).then(setTasks).catch(() => undefined);
  }, [apiUrl, meetingId, orgId]);
  useEffect(loadTasks, [loadTasks]);
  useEffect(() => (apiUrl ? connectTaskSocket(apiUrl, (e) => e.meetingId === meetingId && loadTasks()) : undefined), [apiUrl, meetingId, loadTasks]);
  // New bullets become tasks a moment after the notes arrive: refetch on each notes version too.
  const version = useMeetingStore((s) => s.notes?.version ?? 0);
  useEffect(loadTasks, [version, loadTasks]);
  useEffect(() => {
    if (status === 'user' || status === 'link') void loadMembers().catch(() => undefined);
  }, [status]);
```

and pass to `NotesSections`:

```tsx
        tasks={tasks}
        members={members.map((m) => ({ userId: m.userId, name: m.name || m.email }))}
        {...(apiUrl ? { editTask: (task: Task, patch) => patchTask(apiUrl, task.id, patch, orgId).then(loadTasks) } : {})}
```

(imports: `useCallback, useEffect` from react; `type Task` from `@clausetrace/shared`; `fetchTasks, patchTask` from `../tasksApi.js`; `connectTaskSocket` from `../socket/tasks.js`; `useSession, loadMembers` from `../session.js`. If the store's notes object has no `version` field, use `s.notes` identity instead.) In `apps/web/src/views/MeetingView.tsx` (~line 165) pass `apiUrl={apiUrl} meetingId={meetingId}` and `orgId` where MeetingView has it (it computes `orgId` for `fetchOpenItems`).

- [ ] **Step 5: Run them to see them pass**

Run: `Set-Location E:\clausetrace-ai\.worktrees\tasks; pnpm vitest run apps/web/test/NotesSections.test.tsx apps/web/test/NotesPanel.test.tsx apps/web/test/SummaryDialog.test.tsx apps/web/test/MeetingColumns.test.tsx apps/web/test/Tickets.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/panels/NotesSections.tsx apps/web/src/panels/NotesPanel.tsx apps/web/src/views/MeetingView.tsx apps/web/test/NotesSections.test.tsx apps/web/test/NotesPanel.test.tsx
git commit -m "feat(web): meeting action items show and edit their task

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 13: Replay check, end-to-end test and docs

**Files:**
- Create: `scripts/replay-notes.mjs`, `fixtures/tasks-replay.notes.json`, `e2e/tasks.spec.ts`
- Modify: `README.md` (features / api list), `docs/deploy.md` (deploy-day checks)

**Interfaces:**
- Consumes: built api modules `apps/api/dist/db/{pool,migrate,meetings,notes,tasks}.js`: `createPool`, `runMigrations`, `createMeeting`, `closeMeeting`, `saveNotes`, `saveOutcomes`, `syncMeetingTasks`.
- Produces: `node scripts/replay-notes.mjs --email <member email> <notes.json> [--close]` printing `Meeting: <id>`.

- [ ] **Step 1: The fixture**

`fixtures/tasks-replay.notes.json` — three notes versions: an item, the same item reworded (same cited line), and a second, unassigned item:

```json
{
  "title": "Tasks replay",
  "versions": [
    { "action_items": [{ "text": "Mira to draft the rollout checklist", "segmentIds": ["s1"], "owner": "Mira" }] },
    { "action_items": [{ "text": "Draft the rollout checklist for the launch", "segmentIds": ["s1", "s4"], "owner": "mira mate", "due": { "phrase": "by Friday", "date": null } }] },
    { "action_items": [
      { "text": "Draft the rollout checklist for the launch", "segmentIds": ["s1", "s4"], "owner": "mira mate", "due": { "phrase": "by Friday", "date": null } },
      { "text": "Ask legal about the DPA", "segmentIds": ["s6"], "owner": "Somebody Else" }
    ] }
  ]
}
```

- [ ] **Step 2: The replay script**

`scripts/replay-notes.mjs`:

```js
// Replays stored notes versions into a new meeting of a member's team, through the same
// functions the live notes save and the close pass use (saveNotes + syncMeetingTasks,
// then closeMeeting + saveOutcomes). For the tasks e2e test and for checking a deploy.
//
//   node scripts/replay-notes.mjs --email you@company.com fixtures/tasks-replay.notes.json [--close]
//
// Imports the BUILT api: pnpm -r --filter "./packages/*" --filter "./apps/*" build.
import { readFile } from 'node:fs/promises';
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { closeMeeting, createMeeting } from '../apps/api/dist/db/meetings.js';
import { saveNotes, saveOutcomes } from '../apps/api/dist/db/notes.js';
import { syncMeetingTasks } from '../apps/api/dist/db/tasks.js';

const args = process.argv.slice(2);
const at = args.indexOf('--email');
const email = at === -1 ? undefined : args[at + 1];
const close = args.includes('--close');
const file = args.find((a, i) => !a.startsWith('--') && i !== at + 1);
if (!email || !file) {
  console.error('usage: node scripts/replay-notes.mjs --email <member email> <notes.json> [--close]');
  process.exit(1);
}

const pool = createPool();
try {
  await runMigrations(pool);
  const { rows } = await pool.query(
    'select m.org_id from memberships m join users u on u.id = m.user_id where u.email = $1 order by m.joined_at limit 1',
    [email],
  );
  if (rows.length === 0) throw new Error(`no team member with email ${email}`);
  const script = JSON.parse(await readFile(file, 'utf8'));
  const meetingId = await createMeeting(pool, { orgId: rows[0].org_id, title: script.title ?? 'Notes replay', severity: 'SEV-3' });
  for (const [i, notes] of script.versions.entries()) {
    if (await saveNotes(pool, meetingId, i + 1, notes)) {
      await syncMeetingTasks(pool, meetingId, notes.action_items ?? [], { final: false });
    }
  }
  if (close) {
    await closeMeeting(pool, meetingId);
    const saved = await saveOutcomes(pool, meetingId);
    console.log(`Closed: ${saved.tasks?.upserted.length ?? 0} tasks kept, ${saved.tasks?.deleted.length ?? 0} dropped`);
  }
  console.log(`Meeting: ${meetingId}`);
} finally {
  await pool.end();
}
```

(Check `closeMeeting`'s signature in `apps/api/src/db/meetings.ts` (~line 101) and pass what it needs — e.g. a reason — if it takes more than the id.)

- [ ] **Step 3: The e2e spec**

`e2e/tasks.spec.ts` (same setup and env as `e2e/accounts.spec.ts`; run against the same three terminals, `ACCOUNTS_WEB_URL` set):

```ts
// Tasks, end to end (spec 2026-12-02 §Testing): owner signs in → invites → teammate
// accepts → meeting replay creates tasks → teammate sees My tasks. Same api/web setup as
// accounts.spec.ts (see its header); skips unless ACCOUNTS_WEB_URL is set.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WEB = process.env.ACCOUNTS_WEB_URL;
const stamp = Date.now();
const TEAM = `E2E Tasks ${stamp}`;
const OWNER_EMAIL = `owner-tasks-${stamp}@e2e.test`;
const MATE_EMAIL = `mira-${stamp}@e2e.test`;
const PASSWORD = 'correct-horse-battery';

test.describe.serial('tasks', () => {
  test.skip(!WEB, 'set ACCOUNTS_WEB_URL: see the header of accounts.spec.ts');

  test('a replayed meeting gives the teammate their task, once, under My tasks', async ({ browser }) => {
    const out = execFileSync(process.execPath, ['scripts/create-owner.mjs', OWNER_EMAIL, TEAM], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, WEB_URL: WEB, PUBLIC_URL: WEB },
    });
    const owner = await (await browser.newContext()).newPage();
    await owner.goto(/Link:\s+(\S+)/.exec(out)![1]!);
    await owner.getByLabel('Your name').fill('Olive Owner');
    await owner.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await owner.getByLabel('Confirm password').fill(PASSWORD);
    await owner.getByRole('button', { name: 'Set password' }).click();
    await expect(owner.getByRole('link', { name: 'My profile' })).toContainText('Olive Owner');

    await owner.getByRole('link', { name: 'Team', exact: true }).click();
    await owner.getByLabel('Invite email').fill(MATE_EMAIL);
    await owner.getByLabel('Invite role').selectOption('member');
    await owner.getByRole('button', { name: 'Create invite link' }).click();
    const inviteLink = (await owner.getByTestId('invite-link').textContent())!.trim();

    const mate = await (await browser.newContext()).newPage();
    await mate.goto(inviteLink);
    await mate.getByLabel('Your name').fill('Mira Mate');
    await mate.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await mate.getByLabel('Confirm password').fill(PASSWORD);
    await mate.getByRole('button', { name: 'Join team' }).click();
    await expect(mate.getByRole('link', { name: 'My profile' })).toContainText('Mira Mate');

    const replay = execFileSync(
      process.execPath,
      ['scripts/replay-notes.mjs', '--email', OWNER_EMAIL, 'fixtures/tasks-replay.notes.json', '--close'],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(replay).toMatch(/Meeting: [0-9a-f-]{36}/);

    await mate.getByRole('link', { name: 'Tasks' }).click();
    await expect(mate.getByRole('tab', { name: 'My tasks' })).toHaveAttribute('aria-selected', 'true');
    // One task across the original and the reworded bullet, with the newest wording.
    await expect(mate.getByRole('listitem', { name: 'Draft the rollout checklist for the launch' })).toHaveCount(1);
    await expect(mate.getByRole('listitem', { name: 'Mira to draft the rollout checklist' })).toHaveCount(0);
    await mate.getByRole('tab', { name: 'Unassigned' }).click();
    await expect(mate.getByRole('listitem', { name: 'Ask legal about the DPA' })).toBeVisible();

    // The teammate marks it done; the owner's Team tasks shows it done.
    await mate.getByRole('tab', { name: 'My tasks' }).click();
    await mate.getByLabel('Status of Draft the rollout checklist for the launch').selectOption('done');
    await owner.getByRole('link', { name: 'Tasks' }).click();
    await owner.getByRole('tab', { name: 'Team tasks' }).click();
    await expect(owner.getByLabel('Status of Draft the rollout checklist for the launch')).toHaveValue('done');
  });
});
```

- [ ] **Step 4: Run the e2e check**

Build, then start the api and web as in `e2e/accounts.spec.ts`'s header (terminals 1 and 2), then in terminal 3 (PowerShell):

```powershell
Set-Location E:\clausetrace-ai\.worktrees\tasks
pnpm -r --filter "./packages/*" --filter "./apps/*" build
$env:ACCOUNTS_WEB_URL='http://localhost:5174'; pnpm --filter @clausetrace/e2e exec playwright test tasks.spec.ts accounts.spec.ts
```

Expected: 2 passed.

- [ ] **Step 5: Docs**

`docs/deploy.md`, in the deploy-day section after the accounts steps, add:

```markdown
### Tasks (stage 2)

Migration `019_tasks.sql` runs on api start. It copies every existing action item into `tasks` once
(owners matched to members by name, first name or alias; ambiguous or unknown owners stay unassigned)
and leaves `action_items` in place, no longer written. Run `create-owner.mjs` and invite the team
**before** the update if you want old action items assigned: the copy matches against members that
exist when it runs. Afterwards, reassign anything left unassigned on the Tasks page (Unassigned tab).

Check after deploy:

    sudo docker compose exec -T postgres psql -U clausetrace -c "select count(*) from action_items" -c "select count(*) from tasks where notes_key like 'legacy:%'"

The two counts match. To see a live notes → task round trip without a call:

    sudo docker compose run --rm -T api node scripts/replay-notes.mjs --email you@company.com fixtures/tasks-replay.notes.json --close
```

`README.md`: in the features list add a "Tasks" bullet — "Every action item becomes a task, matched to a team member by name or alias; Tasks page (My tasks, Team tasks, Unassigned), editable from the meeting page; open tasks per person in the pre-meeting brief; Viewers can change the status of their own tasks only." — and in the API list add the four `/api/tasks` endpoints and the `task:update` socket event.

- [ ] **Step 6: Full verification**

```powershell
Set-Location E:\clausetrace-ai\.worktrees\tasks
pnpm -r --filter "./packages/*" --filter "./apps/*" build
pnpm typecheck
pnpm vitest run apps/api packages
pnpm vitest run apps/web
git grep -n "from action_items\|into action_items\|update action_items" apps packages scripts
```

Expected: build and typecheck exit 0; all tests pass; the grep prints only `db/migrations/019_tasks.sql` (the copy) and nothing under `apps/`.

- [ ] **Step 7: Commit**

```bash
git add scripts/replay-notes.mjs fixtures/tasks-replay.notes.json e2e/tasks.spec.ts README.md docs/deploy.md
git commit -m "test(e2e): replayed meeting gives the teammate their task; tasks deploy notes

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Spec coverage (self-review)

| Spec item (§2, role matrix, Testing) | Task |
|---|---|
| `tasks` table, enums, columns | 1 |
| Migration copies `action_items` once, owner matched | 1 |
| Upsert by `(meeting_id, notes_key)` from live notes and close pass | 4, 5, 8 |
| Voice tickets create the task with the issue link, merging with the bullet | 4, 5 |
| Owner matching one / none / several | 3 (unit), 1 (copy) |
| User edits never overwritten | 4 |
| Members add manual tasks | 3, 7, 11 |
| `GET/POST/PATCH/DELETE /api/tasks`, filters | 7 |
| `task:update` per team | 8 |
| Role matrix: create/edit (Owner/Admin/Member ✓), Viewer status of own only | 7 (every role × every action), 10 (UI) |
| Cross-team isolation (HTTP and socket) | 7, 8 |
| Tasks page: three tabs, filters, overdue first, inline edit, link to source line | 11 |
| Meeting page action items show/edit the same task | 12 |
| Brief lists open tasks per person | 9 |
| Team Insights counts done/overdue from tasks | 6 |
| E2E: owner → invite → accept → replay creates tasks → My tasks | 13 |
| Docs | 13 |

Spec gaps not covered here: none of §2 is left out. Out of this stage by the spec: notifications/reminders for overdue tasks, task comments, and syncing task status back from GitHub issues.

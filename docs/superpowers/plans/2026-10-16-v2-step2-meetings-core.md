# v2 Step 2 — Meetings Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Meeting" becomes the core concept in the database, the API, the event stream and the dashboard. An incident becomes one of four meeting types, each described by a playbook.

**Architecture:**
- A new pure package, `@clausetrace/playbooks`, declares the four meeting types. Later steps read their notes sections, memory sources and descriptions from it.
- One migration (`010_meetings.sql`) renames the table and every `incident_id` column, and adds the meeting-type columns. Postgres carries foreign keys and row-level-security policies through renames, because it stores them by object id.
- A one-off codemod renames about 1,500 code references in a single atomic pass, keeping an explicit list of incident-playbook names. This has to be one pass: a half-renamed tree does not compile.

**Tech Stack:** TypeScript, pnpm workspaces, Postgres (pgvector image), vitest, zod.

**Spec:** `docs/superpowers/specs/2026-10-15-team-memory-copilot-design.md`, §4.1 (Playbooks) and §5 (Data model).

## Global Constraints

- Playbook ids, exactly: `incident`, `standup`, `planning`, `brainstorm`. The default for a meeting nobody has typed yet is `brainstorm`.
- `type_source` is `'ai' | 'user'`. A type given when the meeting is created is `user`. Every meeting that existed before v2 becomes `type='incident'`, `type_source='user'`.
- Names that stay "incident":
  - the incident lifecycle: `IncidentState`, `IncidentStateSchema`, `IncidentStateEvent`, `IncidentStateEventSchema`, `IncidentLifecycleState`, `setIncidentState`, `requestIncidentState`
  - the SQL enum `incident_state` and the table `incident_state_transitions`
  - the post-mortem prompts and template in `packages/nlp/src/postmortem/`
  - the public corpus of past incidents
- Migrations `001`–`009` are history and are never edited.
- Deviations from spec §5, deliberate:
  - **Deferred:** `severity` and `state` stay as columns (moving them into `playbook_state` happens with the dashboard redesign); `incident_state_transitions` is not generalised into `meeting_events` (that happens when the first non-state event needs storing, in step 3); `postmortems` is not renamed to `summaries` (that happens with the summariser, in step 4).
  - **Added now:** the columns `playbook_state`, `agenda` and `started_by`, so later steps need no further migration for them.
- Packages resolve each other through `dist`, so run `pnpm -r build` before any test run that crosses packages.
- Run tests from the repo root. Docker must be up (`pnpm db:up`).
- Wire format changes in the same commit on both sides:
  - `/api/incidents` → `/api/meetings`
  - socket events `incident:*` → `meeting:*`
  - Redis stream key `incident:<id>:events` → `meeting:<id>:events`
  - dashboard URL `?incident=` → `?meeting=`
  - env `INCIDENT_ID` → `MEETING_ID`
  - knowledge doc URLs `incident://` → `meeting://`

## File map

| File | Status | Responsibility |
|---|---|---|
| `packages/playbooks/{package.json,tsconfig.json}` | create | package shell, copied from `packages/extract` |
| `packages/playbooks/src/types.ts` | create | `Playbook`, `PlaybookId`, `NotesSection`, `MemoryKind` |
| `packages/playbooks/src/{incident,standup,planning,brainstorm}.ts` | create | one playbook each |
| `packages/playbooks/src/index.ts` | create | `PLAYBOOK_IDS`, `PLAYBOOKS`, `getPlaybook`, `isPlaybookId`, `DEFAULT_PLAYBOOK` |
| `packages/playbooks/test/playbooks.test.ts` | create | registry invariants |
| `db/migrations/010_meetings.sql` | create | rename + type columns + doc URL rewrite |
| `scripts/rename-to-meeting.mjs` | create, run, delete | the codemod (not committed) |
| ~134 files across `apps/*`, `packages/{shared,bus,nlp}`, `e2e`, `scripts` | modify | the rename |
| `apps/api/src/db/meetings.ts` | renamed + modify | `createMeeting` takes `type` |
| `apps/api/src/server.ts` | modify | `type` on create; returned on read |
| `scripts/demo.mjs`, `scripts/seed-demo-meeting.mjs` | modify | open demo meetings as `type: 'incident'` |
| `apps/web/src/panels/MatchesPanel.tsx`, `apps/web/src/SearchApp.tsx` | modify | copy that now describes team memory |
| `docs/demo.md`, `docs/discord-live.md`, `README.md` | modify | URLs, env names, status line |

---

### Task 1: `@clausetrace/playbooks`

**Files:** create everything under `packages/playbooks/`.

**Interfaces — Produces:**

```ts
export const PLAYBOOK_IDS: readonly ['incident', 'standup', 'planning', 'brainstorm'];
export type PlaybookId = (typeof PLAYBOOK_IDS)[number];
export type MemoryKind = 'corpus' | 'meeting' | 'decision' | 'document';
export interface NotesSection { key: string; title: string; hint: string }
export interface Playbook {
  id: PlaybookId;
  label: string;
  /** Read by the type classifier (step 3): what this kind of meeting sounds like. */
  description: string;
  sections: readonly NotesSection[];
  memoryKinds: readonly MemoryKind[];
  /** Whether the meeting walks the incident lifecycle stepper. */
  lifecycle: boolean;
}
export const PLAYBOOKS: Readonly<Record<PlaybookId, Playbook>>;
export const DEFAULT_PLAYBOOK: PlaybookId; // 'brainstorm'
export function isPlaybookId(value: string): value is PlaybookId;
export function getPlaybook(id: string): Playbook; // throws on an unknown id
```

- [ ] **Step 1: Package shell.** Create `packages/playbooks/package.json`:

```json
{
  "name": "@clausetrace/playbooks",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  }
}
```

Create `packages/playbooks/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src"]
}
```

Run: `pnpm install` (this registers the workspace package).

- [ ] **Step 2: Write the failing test.** Create `packages/playbooks/test/playbooks.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  PLAYBOOK_IDS,
  PLAYBOOKS,
  DEFAULT_PLAYBOOK,
  getPlaybook,
  isPlaybookId,
} from '../src/index.js';

describe('playbooks', () => {
  it('declares the four meeting types', () => {
    expect([...PLAYBOOK_IDS]).toEqual(['incident', 'standup', 'planning', 'brainstorm']);
    expect(Object.keys(PLAYBOOKS).sort()).toEqual([...PLAYBOOK_IDS].sort());
  });

  it('keys every playbook by its own id', () => {
    for (const id of PLAYBOOK_IDS) expect(PLAYBOOKS[id].id).toBe(id);
  });

  it('gives each playbook a description the classifier can use, and notes sections', () => {
    for (const p of Object.values(PLAYBOOKS)) {
      expect(p.description.length).toBeGreaterThan(40);
      expect(p.sections.length).toBeGreaterThan(0);
      const keys = p.sections.map((s) => s.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('records decisions and action items in every type of meeting', () => {
    for (const p of Object.values(PLAYBOOKS)) {
      const keys = p.sections.map((s) => s.key);
      expect(keys).toContain('decisions');
      expect(keys).toContain('action_items');
    }
  });

  it('searches the public post-mortem corpus only in incidents', () => {
    expect(PLAYBOOKS.incident.memoryKinds).toContain('corpus');
    for (const id of ['standup', 'planning', 'brainstorm'] as const) {
      expect(PLAYBOOKS[id].memoryKinds).not.toContain('corpus');
    }
  });

  it('walks the lifecycle stepper only in incidents', () => {
    expect(PLAYBOOKS.incident.lifecycle).toBe(true);
    expect(PLAYBOOKS.planning.lifecycle).toBe(false);
  });

  it('defaults to brainstorm', () => {
    expect(DEFAULT_PLAYBOOK).toBe('brainstorm');
  });

  it('validates and looks up ids', () => {
    expect(isPlaybookId('standup')).toBe(true);
    expect(isPlaybookId('retro')).toBe(false);
    expect(getPlaybook('planning').label).toBe('Planning');
    expect(() => getPlaybook('retro')).toThrow('unknown playbook: retro');
  });
});
```

Run: `pnpm exec vitest run packages/playbooks`
Expected: FAIL, because `../src/index.js` cannot be resolved.

- [ ] **Step 3: Implement.** Create `packages/playbooks/src/types.ts`:

```ts
export const PLAYBOOK_IDS = ['incident', 'standup', 'planning', 'brainstorm'] as const;
export type PlaybookId = (typeof PLAYBOOK_IDS)[number];

/** Where the memory hub may look while this kind of meeting runs. */
export type MemoryKind = 'corpus' | 'meeting' | 'decision' | 'document';

export interface NotesSection {
  key: string;
  title: string;
  /** Tells the notes engine what belongs in this section. */
  hint: string;
}

export interface Playbook {
  id: PlaybookId;
  label: string;
  /** Read by the type classifier: what this kind of meeting sounds like. */
  description: string;
  sections: readonly NotesSection[];
  memoryKinds: readonly MemoryKind[];
  /** Whether the meeting walks the incident lifecycle stepper. */
  lifecycle: boolean;
}
```

Create `packages/playbooks/src/sections.ts`:

```ts
import type { NotesSection } from './types.js';

// Every meeting can decide things and hand out work, and memory is built from both.
export const DECISIONS: NotesSection = {
  key: 'decisions',
  title: 'Decisions',
  hint: 'What the group agreed, stated as the decision itself.',
};

export const ACTION_ITEMS: NotesSection = {
  key: 'action_items',
  title: 'Action items',
  hint: 'Who will do what, and by when if a date was said.',
};
```

Create `packages/playbooks/src/incident.ts`:

```ts
import { ACTION_ITEMS, DECISIONS } from './sections.js';
import type { Playbook } from './types.js';

export const incident: Playbook = {
  id: 'incident',
  label: 'Incident',
  description:
    'Something is broken in production right now: errors, outages, alerts, rollbacks, ' +
    'people investigating logs and dashboards under time pressure.',
  sections: [
    { key: 'impact', title: 'Impact', hint: 'Who or what is affected, and how badly.' },
    { key: 'timeline', title: 'Timeline', hint: 'What happened when, from detection onward.' },
    { key: 'hypotheses', title: 'Hypotheses', hint: 'Suspected causes, and what was checked.' },
    DECISIONS,
    ACTION_ITEMS,
  ],
  memoryKinds: ['corpus', 'meeting', 'decision', 'document'],
  lifecycle: true,
};
```

Create `packages/playbooks/src/standup.ts`:

```ts
import { ACTION_ITEMS, DECISIONS } from './sections.js';
import type { Playbook } from './types.js';

export const standup: Playbook = {
  id: 'standup',
  label: 'Standup',
  description:
    'A short round where each person says what they did, what they will do next, and ' +
    'what is blocking them.',
  sections: [
    { key: 'updates', title: 'Updates', hint: 'Per person: done, doing next.' },
    { key: 'blockers', title: 'Blockers', hint: 'What is stopping someone, and who can help.' },
    DECISIONS,
    ACTION_ITEMS,
  ],
  memoryKinds: ['meeting', 'decision'],
  lifecycle: false,
};
```

Create `packages/playbooks/src/planning.ts`:

```ts
import { ACTION_ITEMS, DECISIONS } from './sections.js';
import type { Playbook } from './types.js';

export const planning: Playbook = {
  id: 'planning',
  label: 'Planning',
  description:
    'The group weighs options and commits: scope, priorities, designs, owners and ' +
    'deadlines for upcoming work.',
  sections: [
    DECISIONS,
    ACTION_ITEMS,
    { key: 'open_questions', title: 'Open questions', hint: 'Raised and not yet answered.' },
    { key: 'discussion', title: 'Discussion', hint: 'The options considered and why.' },
  ],
  memoryKinds: ['meeting', 'decision', 'document'],
  lifecycle: false,
};
```

Create `packages/playbooks/src/brainstorm.ts`:

```ts
import { ACTION_ITEMS, DECISIONS } from './sections.js';
import type { Playbook } from './types.js';

export const brainstorm: Playbook = {
  id: 'brainstorm',
  label: 'Brainstorm',
  description:
    'Open-ended discussion: ideas, topics and opinions without a fixed structure. The ' +
    'default for any meeting that is not clearly one of the others.',
  sections: [
    { key: 'topics', title: 'Topics', hint: 'What was talked about, one line each.' },
    { key: 'ideas', title: 'Ideas', hint: 'Suggestions worth keeping, credited to who said them.' },
    DECISIONS,
    ACTION_ITEMS,
  ],
  memoryKinds: ['meeting', 'decision', 'document'],
  lifecycle: false,
};
```

Create `packages/playbooks/src/index.ts`:

```ts
import { brainstorm } from './brainstorm.js';
import { incident } from './incident.js';
import { planning } from './planning.js';
import { standup } from './standup.js';
import { PLAYBOOK_IDS, type Playbook, type PlaybookId } from './types.js';

export * from './types.js';

export const PLAYBOOKS: Readonly<Record<PlaybookId, Playbook>> = {
  incident,
  standup,
  planning,
  brainstorm,
};

export const DEFAULT_PLAYBOOK: PlaybookId = 'brainstorm';

export function isPlaybookId(value: string): value is PlaybookId {
  return (PLAYBOOK_IDS as readonly string[]).includes(value);
}

export function getPlaybook(id: string): Playbook {
  if (!isPlaybookId(id)) throw new Error(`unknown playbook: ${id}`);
  return PLAYBOOKS[id];
}
```

- [ ] **Step 4: Verify.** Run: `pnpm exec vitest run packages/playbooks` → 8 passed. Run: `pnpm --filter @clausetrace/playbooks build` → no errors.

- [ ] **Step 5: Commit.**

```bash
git add packages/playbooks pnpm-lock.yaml
git commit -m "feat(playbooks): four meeting types as data"
```

---

### Task 2: The rename

**Files:** `db/migrations/010_meetings.sql` (create), `scripts/rename-to-meeting.mjs` (create, run, delete), about 134 modified files and 7 renamed files.

**Interfaces — Produces:**
- Every `incidentId` becomes `meetingId`.
- `createIncident`/`getIncident`/`closeIncident` become `createMeeting`/`getMeeting`/`closeMeeting` (in `apps/api/src/db/meetings.ts`).
- `useIncidentStore` becomes `useMeetingStore` (`apps/web/src/store/meetingStore.ts`), and `IncidentHeader` becomes `MeetingHeader`.
- Plus every wire change listed in Global Constraints.

- [ ] **Step 1: The migration.** Create `db/migrations/010_meetings.sql`:

```sql
-- v2: the core concept is a meeting, and an incident is one kind of meeting
-- (docs/superpowers/specs/2026-10-15-team-memory-copilot-design.md §5). Foreign keys
-- and row-level-security policies follow a rename on their own: Postgres stores them
-- by object id, not by name.
alter table incidents rename to meetings;
alter policy incidents_org_isolation on meetings rename to meetings_org_isolation;

alter table transcript_segments rename column incident_id to meeting_id;
alter index transcript_segments_incident_seq_idx rename to transcript_segments_meeting_seq_idx;
alter table knowledge_docs rename column incident_id to meeting_id;
alter table entities rename column incident_id to meeting_id;
alter index entities_incident_idx rename to entities_meeting_idx;
alter table redaction_log rename column incident_id to meeting_id;
alter table postmortems rename column incident_id to meeting_id;
alter index postmortems_incident_idx rename to postmortems_meeting_idx;
-- The lifecycle ledger keeps its name: it records the incident playbook's states.
alter table incident_state_transitions rename column incident_id to meeting_id;
alter index incident_state_transitions_incident_at_idx
  rename to incident_state_transitions_meeting_at_idx;

alter table meetings
  add column type text not null default 'brainstorm'
    check (type in ('incident', 'standup', 'planning', 'brainstorm')),
  add column type_source text not null default 'ai' check (type_source in ('ai', 'user')),
  add column type_confidence real null,
  add column started_by text null,
  add column agenda jsonb null,
  add column playbook_state jsonb null;

-- Everything recorded before v2 was opened as an incident, by a person.
update meetings set type = 'incident', type_source = 'user';

update knowledge_docs
   set source_url = 'meeting://' || substring(source_url from 12)
 where source_url like 'incident://%';
```

- [ ] **Step 2: The codemod.** Create `scripts/rename-to-meeting.mjs`:

```js
// One-off codemod for v2 step 2: the core concept "incident" becomes "meeting".
// Incident-specific names (the lifecycle stepper, post-mortem prompts, the public
// corpus of past incidents) keep theirs: they describe the incident playbook, not
// the core. Usage: node scripts/rename-to-meeting.mjs [--write]
import { readdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join, relative, basename, dirname } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const WRITE = process.argv.includes('--write');

const SCOPES = [
  'apps/api/src', 'apps/api/test',
  'apps/ingest-worker/src', 'apps/ingest-worker/test',
  'apps/web/src', 'apps/web/test',
  'packages/shared/src', 'packages/shared/test',
  'packages/bus/src', 'packages/bus/test',
  'packages/nlp/src', 'packages/nlp/test',
  'e2e', 'scripts',
];
const EXTENSIONS = /\.(ts|tsx|mjs)$/;
const SKIP = [/^scripts\/rename-to-meeting\.mjs$/, /^packages\/nlp\/(src|test)\/postmortem/];

// Identifiers that name the incident playbook's lifecycle and stay as they are.
const KEEP = [
  'IncidentLifecycleState',
  'IncidentStateEventSchema',
  'IncidentStateEvent',
  'IncidentStateSchema',
  'IncidentState',
  'setIncidentState',
  'requestIncidentState',
  'incident_state_transitions',
  'incident_state',
];

const placeholder = (i) => `\u0000KEEP${i}\u0000`;

function renameText(text) {
  let out = text;
  KEEP.forEach((word, i) => {
    out = out.replace(new RegExp(`\\b${word}\\b`, 'g'), placeholder(i));
  });
  out = out
    .replace(/INCIDENT/g, 'MEETING')
    .replace(/Incident/g, 'Meeting')
    .replace(/incident/g, 'meeting');
  KEEP.forEach((word, i) => {
    out = out.replaceAll(placeholder(i), word);
  });
  return out;
}

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (EXTENSIONS.test(e.name)) yield p;
  }
}

let changed = 0;
const renamed = [];
for (const scope of SCOPES) {
  for await (const file of walk(join(ROOT, scope))) {
    const rel = relative(ROOT, file).replaceAll('\\', '/');
    if (SKIP.some((re) => re.test(rel))) continue;
    const before = await readFile(file, 'utf8');
    const after = renameText(before);
    if (after !== before) {
      changed++;
      if (WRITE) await writeFile(file, after, 'utf8');
    }
    const newName = renameText(basename(file));
    if (newName !== basename(file)) {
      renamed.push(`${rel} -> ${newName}`);
      if (WRITE) await rename(file, join(dirname(file), newName));
    }
  }
}

console.log(`${WRITE ? 'changed' : 'would change'} ${changed} files`);
for (const r of renamed) console.log(`${WRITE ? 'renamed' : 'would rename'} ${r}`);
```

- [ ] **Step 3: Dry run, then write.**

Run: `node scripts/rename-to-meeting.mjs`
Expected: about 134 files would change, and 7 would be renamed: `apps/api/src/db/incidents.ts`, `apps/api/test/db/incidents.test.ts`, `IncidentHeader.tsx` and its test, `incidentStore.ts` and its test, `scripts/seed-demo-incident.mjs`.

Run: `node scripts/rename-to-meeting.mjs --write`, then `rm scripts/rename-to-meeting.mjs`. Git history does not need a one-off script.

Run `git add -A apps packages e2e scripts`, so git records the 7 renames as renames.

- [ ] **Step 4: Restore what belongs to the incident playbook.**

1. `apps/web/src/mockup.tsx` holds the scenario text of a scripted incident. Restore these three strings:
   - `before the meeting was closed.` → `before the incident was closed.`
   - `meeting opened as SEV-1.` → `incident opened as SEV-1.`
   - `'Meeting resolved and closed.'` → `'Incident resolved and closed.'`
2. `apps/web/src/components/StateStepper.tsx`: `aria-label="Meeting state"` → `aria-label="Incident state"`. The stepper is the incident lifecycle. Make the same change in any test that queries that label (`grep -rn "Meeting state" apps/web/test`).
3. Run `grep -rn "meeting" packages/nlp/src/extractors/openai-compatible.ts`. The NER prompt now reads "meeting call transcript lines", which is correct for v2. Leave it.

- [ ] **Step 5: Build, typecheck, test.**

Run: `pnpm -r build && pnpm -r typecheck`
Expected: no errors. Any error is a reference the codemod could not see, such as a computed string. Fix it by hand toward the meeting name, unless it is on the keep list.

Run: `pnpm test`
Expected: everything passes, with the same count as before this task plus the 8 playbook tests. A test that now fails on a renamed fixture string, such as a socket event name in a mock, is fixed by renaming the fixture, never by weakening the assertion.

Run: `grep -rnE "incidentId|incident_id|/api/incidents|'incident:" apps packages e2e scripts --include=*.ts --include=*.tsx --include=*.mjs | grep -v node_modules | grep -v dist`
Expected: no output.

- [ ] **Step 6: Commit.**

```bash
git add -A db/migrations/010_meetings.sql apps packages e2e scripts
git commit -m "refactor: meeting is the core concept; incident is one kind of meeting"
```

---

### Task 3: Meetings carry their type

**Files:**
- Modify: `apps/api/src/db/meetings.ts` (`createMeeting`, `getMeeting`, `MeetingRow`)
- Modify: `apps/api/src/server.ts` (`CreateMeetingSchema`)
- Modify: `apps/api/package.json` (dependency on `@clausetrace/playbooks`)
- Modify: `scripts/demo.mjs`, `scripts/seed-demo-meeting.mjs`
- Test: `apps/api/test/db/meetings.test.ts`, `apps/api/test/server.test.ts`

**Interfaces — Produces:**

```ts
createMeeting(pool, input: { orgId: string; title: string; severity: string; channelId?: string | null; type?: PlaybookId }): Promise<string>
// type given → type_source 'user'; omitted → 'brainstorm' with type_source 'ai' (the classifier, step 3, will set it)
interface MeetingRow { /* existing fields */ type: PlaybookId; typeSource: 'ai' | 'user' }
// POST /api/meetings accepts optional `type` (one of PLAYBOOK_IDS); 400 on anything else
```

- [ ] **Step 1: Failing DB tests.** Append to `apps/api/test/db/meetings.test.ts`. Reuse that file's existing pool and org setup, under whatever names it already uses:

```ts
it('records a type given at creation as chosen by a user', async () => {
  const id = await createMeeting(pool, { orgId, title: 'Sprint planning', severity: 'SEV-3', type: 'planning' });
  const row = await getMeeting(pool, id);
  expect(row?.type).toBe('planning');
  expect(row?.typeSource).toBe('user');
});

it('leaves an untyped meeting as brainstorm for the classifier to decide', async () => {
  const id = await createMeeting(pool, { orgId, title: 'Untitled', severity: 'SEV-3' });
  const row = await getMeeting(pool, id);
  expect(row?.type).toBe('brainstorm');
  expect(row?.typeSource).toBe('ai');
});

it('rejects a type no playbook declares', async () => {
  await expect(
    pool.query(`insert into meetings (org_id, title, type) values ($1, 'x', 'retro')`, [orgId]),
  ).rejects.toThrow();
});
```

Run: `pnpm exec vitest run apps/api/test/db/meetings.test.ts`
Expected: the first two FAIL. `type` is ignored, and `getMeeting` does not return `type` or `typeSource`. The third passes already, because of the migration's check constraint.

- [ ] **Step 2: Implement in `apps/api/src/db/meetings.ts`.** Add `import type { PlaybookId } from '@clausetrace/playbooks';`. Add `type: PlaybookId; typeSource: 'ai' | 'user';` to `MeetingRow`.

`createMeeting`:

```ts
export async function createMeeting(
  pool: Pool,
  input: {
    orgId: string;
    title: string;
    severity: string;
    channelId?: string | null;
    type?: PlaybookId;
  },
): Promise<string> {
  // A type given up front was chosen by a person; without one the column defaults
  // stand, and the classifier decides once it has heard the meeting.
  const { rows } = await pool.query<{ id: string }>(
    input.type === undefined
      ? `insert into meetings (org_id, title, severity, channel_id)
         values ($1,$2,$3,$4) returning id`
      : `insert into meetings (org_id, title, severity, channel_id, type, type_source)
         values ($1,$2,$3,$4,$5,'user') returning id`,
    input.type === undefined
      ? [input.orgId, input.title, input.severity, input.channelId ?? null]
      : [input.orgId, input.title, input.severity, input.channelId ?? null, input.type],
  );
  return rows[0]!.id;
}
```

In `getMeeting`, add `type, type_source` to the select list and `type: r.type, typeSource: r.type_source,` to the mapped object. Add `"@clausetrace/playbooks": "workspace:*"` to `apps/api/package.json` dependencies, then run `pnpm install`.

Run: `pnpm exec vitest run apps/api/test/db/meetings.test.ts` → all pass.

- [ ] **Step 3: Failing API test.** In `apps/api/test/server.test.ts`, find the existing `POST /api/meetings` test and copy its request setup (`supertest` or `fetch`, whichever the file uses). Add:
  - A request with `type: 'standup'` returns 201, and a following `GET /api/meetings/:id` returns `type: 'standup'`.
  - A request with `type: 'retro'` returns 400 `{ error: 'invalid_body' }`.

Run it → FAIL.

- [ ] **Step 4: Implement in `apps/api/src/server.ts`.** Add `import { PLAYBOOK_IDS } from '@clausetrace/playbooks';`, and add this field to `CreateMeetingSchema`:

```ts
  type: z.enum(PLAYBOOK_IDS).optional(),
```

`createMeeting(pool, { ...parsed.data, orgId })` already passes it through. When `type` is undefined, drop the key so `exactOptionalPropertyTypes` (if enabled) accepts it: `...(parsed.data.type === undefined ? {} : { type: parsed.data.type })`.

Run: `pnpm -r build && pnpm exec vitest run apps/api` → all pass.

- [ ] **Step 5: The demo stays an incident.** In `scripts/demo.mjs` and `scripts/seed-demo-meeting.mjs`, add `type: 'incident',` to each `createMeeting(pool, { … })` call.

Run: `pnpm test` → all pass.

- [ ] **Step 6: Commit.**

```bash
git add apps/api scripts/demo.mjs scripts/seed-demo-meeting.mjs pnpm-lock.yaml
git commit -m "feat(api): meetings carry their type; the demo opens an incident"
```

---

### Task 4: Words people read

**Files:**
- Modify: `apps/web/src/panels/MatchesPanel.tsx`, `apps/web/src/SearchApp.tsx` (and any web test asserting their copy)
- Modify: `docs/demo.md`, `docs/discord-live.md`, `README.md`

- [ ] **Step 1: Dashboard copy.** After the codemod, these strings read "meeting" where they mean memory. Set them to:

| File | Codemod output | Set to |
|---|---|---|
| MatchesPanel.tsx | `'your own meeting history'` | `"your team's own history"` |
| MatchesPanel.tsx | `subtitle="retrieved from meeting memory"` | `subtitle="retrieved from team memory"` |
| MatchesPanel.tsx | `"No similar meetings yet — matches appear on their own as the call names error codes, services and symptoms."` | `"Nothing from memory yet — matches appear on their own as the call names services, errors and topics."` |
| SearchApp.tsx | `Meeting knowledge base` | `Team memory` |
| SearchApp.tsx | `aria-label="Search meetings"` | `aria-label="Search memory"` |

Run: `grep -rn "No similar meetings\|meeting memory\|Meeting knowledge base\|Search meetings\|own meeting history" apps/web/test`, and update each hit to the new copy.

Run: `pnpm exec vitest run apps/web` → all pass.

- [ ] **Step 2: Docs.**
  - In `docs/demo.md` and `docs/discord-live.md`, replace `?incident=` with `?meeting=`, `INCIDENT_ID` with `MEETING_ID`, `/api/incidents` with `/api/meetings`, and `seed-demo-incident` with `seed-demo-meeting`. Check with `grep -n "incident" docs/demo.md docs/discord-live.md`, and keep prose that is about the incident demo scenario.
  - In `README.md`, replace the stale status paragraph (`> **Status:** …`) with:

```markdown
> **Status:** v2 in progress — ClauseTrace is becoming a team memory copilot for any
> meeting (spec: [2026-10-15 design](docs/superpowers/specs/2026-10-15-team-memory-copilot-design.md)).
> Done: live Discord with `/clausetrace join|end` (step 1), meetings as the core concept
> with four playbooks — incident, standup, planning, brainstorm (step 2).
```

- [ ] **Step 3: Full verification.** Run: `pnpm -r build && pnpm -r typecheck && pnpm test` → all pass.

- [ ] **Step 4: Commit.**

```bash
git add apps/web docs/demo.md docs/discord-live.md README.md
git commit -m "docs: words that describe team memory, and the v2 status"
```

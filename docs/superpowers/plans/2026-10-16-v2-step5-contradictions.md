# v2 Step 5 — Contradiction Detection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a meeting decides something that conflicts with, or revises, a decision the team made earlier, the room sees a ⚠ card. The card names the earlier decision, when it was made and why the two conflict.

**Architecture:**
- **Checker:** a per-meeting `ContradictionChecker` receives each `notes:update`. For each decision bullet it has not checked before, it searches the team's `DECISION` memory (scoped to the org, excluding this meeting) for the 3 nearest. One model call labels each pair `contradicts`, `updates` or `consistent`, with a one-sentence reason.
- **Event:** non-consistent pairs become `memory:contradiction` events.
- **Reconnect:** the api keeps the meeting's contradictions in memory (like `lastMatches`), so a reconnecting client gets them back in the snapshot.
- **Dashboard:** contradiction cards appear at the top of the memory column.

**Tech Stack:** TypeScript, zod, React, vitest.

**Spec:** §3 Tier 1 (contradiction detection), §4.1 (contradiction checker), §6 step 6, §7 (memory card kind `contradiction`), §10 (evaluated in the evaluation step).

## Global Constraints

- **Inputs:**
  - Only bullets in a playbook's `decisions` section are checked.
  - Each distinct decision text is checked once per meeting.
  - Candidates are the top 3 `DECISION` memories in the org, excluding the current meeting.
  - A decision with no candidates makes no model call.
- **Relations:**
  - `contradicts`: both cannot be true.
  - `updates`: the new decision revises or replaces the earlier one.
  - `consistent`: anything else. Only `contradicts` and `updates` are emitted.
- **Failure:** a failed model call is reported through `onError`, and that decision is checked again on the next notes update. A checker failure never affects notes or transcript.
- **Deferred:**
  - posting contradictions to Discord (the api has no Discord client; the worker would need a new channel);
  - marking `superseded_by` on `updates`;
  - measuring precision and recall (the evaluation step).
- Run tests from the repo root with `pnpm db:up`, and run `pnpm -r build` before cross-package runs.

## File map

| File | Status | Responsibility |
|---|---|---|
| `packages/shared/src/events.ts` (+ test) | modify | `memory:contradiction` event |
| `apps/web/src/store/meetingStore.ts` (+ test), `socket/client.ts` | modify | reducer and listener |
| `apps/api/src/pipeline/contradict.ts` + `test/pipeline/contradict.test.ts` | create | the checker |
| `apps/api/src/socket/gateway.ts`, `db/snapshot.ts`, `index.ts` (+ gateway test) | modify | wiring and reconnect |
| `apps/web/src/panels/Contradictions.tsx` (+ test), `App.tsx` | create/modify | the cards |

---

### Task 1: The contradiction event

**Interfaces — Produces:**

```ts
ContradictionEvent {
  type: 'memory:contradiction'; meetingId; seq;
  decision: string; segmentIds: string[];          // the new decision, cited
  relation: 'contradicts' | 'updates';
  reason: string;
  previous: { docId: string; title: string; date: string; meetingId: string | null };
}
// web store: contradictions: ContradictionEvent[] (deduplicated by decision + previous.docId)
```

- [ ] **Step 1: Failing tests.**
  - `events.test.ts`: `ServerEventSchema` accepts a full `memory:contradiction` event, and rejects one with `relation: 'consistent'`.
  - `meetingStore.test.ts`: applying the same contradiction twice keeps one; a second one with a different `previous.docId` adds it.
- [ ] **Step 2: Implement.** In `events.ts`:

```ts
/**
 * A decision this meeting made that conflicts with, or revises, one the team made
 * before. Consistent pairs are never sent: a card that says "this agrees" is noise.
 */
export const ContradictionEventSchema = z.object({
  type: z.literal('memory:contradiction'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  decision: z.string().min(1),
  segmentIds: z.array(z.string().min(1)),
  relation: z.enum(['contradicts', 'updates']),
  reason: z.string().min(1),
  previous: z.object({
    docId: z.string().min(1),
    title: z.string(),
    date: z.string(),
    meetingId: z.string().nullable(),
  }),
});
export type ContradictionEvent = z.infer<typeof ContradictionEventSchema>;
```

Add it to the union. In the web store:
- add `contradictions: ContradictionEvent[]` (initially `[]`);
- add the case:

```ts
    case 'memory:contradiction':
      // Re-sent on every resync; the pair is what identifies it.
      return state.contradictions.some(
        (c) => c.decision === event.decision && c.previous.docId === event.previous.docId,
      )
        ? { ...state, lastSeq }
        : { ...state, contradictions: [...state.contradictions, event], lastSeq };
```

- register `'memory:contradiction'` in `socket/client.ts`.

- [ ] **Step 3: Verify and commit** `feat(shared): the contradiction event, and the dashboard reducer for it`.

---

### Task 2: The checker

**Files:** create `apps/api/src/pipeline/contradict.ts` and `apps/api/test/pipeline/contradict.test.ts`.

**Interfaces — Produces:**

```ts
export interface ContradictionCheckerDeps {
  meetingId: string;
  llm: Llm;
  /** The team's nearest earlier decisions to this text (scoped by the caller). */
  similarDecisions: (text: string) => Promise<Match[]>;
  emit: (event: ContradictionEvent) => void;
  now?: () => number;
  onError?: (err: unknown) => void;
}
export interface ContradictionChecker { check(notes: MeetingNotes): Promise<void> }
export function createContradictionChecker(deps: ContradictionCheckerDeps): ContradictionChecker;
```

- [ ] **Step 1: Failing tests** `apps/api/test/pipeline/contradict.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import type { ContradictionEvent } from '@clausetrace/shared';
import type { Match } from '../../src/retrieval/search.js';
import { createContradictionChecker } from '../../src/pipeline/contradict.js';

const ID = '3f8a1c2e-0000-4000-8000-000000000501';
const earlier = (docId: string, title: string): Match => ({
  docId, title, resolution: title, rootCause: '', context: 'Decided in "Auth planning"',
  source: 'DECISION', sourceUrl: null, meetingId: 'm-old', createdAt: '2026-10-03T09:00:00.000Z',
  score: 0.03, signals: { entity: null, lexical: 0.01, semantic: 0.02 },
});
const notes = (...decisions: string[]) => ({
  decisions: decisions.map((text, i) => ({ text, segmentIds: [`s${i + 1}`] })),
});

function setup(llm: FakeLlm, similar: Match[]) {
  const events: ContradictionEvent[] = [];
  const asked: string[] = [];
  const errors: unknown[] = [];
  const checker = createContradictionChecker({
    meetingId: ID,
    llm,
    similarDecisions: async (text) => (asked.push(text), similar),
    emit: (e) => events.push(e),
    onError: (e) => errors.push(e),
  });
  return { checker, events, asked, errors };
}

describe('contradiction checker', () => {
  it('flags a decision that contradicts one the team made before, with the reason', async () => {
    const llm = new FakeLlm().reply('contradict', {
      verdicts: [{ n: 1, relation: 'contradicts', reason: 'Sessions were to live in Redis, not Postgres.' }],
    });
    const { checker, events } = setup(llm, [earlier('d1', 'Sessions live in Redis with a one hour expiry')]);
    await checker.check(notes('Store sessions in Postgres'));
    expect(events).toEqual([
      expect.objectContaining({
        type: 'memory:contradiction',
        meetingId: ID,
        decision: 'Store sessions in Postgres',
        segmentIds: ['s1'],
        relation: 'contradicts',
        reason: 'Sessions were to live in Redis, not Postgres.',
        previous: { docId: 'd1', title: 'Sessions live in Redis with a one hour expiry', date: '2026-10-03', meetingId: 'm-old' },
      }),
    ]);
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain('[1] Sessions live in Redis with a one hour expiry (2026-10-03)');
  });

  it('says nothing about a decision that agrees with memory', async () => {
    const llm = new FakeLlm().reply('contradict', { verdicts: [{ n: 1, relation: 'consistent', reason: 'Same choice.' }] });
    const { checker, events } = setup(llm, [earlier('d1', 'Sessions live in Redis')]);
    await checker.check(notes('Keep sessions in Redis'));
    expect(events).toEqual([]);
  });

  it('reports a revision as an update', async () => {
    const llm = new FakeLlm().reply('contradict', { verdicts: [{ n: 1, relation: 'updates', reason: 'Expiry moves from one hour to one day.' }] });
    const { checker, events } = setup(llm, [earlier('d1', 'Sessions expire after one hour')]);
    await checker.check(notes('Sessions now expire after one day'));
    expect(events[0]!.relation).toBe('updates');
  });

  it('checks each decision once, however many notes updates repeat it', async () => {
    const llm = new FakeLlm().reply('contradict', { verdicts: [] });
    const { checker, asked } = setup(llm, [earlier('d1', 'x')]);
    await checker.check(notes('Store sessions in Postgres'));
    await checker.check(notes('Store sessions in Postgres'));
    expect(asked).toEqual(['Store sessions in Postgres']);
  });

  it('makes no model call when memory holds nothing similar', async () => {
    const llm = new FakeLlm();
    const { checker } = setup(llm, []);
    await checker.check(notes('Store sessions in Postgres'));
    expect(llm.calls).toHaveLength(0);
  });

  it('ignores a verdict about a source it was not given', async () => {
    const llm = new FakeLlm().reply('contradict', { verdicts: [{ n: 4, relation: 'contradicts', reason: 'r' }] });
    const { checker, events } = setup(llm, [earlier('d1', 'x')]);
    await checker.check(notes('y'));
    expect(events).toEqual([]);
  });

  it('tries a decision again on the next update after a failure', async () => {
    const llm = new FakeLlm().reply('contradict', new Error('down'), {
      verdicts: [{ n: 1, relation: 'contradicts', reason: 'r' }],
    });
    const { checker, events, errors } = setup(llm, [earlier('d1', 'x')]);
    await checker.check(notes('y'));
    expect(errors).toHaveLength(1);
    await checker.check(notes('y'));
    expect(events).toHaveLength(1);
  });
});
```

Run → FAIL.

- [ ] **Step 2: Implement** `apps/api/src/pipeline/contradict.ts`:

```ts
import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import type { ContradictionEvent, MeetingNotes } from '@clausetrace/shared';
import type { Match } from '../retrieval/search.js';

export interface ContradictionCheckerDeps {
  meetingId: string;
  llm: Llm;
  /** The team's nearest earlier decisions to this text, scoped by the caller. */
  similarDecisions: (text: string) => Promise<Match[]>;
  emit: (event: ContradictionEvent) => void;
  now?: () => number;
  onError?: (err: unknown) => void;
}

export interface ContradictionChecker {
  check(notes: MeetingNotes): Promise<void>;
}

const VerdictSchema = z.object({
  verdicts: z.array(
    z.object({
      n: z.number().int(),
      relation: z.enum(['contradicts', 'updates', 'consistent']),
      reason: z.string().min(1),
    }),
  ),
});

const SYSTEM_PROMPT = [
  "You compare a decision a team just made with decisions it made before.",
  'For each numbered earlier decision, say whether the new one:',
  '- contradicts it (both cannot be true at once),',
  '- updates it (revises or replaces it on purpose), or',
  '- is consistent with it (agrees, or is about something else).',
  'Judge only what the texts say. Reply with JSON: {"verdicts": [{"n", "relation", "reason"}]}, one short reason each.',
].join('\n');

export function createContradictionChecker(deps: ContradictionCheckerDeps): ContradictionChecker {
  const now = deps.now ?? Date.now;
  const checked = new Set<string>();

  async function checkOne(decision: { text: string; segmentIds: string[] }): Promise<void> {
    const candidates = (await deps.similarDecisions(decision.text)).slice(0, 3);
    if (candidates.length === 0) return;

    const earlier = candidates
      .map((m, i) => `[${i + 1}] ${m.title} (${m.createdAt.slice(0, 10)})`)
      .join('\n');
    const { value } = await completeJson(
      deps.llm,
      {
        tag: 'contradict',
        maxTokens: 400,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `New decision: ${decision.text}\n\nEarlier decisions:\n${earlier}` },
        ],
      },
      VerdictSchema,
    );

    for (const v of value.verdicts) {
      const previous = candidates[v.n - 1];
      // A verdict about a source the model was not shown is not evidence of anything.
      if (previous === undefined || v.relation === 'consistent') continue;
      deps.emit({
        type: 'memory:contradiction',
        meetingId: deps.meetingId,
        seq: `${now()}-0`,
        decision: decision.text,
        segmentIds: decision.segmentIds,
        relation: v.relation,
        reason: v.reason,
        previous: {
          docId: previous.docId,
          title: previous.title,
          date: previous.createdAt.slice(0, 10),
          meetingId: previous.meetingId,
        },
      });
    }
  }

  return {
    async check(notes) {
      for (const decision of notes.decisions ?? []) {
        if (checked.has(decision.text)) continue;
        // Marked before the call so a slow check is not started twice by the next
        // update, and unmarked on failure so the next update tries it again.
        checked.add(decision.text);
        try {
          await checkOne(decision);
        } catch (err: unknown) {
          checked.delete(decision.text);
          deps.onError?.(err);
        }
      }
    },
  };
}
```

Run → 7 passed. **Commit** `feat(api): flag decisions that contradict or revise what the team decided before`.

---

### Task 3: Wiring and reconnect

**Files:** `apps/api/src/socket/gateway.ts`, `apps/api/src/db/snapshot.ts`, `apps/api/src/index.ts`, `apps/api/test/socket/gateway.test.ts`, `apps/api/test/db/snapshot.test.ts`.

**Interfaces — Produces:**
- `MeetingSnapshot` gains `contradictions: ContradictionEvent[]`.
- `meetingSnapshot(pool, meetingId, lastMatches, contradictions = [])`.

- [ ] **Step 1: Gateway test.** In `gateway.test.ts`, add `contradictions: []` to every `MeetingSnapshot` literal. In "resync restores the room", add one contradiction to the snapshot and `'memory:contradiction'` to the listened channels. Assert it arrives after `match:historical` and before `transcript:segment`. Run → FAIL.
- [ ] **Step 2: Implement.**
  - **`gateway.ts`:** add the field, and after the matches emit: `for (const c of snapshot?.contradictions ?? []) socket.emit('memory:contradiction', c);`.
  - **`snapshot.ts`:**
    - add a fourth parameter, `contradictions: ContradictionEvent[] = []`;
    - include it in both returns (`[]` in the early one);
    - update the empty-snapshot expectation in `snapshot.test.ts`.
  - **`index.ts`:**

```ts
/** Per meeting, like lastMatches: what a reconnecting client needs, not persisted. */
const contradictions = new Map<string, ContradictionEvent[]>();
const checkers = new Map<string, ContradictionChecker>();
```

In `broadcast`, record contradictions:

```ts
  if (event.type === 'memory:contradiction') {
    contradictions.set(event.meetingId, [...(contradictions.get(event.meetingId) ?? []), event]);
  }
```

In `consume`, when `llm !== null`, create a checker:

```ts
    checkers.set(
      meetingId,
      createContradictionChecker({
        meetingId,
        llm,
        similarDecisions: async (text) => {
          const meeting = await getMeeting(pool, meetingId);
          if (meeting === null) return [];
          return search(
            { pool, embedder },
            {
              situationText: text,
              entities: [],
              limit: 3,
              scope: { orgId: meeting.orgId, excludeMeetingId: meetingId, sources: ['DECISION'] },
            },
          );
        },
        emit: broadcast,
        onError: (err) => console.error(JSON.stringify({ msg: 'contradiction check failed', meetingId }), err),
      }),
    );
```

Set the notes engine's `emit` to:

```ts
          emit: (event) => {
            broadcast(event);
            void checkers.get(meetingId)?.check(event.notes);
          },
```

- In the gateway `snapshot` dep: `meetingSnapshot(pool, meetingId, lastMatches.get(meetingId) ?? null, contradictions.get(meetingId) ?? [])`.
- In `onMeetingClosed`, add `checkers.delete(meetingId);`.

- [ ] **Step 3: Verify** with `pnpm -r build && pnpm -r typecheck && pnpm test`, then **commit** `feat(api): contradiction checks run on every new decision, and survive a reconnect`.

---

### Task 4: The cards

**Files:** create `apps/web/src/panels/Contradictions.tsx` and `apps/web/test/Contradictions.test.tsx`; modify `apps/web/src/App.tsx`.

- [ ] **Step 1: Failing test:**

```tsx
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Contradictions } from '../src/panels/Contradictions.js';
import { useMeetingStore, emptyState } from '../src/store/meetingStore.js';

const event = (relation: 'contradicts' | 'updates') => ({
  type: 'memory:contradiction' as const,
  meetingId: '3f8a1c2e-0000-4000-8000-000000000501',
  seq: '1-0',
  decision: 'Store sessions in Postgres',
  segmentIds: ['s1'],
  relation,
  reason: 'Sessions were to live in Redis.',
  previous: { docId: 'd1', title: 'Sessions live in Redis', date: '2026-10-03', meetingId: 'm-old' },
});

beforeEach(() => useMeetingStore.setState(emptyState()));

describe('Contradictions', () => {
  it('warns that a decision contradicts an earlier one, saying which and why', () => {
    useMeetingStore.setState({ contradictions: [event('contradicts')] });
    render(<Contradictions />);
    expect(screen.getByRole('alert')).toHaveTextContent('Contradicts a decision from 2026-10-03');
    expect(screen.getByText('Store sessions in Postgres')).toBeInTheDocument();
    expect(screen.getByText('Sessions live in Redis')).toBeInTheDocument();
    expect(screen.getByText('Sessions were to live in Redis.')).toBeInTheDocument();
  });

  it('calls a revision an update, not a contradiction', () => {
    useMeetingStore.setState({ contradictions: [event('updates')] });
    render(<Contradictions />);
    expect(screen.getByRole('alert')).toHaveTextContent('Updates a decision from 2026-10-03');
  });

  it('renders nothing when there is nothing to flag', () => {
    const { container } = render(<Contradictions />);
    expect(container).toBeEmptyDOMElement();
  });
});
```

- [ ] **Step 2: Implement** `Contradictions.tsx`:

```tsx
import type { JSX } from 'react';
import { useMeetingStore } from '../store/meetingStore.js';

/**
 * The product's sharpest moment: the room is about to decide against itself. Shown
 * above everything else in the memory column, and as an alert, because it should
 * interrupt.
 */
export function Contradictions(): JSX.Element | null {
  const items = useMeetingStore((s) => s.contradictions);
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {items.map((c) => (
        <article
          key={`${c.decision}|${c.previous.docId}`}
          role="alert"
          className={`flex flex-col gap-1.5 rounded border px-4 py-3 ${
            c.relation === 'contradicts' ? 'border-signal-bad/60 bg-signal-bad/10' : 'border-signal-warn/60 bg-signal-warn/10'
          }`}
        >
          <span className="font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-bright">
            ⚠ {c.relation === 'contradicts' ? 'Contradicts' : 'Updates'} a decision from {c.previous.date}
          </span>
          <p className="text-[14px] text-fg-bright">{c.decision}</p>
          <p className="text-[12px] text-fg-mid">
            Earlier: <span>{c.previous.title}</span>
          </p>
          <p className="text-[12px] text-fg-faint">{c.reason}</p>
        </article>
      ))}
    </div>
  );
}
```

Before using the colour tokens, check that `signal-bad` and `signal-warn` exist in `tailwind.config.js`.

In `App.tsx`, render `<Contradictions />` first in the memory column, above `AskBox`. It does not depend on `orgId`.

- [ ] **Step 3: Verify.** Run `pnpm -r build && pnpm -r typecheck && pnpm test`, then e2e on a fresh database → 6 passed.
- [ ] **Step 4: Commit** `feat(web): a decision that contradicts memory interrupts the room`.

## Manual check (needs a Groq key)

1. Hold a planning meeting that decides "sessions live in Redis", and close it.
2. In a second planning meeting, decide "store sessions in Postgres".

Within one notes update of the decision being noted (about 30 s), a red **Contradicts a decision from <date>** card appears, naming the Redis decision.

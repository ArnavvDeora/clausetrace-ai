# v2 step 8: pre-meeting brief and agenda tracking

**Goal.** Before a meeting, the team knows where it left off. During the meeting, the room can see which agenda items have been covered.

## What the user sees

- **In Discord, before a call:** `/clausetrace brief [topic]`. The bot answers with a short brief:
  - what the team decided recently about the topic;
  - what's still open: action items, plus questions nobody answered;
  - what last meeting's agenda didn't get to;
  - a suggested agenda.

  Every point cites the meeting it came from.
- **`/clausetrace join title:… agenda:"a; b; c"`** starts a meeting with an agenda.
- **On the dashboard,** once a meeting opens:
  - A **Brief** card appears, built from the meeting's title. "Use as agenda" adopts its suggested agenda when the meeting has none.
  - An **Agenda** checklist appears above the notes. Each item shows ○ not started, ◐ discussed or ● decided, and clicking it lights up the lines that covered it. People can add or remove items.
- **At close,** items still not started carry into the next brief as "not covered last time".

## Design

- **`pipeline/brief.ts`:** `createBriefer({ llm, gather })` → `brief({ orgId, topic, excludeMeetingId? })`.
  - **`gather` collects the numbered sources:**
    - the last 5 closed meetings' summaries;
    - the top 5 earlier decisions retrieved for the topic;
    - open action items;
    - open questions from recent meetings (the latest notes' `open_questions` section);
    - agenda items still `pending` at a recent meeting's close.
  - **The model** writes `{ headline, points: [{ text, sources }], openQuestions, suggestedAgenda }` from those sources only. Citations it invents are dropped.
  - **No model:** a template brief that lists the sources.
  - **No memory at all:** `headline: "Nothing earlier on this yet"` with an empty brief, and no model call.
- **Storage.** Migration `013_brief_agenda.sql` adds a `meeting_briefs` table (`meeting_id` pk, brief jsonb, generated_by, generated_at, with RLS). `meetings.agenda` (jsonb, from 010) holds `[{ text, status, segmentIds }]`.
- **Agenda in the notes call.**
  - The notes engine gets `agenda()`: it reads the items, sends them in the prompt, and reads back an optional `agenda: [{ n, status, segmentIds }]`.
  - **Status only moves forward:** pending → discussed → decided.
  - **Citation guard:** a status change must cite real lines, or it doesn't happen.
  - Saves `meetings.agenda` and emits `agenda:update`.
- **Events.** `brief:ready` and `agenda:update`, both included in the reconnect snapshot.
- **API.**
  - `POST /api/brief { topic }` (the org comes from the token).
  - `GET /api/meetings/:id/brief`.
  - `PUT /api/meetings/:id/agenda { items: string[] }`: keeps the status of items whose text is unchanged.
  - `POST /api/meetings` accepts `agenda?: string[]`.
- **When the brief is made.** `onMeetingOpened` generates it in the background, saves it, and emits `brief:ready`.
- **Worker.**
  - New `brief` subcommand with a `topic` option.
  - New `agenda` option on `join`.
  - The join reply lists the agenda when one is given.

## Tasks

1. Migration 013, plus `db/briefs.ts` (save/read brief, read/write agenda) and the gather queries.
2. `pipeline/brief.ts`, tested with FakeLlm: invented citations dropped, the template fallback, the empty-memory brief, carried-over agenda items.
3. Agenda in the notes engine (forward-only, guarded), the shared event schemas, the snapshot.
4. API routes, plus brief-on-open wiring, with auth/tenant tests.
5. Worker: `brief` command, the `agenda` option, and the reply text.
6. Web:
   - BriefCard, with "Use as agenda";
   - AgendaPanel, with statuses, click-to-highlight and edit;
   - store handlers.
7. Verify:
   - the full suite;
   - e2e;
   - a live Groq run with a meeting that has an agenda (statuses move, the next brief shows what was missed).

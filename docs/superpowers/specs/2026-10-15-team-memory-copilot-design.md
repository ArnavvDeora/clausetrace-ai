# ClauseTrace AI v2 — Team Memory Copilot: Design

**Date:** 2026-10-15
**Status:** Approved design, pending implementation plans
**Supersedes (in scope):** the incident-only framing of `2026-08-09-clausetrace-design.md`. That spec stays authoritative for every component this document does not change: ingestion, the Redis stream, entity extraction, hybrid retrieval and reconnect replay.

## 1. Why this change

The last evaluation raised three problems:
1. The demo was unconvincing. It was a 12-second replay with 5 transcript lines, not a live call.
2. The problem wasn't clear, because it was framed narrowly as an "incident war room".
3. There wasn't enough AI. Nothing reasoned about the conversation while it was happening.

v2 makes ClauseTrace a **team memory copilot**:
- It joins any Discord voice call and takes live notes.
- While the team talks, it brings up the team's own past decisions, open commitments and related incidents.
- It flags contradictions with earlier decisions.
- It answers questions about past meetings, with citations.
- It writes every closed meeting back into memory.

Incidents become one meeting type among several.

**Contribution claim:** *query-free, in-meeting retrieval over a team's own history, with a closed write-back loop.* The copilot surfaces relevant past decisions, commitments and incidents without anyone asking, and each meeting it closes makes the next one better informed.

Generic meeting notetakers (Otter, Fireflies, Zoom AI) summarise each meeting on its own. The differentiators here are live cross-meeting memory and contradiction detection.

## 2. Decisions

| # | Decision | Choice |
|---|---|---|
| D1 | Product identity | Team memory copilot (not a generic notetaker, not a voice assistant) |
| D2 | Surfaces | Live dashboard (projected) **and** Discord (slash commands + posts) |
| D3 | Meeting types | incident, standup, planning, brainstorm, each defined as a playbook |
| D4 | Type selection | AI classifies after about 60 s and shows its confidence; anyone can override it |
| D5 | Memory sources | own past meetings, decisions, open action items, the public post-mortem corpus, uploaded docs |
| D6 | Q&A | Text only: `/ask` in Discord and an Ask box on the dashboard. Answers cite their sources. No voice wake word. |
| D7 | Architecture | Generalise the core to `meeting`; per-type behaviour lives in playbooks (Approach A) |
| D8 | Writes by the agent | Every external write (issue, card, mark-done) needs a human click to confirm |
| D9 | Team | One developer working with Claude, so delivery is sequential, one sub-project at a time |

## 3. Scope tiers

- **Tier 1 (must work live in the demo):**
  - live Discord with slash commands
  - playbooks and the type classifier
  - LLM router
  - rolling live notes, decisions and action items
  - memory hub and memory cards
  - open action items shown at the start of the call
  - Q&A
  - summary and write-back
  - contradiction detection
  - dashboard redesign
  - replay fallback demo
- **Tier 2 (planned):**
  - pre-meeting brief
  - unanswered-question tracker
  - tool-using agent (GitHub and Trello)
  - meeting analytics
  - live agenda tracking
- **Tier 3 (if time allows):**
  - knowledge graph view
  - Hinglish/multilingual ASR, with WER measured
  - document upload

**Out of scope:** voice responses from the bot, wake words, platforms other than Discord, calendar integration, mobile apps.

## 4. Architecture

```
 Discord voice ──► ingest-worker ──► Redis Stream ──► api ──► Socket.io ──► dashboard
   ▲  per-speaker    (Deepgram, keepalive,               │
   │  PCM             reconnect)                          │
   └── discord bot ◄──────────────────────────────────────┤
       slash commands + posts                             ▼
                                   notes engine · type classifier · memory hub
                                   Q&A · contradiction checker · summariser · agent
                                               │
                                   LLM router (Groq → fallback provider → Ollama)
                                               ▼
                                   Postgres + pgvector
```

### 4.1 Units

| Unit | Location | Responsibility | Depends on |
|---|---|---|---|
| Playbooks | `packages/playbooks` | One module per meeting type, each declaring: `id`, `description` (used by the classifier), the notes JSON schema, notes and summary prompts, memory sources to search, dashboard sections, and optional `playbook_state` (e.g. severity and lifecycle for incidents). | nothing |
| LLM router | `packages/llm` | One `complete({messages, schema?, tools?})` interface. Per-call timeout (8 s), retry with backoff that respects `retry-after` on 429s, ordered provider fallback, a per-meeting token budget, and a `degraded` event. | provider SDKs / HTTP |
| Type classifier | `packages/nlp/classify` | First ~60 s of transcript plus playbook descriptions → `{type, confidence, reason}`. Re-runs once at 3 min if confidence is below 0.7. Never overrides a type the user set. | llm, playbooks |
| Notes engine | `apps/api/src/pipeline/notes` | Every 30 s, or after 8 new final segments, combines the previous notes with the new segments to produce updated notes in the playbook schema. Bullets cite `segment_ids`, and bullets without citations are dropped. Also emits `decisions[]`, `action_items[]` and `questions[]`. | llm, playbooks |
| Memory hub | `apps/api/src/memory` | Wraps the existing three-signal hybrid search, adds `kind` filters per playbook, a cross-encoder reranker over the top 20, and a novelty filter (no card repeats within a meeting). Handles write-back on close. | retrieval, embed |
| Contradiction checker | `apps/api/src/pipeline/contradict` | For each new decision or claim, retrieves the top 3 stored decisions, then asks the LLM to label each pair `contradicts`, `updates` or `consistent`, with a reason. | memory hub, llm |
| Q&A | `apps/api/src/qa` | Retrieve, then answer using only those sources, with citations (meeting, date, quote). Answers "I don't know" when the top score is below a threshold. | memory hub, llm |
| Summariser | `packages/nlp/summary` (generalises `postmortem/`) | On `end`, produces the playbook's summary as JSON and markdown. Falls back to a template. | llm, playbooks |
| Discord bot | `apps/ingest-worker/src/bot` | Slash commands, voice join/rejoin, rate-limited posting queue, rich embeds with buttons. | discord.js |
| Agent (Tier 2) | `apps/api/src/agent` | Tool-calling loop with tools `create_github_issue`, `create_trello_card`, `search_memory` and `mark_action_done`. Writes are proposed first and run only after confirmation. | llm, integrations |
| Analytics (Tier 2) | `apps/api/src/analytics` | Talk time, interruptions, topic durations, per-meeting counts, all computed from segment timings without an LLM. | db |
| Agenda tracker (Tier 2) | `apps/api/src/pipeline/agenda` | On each notes update, maps the recent transcript to agenda items (not started, in progress, covered) and flags off-topic or over-time. | llm |
| Brief (Tier 2) | `apps/api/src/brief` | Open action items, recent related decisions and open questions, ranked by the people present and the topic, then turned into a 5-line brief by the LLM. | memory hub, llm |
| Graph (Tier 3) | `apps/api/src/graph` + web | Builds nodes (people, entities, decisions, meetings) and edges (mentioned_in, owns, decided) with SQL over existing tables. | db |

All behaviour that depends on meeting type is read from playbooks. No unit outside `packages/playbooks` branches on a type name.

## 5. Data model (migration `010_meetings.sql`)

- `incidents` → **`meetings`**. Add `type text not null default 'brainstorm'`, `type_source text check in ('ai','user')`, `type_confidence real`, `title text`, `started_by text`, `agenda jsonb`, `playbook_state jsonb`. Move severity and lifecycle state into `playbook_state`. Existing rows get `type='incident'`, `type_source='user'`. Rename foreign keys from `incident_id` to `meeting_id`.
- `incident_state_transitions` → **`meeting_events`** `(id, meeting_id, kind, payload jsonb, at)`. Kinds include `state`, `type_change`, `decision`, `memory_hit`, `contradiction`, `question`, `tool_call`.
- **`meeting_notes`** `(meeting_id pk, version int, notes jsonb, updated_at)`.
- **`decisions`** `(id, org_id, meeting_id, text, segment_ids int[], made_by text, superseded_by uuid null, created_at)`.
- **`action_items`** `(id, org_id, meeting_id, text, owner text, due date null, status text check in ('open','done'), closed_in_meeting uuid null, segment_ids int[])`.
- **`open_questions`** (Tier 2) `(id, org_id, meeting_id, text, segment_ids int[], resolved_in_meeting uuid null)`.
- `postmortems` → **`summaries`** `(meeting_id, playbook, json, markdown, generator, created_at)`.
- `knowledge_docs`: add `kind text check in ('corpus','meeting','decision','document')` and `source_meeting_id uuid null`. Closed meetings, decisions and uploaded documents are all stored as knowledge docs, so a single hybrid index serves every memory source.
- Row-level security and `org_id` follow the existing pattern. One Discord guild maps to one org.

Everything renamed under "incident" in the API, socket events and web store is renamed to "meeting" in the same sub-project. The test suite guards the rename.

## 6. Live flow

1. `/clausetrace join [agenda]`: the bot joins voice, creates the meeting, posts the dashboard link, and the dashboard shows open action items for the people present.
2. Audio → Deepgram → segments → Redis → api (unchanged).
3. Notes engine: every 30 s, or every 8 final segments, updates `meeting_notes`, emits `notes:update`, and inserts decisions, action items and questions.
4. Classifier: at about 60 s, sets the type unless the user has already set one, and the playbook takes over.
5. Memory hub: every 20 s, searches the recent transcript (the last ~200 words) plus entities. New strong hits emit `memory:card`. At most one memory post to Discord every 2 min.
6. Contradiction checker: runs on every new decision and emits `memory:card{kind:'contradiction'}`, which is also posted to Discord.
7. `/ask` or the dashboard Ask box → Q&A → a cited answer in the same surface it was asked from.
8. `/clausetrace end`: summary → Discord embed (buttons: *Open in dashboard*, *Create issues*) → write-back to memory → action items mentioned as finished are proposed for closing.

## 7. Dashboard and Discord

- **Live meeting screen:**
  - **Header:** title, type chip with source and confidence and a change control, elapsed time, speaker avatars with a speaking indicator, End button.
  - **Transcript column:** auto-scrolls, speakers coloured, entities highlighted, lines highlighted when a citing note is hovered.
  - **Notes column:** sections come from the playbook; agenda progress is shown when an agenda exists; bullets carry citation links.
  - **Memory feed:** cards of kind `seen_before`, `contradiction`, `open_action` and `unanswered`, each with a plain-English reason and expandable to the source quote and a link to the meeting.
  - **Bottom:** the Ask box and a talk-time bar.
- **Other pages:**
  - Landing page, explaining the product in one screen.
  - Meetings: history with search.
  - Meeting detail: summary, decisions, action items, and Download as Markdown/PDF.
  - Memory: open action items across meetings, analytics trends, and the graph (Tier 3).
- **Discord commands:** `/clausetrace join [agenda]`, `/clausetrace end`, `/ask <question>`, `/brief [topic]` (Tier 2), `/do <request>` (Tier 2).
- **Rules:**
  - Every AI output shows its sources.
  - Every AI write needs a confirmation click.
  - A degraded state is always visible, e.g. "AI paused, transcript continues".

## 8. Error handling

- **Audio:**
  - Deepgram KeepAlive every 5 s.
  - Reconnect with exponential backoff; Redis keeps segments, so none are lost.
  - Voice disconnect triggers an automatic rejoin and a "reconnected" post.
- **LLM:**
  - Router with timeout, retry and fallback.
  - The notes interval stretches from 30 s to 60 s when the token budget runs low.
  - Each AI feature fails independently and never blocks notes or transcript.
- **Discord:**
  - Deferred replies for slash commands, because Discord requires an acknowledgement within 3 s.
  - A posting queue that respects rate limits.
- **Data:** idempotent writes keyed by segment ID (existing pattern); summary generation retries, then falls back to a template that is clearly marked as one.

## 9. Testing

- Test-first per unit, as the existing plans do. CI uses fakes only.
- New fakes:
  - `FakeLLM`: scripted responses keyed by prompt tag.
  - `FakeDiscordGateway`: simulates slash commands, voice join and posts.
- Playwright e2e: replay a scripted 3-minute meeting. Assert that notes appear, the type chip settles, a memory card appears, a contradiction card appears, and the summary renders.
- `pnpm demo --replay`: the full flow from recorded audio, with no Discord and with optional `--offline` (Ollama only, or cached LLM responses).

## 10. Evaluation (results chapter)

| Claim | Metric | Data |
|---|---|---|
| Type classification works | accuracy, confusion matrix | ~40 labelled transcripts across 4 types |
| Notes are faithful | % of bullets whose citations support them (LLM judge validated on a human sample) | 10 meetings |
| Decisions and actions are captured | precision, recall, F1 | 10 hand-labelled meetings |
| Memory retrieval is effective | Recall@k, MRR, nDCG@5; ablation of lexical, vector, entity and reranker | ~60 hand-written queries, graded relevance, multiple relevant docs per query, with the test split held out |
| Contradictions are detected | precision, recall | ~40 hand-written decision pairs |
| Q&A is grounded | answer correctness, citation accuracy | ~30 questions over the team's own meetings |
| It is fast enough to be live | latency per stage, p50 and p95 | instrumented live runs |
| It helps people | time and accuracy answering "what did we decide…", tool vs raw notes; SUS score | 6–10 participants |
| Hinglish (Tier 3) | WER, Deepgram vs faster-whisper | ~20 clips |

## 11. Demo plan

1. **Problem (1 min):** teams forget what they decided, and that has a cost.
2. **Prepared history:** in the week before, hold 3 real short Discord meetings: a planning meeting with decisions, a standup with action items, and an incident.
3. **Live (5 min):**
   - `/clausetrace join` → brief and open items appear.
   - Discussion → type detected → notes fill in → a memory card appears.
   - A planned contradiction → ⚠ card.
   - `/ask` → cited answer.
   - `/do` → issue proposed and confirmed.
   - `/clausetrace end` → summary in Discord → the Memory page updates.
4. **Results (1 min).**
5. **Safety net:** `pnpm demo --replay`, plus a recorded video.

## 12. Delivery order

Each step is its own plan → implementation → merge cycle, and each is merged only when green:

1. Live Discord hardening (KeepAlive, reconnect, rejoin) and slash commands (`join`, `end`)
2. Rename to meetings, playbooks package, type classifier
3. LLM router, notes engine, decisions and action items
4. Memory hub (kinds, reranker, novelty), memory cards, Q&A, summariser generalisation and write-back, open action items at the start of the call
5. Contradiction checker
6. Dashboard redesign and landing page; replay demo mode
7. Tier 2: brief, unanswered questions, agent, analytics, agenda
8. Evaluation datasets and runs; report results chapter
9. Tier 3: graph, Hinglish, document upload

## 13. Risks

| Risk | Mitigation |
|---|---|
| Groq free-tier token limit hit during a 4-person live call | Router fallback chain, per-meeting budget, adaptive notes interval, cached replay mode |
| Discord voice has never run live | Step 1 is entirely about running it live and hardening it before any feature work |
| Scope (one developer) | Strict tiers; Tier 1 must be demo-ready before Tier 2 starts |
| The rename breaks existing behaviour | Done in one sub-project, guarded by the existing unit and e2e tests |
| Not enough real meeting history for a convincing memory demo | Hold 3 real meetings before the demo; the post-mortem corpus gives incident memory |

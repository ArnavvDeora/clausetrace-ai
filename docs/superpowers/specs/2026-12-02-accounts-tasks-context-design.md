# Accounts, tasks and company context: design

Date: 2026-12-02. Status: approved in brainstorming, awaiting spec review.
Ship: built on branches now, deployed **after** the 2026-12-05 demo. The live server stays as tested until then.

## Goal

Make ClauseTrace usable by a company: a root Owner invites teammates into the app, each with a profile and a role; action items from meetings become tasks assigned to real members; and the team gives the AI company context (a glossary and documents attached to meetings) so it hears and understands company-specific words.

Out of scope (later): payments, invite emails, Google sign-in, private meetings, groups/departments, per-person feature switches.

## Decisions

| Topic | Decision |
|---|---|
| When | After the demo, on separate branches |
| Sign-in | Email + password; invites are links the admin copies and sends |
| Visibility | Four fixed roles: Owner, Admin, Member, Viewer |
| Tasks | Every action item becomes a task automatically |
| Context | Glossary + documents attached to a meeting (no extra live LLM calls) |
| Auth build | In our own api: node:crypto scrypt, our existing JWT signer, no new auth service |

## 1. Accounts

### Data (new migration)

- `users`: id uuid, email citext unique, name text, password_hash text (scrypt, per-user salt, params stored in the hash string), token_version int default 0, disabled_at timestamptz null, created_at.
- `memberships`: user_id, org_id, role enum `owner|admin|member|viewer`, aliases text[] default '{}', joined_at; primary key (user_id, org_id). The UI shows one team at a time.
- `invites`: id, org_id, email citext, role (not owner), token_hash (sha-256 of a random 32-byte token; the token is shown once), invited_by user_id, expires_at (7 days), accepted_at null, revoked_at null.

### Root owner

`scripts/create-owner.mjs <email> "<team name>" [--org <existing org id>]` creates or reuses the org, creates the user with no password, makes them Owner, and prints a one-time set-password link (same mechanism as invites, valid 24 h). Passing the existing org id keeps all current meetings, documents and memory.

### Flows and endpoints

- `POST /api/auth/login {email, password}` → `{token, user, team}`. JWT claims: `org`, `sub` = user id, `role`, `tv` = token_version, `kind: 'user'`; 7-day expiry. Rate limit 5 attempts per minute per IP+email; one generic error message for any failure.
- `GET /api/auth/me` → user, team, role, aliases.
- `POST /api/invites {email, role}` (Owner/Admin; Admin cannot invite Owner) → `{link}`; `GET /api/invites` (pending), `DELETE /api/invites/:id`.
- `GET /api/invites/:token` (public) → team name, role, email; `POST /api/invites/:token/accept {name, password}` → signs in.
- `GET /api/members`, `PATCH /api/members/:userId {role?, aliases?}`, `DELETE /api/members/:userId`, `POST /api/members/:userId/reset-link` (one-time set-password link, 24 h).
- `PATCH /api/me {name?, aliases?}`, `POST /api/me/password {current, next}` (bumps token_version).
- Password rules: at least 10 characters.

### Enforcement

- Middleware verifies the JWT, then (for `kind: 'user'`) checks membership, role, `disabled_at` and `tv` against the DB, with a short in-process cache (≤ 30 s) invalidated on role change, removal and password change.
- One `requireRole(min)` helper on every mutating route, per the matrix below; the socket handshake runs the same check, and removal disconnects the user's sockets.
- Service tokens (worker, `role: 'service'`) keep working unchanged.
- Legacy viewer links (`role: 'viewer'`, `sub: 'link'`) keep working while `AUTH_ALLOW_LINKS=on`, default **off** once accounts exist; the Discord `/clausetrace dashboard` command links to the sign-in page.
- Invariant: a team always has at least one Owner; the last Owner cannot be removed, demoted or disabled (checked in a transaction).

### Role matrix

| Action | Owner | Admin | Member | Viewer |
|---|---|---|---|---|
| Read meetings, notes, transcripts, insights, graph, ask memory | ✓ | ✓ | ✓ | ✓ |
| Add bot to a call, end meeting, edit notes, create GitHub issue | ✓ | ✓ | ✓ | – |
| Create/edit tasks | ✓ | ✓ | ✓ | change status of own tasks only |
| Upload/delete documents, edit glossary, attach documents | ✓ | ✓ | ✓ | – |
| Invite, change roles, remove, reset links | ✓ | ✓ (not Owners) | – | – |
| Make Owner, rename team | ✓ | – | – | – |

### Screens

Sign in; Accept invite; Team (members, roles, aliases, pending invites with copy/cancel, Invite button; Owner/Admin only); My profile (name, aliases, password, sign out); sidebar shows name + role. Disallowed controls are hidden or disabled with a tooltip. In a transcript, an admin can click an unmatched speaker and choose "This is <member>", which adds that display name to the member's aliases.

## 2. Tasks

### Data

`tasks`: id, org_id, title, assignee_user_id null, due_date date null, due_phrase text null, status enum `open|in_progress|done`, meeting_id null, segment_ids text[], github_issue_url null, source enum `meeting|manual`, notes_key text null (the stable key of the action item it mirrors), edited_by_user boolean default false, created_by user_id null, created_at, updated_at.

Migration copies existing `action_items` into `tasks` once (owner matched as below).

### Creation and matching

- Every action item from live notes and the close pass upserts a task by `(meeting_id, notes_key)`. Voice ticket requests create the task with the issue link (merging with the notes bullet, as today).
- Owner text is matched case-insensitively against member names and aliases in the meeting's team: exactly one match → assigned; none or several → unassigned.
- Once `edited_by_user` is true, later notes updates never overwrite title, assignee, due date or status.
- Members can add manual tasks.

### Endpoints and screens

`GET /api/tasks?assignee=me|<id>|none&status=&meeting=`, `POST /api/tasks`, `PATCH /api/tasks/:id`, `DELETE /api/tasks/:id`. Socket event `task:update` per team so open pages refresh.

Tasks page with tabs My tasks (overdue first, then due date), Team tasks (filters: person, status, meeting), Unassigned; inline edit of status, assignee, due date; link to the source meeting line. Meeting page action items show assignee and status and edit the same task. The pre-meeting brief lists open tasks per person. Team Insights counts done/overdue from tasks.

## 3. Glossary

### Data

`glossary_terms`: id, org_id, term text, sounds_like text[], status enum `suggested|accepted|dismissed`, source enum `document|meeting|manual`, uses int, created_by null, updated_at. Unique (org_id, lower(term)).

### Behaviour

- After each document upload and each meeting close, suggest candidate terms (existing entity extraction: TECH, IDENTIFIER, INSTANCE, VERSION, SERVICE_NAME, plus capitalised multi-word names repeated ≥ 2 times) as `suggested`; never auto-accept.
- Accepted terms, capped at 50 by uses (Deepgram limit used in the worker), become keyterms at stream start (merged with today's keyterm list, the accepted glossary taking priority).
- `sounds_like` spellings feed the ASR repair step for that team, before notes run, using the same machinery as the built-in aliases.
- The notes prompt receives the accepted terms (capped) as the spelling reference.
- Page under Team Documents: Suggested (accept / edit / dismiss), Accepted (edit, sounds-like, remove). Members+ edit; Viewers read. Over the cap, the page says which terms are not sent.

## 4. Documents attached to a meeting

### Data

`meeting_documents`: meeting_id, document_id, attached_by, attached_at; primary key (meeting_id, document_id). `documents` gains `kind` enum `policy|design|incident|runbook|plan|other` default `other`, and `summary` text null.

### Behaviour

- Attach from the "Add ClauseTrace to a meeting" form (pick existing or upload) or from the live meeting page.
- On attach, one LLM call makes a ≤ 120-word summary if the document has none (cached on the document).
- The brief includes attached documents' summaries (incident and design first).
- Conflict checking searches attached documents first, then the rest.
- The notes call includes at most 3 short passages (≤ 600 characters total) from attached documents most relevant to current conflicts or agenda items, so copilot suggestions can cite them. No extra live LLM calls.
- Attached documents' glossary terms join that meeting's keyterms.
- Citations show the kind ("design doc · section 3").

## Errors

Generic login failure message; expired/used invite page with "ask your admin for a new link"; a removed user is signed out on the next request and their socket closes; forbidden actions return 403 with a reason the UI shows; the glossary cap is explained on the page.

## Rollout

Stages, each its own branch with tests and review, merged in order: (1) accounts, (2) tasks, (3) glossary, (4) meeting documents. Migrations are additive. Deploy day: back up, deploy, run `create-owner.mjs --org <existing org id>`, keep `AUTH_ALLOW_LINKS=on` for the move, then switch it off. Add a "back up before updating" step to docs/deploy.md.

## Testing

- Unit/integration: every role-matrix cell, the last-Owner invariant, cross-team isolation (HTTP and socket), token_version revocation, invite expiry/revocation/reuse, login rate limit, owner matching (one/none/several), user edits not overwritten, glossary cap and sounds-like repair, attached-document priority in conflicts.
- E2E (Playwright): owner signs in → invites → teammate accepts → meeting replay creates tasks → teammate sees My tasks.
- Re-run the Call 1 replay with a glossary and an attached design doc and compare terms and conflicts with the current numbers.

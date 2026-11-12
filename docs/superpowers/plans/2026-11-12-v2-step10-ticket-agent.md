# v2 step 10: an agent that turns action items into GitHub issues

**Goal.** What a meeting commits to becomes real work in the team's tracker, without anyone copying it over, and without duplicating an issue that already exists.

## What the user sees

- **Live notes:** each action item gets a **Create issue** button. Once filed, the item shows a link such as `#42`.
- **In the call:** saying "make a ticket for that" or "open an issue for this" files the action item just agreed on. The room sees a "Filed #42" card.
- **Summary dialog:** **Create issues for all action items** files every remaining action item at the end.
- **When the item matches an existing open issue,** the agent comments on it ("Discussed again in *Login rework*, 12 Nov: …") instead of opening a duplicate. The card says so.

## The agent

`pipeline/tickets.ts` exposes `createTicketAgent({ llm, github, maxSteps: 4 })` and `file(item, context)`.

- **Its tools:**
  - `search_issues(query)`: open issues in the repo, top 5;
  - `create_issue(title, body, labels)`;
  - `comment_issue(number, body)`;
  - `skip(reason)`, for an item that isn't work, such as "think about it".
- **How a step works:** the model returns one action as JSON and the code runs it. The result goes back as the next message.
- **Guardrails, in code rather than the prompt:**
  - No `create_issue` before at least one `search_issues`.
  - `comment_issue` only on a number that a search returned.
  - Labels only from the repo's existing labels, which are fetched once.
  - Four steps at most. The fallback is a deterministic create, with no model involved.
- **Provenance.** The code appends to every issue or comment body: the meeting title and date, the owner, the cited transcript lines quoted with their speakers, and a dashboard link. The model writes the description, but the evidence isn't left to it.
- **Assignees.** `GITHUB_ASSIGNEES="Priya=priya-gh,Dev=devk"` maps an owner's name to a GitHub login. Unknown owners are left unassigned.
- **No model.** Without one, the item is created directly with a template body after a plain title search, and an exact title match becomes a comment.

## Plumbing

- **GitHub REST, with a fine-grained token:** `GITHUB_TOKEN` and `GITHUB_REPO=owner/name`, with the Issues read/write permission.
- **Migration 015:** `action_items.issue_url` and `issue_number`.
- **The notes prompt** marks an action item `ticket: true` when someone explicitly asked to file it. When such a bullet first appears, the engine calls `onTicketRequested`, once per text.
- **API:**
  - `GET /api/integrations` returns `{ github }`.
  - `POST /api/meetings/:id/tickets { text, owner?, segmentIds }` saves the action item if needed, then files it.
  - `POST /api/meetings/:id/tickets/all`.
  - Each successful filing emits `ticket:filed { text, number, url, action }`.

## Tasks

1. Migration, `db/actions` additions, the GitHub client and its tests (fake fetch).
2. The ticket agent and its guardrail tests (FakeLlm scripts: search then create, a duplicate turning into a comment, a hallucinated issue number refused, step exhaustion leading to the deterministic create).
3. The notes `ticket` flag, the trigger, the API routes, the event and the snapshot.
4. Web: the buttons, links, card and summary action.
5. Verify: unit tests, e2e, and a live run against a scratch GitHub repo with Groq.

# Deploying ClauseTrace

One small Linux server runs everything: the Discord bot, the api, Postgres, Redis, and
the dashboard behind HTTPS. Setup takes about 20 minutes, most of it waiting for the build.

## What you need

- **A server.** Ubuntu 24.04, 2 vCPU, **4 GB RAM** (the embedding model and the build
  need it), 40 GB disk.
  - Hetzner CX22, about €5 a month.
  - DigitalOcean's $24 droplet, which is free for a year with the GitHub Student
    Pack's credit.
- **The Discord bot and its server id.** Follow the one-time setup in
  [discord-live.md](discord-live.md), steps 1–3.
- **A Deepgram key** (console.deepgram.com) and a **Groq key** (console.groq.com).
  - **Add a payment method to Groq before any real meeting.** The free tier allows `openai/gpt-oss-120b` about 8,000 tokens a minute and 200,000 a day:
    - One live meeting's notes, made every 30 seconds, come close to the per-minute limit.
    - About one meeting a day uses up the daily limit.
    - Rehearsals and the demo itself would run out.
  - The paid Developer tier lifts both limits by orders of magnitude. An hour-long meeting costs about ten cents.
  - As insurance, set `LLM_FALLBACK_*` to a second provider (OpenRouter, for example). Requests move there when Groq refuses one.
- **Optional: a domain.** Without one, setup offers `<server-ip>.sslip.io`, which is a
  real hostname with a real certificate and costs nothing.

## Setup

1. Create the server, with your SSH key added. Note its IP address.
2. If you have a domain, add an **A record** pointing at that IP. Wait until
   `ping your.domain` answers from it.
3. SSH in and run:

   ```bash
   git clone https://github.com/ArnavvDeora/clausetrace-ai.git /opt/clausetrace
   cd /opt/clausetrace
   sudo bash deploy/setup.sh
   ```

   For a private repository, use a GitHub token or a deploy key for the clone.
4. It asks for the domain and your four keys, then builds and starts everything. It also:
   - loads the public corpus;
   - creates your team;
   - gives the bot its own token;
   - schedules a nightly backup.

   Your keys go into `deploy/.env`, which only root can read.

## Smoke test

Do this before relying on it, with two people in a voice channel:

- [ ] `/clausetrace dashboard` → a private link; it opens the team's page over HTTPS.
- [ ] `/clausetrace join` → the bot joins, posts the recording notice, and links the
      live view.
- [ ] Both people talk → both names appear in the transcript within a couple of seconds.
- [ ] After a minute, the meeting type appears in the header; notes start filling in.
- [ ] `/clausetrace end` → the summary is posted to the channel within about a minute.
- [ ] Open the site in a private window → the sign-in page. (No account, no access.)
- [ ] Sign in as the Owner → Team → invite yourself at another address as Viewer, open
      the link in a private window, join → "End meeting" and "Send ClauseTrace" are
      greyed out with "Your role (Viewer) can't do this".

The rest of [discord-live.md](discord-live.md)'s checklist (reconnects, silence) applies
unchanged.

## Day to day

All of these run from `/opt/clausetrace/deploy`:

| To | Run |
|---|---|
| See what the bot is doing | `sudo docker compose logs -f worker` |
| See the api (notes, model calls) | `sudo docker compose logs -f api` |
| Back up the database now | `sudo bash -c 'set -o pipefail; docker compose exec -T postgres pg_dump -U postgres clausetrace \| gzip > /var/backups/clausetrace/manual-$(date +%F-%H%M).sql.gz'` |
| Update to the latest code | **Back up first (row above)**, then `git pull && sudo docker compose up -d --build` |
| Make someone a team's Owner (prints a 24 h set-password link) | `sudo docker compose run --rm -T api node scripts/create-owner.mjs you@company.com "Team name"` |
| Give a tester team its own dashboard link (30 days). Only while `AUTH_ALLOW_LINKS=on`; after the move use the Team page invites | `sudo docker compose run --rm -T api node scripts/invite-team.mjs "Team name"` |
| Get a link to the Discord bot's team. Only while `AUTH_ALLOW_LINKS=on`; after the move use the Team page invites | `sudo docker compose run --rm -T api node scripts/invite-team.mjs discord-team` |
| Restart the bot | `sudo docker compose restart worker` |
| Change a key | edit `.env`, then `sudo docker compose up -d` |
| Stop everything | `sudo docker compose down` (your data stays in Docker volumes) |

**Backups** are written nightly to `/var/backups/clausetrace/` and kept for seven days.
To restore one:

```bash
gunzip -c /var/backups/clausetrace/2026-10-20.sql.gz | sudo docker compose exec -T postgres psql -U postgres clausetrace
```

### Updating to the glossary (Stage 3)

Back up first (see above). The api applies `db/migrations/020_glossary.sql` on start; it
only adds the `glossary_terms` table, so a rollback to the previous image keeps working.
There is nothing to configure. Suggestions start with the next upload or closed meeting,
and existing documents can be re-suggested by uploading them again only if their content
changed (an identical file is recognised and skipped).

### Meeting documents (Stage 4)

- Migration `021_meeting_documents.sql` runs on api start, like every migration. It only adds: `documents.kind` (default `other`), `documents.summary`, and the `meeting_documents` table. No backfill is needed; existing documents show as "Document" until someone sets a kind.
- No new environment variables. Summaries use the same model chain as notes (`GROQ_API_KEY`, then `LLM_FALLBACK_*`, then `OLLAMA_BASE_URL`); with no model configured, documents are attached without a summary and the brief shows their opening instead.
- Each document is summarized once, on first attach (one model call). A failed call is retried on the next attach or brief.

## How the login works

Everyone has an account: an email and a password (at least 10 characters).

- The Owner is made once with `scripts/create-owner.mjs`, which prints a one-time link
  to set a password. It works for 24 hours.
- Owners and Admins invite people from the **Team** page: choose a role, copy the link,
  send it yourself (there are no invite emails). An invite link works once, for 7 days.
- Roles: **Owner** (everything, including making Owners and renaming the team),
  **Admin** (invites, roles, removals and reset links, but cannot change an Owner),
  **Member** (adds the bot to calls, ends meetings, edits notes, files GitHub issues,
  uploads documents), **Viewer** (reads everything, changes nothing).
- Forgotten password: an Admin presses **Reset link** on the Team page and sends the link.
  Someone who is in more than one team cannot get a reset link (the password is shared
  across their teams). They can change it under My profile → Password while still signed in,
  or an operator removes them from the extra team(s) so a reset link works.
- Removing someone signs them out on their next click and closes their live view.
- A team always keeps at least one Owner.

The old `#t=` dashboard links work only while `AUTH_ALLOW_LINKS=on` is in `.env`. Leave
it unset (off) once everyone has an account. `/clausetrace dashboard` in Discord now
links to the sign-in page.

## Moving an existing team to accounts (once)

From `/opt/clausetrace/deploy`:

1. Back up: `sudo bash -c 'set -o pipefail; docker compose exec -T postgres pg_dump -U postgres clausetrace | gzip > /var/backups/clausetrace/before-accounts.sql.gz'`
   Then check it: `sudo ls -lh /var/backups/clausetrace/before-accounts.sql.gz` should be more
   than a few KB; if not, stop. The nightly cleanup deletes backups older than 7 days, so
   copy it somewhere else to keep it longer, e.g. `sudo cp /var/backups/clausetrace/before-accounts.sql.gz /root/`.
2. Add `AUTH_ALLOW_LINKS=on` to `.env`, so the links people already have keep working
   during the move.
3. Deploy: `git pull && sudo docker compose up -d --build`
4. Find the team's id: `sudo docker compose exec -T postgres psql -U postgres clausetrace -c "select id, name, created_at from orgs order by created_at"`
   (the Discord bot's team is `discord-team`).
5. Make the Owner, keeping every meeting, document and memory:
   `sudo docker compose run --rm -T api node scripts/create-owner.mjs you@company.com "Team name" --org <id>`
6. Open the printed link, set the password, then invite the team from the Team page.
7. Once everyone has signed in, remove `AUTH_ALLOW_LINKS=on` from `.env` and run
   `sudo docker compose up -d`.

### Tasks (stage 2)

Migration `019_tasks.sql` runs on api start. It copies every existing action item into `tasks` once
(owners matched to members by name, first name or alias; ambiguous or unknown owners stay unassigned)
and leaves `action_items` in place, no longer written. Run `create-owner.mjs` and invite the team
**before** the update if you want old action items assigned: the copy matches against members that
exist when it runs. Afterwards, reassign anything left unassigned on the Tasks page (Unassigned tab).

Check after deploy:

    sudo docker compose exec -T postgres psql -U postgres clausetrace -c "select count(*) from action_items" -c "select count(*) from tasks where notes_key like 'legacy:%'"

The two counts match (the second is 0 if you had no action items before). Do not run
`scripts/replay-notes.mjs` against production: it writes a real meeting with junk tasks, and
refuses to run unless `REPLAY_ALLOW=1` is set, for test and development databases only.

## When something goes wrong

| Symptom | Likely cause |
|---|---|
| The browser says the certificate is invalid | DNS doesn't point at the server yet, or port 80 is blocked. `docker compose logs web` names the problem |
| The slash commands don't appear | Wrong `DISCORD_GUILD_ID`, or the bot was invited without `applications.commands` |
| The bot joins but no transcript appears | `DEEPGRAM_API_KEY` is wrong: `docker compose logs worker` |
| A transcript but no notes | No model answered: `docker compose logs api \| grep llm` |
| The build is killed partway | Not enough memory: use a 4 GB server, or add swap (`fallocate -l 2G /swapfile`…) |

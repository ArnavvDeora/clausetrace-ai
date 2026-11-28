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
- [ ] Open the link in a private window after deleting the `#t=…` part → "This link has
      expired". (No link, no access.)

The rest of [discord-live.md](discord-live.md)'s checklist (reconnects, silence) applies
unchanged.

## Day to day

All of these run from `/opt/clausetrace/deploy`:

| To | Run |
|---|---|
| See what the bot is doing | `docker compose logs -f worker` |
| See the api (notes, model calls) | `docker compose logs -f api` |
| Update to the latest code | `git pull && docker compose up -d --build` |
| Give a tester team its own dashboard link (30 days) | `docker compose run --rm -T api node scripts/invite-team.mjs "Team name"` |
| Get a link to the Discord bot's team | `docker compose run --rm -T api node scripts/invite-team.mjs discord-team` |
| Restart the bot | `docker compose restart worker` |
| Change a key | edit `.env`, then `docker compose up -d` |
| Stop everything | `docker compose down` (your data stays in Docker volumes) |

**Backups** are written nightly to `/var/backups/clausetrace/` and kept for seven days.
To restore one:

```bash
gunzip -c /var/backups/clausetrace/2026-10-20.sql.gz | docker compose exec -T postgres psql -U postgres clausetrace
```

## How the login works

There are no passwords:
- Every dashboard link the bot posts carries a token after the `#`. That part of a URL
  is never sent to any server.
- The dashboard keeps the token, so it stays signed in.
- After 30 days the link expires, and the page says to type `/clausetrace dashboard`
  for a new one.

So whoever can read your team's Discord channel can open the team's dashboard, and
nobody else can.

## When something goes wrong

| Symptom | Likely cause |
|---|---|
| The browser says the certificate is invalid | DNS doesn't point at the server yet, or port 80 is blocked. `docker compose logs web` names the problem |
| The slash commands don't appear | Wrong `DISCORD_GUILD_ID`, or the bot was invited without `applications.commands` |
| The bot joins but no transcript appears | `DEEPGRAM_API_KEY` is wrong: `docker compose logs worker` |
| A transcript but no notes | No model answered: `docker compose logs api \| grep llm` |
| The build is killed partway | Not enough memory: use a 4 GB server, or add swap (`fallocate -l 2G /swapfile`…) |

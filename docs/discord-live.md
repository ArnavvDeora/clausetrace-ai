# Running ClauseTrace in a live Discord call

To run it on a server for the whole team instead, see [deploy.md](deploy.md).

## One-time setup

1. In the Discord Developer Portal, create an application, then a bot. Copy the
   bot token. No privileged intents are needed.
2. Invite it with OAuth2 → URL Generator → scopes `bot` and `applications.commands`,
   and the permissions **View Channel**, **Connect**, **Speak** and **Send Messages**.
3. Copy your server id (Developer Mode → right-click the server → Copy Server ID).
4. `cp .env.example .env` and fill in `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` and
   `DEEPGRAM_API_KEY`, and set `AUDIO_SOURCE=discord` and `ASR_PROVIDER=deepgram`.
5. `pnpm db:up && pnpm -r build && node --env-file=.env scripts/create-org.mjs`,
   then put the printed id in `.env` as `ORG_ID`.

## Every session

Three terminals, from the repo root:

```bash
node --env-file=.env apps/api/dist/index.js
pnpm --filter @clausetrace/web dev
node --env-file=.env apps/ingest-worker/dist/index.js
```

The worker logs `ingest worker ready` once the bot is online and its commands are registered.

## Live verification checklist

Run this before every demo. Each line is something a fake cannot prove.

- [ ] `/clausetrace join` while in a voice channel: the bot joins, the consent
      notice appears in the channel chat, and the reply links the dashboard.
- [ ] Two people speak: both names appear in the dashboard transcript within ~2 s.
- [ ] Everyone stays silent for 30 s, then speaks: the transcript resumes (KeepAlive).
- [ ] Turn the worker machine's wi-fi off for 10 s, then on: the transcript resumes
      and no error shows on the ASR status.
- [ ] Right-click the bot → Disconnect: within ~10 s it rejoins and posts
      "ClauseTrace reconnected to voice".
- [ ] `/clausetrace end`: the bot leaves, the reply links the dashboard, and a
      summary appears there.
- [ ] `/clausetrace join` again in the same worker process: a second meeting works.
- [ ] `/clausetrace join` while not in voice: a private "Join a voice channel first".
- [ ] `/clausetrace join` after an earlier meeting left action items: the reply lists
      them under "Open from earlier".
- [ ] `/clausetrace dashboard`: a private link that opens the team's front page.
- [ ] `/ask what did we decide about …`: a cited answer, with each source's title and date.
- [ ] After `/clausetrace end`, the summary (or, for an incident, the post-mortem) is
      posted to the channel within about a minute.

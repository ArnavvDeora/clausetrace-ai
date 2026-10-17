# v2 step 7 — a real deployment your team can use

**Goal.** ClauseTrace runs on one small VPS. The team's Discord server has the bot. Anyone in that server can open the dashboard from a link the bot posts. Nobody outside it can.

**Why now.** The user wants a real product to try, not replays. Every later feature gets tested in real calls on this deployment.

## Decisions

- **Hosting.** One VPS with Docker Compose: Postgres (pgvector), Redis, api, ingest-worker, and Caddy. Caddy serves the built dashboard and proxies `/api` and `/socket.io`. That keeps everything on one origin, so there's no CORS and the dashboard uses relative URLs. Caddy gets HTTPS automatically. A free `<ip>.sslip.io` hostname works when there's no domain.
- **Login is a link from the bot.**
  - The bot's dashboard links carry a signed viewer token in the URL fragment: `#t=<jwt>`. The fragment never reaches a server log.
  - The dashboard stores the token and sends it on every request and on the socket handshake.
  - Tokens expire after 30 days.
  - `/clausetrace dashboard` gives a fresh link, privately.
  - Whoever can read the team's channel can see the team's memory, which is the same boundary as the meetings themselves.
- **Token minting stays in the api.** The worker holds a long-lived service token (`API_TOKEN`) and asks `POST /api/links` for viewer links. Only the api knows `AUTH_JWT_SECRET`.
- **Roles.**
  - `service` (the worker) can create meetings and links.
  - `viewer` (people) can read, ask, set the type, mark items done, and close meetings.
  - A viewer cannot mint links.

## Tasks

1. **API: roles and links.**
   - The JWT claims get `role` (`service | viewer`). A token without one counts as `service`, so existing tokens keep working.
   - `POST /api/links`: service only. Returns `{ token, expiresAt }`, a viewer token for the caller's org that lasts 30 days.
   - `scripts/mint-token.mjs <orgId>` prints a service token, for the worker's `.env`.
   - Tests cover: viewer refused on `/api/links`; the minted token's org and expiry are right; an old token without a role still works.
2. **API: close the tenant gaps.**
   - `PATCH /api/action-items/:id` checks the item's org against the token.
   - Audit every route, with a test per route: a token for org A gets 404 or empty results for org B's data (`/api/search`, summary, postmortem, close, consume, type, consent).
3. **Worker: links carry the token.**
   - Every dashboard link the bot posts (the join reply, the end reply, the summary post) gets `#t=`.
   - New subcommand `/clausetrace dashboard` replies privately with a fresh link to the team's front page.
   - If the link can't be minted (auth off in development), post the bare URL.
4. **Web: token in, token out.**
   - On load, read `#t=` and store it in localStorage under `clausetrace.token`, then strip it from the address bar.
   - Send `Authorization: Bearer` on every fetch (one `apiFetch` helper) and `auth: { token }` on the socket.
   - The org comes from the token's claims, so links no longer need `?org=`.
   - A 401, or a socket `forbidden`, shows a "This link has expired — type `/clausetrace dashboard` in Discord for a new one" screen.
   - With no token and auth off (development), everything behaves as today.
5. **Production images and compose.**
   - `Dockerfile` gets targets `api` and `worker` (same build stage, different CMD) and `web` (Caddy with the built `dist`, built with `VITE_API_URL=""`).
   - `deploy/compose.yml`:
     - postgres with a named volume and no published port;
     - redis with appendonly and a volume;
     - api;
     - worker;
     - caddy on 80/443, configured by `deploy/Caddyfile` from `DOMAIN`.
     - Health checks; `restart: unless-stopped`.
   - Corpus seeding is a one-off: `docker compose run --rm api node scripts/seed-corpus.mjs`.
6. **Server setup and runbook.**
   - `deploy/setup.sh` (run once on a fresh Ubuntu VPS): installs Docker, enables the firewall (22, 80, 443), clones, creates `deploy/.env` from `deploy/.env.example` with random secrets, builds, starts, seeds, creates the org, mints the service token.
   - Backups: a nightly `pg_dump` to `/var/backups/clausetrace`, keeping 7 days.
   - `docs/deploy.md`: buy or claim the server, point DNS (or use sslip.io), run setup, invite the bot, smoke test; plus updating, logs, restore from backup.
7. **Verify.**
   - Unit tests and the existing e2e still pass, with auth off.
   - A new e2e runs with auth on: no token → expired screen; valid token → the dashboard loads, and the socket subscribes.
   - `deploy/compose.yml` comes up on this laptop with `DOMAIN=localhost`.
   - Through Caddy, a meeting opened from a minted link shows the replayed transcript (replay is used here only as an infrastructure check).

## Out of scope

Sign in with Discord (OAuth), multiple teams per deployment, Kubernetes, CI deploys. The link login is enough for one team; OAuth can replace it later without touching the API's checks.

#!/usr/bin/env bash
# Sets up ClauseTrace on a fresh Ubuntu server. Run it from inside the cloned repo:
#
#   git clone <repo> /opt/clausetrace && cd /opt/clausetrace && sudo bash deploy/setup.sh
#
# Safe to run again: every step checks whether it has already been done. It asks for
# your keys once and keeps them in deploy/.env (readable by root only).
set -euo pipefail

cd "$(dirname "$0")"
DEPLOY_DIR="$(pwd)"
ENV_FILE="$DEPLOY_DIR/.env"

say() { printf '\n\033[36m▶ %s\033[0m\n' "$*"; }
die() { printf '\n\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run as root: sudo bash deploy/setup.sh"

# ── Docker and the firewall ──────────────────────────────────────────────────────
if ! command -v docker >/dev/null 2>&1; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sh
fi

if command -v ufw >/dev/null 2>&1 && ! ufw status | grep -q "Status: active"; then
  say "Opening only SSH, HTTP and HTTPS"
  ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp
  ufw --force enable
fi

# ── deploy/.env ──────────────────────────────────────────────────────────────────
get() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2-; }
put() {
  if grep -qE "^$1=" "$ENV_FILE"; then
    # | as the delimiter: tokens and URLs contain slashes, never pipes.
    sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
  else
    echo "$1=$2" >> "$ENV_FILE"
  fi
}
ask() {
  local key="$1" prompt="$2" default="${3:-}" value
  [ -n "$(get "$key")" ] && return
  read -r -p "$prompt${default:+ [$default]}: " value
  put "$key" "${value:-$default}"
}

if [ ! -f "$ENV_FILE" ]; then
  cp .env.example "$ENV_FILE"
  chmod 600 "$ENV_FILE"
fi

[ -n "$(get POSTGRES_PASSWORD)" ] || put POSTGRES_PASSWORD "$(openssl rand -hex 24)"
[ -n "$(get AUTH_JWT_SECRET)" ] || put AUTH_JWT_SECRET "$(openssl rand -hex 32)"
[ -n "$(get RECALL_WEBHOOK_TOKEN)" ] || put RECALL_WEBHOOK_TOKEN "$(openssl rand -hex 24)"

say "Your keys (kept in deploy/.env, never printed)"
IP="$(curl -fsS https://api.ipify.org || echo '')"
ask DOMAIN "Domain for the dashboard (or press Enter for a free one)" "${IP:+$IP.sslip.io}"
ask DISCORD_BOT_TOKEN "Discord bot token"
ask DISCORD_GUILD_ID "Discord server id"
ask DEEPGRAM_API_KEY "Deepgram API key"
ask GROQ_API_KEY "Groq API key"

say "Meeting platforms (press Enter to skip one; docs/platforms.md has the steps)"
ask ZOOM_CLIENT_ID "Zoom app Client ID"
ask ZOOM_CLIENT_SECRET "Zoom app Client Secret"
ask ZOOM_WEBHOOK_SECRET "Zoom app webhook Secret Token"
ask RECALL_API_KEY "Recall.ai API key (for Google Meet and Teams)"
ask GITHUB_TOKEN "GitHub fine-grained token (Issues read/write), to file action items"
ask GITHUB_REPO "GitHub repository for issues, as owner/name"

DOMAIN="$(get DOMAIN)"
[ -n "$DOMAIN" ] || die "DOMAIN is empty: set it in deploy/.env and run this again"

# ── Build and start everything but the bot ───────────────────────────────────────
# The bot needs the team's id and its own token, which only exist once the api is up.
say "Building (the first time takes 5–10 minutes)"
docker compose build

say "Starting the database, the api and the dashboard"
docker compose up -d postgres redis api web

say "Waiting for the api"
for _ in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q api)")" = healthy ] && break
  sleep 5
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q api)")" = healthy ] \
  || die "The api did not become healthy: docker compose logs api"

say "Loading the public post-mortem corpus (skips what is already there)"
docker compose run --rm -T api node scripts/seed-corpus.mjs

# ── The team and the bot's token ─────────────────────────────────────────────────
if [ -z "$(get ORG_ID)" ]; then
  say "Creating your team"
  ORG_ID="$(docker compose run --rm -T api node scripts/create-org.mjs discord-team | tail -1 | tr -d '\r')"
  [[ "$ORG_ID" =~ ^[0-9a-f-]{36}$ ]] || die "Could not create the team (got: $ORG_ID)"
  put ORG_ID "$ORG_ID"
fi

if [ -z "$(get API_TOKEN)" ]; then
  say "Minting the bot's service token"
  TOKEN="$(docker compose run --rm -T api node scripts/mint-token.mjs "$(get ORG_ID)" | tail -1 | tr -d '\r')"
  [ -n "$TOKEN" ] || die "Could not mint the bot's token"
  put API_TOKEN "$TOKEN"
fi

say "Starting the bot"
# The api too: Zoom's webhooks need the team's id, which only exists now.
docker compose up -d api worker

# ── Nightly backups ──────────────────────────────────────────────────────────────
if [ ! -f /etc/cron.d/clausetrace-backup ]; then
  say "Scheduling a nightly database backup (kept for 7 days)"
  mkdir -p /var/backups/clausetrace
  cat > /etc/cron.d/clausetrace-backup <<CRON
0 3 * * * root cd $DEPLOY_DIR && docker compose exec -T postgres pg_dump -U postgres clausetrace | gzip > /var/backups/clausetrace/\$(date +\%F).sql.gz && find /var/backups/clausetrace -name '*.sql.gz' -mtime +7 -delete
CRON
fi

say "Done"
cat <<DONE

  Dashboard:  https://$DOMAIN
  In Discord: join a voice channel and type  /clausetrace join
              /clausetrace dashboard  gives you a link to the team's dashboard

  Zoom:       webhook URL   https://$DOMAIN/integrations/zoom/webhook
  Recall:     webhook URL   https://$DOMAIN/integrations/recall/webhook?token=$(get RECALL_WEBHOOK_TOKEN)

  Logs:       cd $DEPLOY_DIR && docker compose logs -f worker api
  Update:     git pull && cd deploy && docker compose up -d --build

DONE

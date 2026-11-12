# v2 step 9: Zoom directly, Google Meet and Teams through Recall.ai

**Goal.** A team holds its meeting where it already meets, in Zoom, Google Meet or Teams, and ClauseTrace listens, takes notes and remembers. Discord stays as an extra.

**Deadline.** Evaluation on 2026-12-05. This step has to be running against real calls by 2026-11-19.

## Why this shape

- **Zoom: direct, through Realtime Media Streams (RTMS).** It's official, costs about $0.01 a minute, and delivers per-participant L16 PCM at 16 kHz mono with `user_name` on every packet. That is exactly our pipeline's `PcmChunk` format.
- **Google Meet and Teams: through Recall.ai.** Google closed the Meet Media API to new developers, and it shuts down on 2027-01-15. Teams media bots need C#/.NET on Windows Server in Azure. Recall's bot joins either call and streams `audio_separate_raw.data` to us: base64 S16LE, 16 kHz mono, with `participant.name`. That's the same format again. It costs $0.50 an hour, with 5 free hours.
- **Zoom's Node SDK is not used.** It ships for linux-x64 and darwin-arm64 only, and needs Node 22 or later. The protocol is small: two WebSockets, a JSON handshake and a keep-alive. Implementing it ourselves means it runs on the Windows dev machine and in the Linux container alike, and can be tested against a fake server.

## How a meeting starts

- **Zoom.**
  - Setup: the host turns on "auto-start apps that access shared realtime meeting content".
  - When the meeting starts, Zoom POSTs `meeting.rtms_started` to `POST /integrations/zoom/webhook` on the api, which is open and checked by signature.
  - The api opens a ClauseTrace meeting, with `platform: 'zoom'` and `external_id` set to the meeting uuid, for the deployment's team (`ORG_ID`). It then publishes a control `join` with `source: 'zoom'` and the RTMS parameters.
  - The worker connects outbound to Zoom.
  - `meeting.rtms_stopped` closes the meeting, which writes the summary and memory as usual.
- **Meet, Teams (and Zoom as a fallback).**
  - On the front page, someone pastes a meeting link and a title.
  - `POST /api/meetings { title, meetingUrl }` → the api detects the platform from the link, creates the meeting, and calls Recall's Create Bot.
  - The bot's websocket URL is `wss://DOMAIN/recall/ws/<meetingId>?token=<hmac>`. Caddy routes `/recall/*` to the worker's small WebSocket server.
  - The api publishes a control `join` with `source: 'recall'`, and the worker waits for Recall to connect.
  - Recall status webhooks go to `POST /integrations/recall/webhook?token=…`. `bot.call_ended`, `bot.done` and `bot.fatal` close the meeting. Closing a meeting from the dashboard calls `leave_call`.
- **Discord** is unchanged.

## Tasks

1. **Control command and storage.**
   - `ControlCommand` gets `source?: 'discord' | 'zoom' | 'recall'` and an optional `zoom: { meetingUuid, rtmsStreamId, serverUrls }`.
   - Migration 014 adds `meetings.platform` and `meetings.external_id`, with a unique index on (platform, external_id).
2. **Worker: `ZoomRtmsSource`.**
   - The signaling handshake (msg 1→2), then the media handshake (msg 3→4) with audio `{content_type: 2, sample_rate: 1, channel: 1, codec: 1, data_opt: 2, send_rate: 20}`, then CLIENT_READY_ACK (msg 7).
   - Keep-alive: msg 12 is answered with 13, on both sockets.
   - Each msg 14 becomes a `PcmChunk` with `speaker = user_name`.
   - Signature: hex HMAC-SHA256(client secret, `clientId,meetingUuid,rtmsStreamId`).
   - The source ends on STREAM_CLOSE or SESSION_STATE stop.
   - Tested against a fake RTMS server.
3. **Worker: `RecallSource` and its WebSocket server.**
   - Listens on `RECALL_WS_PORT` (default 8090).
   - Checks the HMAC token and routes each connection by meeting id.
   - Each `audio_separate_raw.data` message becomes a `PcmChunk` with `speaker = participant.name ?? "Participant N"`. Empty packets are dropped.
   - Tested with a fake Recall client.
4. **Worker wiring.** `startCapture` picks the source from the command. One worker can capture several meetings at once on Zoom and Recall; Discord stays one at a time.
5. **API: Zoom webhook.**
   - `endpoint.url_validation`: `encryptedToken` = hex HMAC(webhook secret, plainToken).
   - `x-zm-signature` = `v0=` + hex HMAC(secret, `v0:{ts}:{rawBody}`), checked against the raw body.
   - Handles rtms_started (create, or find by uuid, then join) and rtms_stopped (close).
   - Tests use signed fixtures.
6. **API: Recall.**
   - A `createRecallClient` with `createBot` and `leaveCall` (fetch, region base URL).
   - `POST /api/meetings` accepts `meetingUrl`. People holding a dashboard link may start meetings this way, which loosens the step 7 rule that only the bot opens meetings.
   - The status webhook route, plus `leave_call` on close.
   - Tests use a fake client.
7. **Web.** The front page gets "Add ClauseTrace to a meeting": a Meet, Teams or Zoom link plus a title. It opens the live view, which shows "Waiting to be let in…" until the first line arrives.
8. **Deploy.**
   - The Caddyfile routes `/recall/*` to the worker and `/integrations/*` to the api.
   - New env variables in compose and `.env.example`: `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `ZOOM_WEBHOOK_SECRET`, `RECALL_API_KEY`, `RECALL_BASE_URL`, `PUBLIC_URL`.
   - `docs/platforms.md`: setting up the Zoom app, the Recall key, and a static ngrok domain for testing from a laptop.
9. **Verify.**
   - The full suite and e2e.
   - Then real calls once the keys exist: a Zoom meeting with two people; a Meet and a Teams call with the bot admitted from the lobby.

## Out of scope

Recall's own transcription (Deepgram stays ours, so attribution and keyterms are unchanged). Zoom Apps (in-client UI). Calendar auto-join. Breakout rooms.

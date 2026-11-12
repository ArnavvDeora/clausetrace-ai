# Zoom, Google Meet and Teams

ClauseTrace listens to a meeting wherever your team already holds it:

| Platform | How ClauseTrace hears it | How a meeting starts |
|---|---|---|
| **Zoom** | Directly, through Zoom's Realtime Media Streams (RTMS) | Start the Zoom meeting; ClauseTrace opens one automatically |
| **Google Meet** | Recall.ai's bot joins the call | Paste the Meet link on the ClauseTrace front page, then admit "ClauseTrace" |
| **Microsoft Teams** | Recall.ai's bot joins the call | Paste the Teams link, then admit "ClauseTrace" from the lobby |
| Discord | ClauseTrace's own bot | `/clausetrace join` in a voice channel |

In every case:
- each person's audio arrives separately, so the transcript knows who said what;
- transcription is ClauseTrace's own (Deepgram), not the platform's;
- ending the meeting writes the summary and the team's memory, as before.

Below, "your server" means `https://DOMAIN`, the address from [deploy.md](deploy.md).

## Zoom (direct)

**Costs:** RTMS is billed per streaming minute from Zoom Developer Pack credits, about **$0.01 a minute**. A one-hour meeting is about $0.60. Buy a small amount of credit on Zoom's developer pricing page. Zoom's trial for RTMS was discontinued, so expect to pay for the first minute.

1. **Create the app.**
   - Go to <https://marketplace.zoom.us> → **Develop → Build App** → **General App**.
   - Make it **user-managed**: RTMS events and scopes are only offered on user-managed apps.
2. **Credentials.** Copy the **Client ID** and **Client Secret** into `deploy/.env` as `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET`.
3. **Scopes.** Add `meeting:read:meeting_audio`, the realtime meeting audio scope.
4. **Event subscription** (under **Access**):
   - Turn on **Event Subscription**.
   - Set the notification endpoint URL to `https://DOMAIN/integrations/zoom/webhook`.
   - Subscribe to **`meeting.rtms_started`** and **`meeting.rtms_stopped`**.
   - Copy the **Secret Token** into `deploy/.env` as `ZOOM_WEBHOOK_SECRET`, then run `docker compose up -d api worker` so the api knows it.
   - Press **Validate**: ClauseTrace answers Zoom's challenge.
5. **Turn it on for your account.**
   - An account admin enables apps to access realtime meeting content in the Zoom web settings.
   - Each host then turns on **Settings → Zoom Apps → "Auto-start apps that access shared realtime meeting content"** and picks ClauseTrace.
6. **Install the app** on the host's Zoom account: in the app's **Local Test** page, use **Add app now**.

**Try it:**
1. Start a Zoom meeting as that host, with Zoom 6.5.5 or newer.
2. On the ClauseTrace front page, a new **"Zoom meeting …"** appears as *live now*. Open it and talk.
3. End the meeting in Zoom. ClauseTrace closes it and writes the summary.

The person who installed the app must be in the meeting. Zoom stops the stream if they aren't.

**If nothing appears,** check `docker compose logs api | grep -i zoom`. On startup the api prints `platforms configured` and says whether Zoom is on. A `401` there means `ZOOM_WEBHOOK_SECRET` doesn't match the app's Secret Token.

## Google Meet and Teams (through Recall.ai)

**Why not directly:**
- Google closed its Meet Media API to new developers, and it shuts down on 15 January 2027.
- Teams media bots must be written in C#/.NET and run on Windows Server in Azure.

Recall.ai runs a bot that joins either call and streams each participant's audio to us.

**Costs:** **$0.50 per hour** the bot is in a call. New accounts get **5 free hours**.

1. **Sign up** at <https://www.recall.ai> and pick a region. Regions are separate accounts with separate keys.
2. **Create an API key** in the dashboard under **Developers → API Keys**. Put it in `deploy/.env` as `RECALL_API_KEY`, and set `RECALL_BASE_URL` to your region:
   - `https://us-west-2.recall.ai`
   - `https://us-east-1.recall.ai`
   - `https://eu-central-1.recall.ai`
   - `https://ap-northeast-1.recall.ai`
3. **Status webhook:**
   - In Recall's dashboard, add a webhook for bot status changes.
   - Use the URL that `setup.sh` printed: `https://DOMAIN/integrations/recall/webhook?token=<RECALL_WEBHOOK_TOKEN>`.
   - This is how ClauseTrace learns that the call ended.
4. Run `docker compose up -d api worker`.

**Try it:**
1. Start a Meet or Teams call.
2. On the ClauseTrace front page, paste its link under **Add ClauseTrace to a meeting** and press **Send ClauseTrace**.
3. Within about a minute a participant called **ClauseTrace** asks to join. **Admit it.**
   - **Meet:** bots join as guests. Anyone signed in to the host's Workspace can admit them.
   - **Teams:** the bot waits in the lobby. To skip that, set the meeting's *Who can bypass the lobby* to **Everyone**.
4. Talk. Lines appear on the dashboard under each speaker's name.
5. Close the meeting from the dashboard, which makes the bot leave, or simply end the call.

**Not supported:** Teams live events and town halls, registration-only meetings, and breakout rooms. Screen-share audio isn't transcribed.

## GitHub issues from action items

ClauseTrace can file a meeting's action items as GitHub issues. You can trigger it three ways:
- the **Create issue** button beside an action item in the live notes;
- **File all … action items** at the bottom of the notes;
- saying "make a ticket for that" in the call.

**How it decides.** A small agent drafts the issue from what was said, then searches the repository's open issues:
- If one already covers the item, it **comments on that issue** instead of opening a duplicate. The card says "Added to existing".
- If the item isn't really work (say, "let's think about it"), it skips it.

**What the code enforces, whatever the model says:**
- it can't create an issue before searching;
- it can only comment on issues the search actually returned;
- it can only use labels the repository already has;
- it gets four steps at most.

Every issue ends with the meeting's name and date, the transcript lines it came from (quoted with their speakers), and a link to the meeting.

**Setup:**
1. Create a **fine-grained personal access token** at <https://github.com/settings/personal-access-tokens>:
   - Under **Repository access**, choose **Only select repositories** and pick your team's repository.
   - Under **Permissions**, set **Issues** to *Read and write*. Nothing else is needed.
2. In `deploy/.env`, set:
   - `GITHUB_TOKEN`
   - `GITHUB_REPO=owner/name`
   - optionally `GITHUB_ASSIGNEES=Priya=priya-gh,Dev=devk`, so an action item's owner, as named in the meeting, is assigned on GitHub.
3. Run `docker compose up -d api`. On startup the api logs `tickets configured` with the repository name.

## Testing from a laptop

Zoom's webhook and Recall's audio stream both need to reach your machine from the internet. Use a tunnel with a **fixed** address. A free ngrok account includes one static domain.

```bash
ngrok http --domain=<your-static-domain>.ngrok-free.app 8080   # the api: Zoom + Recall webhooks
```

Recall's audio goes to the worker on port 8090, not the api. Run a second tunnel for it, or run the whole stack with `deploy/compose.yml` and `DOMAIN=<your-static-domain>`, so Caddy serves both paths. In development, set `PUBLIC_URL` to the address Recall should stream to.

## Questions you will get

**"Is that Zoom's own transcription?"**
No. Zoom sends raw audio for each participant, and ClauseTrace transcribes it itself. That's why it knows who said each line, and why technical terms such as service names come out right.

**"Why does Meet need a bot?"**
Google no longer lets new apps receive live meeting audio directly; it is shutting that API down. A bot that joins as a participant is the only way in, and it's the same way every commercial notetaker works.

**"Can it record without people knowing?"**
No. On Zoom, the meeting shows that an app is accessing its content. On Meet and Teams, ClauseTrace is a visible participant that someone has to admit.

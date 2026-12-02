import { createRedis, publishAsrHealth, publishSourceStatus, type ControlCommand } from '@clausetrace/bus';
import { ZoomRtmsSource } from './sources/zoom-rtms.js';
import { createRecallHub, type RecallHub } from './sources/recall.js';
import { startControlLoop } from './control.js';
import { makeSource, makeTranscriber } from './factory.js';
import { runIngest } from './pipeline.js';
import { DiscordClient } from './discord/client.js';
import { reportConsent } from './consent.js';
import { startBot } from './bot/handler.js';
import { createLinker } from './bot/links.js';
import { HttpMeetingsApi } from './bot/meetings-api.js';

const env = process.env;
const useDiscord = (env.AUDIO_SOURCE ?? 'wav') === 'discord';
const apiUrl = env.API_URL ?? 'http://localhost:8080';

const discord =
  useDiscord && env.DISCORD_BOT_TOKEN && env.DISCORD_GUILD_ID
    ? new DiscordClient({ token: env.DISCORD_BOT_TOKEN, guildId: env.DISCORD_GUILD_ID })
    : undefined;

if (discord) await discord.connect();

/** meeting id → how to stop its capture. Zoom and Recall meetings run side by side. */
const active = new Map<string, () => Promise<void>>();

/**
 * Recall's bot (Meet, Teams) connects to us. Daemon mode only: the one-shot replay below
 * needs no server, and must not hold a port while the e2e runs it.
 */
let recallHub: RecallHub | undefined;

async function startCapture(
  meetingId: string,
  channelId: string | null,
  command?: ControlCommand,
): Promise<void> {
  if (active.has(meetingId)) return;

  const platform = command?.source;
  if (platform === 'recall' && (recallHub === undefined || command?.recall === undefined)) {
    throw new Error('a Recall meeting needs the hub and the token from the api');
  }
  const source = makeSource({
    env,
    meetingId,
    channelId,
    discord,
    ...(platform ? { platform } : {}),
    ...(command?.zoom ? { zoom: command.zoom } : {}),
    ...(platform === 'recall' ? { recall: { hub: recallHub!, token: command!.recall!.token } } : {}),
  });
  active.set(meetingId, async () => {
    if (source instanceof ZoomRtmsSource) source.stop();
    else if (platform === 'recall') recallHub?.end(meetingId);
    // Leaving the voice channel ends the speaker streams, which ends runIngest.
    else if (discord) await discord.leave();
  });
  const transcriber = await makeTranscriber(env, command?.keyterms ?? []);
  const redis = createRedis();

  void runIngest({
    source,
    transcriber,
    redis,
    meetingId,
    onAsrHealth: (report) => publishAsrHealth(redis, report).then(() => undefined),
  })
    .then((published) =>
      console.log(JSON.stringify({ msg: 'capture finished', meetingId, published })),
    )
    .catch((err: unknown) =>
      console.error(JSON.stringify({ msg: 'capture failed', meetingId }), err),
    )
    .finally(() => {
      active.delete(meetingId);
      void redis.quit();
    });
}

async function stopCapture(meetingId: string): Promise<void> {
  const stop = active.get(meetingId);
  active.delete(meetingId);
  if (stop) await stop();
  else if (discord) await discord.leave();
}

/**
 * One-shot mode: replay a finite source for a single meeting, then exit.
 * This is how the e2e drives the worker, and it must NOT start the control
 * loop — a daemon that never exits would hang any caller that waits on the
 * process (which is exactly what a naive rewrite here broke).
 */
if (env.MEETING_ID && !useDiscord) {
  const source = makeSource({ env, meetingId: env.MEETING_ID, channelId: null, discord });
  const transcriber = await makeTranscriber(env);
  const redis = createRedis();
  const published = await runIngest({
    source,
    transcriber,
    redis,
    meetingId: env.MEETING_ID,
    onAsrHealth: (report) => publishAsrHealth(redis, report).then(() => undefined),
  });
  console.log(
    JSON.stringify({ msg: 'ingest complete', meetingId: env.MEETING_ID, published }),
  );
  await redis.quit();
  process.exit(0);
}

if (discord) {
  const orgId = env.ORG_ID;
  if (orgId === undefined || orgId === '') {
    throw new Error('ORG_ID is required for AUDIO_SOURCE=discord (run: node scripts/create-org.mjs)');
  }
  const webUrl = env.WEB_URL ?? 'http://localhost:5173';
  const api = new HttpMeetingsApi({
    apiUrl,
    orgId,
    ...(env.API_TOKEN ? { token: env.API_TOKEN } : {}),
  });
  await startBot(discord, {
    api,
    dashboardLink: createLinker({ webUrl, mint: () => api.link() }),
    // A token means the api runs with auth, so accounts exist: point people at sign-in.
    ...(env.API_TOKEN ? { signInLink: `${webUrl}/?view=signin` } : {}),
    post: async (channelId, text) => {
      await discord.announce(channelId, text);
    },
  });
}

// The api closes a meeting whose bot audio stays gone for its grace period, even when
// Recall's status webhook never arrives.
const statusRedis = createRedis();
recallHub = await createRecallHub({
  port: Number(env.RECALL_WS_PORT ?? 8090),
  onConnection: (meetingId, state) => {
    console.log(JSON.stringify({ msg: 'recall audio socket', meetingId, state }));
    void publishSourceStatus(statusRedis, {
      meetingId,
      status: state === 'closed' ? 'ENDED' : 'RESUMED',
      reason: state === 'closed' ? 'recall socket closed' : null,
    }).catch((err: unknown) => console.error(JSON.stringify({ msg: 'source status publish failed', meetingId }), err));
  },
});

// Daemon mode: stay alive and capture whatever the API tells us to.
const loop = startControlLoop({
  redis: createRedis(),
  group: 'ingest',
  consumer: `worker-${process.pid}`,
  announcer: discord,
  onConsent: (meetingId, messageId) => reportConsent(apiUrl, meetingId, messageId),
  startCapture,
  stopCapture,
});

console.log(JSON.stringify({ msg: 'ingest worker ready', source: env.AUDIO_SOURCE ?? 'wav' }));

process.on('SIGTERM', () => {
  loop.stop();
  void discord?.destroy();
});

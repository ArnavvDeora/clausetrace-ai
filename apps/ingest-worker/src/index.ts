import { createRedis, publishAsrHealth } from '@clausetrace/bus';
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

const active = new Set<string>();

async function startCapture(meetingId: string, channelId: string | null): Promise<void> {
  if (active.has(meetingId)) return;
  active.add(meetingId);

  const source = makeSource({ env, meetingId, channelId, discord });
  const transcriber = await makeTranscriber(env);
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
  active.delete(meetingId);
  // Leaving the voice channel ends the speaker streams, which ends runIngest.
  if (discord) await discord.leave();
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
    post: async (channelId, text) => {
      await discord.announce(channelId, text);
    },
  });
}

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

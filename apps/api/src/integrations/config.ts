import type { PlatformsConfig } from '../server.js';
import { createRecallClient } from './recall.js';

/**
 * Each platform is on only when everything it needs is set, and says so at startup:
 * a Zoom meeting that silently never opens is worse than a log line naming the gap.
 */
export function platformsFromEnv(env: NodeJS.ProcessEnv): PlatformsConfig {
  const config: PlatformsConfig = {};
  if (env.ORG_ID) config.orgId = env.ORG_ID;
  if (env.PUBLIC_URL) config.publicUrl = env.PUBLIC_URL;
  if (env.ZOOM_WEBHOOK_SECRET) config.zoomWebhookSecret = env.ZOOM_WEBHOOK_SECRET;
  if (env.RECALL_WEBHOOK_TOKEN) config.recallWebhookToken = env.RECALL_WEBHOOK_TOKEN;
  if (env.RECALL_API_KEY) {
    config.recall = createRecallClient({
      apiKey: env.RECALL_API_KEY,
      ...(env.RECALL_BASE_URL ? { baseUrl: env.RECALL_BASE_URL } : {}),
    });
  }

  const zoom = config.zoomWebhookSecret && config.orgId ? 'on' : 'off (needs ZOOM_WEBHOOK_SECRET and ORG_ID)';
  const recall = config.recall && config.publicUrl ? 'on' : 'off (needs RECALL_API_KEY and PUBLIC_URL)';
  console.log(JSON.stringify({ msg: 'platforms configured', zoom, meetAndTeams: recall }));
  return config;
}

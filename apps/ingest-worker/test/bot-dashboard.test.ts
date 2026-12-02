import { describe, it, expect } from 'vitest';
import { startBot } from '../src/bot/handler.js';
import { FakeDiscordGateway } from './fakes/discord.js';
import { FakeMeetingsApi } from './fakes/meetings-api.js';

describe('/clausetrace dashboard with accounts on', () => {
  it('links to the sign-in page privately, never to a token link', async () => {
    const gateway = new FakeDiscordGateway();
    await startBot(gateway, {
      api: new FakeMeetingsApi(),
      dashboardLink: () => 'http://dash/#t=tok',
      signInLink: 'http://dash/?view=signin',
    });
    const reply = await gateway.invoke({ kind: 'dashboard', userId: 'u1', voiceChannel: null });
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('http://dash/?view=signin');
    expect(reply.text).not.toContain('#t=');
    expect(reply.text).toMatch(/ask your team's admin for an invite/i);
  });
});

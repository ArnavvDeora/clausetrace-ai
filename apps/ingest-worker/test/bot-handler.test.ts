import { describe, it, expect, beforeEach } from 'vitest';
import { startBot } from '../src/bot/handler.js';
import type { BotCommand } from '../src/bot/commands.js';
import { FakeDiscordGateway } from './fakes/discord.js';
import { FakeMeetingsApi } from './fakes/meetings-api.js';

const general = { id: 'v1', name: 'General' };
const other = { id: 'v2', name: 'Design' };
const join = (
  voiceChannel: typeof general | null,
  title: string | null = null,
  agenda: string[] = [],
): BotCommand => ({
  kind: 'join',
  userId: 'u1',
  voiceChannel,
  title,
  agenda,
});
const end = (voiceChannel: typeof general | null): BotCommand => ({ kind: 'end', userId: 'u1', voiceChannel });

let gateway: FakeDiscordGateway;
let api: FakeMeetingsApi;
let posts: Array<[string, string]>;

beforeEach(async () => {
  gateway = new FakeDiscordGateway();
  api = new FakeMeetingsApi();
  posts = [];
  await startBot(gateway, {
    api,
    dashboardLink: (id) => (id === null ? 'http://dash/' : `http://dash/?meeting=${id}`),
    post: async (channelId, text) => {
      posts.push([channelId, text]);
    },
    pollMs: 5,
    pollTimes: 5,
  });
});

describe('the ClauseTrace bot', () => {
  it('registers its commands on start', () => {
    expect(gateway.registered).toBe(true);
  });

  it('opens a meeting with its agenda, and reads the agenda back to the room', async () => {
    const reply = await gateway.invoke(join(general, 'Login rework', ['Session store', 'Rollout']));
    expect(api.opened[0]).toMatchObject({ title: 'Login rework', agenda: ['Session store', 'Rollout'] });
    expect(reply.text).toContain('Agenda:\n1. Session store\n2. Rollout');
  });

  it('briefs the room on a topic, citing where each point came from', async () => {
    api.briefing = {
      topic: 'login',
      headline: 'Sessions are in Redis; refresh tokens are still open.',
      points: [{ text: 'Redis for sessions, one hour expiry', sources: [1] }],
      openQuestions: ['Do we need refresh tokens?'],
      notCovered: ['Rate limits for login'],
      suggestedAgenda: ['Rate limits for login', 'Refresh tokens'],
      sources: [{ n: 1, kind: 'summary', title: 'Auth service planning', date: '2026-10-14', meetingId: 'm1' }],
      generatedBy: 'llm',
    };
    const reply = await gateway.invoke({ kind: 'brief', userId: 'u1', voiceChannel: null, topic: 'login' });

    expect(api.briefed).toEqual(['login']);
    expect(reply.ephemeral).toBe(false);
    expect(reply.text).toContain('Sessions are in Redis');
    expect(reply.text).toContain('• Redis for sessions, one hour expiry [1]');
    expect(reply.text).toContain('Do we need refresh tokens?');
    expect(reply.text).toContain('Rate limits for login');
    expect(reply.text).toContain('[1] Auth service planning · 2026-10-14');
    expect(reply.text.length).toBeLessThanOrEqual(2000);
  });

  it('briefs on recent work when no topic is given', async () => {
    await gateway.invoke({ kind: 'brief', userId: 'u1', voiceChannel: null, topic: null });
    expect(api.briefed).toEqual(['our recent work']);
  });

  it('hands out the team’s dashboard link privately', async () => {
    const reply = await gateway.invoke({ kind: 'dashboard', userId: 'u1', voiceChannel: null });
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('http://dash/');
  });

  it('opens a meeting in the caller voice channel and links the dashboard', async () => {
    const reply = await gateway.invoke(join(general, 'Sprint planning'));
    expect(api.opened).toEqual([{ id: 'meeting-1', title: 'Sprint planning', channelId: 'v1' }]);
    expect(reply.ephemeral).toBe(false);
    expect(reply.text).toContain('<#v1>');
    expect(reply.text).toContain('Sprint planning');
    expect(reply.text).toContain('http://dash/?meeting=meeting-1');
  });

  it('names an untitled meeting after its channel', async () => {
    await gateway.invoke(join(general));
    expect(api.opened[0]!.title).toBe('Meeting in General');
  });

  it('asks the caller to join voice first', async () => {
    const reply = await gateway.invoke(join(null));
    expect(reply).toMatchObject({ ephemeral: true });
    expect(reply.text).toContain('Join a voice channel first');
    expect(api.opened).toHaveLength(0);
  });

  it('does not open a second meeting in the same channel', async () => {
    await gateway.invoke(join(general));
    const reply = await gateway.invoke(join(general));
    expect(api.opened).toHaveLength(1);
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('Already taking notes');
    expect(reply.text).toContain('http://dash/?meeting=meeting-1');
  });

  it('opens a new meeting when the previous one was closed from the dashboard', async () => {
    await gateway.invoke(join(general));
    await api.close('meeting-1');
    const reply = await gateway.invoke(join(general));
    expect(api.opened).toHaveLength(2);
    expect(reply.ephemeral).toBe(false);
  });

  it('refuses a second channel while a meeting runs elsewhere', async () => {
    await gateway.invoke(join(general));
    const reply = await gateway.invoke(join(other));
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('already in <#v1>');
    expect(api.opened).toHaveLength(1);
  });

  it('reports an api failure without recording a meeting', async () => {
    api.failNextOpen = new Error('api refused to open the meeting: 500');
    const reply = await gateway.invoke(join(general));
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain("Couldn't start the meeting");
    const retry = await gateway.invoke(join(general));
    expect(retry.ephemeral).toBe(false);
  });

  it('ends the meeting in the caller channel', async () => {
    await gateway.invoke(join(general));
    const reply = await gateway.invoke(end(general));
    expect(api.closed).toEqual(['meeting-1']);
    expect(reply.ephemeral).toBe(false);
    expect(reply.text).toContain('Meeting ended');
    expect(reply.text).toContain('http://dash/?meeting=meeting-1');
  });

  it('ends the only running meeting when the caller has left voice', async () => {
    await gateway.invoke(join(general));
    await gateway.invoke(end(null));
    expect(api.closed).toEqual(['meeting-1']);
  });

  it('says so when there is nothing to end', async () => {
    const reply = await gateway.invoke(end(general));
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('No meeting is running');
  });
});

describe('memory in Discord', () => {
  it('answers /ask from memory with its sources, using the meeting running in that channel', async () => {
    await gateway.invoke(join(general));
    const reply = await gateway.invoke({
      kind: 'ask',
      userId: 'u1',
      voiceChannel: general,
      question: 'where do sessions live?',
    });
    expect(api.asked).toEqual([['where do sessions live?', 'meeting-1']]);
    expect(reply.ephemeral).toBe(false);
    expect(reply.text).toContain('Redis [1].');
    expect(reply.text).toContain('[1] Sessions live in Redis · 2026-10-03');
  });

  it('lists what earlier meetings left open when a meeting starts', async () => {
    api.items = [{ text: 'Write the session store', owner: 'Dev', meetingTitle: 'Auth planning' }];
    const reply = await gateway.invoke(join(general));
    expect(reply.text).toContain('Open from earlier:');
    expect(reply.text).toContain('Write the session store (Dev, from Auth planning)');
  });

  it('posts the summary to the channel once it is written', async () => {
    await gateway.invoke(join(general));
    await gateway.invoke(end(general));
    api.closing.set('meeting-1', 'The team chose Redis for sessions.');
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toEqual([['v1', '📝 **Summary**\nThe team chose Redis for sessions.']]);
  });

  it('posts nothing if no summary appears in time', async () => {
    await gateway.invoke(join(general));
    await gateway.invoke(end(general));
    await new Promise((r) => setTimeout(r, 60));
    expect(posts).toEqual([]);
  });
});

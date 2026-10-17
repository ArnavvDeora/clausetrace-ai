import { describe, it, expect } from 'vitest';
import { COMMANDS, toBotCommand, type InteractionLike } from '../src/bot/commands.js';

function interaction(o: {
  name?: string;
  sub: string;
  title?: string | null;
  question?: string;
  voice?: { channelId: string; name: string } | null;
}): InteractionLike {
  return {
    commandName: o.name ?? 'clausetrace',
    user: { id: 'u1' },
    options: {
      getSubcommand: () => o.sub,
      getString: (n: string) =>
        n === 'title' ? (o.title ?? null) : n === 'question' ? (o.question ?? null) : null,
    },
    voiceOf: () =>
      o.voice ? { channelId: o.voice.channelId, channelName: o.voice.name } : null,
  };
}

describe('toBotCommand', () => {
  it('maps join with the caller voice channel and title', () => {
    expect(
      toBotCommand(interaction({ sub: 'join', title: 'Sprint planning', voice: { channelId: 'v1', name: 'General' } })),
    ).toEqual({ kind: 'join', userId: 'u1', voiceChannel: { id: 'v1', name: 'General' }, title: 'Sprint planning' });
  });

  it('maps a caller who is not in voice to a null channel', () => {
    expect(toBotCommand(interaction({ sub: 'end', voice: null }))).toEqual({
      kind: 'end',
      userId: 'u1',
      voiceChannel: null,
    });
  });

  it('ignores other commands and unknown subcommands', () => {
    expect(toBotCommand(interaction({ name: 'other', sub: 'join' }))).toBeNull();
    expect(toBotCommand(interaction({ sub: 'dance' }))).toBeNull();
  });

  it('maps dashboard to a request for the team’s link', () => {
    expect(toBotCommand(interaction({ sub: 'dashboard' }))).toEqual({
      kind: 'dashboard',
      userId: 'u1',
      voiceChannel: null,
    });
  });

  it('defines /clausetrace with join, end and dashboard, and /ask', () => {
    const def = COMMANDS[0] as { name: string; options: Array<{ name: string }> };
    expect(COMMANDS.map((c) => c.name)).toEqual(['clausetrace', 'ask']);
    expect(def.name).toBe('clausetrace');
    expect(def.options.map((o) => o.name)).toEqual(['join', 'end', 'dashboard']);
  });

  it('maps /ask to a question from whoever asked', () => {
    expect(
      toBotCommand(interaction({ name: 'ask', sub: '', question: 'where do sessions live?' })),
    ).toEqual({ kind: 'ask', userId: 'u1', voiceChannel: null, question: 'where do sessions live?' });
  });
});

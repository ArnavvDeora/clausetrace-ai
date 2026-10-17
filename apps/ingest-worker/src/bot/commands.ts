export interface VoiceChannelRef {
  id: string;
  name: string;
}

export type BotCommand =
  | {
      kind: 'join';
      userId: string;
      voiceChannel: VoiceChannelRef | null;
      title: string | null;
      agenda: string[];
    }
  | { kind: 'end'; userId: string; voiceChannel: VoiceChannelRef | null }
  | { kind: 'brief'; userId: string; voiceChannel: VoiceChannelRef | null; topic: string | null }
  | { kind: 'dashboard'; userId: string; voiceChannel: VoiceChannelRef | null }
  | { kind: 'ask'; userId: string; voiceChannel: VoiceChannelRef | null; question: string };

export interface BotReply {
  text: string;
  /** Visible only to the caller: used for mistakes, never for meeting events. */
  ephemeral: boolean;
}

export const COMMAND_NAME = 'clausetrace';

// Discord's numeric option types: 1 = subcommand, 3 = string.
export const COMMANDS = [
  {
    name: COMMAND_NAME,
    description: 'ClauseTrace meeting copilot',
    options: [
      {
        type: 1,
        name: 'join',
        description: 'Start taking notes in your current voice channel',
        options: [
          { type: 3, name: 'title', description: 'What the meeting is about', required: false },
          {
            type: 3,
            name: 'agenda',
            description: 'Items separated by semicolons: session store; refresh tokens',
            required: false,
          },
        ],
      },
      { type: 1, name: 'end', description: 'End the meeting and write the summary' },
      {
        type: 1,
        name: 'brief',
        description: 'Where the team left off, before you start',
        options: [{ type: 3, name: 'topic', description: 'What the meeting will be about', required: false }],
      },
      { type: 1, name: 'dashboard', description: "Get a link to your team's dashboard" },
    ],
  },
  {
    name: 'ask',
    description: "Ask your team's memory",
    options: [
      { type: 3, name: 'question', description: 'What do you want to know?', required: true },
    ],
  },
] as const;

export const ASK_COMMAND = 'ask';

/** The slice of a discord.js ChatInputCommandInteraction the bot reads. */
export interface InteractionLike {
  commandName: string;
  user: { id: string };
  options: {
    getSubcommand(): string;
    getString(name: string): string | null;
  };
  /** The caller's current voice channel, or null when they are not in one. */
  voiceOf(): { channelId: string; channelName: string } | null;
}

export function toBotCommand(i: InteractionLike): BotCommand | null {
  if (i.commandName !== COMMAND_NAME && i.commandName !== ASK_COMMAND) return null;
  const voice = i.voiceOf();
  const voiceChannel = voice === null ? null : { id: voice.channelId, name: voice.channelName };
  // Before the subcommand is read: /ask has none, and discord.js throws when asked for it.
  if (i.commandName === ASK_COMMAND) {
    const question = i.options.getString('question');
    return question ? { kind: 'ask', userId: i.user.id, voiceChannel, question } : null;
  }
  const sub = i.options.getSubcommand();
  if (sub === 'join') {
    const agenda = (i.options.getString('agenda') ?? '')
      .split(/[;\n]/)
      .map((s) => s.trim())
      .filter((s) => s !== '');
    return { kind: 'join', userId: i.user.id, voiceChannel, title: i.options.getString('title'), agenda };
  }
  if (sub === 'end') return { kind: 'end', userId: i.user.id, voiceChannel };
  if (sub === 'brief') {
    return { kind: 'brief', userId: i.user.id, voiceChannel, topic: i.options.getString('topic') };
  }
  if (sub === 'dashboard') return { kind: 'dashboard', userId: i.user.id, voiceChannel };
  return null;
}

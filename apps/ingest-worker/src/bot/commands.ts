export interface VoiceChannelRef {
  id: string;
  name: string;
}

export type BotCommand =
  | { kind: 'join'; userId: string; voiceChannel: VoiceChannelRef | null; title: string | null }
  | { kind: 'end'; userId: string; voiceChannel: VoiceChannelRef | null };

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
        options: [{ type: 3, name: 'title', description: 'What the meeting is about', required: false }],
      },
      { type: 1, name: 'end', description: 'End the meeting and write the summary' },
    ],
  },
] as const;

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
  if (i.commandName !== COMMAND_NAME) return null;
  const voice = i.voiceOf();
  const voiceChannel = voice === null ? null : { id: voice.channelId, name: voice.channelName };
  const sub = i.options.getSubcommand();
  if (sub === 'join') {
    return { kind: 'join', userId: i.user.id, voiceChannel, title: i.options.getString('title') };
  }
  if (sub === 'end') return { kind: 'end', userId: i.user.id, voiceChannel };
  return null;
}

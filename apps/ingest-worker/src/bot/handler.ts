import type { BotCommand, BotReply, VoiceChannelRef } from './commands.js';
import type { MeetingsApi } from './meetings-api.js';
import type { CommandGatewayPort } from './ports.js';

export interface BotDeps {
  api: MeetingsApi;
  dashboardLink: (meetingId: string) => string;
}

const privately = (text: string): BotReply => ({ text, ephemeral: true });
const publicly = (text: string): BotReply => ({ text, ephemeral: false });

export function createCommandHandler(deps: BotDeps): (cmd: BotCommand) => Promise<BotReply> {
  // voice channel id → meeting id. In memory: a restarted worker has also left the
  // channel, so a forgotten meeting is one that is no longer being captured anyway.
  const sessions = new Map<string, string>();

  /** Drops sessions closed elsewhere (the dashboard's End button) so they cannot block a new one. */
  async function prune(): Promise<void> {
    for (const [channelId, meetingId] of sessions) {
      if (!(await deps.api.isOpen(meetingId))) sessions.delete(channelId);
    }
  }

  async function join(voice: VoiceChannelRef | null, title: string | null): Promise<BotReply> {
    if (voice === null) return privately('Join a voice channel first, then run `/clausetrace join`.');
    await prune();

    const here = sessions.get(voice.id);
    if (here !== undefined) {
      return privately(`Already taking notes in <#${voice.id}>: ${deps.dashboardLink(here)}`);
    }
    // One worker holds one voice connection.
    const elsewhere = [...sessions.keys()][0];
    if (elsewhere !== undefined) {
      return privately(`ClauseTrace is already in <#${elsewhere}>. End that meeting first.`);
    }

    const name = title ?? `Meeting in ${voice.name}`;
    try {
      const id = await deps.api.open({ title: name, channelId: voice.id });
      sessions.set(voice.id, id);
      return publicly(`🎙️ Taking notes for **${name}** in <#${voice.id}>. Live view: ${deps.dashboardLink(id)}`);
    } catch (err: unknown) {
      return privately(`Couldn't start the meeting: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function end(voice: VoiceChannelRef | null): Promise<BotReply> {
    await prune();
    let channelId = voice?.id;
    // Someone who already left voice can still end the only meeting there is.
    if (channelId === undefined || !sessions.has(channelId)) {
      channelId = sessions.size === 1 ? [...sessions.keys()][0] : undefined;
    }
    const meetingId = channelId === undefined ? undefined : sessions.get(channelId);
    if (channelId === undefined || meetingId === undefined) {
      return privately('No meeting is running in your voice channel.');
    }

    try {
      await deps.api.close(meetingId);
      sessions.delete(channelId);
      return publicly(`✅ Meeting ended. The summary is being written: ${deps.dashboardLink(meetingId)}`);
    } catch (err: unknown) {
      return privately(`Couldn't end the meeting: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return (cmd) => (cmd.kind === 'join' ? join(cmd.voiceChannel, cmd.title) : end(cmd.voiceChannel));
}

export function startBot(gateway: CommandGatewayPort, deps: BotDeps): Promise<void> {
  return gateway.serveCommands(createCommandHandler(deps));
}

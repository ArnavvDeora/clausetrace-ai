import type { BotCommand, BotReply, VoiceChannelRef } from './commands.js';
import type { MeetingsApi } from './meetings-api.js';
import type { CommandGatewayPort } from './ports.js';

export interface BotDeps {
  api: MeetingsApi;
  /** A meeting's live view, or the team's front page for null. */
  dashboardLink: (meetingId: string | null) => string | Promise<string>;
  /** Posts into a channel; absent, the summary is not posted when a meeting ends. */
  post?: (channelId: string, text: string) => Promise<void>;
  /** How often, and how many times, to look for the summary after a meeting ends. */
  pollMs?: number;
  pollTimes?: number;
}

/** A join reply is read at a glance; a longer backlog belongs on the dashboard. */
const OPEN_ITEMS_SHOWN = 5;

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
      return privately(`Already taking notes in <#${voice.id}>: ${await deps.dashboardLink(here)}`);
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
      const started = `🎙️ Taking notes for **${name}** in <#${voice.id}>. Live view: ${await deps.dashboardLink(id)}`;
      // What earlier meetings promised is the first thing worth saying in this one.
      const open = (await deps.api.openItems().catch(() => [])).slice(0, OPEN_ITEMS_SHOWN);
      if (open.length === 0) return publicly(started);
      const lines = open.map(
        (i) => `• ${i.text} (${i.owner ? `${i.owner}, ` : ''}from ${i.meetingTitle})`,
      );
      return publicly(`${started}\nOpen from earlier:\n${lines.join('\n')}`);
    } catch (err: unknown) {
      return privately(`Couldn't start the meeting: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function ask(voice: VoiceChannelRef | null, question: string): Promise<BotReply> {
    await prune();
    // The meeting running in the asker's channel is left out: it is asking, not answering.
    const meetingId = voice ? (sessions.get(voice.id) ?? null) : null;
    try {
      const a = await deps.api.ask(question, meetingId);
      const sources = a.citations.map((c) => `[${c.n}] ${c.title} · ${c.date}`).join('\n');
      return publicly(sources === '' ? a.answer : `${a.answer}\n${sources}`);
    } catch (err: unknown) {
      return privately(`Couldn't ask memory: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The summary arrives after the reply: closure writes it once the final notes land. */
  async function postClosing(channelId: string, meetingId: string): Promise<void> {
    if (!deps.post) return;
    for (let i = 0; i < (deps.pollTimes ?? 24); i++) {
      await new Promise((r) => setTimeout(r, deps.pollMs ?? 5_000));
      const text = await deps.api.closingText(meetingId).catch(() => null);
      if (text !== null) {
        await deps.post(channelId, `📝 **Summary**\n${text}`).catch(() => undefined);
        return;
      }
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
      void postClosing(channelId, meetingId);
      return publicly(`✅ Meeting ended. The summary is being written: ${await deps.dashboardLink(meetingId)}`);
    } catch (err: unknown) {
      return privately(`Couldn't end the meeting: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function dashboard(): Promise<BotReply> {
    return privately(
      `Your team's dashboard: ${await deps.dashboardLink(null)}
The link works for 30 days. Share it only inside the team.`,
    );
  }

  return (cmd) => {
    if (cmd.kind === 'dashboard') return dashboard();
    if (cmd.kind === 'join') return join(cmd.voiceChannel, cmd.title);
    if (cmd.kind === 'ask') return ask(cmd.voiceChannel, cmd.question);
    return end(cmd.voiceChannel);
  };
}

export function startBot(gateway: CommandGatewayPort, deps: BotDeps): Promise<void> {
  return gateway.serveCommands(createCommandHandler(deps));
}

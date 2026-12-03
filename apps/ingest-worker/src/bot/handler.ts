import type { BotCommand, BotReply, VoiceChannelRef } from './commands.js';
import type { MeetingsApi } from './meetings-api.js';
import type { CommandGatewayPort } from './ports.js';
import type { Brief } from '@clausetrace/shared';

const DEFAULT_TOPIC = 'our recent work';
/** Discord refuses a message over 2000 characters. */
const DISCORD_LIMIT = 2000;

/** One message a person reads before the call: where we are, what is open, what to cover. */
export function formatBrief(b: Brief): string {
  const parts = [`📋 **Brief: ${b.topic}**\n${b.headline}`];
  if (b.points.length > 0) {
    parts.push(b.points.map((p) => `• ${p.text} ${p.sources.map((n) => `[${n}]`).join('')}`).join('\n'));
  }
  if (b.openQuestions.length > 0) {
    parts.push(`**Still open**\n${b.openQuestions.map((q) => `• ${q}`).join('\n')}`);
  }
  if (b.notCovered.length > 0) {
    parts.push(`**Not covered last time**\n${b.notCovered.map((a) => `• ${a}`).join('\n')}`);
  }
  if (b.suggestedAgenda.length > 0) {
    parts.push(
      `**Suggested agenda**\n${b.suggestedAgenda.map((a, i) => `${i + 1}. ${a}`).join('\n')}`,
    );
  }
  const cited = new Set(b.points.flatMap((p) => p.sources));
  const sources = b.sources.filter((s) => cited.has(s.n));
  if (sources.length > 0) {
    parts.push(sources.map((s) => `[${s.n}] ${s.title} · ${s.date}`).join('\n'));
  }
  const text = parts.join('\n\n');
  return text.length <= DISCORD_LIMIT ? text : `${text.slice(0, DISCORD_LIMIT - 1)}…`;
}

export interface BotDeps {
  api: MeetingsApi;
  /** A meeting's live view, or the team's front page for null. */
  dashboardLink: (meetingId: string | null) => string | Promise<string>;
  /**
   * With accounts on, the team's front door is the sign-in page: the dashboard command
   * links there instead of handing out a token link.
   */
  signInLink?: string;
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

  async function join(
    voice: VoiceChannelRef | null,
    title: string | null,
    agenda: string[],
  ): Promise<BotReply> {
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
      const id = await deps.api.open({
        title: name,
        channelId: voice.id,
        ...(agenda.length > 0 ? { agenda } : {}),
      });
      sessions.set(voice.id, id);
      const parts = [
        `🎙️ Taking notes for **${name}** in <#${voice.id}>. Live view: ${await deps.dashboardLink(id)}`,
      ];
      if (agenda.length > 0) {
        parts.push(`Agenda:\n${agenda.map((a, i) => `${i + 1}. ${a}`).join('\n')}`);
      }
      // What earlier meetings promised is the first thing worth saying in this one.
      const open = (await deps.api.openItems().catch(() => [])).slice(0, OPEN_ITEMS_SHOWN);
      if (open.length > 0) {
        const lines = open.map(
          (i) => `• ${i.text} (${i.owner ? `${i.owner}, ` : ''}from ${i.meetingTitle})`,
        );
        parts.push(`Open from earlier:\n${lines.join('\n')}`);
      }
      return publicly(parts.join('\n'));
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
    if (deps.signInLink !== undefined) {
      return privately(
        `Sign in to your team's dashboard: ${deps.signInLink}\n` +
          "No account yet? Ask your team's admin for an invite.",
      );
    }
    return privately(
      `Your team's dashboard: ${await deps.dashboardLink(null)}\n` +
        'The link works for 30 days. Share it only inside the team.',
    );
  }

  async function brief(topic: string | null): Promise<BotReply> {
    try {
      return publicly(formatBrief(await deps.api.brief(topic ?? DEFAULT_TOPIC)));
    } catch (err: unknown) {
      return privately(`Couldn't write the brief: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return (cmd) => {
    if (cmd.kind === 'dashboard') return dashboard();
    if (cmd.kind === 'brief') return brief(cmd.topic);
    if (cmd.kind === 'join') return join(cmd.voiceChannel, cmd.title, cmd.agenda);
    if (cmd.kind === 'ask') return ask(cmd.voiceChannel, cmd.question);
    return end(cmd.voiceChannel);
  };
}

export function startBot(gateway: CommandGatewayPort, deps: BotDeps): Promise<void> {
  return gateway.serveCommands(createCommandHandler(deps));
}

import {
  Client,
  GatewayIntentBits,
  ChannelType,
  Events,
  MessageFlags,
  type RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';
import {
  joinVoiceChannel,
  EndBehaviorType,
  VoiceConnectionStatus,
  type VoiceConnection,
  type DiscordGatewayAdapterCreator,
} from '@discordjs/voice';
import prism from 'prism-media';
import { AsyncQueue } from '@clausetrace/shared';
import { RECONNECTED_TEXT, watchVoiceConnection } from './voice-watchdog.js';
import type { AnnouncerPort, SpeakerAudio, VoiceReceiverPort } from './ports.js';
import { COMMANDS, toBotCommand, type BotCommand, type BotReply } from '../bot/commands.js';
import type { CommandGatewayPort } from '../bot/ports.js';

export interface DiscordClientOptions {
  token: string;
  guildId: string;
}

/**
 * Real adapter for both ports. Discord delivers one Opus stream per speaking user;
 * each is decoded to 48 kHz 16-bit stereo PCM and surfaced as a SpeakerAudio.
 */
export class DiscordClient implements VoiceReceiverPort, AnnouncerPort, CommandGatewayPort {
  private readonly client: Client;
  private connection: VoiceConnection | null = null;
  // Replaced on every join: leave() closes the queue for good, and the next
  // meeting in this process must not inherit a finished one.
  private out = new AsyncQueue<SpeakerAudio>();
  private readonly open = new Set<string>();
  private unwatch: (() => void) | null = null;

  constructor(private readonly opts: DiscordClientOptions) {
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    });
  }

  async connect(): Promise<void> {
    // Listen before logging in: the ready event can fire before login() resolves,
    // and a listener attached afterwards would wait forever.
    const ready = new Promise<void>((resolve) => this.client.once(Events.ClientReady, () => resolve()));
    await this.client.login(this.opts.token);
    await ready;
  }

  async announce(channelId: string, text: string): Promise<string> {
    const channel = await this.client.channels.fetch(channelId);
    if (channel === null || !channel.isTextBased() || !('send' in channel)) {
      throw new Error(`channel ${channelId} is not text-capable`);
    }
    const message = await channel.send(text);
    return message.id;
  }

  async serveCommands(handle: (cmd: BotCommand) => Promise<BotReply>): Promise<void> {
    // Guild-scoped: registered instantly, where global commands take up to an hour.
    await this.client.application!.commands.set(
      COMMANDS as unknown as RESTPostAPIApplicationCommandsJSONBody[],
      this.opts.guildId,
    );

    this.client.on(Events.InteractionCreate, (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      const cmd = toBotCommand({
        commandName: interaction.commandName,
        user: { id: interaction.user.id },
        options: {
          getSubcommand: () => interaction.options.getSubcommand(),
          getString: (name) => interaction.options.getString(name),
        },
        voiceOf: () => {
          const state = interaction.guild?.voiceStates.cache.get(interaction.user.id);
          return state?.channelId && state.channel
            ? { channelId: state.channelId, channelName: state.channel.name }
            : null;
        },
      });
      if (cmd === null) return;

      void (async () => {
        // Discord drops an interaction not acknowledged within 3 s; opening a
        // meeting can take longer than that.
        await interaction.deferReply();
        // The handler reports its own failures; this catches the api being
        // unreachable, so the room never watches "thinking…" until it expires.
        const reply = await handle(cmd).catch(
          (err: unknown): BotReply => ({
            text: `Something went wrong: ${err instanceof Error ? err.message : String(err)}`,
            ephemeral: true,
          }),
        );
        if (reply.ephemeral) {
          // The visibility of a deferred reply is fixed at defer time, so a private
          // answer replaces the public placeholder.
          await interaction.deleteReply();
          await interaction.followUp({ content: reply.text, flags: MessageFlags.Ephemeral });
        } else {
          await interaction.editReply(reply.text);
        }
      })().catch((err: unknown) =>
        console.error(JSON.stringify({ msg: 'slash command failed', command: cmd.kind }), err),
      );
    });
  }

  async join(channelId: string): Promise<void> {
    const channel = await this.client.channels.fetch(channelId);
    if (channel === null || channel.type !== ChannelType.GuildVoice) {
      throw new Error(`channel ${channelId} is not a guild voice channel`);
    }

    const connection = joinVoiceChannel({
      channelId,
      guildId: this.opts.guildId,
      // discord.js exposes this as InternalDiscordGatewayAdapterCreator while
      // @discordjs/voice declares DiscordGatewayAdapterCreator. The two are
      // structurally identical; the mismatch is a long-standing packaging quirk.
      adapterCreator: channel.guild.voiceAdapterCreator as unknown as DiscordGatewayAdapterCreator,
      selfDeaf: false, // must hear to transcribe
    });
    this.connection = connection;
    this.out = new AsyncQueue<SpeakerAudio>();
    this.open.clear();
    this.unwatch = watchVoiceConnection(
      {
        get status() {
          return connection.state.status;
        },
        onStatus: (listener) => {
          connection.on('stateChange', (_old, next) => listener(next.status));
        },
        rejoin: () => connection.rejoin(),
        destroy: () => connection.destroy(),
      },
      {
        onRecovered: () => {
          void this.announce(channelId, RECONNECTED_TEXT).catch(() => undefined);
        },
        // Failing the speaker queue fails the source, which runIngest reports as ASR DOWN.
        onGiveUp: (err) => this.out.fail(err),
      },
    );

    connection.receiver.speaking.on('start', (userId) => {
      if (this.open.has(userId)) return;
      this.open.add(userId);

      const opus = connection.receiver.subscribe(userId, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 },
      });
      const decoder = new prism.opus.Decoder({ rate: 48_000, channels: 2, frameSize: 960 });
      const pcm = new AsyncQueue<Buffer>();

      opus.pipe(decoder);
      decoder.on('data', (buf: Buffer) => pcm.push(buf));
      decoder.on('end', () => {
        pcm.close();
        this.open.delete(userId);
      });
      decoder.on('error', (err) => pcm.fail(err));

      const member = this.client.guilds.cache.get(this.opts.guildId)?.members.cache.get(userId);

      this.out.push({ userId, displayName: member?.displayName ?? userId, pcm });
    });
  }

  speakers(): AsyncIterable<SpeakerAudio> {
    return this.out;
  }

  async leave(): Promise<void> {
    this.unwatch?.();
    this.unwatch = null;
    // The watchdog may already have destroyed it on give-up; destroying twice throws.
    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }
    this.connection = null;
    this.out.close();
  }

  async destroy(): Promise<void> {
    await this.leave();
    await this.client.destroy();
  }
}

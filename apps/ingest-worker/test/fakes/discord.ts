import { AsyncQueue } from '@clausetrace/shared';
import type { SpeakerAudio, VoiceReceiverPort, AnnouncerPort } from '../../src/discord/ports.js';
import type { BotCommand, BotReply } from '../../src/bot/commands.js';
import type { CommandGatewayPort } from '../../src/bot/ports.js';

/** Builds `ms` of 48 kHz 16-bit stereo at a constant amplitude. */
export function stereo48(ms: number, amplitude: number): Buffer {
  const frames = (48_000 * ms) / 1000;
  const b = Buffer.alloc(frames * 4); // 2 channels * 2 bytes
  for (let i = 0; i < frames; i++) {
    b.writeInt16LE(amplitude, i * 4);
    b.writeInt16LE(amplitude, i * 4 + 2);
  }
  return b;
}

export class FakeVoiceReceiver implements VoiceReceiverPort {
  joined: string | null = null;
  left = false;
  private readonly out = new AsyncQueue<SpeakerAudio>();
  private readonly streams = new Map<string, AsyncQueue<Buffer>>();

  async join(channelId: string): Promise<void> {
    this.joined = channelId;
  }

  async leave(): Promise<void> {
    this.left = true;
  }

  speakers(): AsyncIterable<SpeakerAudio> {
    return this.out;
  }

  /** Simulates a user speaking; opens their stream on first call. */
  speak(userId: string, displayName: string, pcm: Buffer): void {
    let q = this.streams.get(userId);
    if (q === undefined) {
      q = new AsyncQueue<Buffer>();
      this.streams.set(userId, q);
      this.out.push({ userId, displayName, pcm: q });
    }
    q.push(pcm);
  }

  end(): void {
    for (const q of this.streams.values()) q.close();
    this.out.close();
  }
}

export class FakeAnnouncer implements AnnouncerPort {
  readonly announced: Array<{ channelId: string; text: string }> = [];
  private n = 0;

  async announce(channelId: string, text: string): Promise<string> {
    this.announced.push({ channelId, text });
    this.n++;
    return `msg-${this.n}`;
  }
}

/** Stands in for Discord's interaction stream: tests invoke commands directly. */
export class FakeDiscordGateway implements CommandGatewayPort {
  registered = false;
  private handle: ((cmd: BotCommand) => Promise<BotReply>) | null = null;

  async serveCommands(handle: (cmd: BotCommand) => Promise<BotReply>): Promise<void> {
    this.registered = true;
    this.handle = handle;
  }

  invoke(cmd: BotCommand): Promise<BotReply> {
    if (this.handle === null) throw new Error('serveCommands was never called');
    return this.handle(cmd);
  }
}

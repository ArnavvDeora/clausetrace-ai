import {
  ackControl,
  consumeControl,
  ensureControlGroup,
  type ControlCommand,
  type RedisClient,
} from '@clausetrace/bus';
import type { AnnouncerPort } from './discord/ports.js';
import { CONSENT_TEXT } from './sources/discord-voice.js';

export interface ControlLoopDeps {
  redis: RedisClient;
  group: string;
  consumer: string;
  announcer?: AnnouncerPort;
  /** Persist the consent message id against the meeting. */
  onConsent?: (meetingId: string, messageId: string) => Promise<void>;
  /** The whole command too: where the meeting is held and how to reach it. */
  startCapture: (meetingId: string, channelId: string | null, command: ControlCommand) => Promise<void>;
  stopCapture: (meetingId: string) => Promise<void>;
  onError?: (err: unknown) => void;
}

export interface ControlLoopHandle {
  stop(): void;
  done: Promise<void>;
}

export function startControlLoop(deps: ControlLoopDeps): ControlLoopHandle {
  let running = true;

  const done = (async () => {
    await ensureControlGroup(deps.redis, deps.group);

    for await (const entry of consumeControl(
      deps.redis,
      deps.group,
      deps.consumer,
      200,
      () => running,
    )) {
      const { type, meetingId, channelId } = entry.command;

      // One unserviceable command — a missing credential, a channel the bot cannot
      // join — must not end the loop: the worker is a long-lived process and the
      // next meeting still needs it. The entry is acked either way, so a poison
      // command is not redelivered forever.
      try {
        if (type === 'join') {
          // Consent is posted BEFORE capture begins — a legal requirement, not a nicety.
          if (deps.announcer && channelId !== null) {
            const messageId = await deps.announcer.announce(channelId, CONSENT_TEXT);
            await deps.onConsent?.(meetingId, messageId);
          }
          await deps.startCapture(meetingId, channelId, entry.command);
        } else {
          await deps.stopCapture(meetingId);
        }
      } catch (err: unknown) {
        if (deps.onError) deps.onError(err);
        else console.error(JSON.stringify({ msg: 'control command failed', type, meetingId }), err);
      }

      await ackControl(deps.redis, deps.group, entry.seq);
    }

    await deps.redis.quit();
  })().catch((err: unknown) => {
    if (deps.onError) deps.onError(err);
    else console.error(JSON.stringify({ msg: 'control loop failed' }), err);
  });

  return {
    stop() {
      running = false;
    },
    done,
  };
}

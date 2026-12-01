import type { Pool } from 'pg';
import { closeMeeting, getMeeting, idleMeetings, openMeetingIds, staleMeetings } from '../db/meetings.js';
import { meetingPlatform } from '../db/platforms.js';
import type { RecallClient } from '../integrations/recall.js';

export interface ClosedMeeting {
  mttrSeconds: number;
  closedAt: string;
}

/**
 * Closing is one path wherever it starts: the dashboard, Zoom's stream stopping,
 * Recall's call ending, the audio socket going quiet, or the inactivity sweeper.
 * Idempotent: the database closes a meeting once, so only the first caller tears down
 * ingestion and tells a Recall bot to leave.
 */
export type MeetingCloser = (
  existing: { id: string; channelId: string | null },
  reason: string,
) => Promise<ClosedMeeting | null>;

export function createMeetingCloser(deps: {
  pool: Pool;
  recall?: RecallClient | undefined;
  onClosed?: ((meetingId: string, channelId: string | null, closed: ClosedMeeting & { reason: string }) => void) | undefined;
}): MeetingCloser {
  return async (existing, reason) => {
    const closed = await closeMeeting(deps.pool, existing.id);
    if (closed === null) return null;
    console.log(JSON.stringify({ msg: 'meeting closed', meetingId: existing.id, reason }));
    deps.onClosed?.(existing.id, existing.channelId, { ...closed, reason });
    const where = await meetingPlatform(deps.pool, existing.id);
    // Recall said the bot is out (call_ended, done, fatal): asking it to leave only errors.
    const botAlreadyOut = reason.startsWith('recall:');
    if (where?.platform === 'recall' && where.externalId && deps.recall && !botAlreadyOut) {
      void deps.recall.leaveCall(where.externalId).catch((err: unknown) =>
        console.error(JSON.stringify({ msg: 'recall leave failed', meetingId: existing.id }), err),
      );
    }
    return closed;
  };
}

/** How long a closed audio socket may stay closed before the meeting is closed for it. */
export const SOURCE_END_GRACE_MS = 60_000;

/**
 * The worker says a meeting's audio source ended (Recall's socket closed). A bot can
 * reconnect, so the meeting closes only after a grace period with no new audio.
 */
export interface SourceEndWatcher {
  sourceEnded(meetingId: string): void;
  /** Audio, or a transcript line, arrived: the meeting is alive. */
  audioResumed(meetingId: string): void;
  /** The meeting closed some other way: nothing left to wait for. */
  forget(meetingId: string): void;
  stop(): void;
}

export function createSourceEndWatcher(deps: {
  close: (meetingId: string) => Promise<void>;
  graceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): SourceEndWatcher {
  const grace = deps.graceMs ?? SOURCE_END_GRACE_MS;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    });
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const timers = new Map<string, unknown>();

  const cancel = (meetingId: string): void => {
    const t = timers.get(meetingId);
    if (t !== undefined) clearTimer(t);
    timers.delete(meetingId);
  };

  return {
    sourceEnded(meetingId) {
      if (timers.has(meetingId)) return;
      console.log(JSON.stringify({ msg: 'audio source ended, closing after grace', meetingId, graceMs: grace }));
      timers.set(
        meetingId,
        setTimer(() => {
          timers.delete(meetingId);
          void deps.close(meetingId).catch((err: unknown) =>
            console.error(JSON.stringify({ msg: 'close after source end failed', meetingId }), err),
          );
        }, grace),
      );
    },
    audioResumed(meetingId) {
      if (timers.has(meetingId)) console.log(JSON.stringify({ msg: 'audio resumed, close cancelled', meetingId }));
      cancel(meetingId);
    },
    forget: cancel,
    stop() {
      for (const id of [...timers.keys()]) cancel(id);
    },
  };
}

export const IDLE_QUIET_MS = 10 * 60_000;
export const IDLE_EMPTY_MS = 15 * 60_000;
/** Only recent meetings are swept: an old open row is history, not a live call. */
export const IDLE_WITHIN_MS = 12 * 60 * 60_000;

/**
 * The safety net: a live meeting with no final transcript line for 10 minutes (or none
 * at all 15 minutes after it opened) is closed, and the log says why.
 */
export interface SweepOptions {
  /**
   * When the worker last published for a meeting (its Redis stream), or null. Saved
   * lines lag behind it when no api consumer is running (after a restart, say), so a
   * meeting whose audio still flows is never closed on saved lines alone (review I1).
   */
  lastActivityMs?: (meetingId: string) => Promise<number | null>;
  now?: () => number;
}

export async function sweepIdleMeetings(
  pool: Pool,
  close: MeetingCloser,
  opts: SweepOptions = {},
): Promise<string[]> {
  const now = opts.now ?? Date.now;
  const idle = await idleMeetings(pool, {
    quietMs: IDLE_QUIET_MS,
    emptyMs: IDLE_EMPTY_MS,
    withinMs: IDLE_WITHIN_MS,
  });
  const closed: string[] = [];
  for (const m of idle) {
    const existing = await getMeeting(pool, m.id);
    if (existing === null) continue;
    const active = await opts.lastActivityMs?.(m.id).catch(() => null);
    if (active !== undefined && active !== null && now() - active < IDLE_QUIET_MS) {
      console.log(JSON.stringify({ msg: 'idle by saved lines, but audio still flows: kept open', meetingId: m.id }));
      continue;
    }
    console.log(
      JSON.stringify({
        msg: 'closing idle meeting',
        meetingId: m.id,
        why: m.lastLineAt === null ? 'no transcript 15 min after start' : 'no final line for 10 min',
        lastLineAt: m.lastLineAt,
      }),
    );
    if ((await close(existing, 'idle')) !== null) closed.push(m.id);
  }
  return closed;
}

/** Older than this and quiet: a meeting left "Live" by a crash or an old bug. */
export const STALE_AFTER_MS = IDLE_WITHIN_MS;

/**
 * Open meetings older than 12 hours with no activity are closed as 'stale' (review M5).
 * The closer's caller skips the summary for that reason: nobody is waiting for one, and
 * a first boot must not spend the model budget on history.
 */
export async function sweepStaleMeetings(
  pool: Pool,
  close: MeetingCloser,
  opts: SweepOptions = {},
): Promise<string[]> {
  const now = opts.now ?? Date.now;
  const closed: string[] = [];
  for (const id of await staleMeetings(pool, STALE_AFTER_MS, IDLE_QUIET_MS)) {
    const active = await opts.lastActivityMs?.(id).catch(() => null);
    if (active !== undefined && active !== null && now() - active < IDLE_QUIET_MS) continue;
    const existing = await getMeeting(pool, id);
    if (existing === null) continue;
    console.log(JSON.stringify({ msg: 'closing stale meeting', meetingId: id }));
    if ((await close(existing, 'stale')) !== null) closed.push(id);
  }
  return closed;
}

/**
 * At boot: start consuming every open, recent meeting again, so its lines keep being
 * saved (and its notes kept) whether or not anyone has the dashboard open (review I1).
 */
export async function resumeOpenMeetings(pool: Pool, consume: (meetingId: string) => void): Promise<string[]> {
  const ids = await openMeetingIds(pool, IDLE_WITHIN_MS);
  for (const id of ids) consume(id);
  if (ids.length > 0) console.log(JSON.stringify({ msg: 'resumed open meetings', count: ids.length }));
  return ids;
}

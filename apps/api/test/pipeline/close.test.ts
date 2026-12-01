import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting, getMeeting } from '../../src/db/meetings.js';
import { linkPlatform } from '../../src/db/platforms.js';
import {
  createMeetingCloser,
  createSourceEndWatcher,
  sweepIdleMeetings,
} from '../../src/pipeline/close.js';

describe('the source-end watcher', () => {
  function harness() {
    const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
    const closed: string[] = [];
    const watcher = createSourceEndWatcher({
      close: async (id) => {
        closed.push(id);
      },
      setTimer: (fn, ms) => {
        const t = { fn, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clearTimer: (h) => {
        (h as { cleared: boolean }).cleared = true;
      },
    });
    const fire = () => timers.filter((t) => !t.cleared).forEach((t) => t.fn());
    return { watcher, timers, closed, fire };
  }

  it('closes the meeting 60 s after its audio socket closed', () => {
    const { watcher, timers, closed, fire } = harness();
    watcher.sourceEnded('m1');
    watcher.sourceEnded('m1'); // a second report does not start a second timer
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(60_000);
    fire();
    expect(closed).toEqual(['m1']);
  });

  it('does not close when audio resumes within the grace period', () => {
    const { watcher, closed, fire } = harness();
    watcher.sourceEnded('m1');
    watcher.audioResumed('m1');
    fire();
    expect(closed).toEqual([]);
  });
});

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'close-paths');
});
afterAll(async () => {
  await pool.end();
});

async function line(meetingId: string, externalId: string, minutesAgo: number): Promise<void> {
  await pool.query(
    `insert into transcript_segments (meeting_id, external_id, speaker, text, is_final, ts, seq, created_at)
     values ($1, $2, 'A', 'hello', true, now(), $3, now() - make_interval(mins => $4))`,
    [meetingId, externalId, `${Date.now()}-0`, minutesAgo],
  );
}

describe('the meeting closer', () => {
  it('closes once and tells a Recall bot to leave once, however many paths race', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Race', severity: 'SEV-3' });
    const bot = `bot-race-${id}`;
    await linkPlatform(pool, id, 'recall', bot);
    const left: string[] = [];
    const notified: string[] = [];
    const close = createMeetingCloser({
      pool,
      recall: {
        createBot: async () => ({ id: 'x' }),
        leaveCall: async (bot) => {
          left.push(bot);
        },
      },
      onClosed: (mid, _c, info) => notified.push(`${mid}:${info.reason}`),
    });
    const results = await Promise.all([
      close({ id, channelId: null }, 'socket'),
      close({ id, channelId: null }, 'recall:done'),
      close({ id, channelId: null }, 'idle'),
    ]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(notified).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(left).toEqual([bot]);
  });
});

describe('the inactivity sweeper', () => {
  it('closes a live meeting quiet for 10 minutes, and leaves a talking one open', async () => {
    const quiet = await createMeeting(pool, { orgId, title: 'Quiet', severity: 'SEV-3' });
    await line(quiet, 'q-1', 11);
    const talking = await createMeeting(pool, { orgId, title: 'Talking', severity: 'SEV-3' });
    await line(talking, 't-1', 11);
    await line(talking, 't-2', 1);
    const fresh = await createMeeting(pool, { orgId, title: 'Not started yet', severity: 'SEV-3' });
    const empty = await createMeeting(pool, { orgId, title: 'Nobody spoke', severity: 'SEV-3' });
    await pool.query(`update meetings set created_at = now() - interval '16 minutes' where id = $1`, [empty]);

    const reasons: string[] = [];
    const close = createMeetingCloser({ pool, onClosed: (id, _c, info) => reasons.push(`${id}:${info.reason}`) });
    const closed = await sweepIdleMeetings(pool, close);

    expect(closed).toEqual(expect.arrayContaining([quiet, empty]));
    expect(closed).not.toContain(talking);
    expect(closed).not.toContain(fresh);
    expect(reasons).toContain(`${quiet}:idle`);
    expect((await getMeeting(pool, talking))!.closedAt).toBeNull();
    expect((await getMeeting(pool, quiet))!.closedAt).not.toBeNull();
  }, 60_000); // the sweep also closes other test files' stale meetings in the shared test database
});

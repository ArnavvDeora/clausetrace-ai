import { describe, it, expect, vi, afterEach } from 'vitest';
import { watchVoiceConnection, type WatchedConnection } from '../src/discord/voice-watchdog.js';

class FakeConnection implements WatchedConnection {
  status = 'ready';
  rejoins = 0;
  destroyed = false;
  /** When true, each rejoin() reaches 'ready' shortly after. */
  recoverOnRejoin = false;
  private readonly listeners: Array<(s: string) => void> = [];

  onStatus(listener: (s: string) => void): void {
    this.listeners.push(listener);
  }
  set(status: string): void {
    this.status = status;
    for (const l of this.listeners) l(status);
  }
  rejoin(): boolean {
    this.rejoins++;
    if (this.recoverOnRejoin) setTimeout(() => this.set('ready'), 5);
    return true;
  }
  destroy(): void {
    this.destroyed = true;
    this.set('destroyed');
  }
}

const fast = { graceMs: 30, attempts: 2, baseDelayMs: 10 };

function watch(conn: FakeConnection) {
  const events = { recovered: 0, gaveUp: null as Error | null };
  const stop = watchVoiceConnection(conn, {
    ...fast,
    onRecovered: () => events.recovered++,
    onGiveUp: (e) => (events.gaveUp = e),
  });
  return { events, stop };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('watchVoiceConnection', () => {
  it('does nothing when Discord recovers by itself within the grace period', async () => {
    const conn = new FakeConnection();
    const { events } = watch(conn);
    conn.set('disconnected');
    await sleep(5);
    conn.set('connecting');
    conn.set('ready');
    await sleep(60);
    expect(conn.rejoins).toBe(0);
    expect(events.recovered).toBe(1);
    expect(events.gaveUp).toBeNull();
  });

  it('rejoins after the grace period and reports recovery', async () => {
    const conn = new FakeConnection();
    conn.recoverOnRejoin = true;
    const { events } = watch(conn);
    conn.set('disconnected');
    await sleep(120);
    expect(conn.rejoins).toBe(1);
    expect(events.recovered).toBe(1);
  });

  it('gives up and destroys the connection after the last attempt', async () => {
    const conn = new FakeConnection();
    const { events } = watch(conn);
    conn.set('disconnected');
    await sleep(300);
    expect(conn.rejoins).toBe(2);
    expect(conn.destroyed).toBe(true);
    expect(events.gaveUp?.message).toMatch(/voice connection lost/);
  });

  it('ignores a destroy the worker asked for', async () => {
    const conn = new FakeConnection();
    const { events, stop } = watch(conn);
    stop();
    conn.destroy();
    conn.set('disconnected');
    await sleep(100);
    expect(conn.rejoins).toBe(0);
    expect(events.gaveUp).toBeNull();
  });
});

describe('watchVoiceConnection recovery edge cases', () => {
  afterEach(() => vi.useRealTimers());

  it('stop() during an in-flight recovery prevents rejoin, recovery and give-up', async () => {
    vi.useFakeTimers();
    const conn = new FakeConnection();
    const { events, stop } = watch(conn);
    conn.set('disconnected');
    await vi.advanceTimersByTimeAsync(10); // inside the grace period
    stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(conn.rejoins).toBe(0);
    expect(conn.destroyed).toBe(false);
    expect(events.recovered).toBe(0);
    expect(events.gaveUp).toBeNull();
  });

  it('stop() between rejoin attempts prevents further rejoins and give-up', async () => {
    vi.useFakeTimers();
    const conn = new FakeConnection();
    const { events, stop } = watch(conn);
    conn.set('disconnected');
    await vi.advanceTimersByTimeAsync(30 + 10 + 1); // grace, backoff, first rejoin made
    expect(conn.rejoins).toBe(1);
    stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(conn.rejoins).toBe(1);
    expect(events.recovered).toBe(0);
    expect(events.gaveUp).toBeNull();
  });

  it('a repeated disconnected during recovery does not start a second recovery', async () => {
    vi.useFakeTimers();
    const conn = new FakeConnection();
    const { events } = watch(conn);
    conn.set('disconnected');
    await vi.advanceTimersByTimeAsync(10);
    conn.set('disconnected');
    conn.set('disconnected');
    await vi.advanceTimersByTimeAsync(2000);
    expect(conn.rejoins).toBe(2); // one recovery's attempts, not doubled
    expect(events.gaveUp).not.toBeNull();
  });

  it('gives up with the real defaults: 5 s grace, 3 rejoins at 1/2/4 s backoff', async () => {
    vi.useFakeTimers();
    const conn = new FakeConnection();
    const events = { recovered: 0, gaveUp: null as Error | null };
    watchVoiceConnection(conn, {
      onRecovered: () => events.recovered++,
      onGiveUp: (e) => (events.gaveUp = e),
    });
    conn.set('disconnected');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(conn.rejoins).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000 + 2); // grace 5 s, backoff 1 s -> rejoin 1
    expect(conn.rejoins).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000 + 2_000); // grace 5 s, backoff 2 s -> rejoin 2
    expect(conn.rejoins).toBe(2);
    expect(events.gaveUp).toBeNull();
    await vi.advanceTimersByTimeAsync(5_000 + 4_000); // grace 5 s, backoff 4 s -> rejoin 3
    expect(conn.rejoins).toBe(3);
    expect(events.gaveUp).toBeNull();
    await vi.advanceTimersByTimeAsync(5_000); // final grace elapses
    expect(conn.destroyed).toBe(true);
    expect(events.gaveUp?.message).toMatch(/voice connection lost after 3 rejoin attempts/);
    expect(events.recovered).toBe(0);
  });
});

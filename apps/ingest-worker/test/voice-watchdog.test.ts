import { describe, it, expect } from 'vitest';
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

/** The slice of @discordjs/voice's VoiceConnection the watchdog needs, so tests can fake it. */
export interface WatchedConnection {
  readonly status: string;
  onStatus(listener: (status: string) => void): void;
  rejoin(): boolean;
  destroy(): void;
}

export interface WatchdogOptions {
  /** Discord moves bots between voice servers on its own; give it this long first. */
  graceMs?: number;
  attempts?: number;
  baseDelayMs?: number;
  onRecovered: () => void;
  onGiveUp: (err: Error) => void;
}

export const RECONNECTED_TEXT = '🟢 ClauseTrace reconnected to voice — transcription has resumed.';

/** Returns a function that stops watching; call it before a deliberate leave. */
export function watchVoiceConnection(conn: WatchedConnection, opts: WatchdogOptions): () => void {
  const graceMs = opts.graceMs ?? 5_000;
  const attempts = opts.attempts ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 1_000;
  let watching = true;
  let recovering = false;
  const waiters = new Set<(status: string) => void>();

  conn.onStatus((status) => {
    for (const w of waiters) w(status);
    if (!watching) return;
    if (status === 'destroyed') watching = false;
    else if (status === 'disconnected' && !recovering) void recover();
  });

  const readyWithin = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (conn.status === 'ready') return resolve(true);
      const waiter = (status: string) => {
        if (status !== 'ready') return;
        clearTimeout(timer);
        waiters.delete(waiter);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiters.delete(waiter);
        resolve(false);
      }, ms);
      waiters.add(waiter);
    });

  async function recover(): Promise<void> {
    recovering = true;
    try {
      if (await readyWithin(graceMs)) {
        if (watching) opts.onRecovered();
        return;
      }
      for (let i = 0; i < attempts && watching; i++) {
        await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** i));
        if (!watching) return;
        conn.rejoin();
        if (await readyWithin(graceMs)) {
          if (watching) opts.onRecovered();
          return;
        }
      }
      if (!watching) return;
      watching = false;
      conn.destroy();
      opts.onGiveUp(new Error(`voice connection lost after ${attempts} rejoin attempts`));
    } finally {
      recovering = false;
    }
  }

  return () => {
    watching = false;
  };
}

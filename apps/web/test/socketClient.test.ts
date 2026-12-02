import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setToken, UNAUTHORISED } from '../src/auth.js';
import { useMeetingStore } from '../src/store/meetingStore.js';

type Handler = (...args: unknown[]) => void;
const sockets: FakeSocket[] = [];
class FakeSocket {
  handlers = new Map<string, Handler>();
  emitted: Array<[string, unknown]> = [];
  connects = 0;
  on(ev: string, fn: Handler): this {
    this.handlers.set(ev, fn);
    return this;
  }
  emit(ev: string, payload?: unknown): void {
    this.emitted.push([ev, payload]);
  }
  connect(): void {
    this.connects += 1;
  }
  close(): void {}
  fire(ev: string, ...args: unknown[]): void {
    this.handlers.get(ev)?.(...args);
  }
}
vi.mock('socket.io-client', () => ({
  io: () => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  },
}));

const jwt = (claims: object): string => `h.${btoa(JSON.stringify(claims))}.s`;
let signedOut: number;
const onRefused = (): void => {
  signedOut += 1;
};

async function open(): Promise<{ socket: FakeSocket; stop: () => void }> {
  const { connectMeetingSocket } = await import('../src/socket/client.js');
  const stop = connectMeetingSocket('m1', 'http://api');
  return { socket: sockets[sockets.length - 1]!, stop };
}

beforeEach(() => {
  vi.useFakeTimers();
  sockets.length = 0;
  signedOut = 0;
  localStorage.clear();
  useMeetingStore.getState().reset();
  window.addEventListener(UNAUTHORISED, onRefused);
});
afterEach(() => {
  window.removeEventListener(UNAUTHORISED, onRefused);
  vi.useRealTimers();
  setToken(null);
});

describe('the meeting socket and refusals', () => {
  it('signs out only when the handshake is refused as unauthorized', async () => {
    setToken(jwt({ kind: 'user' }));
    const { socket, stop } = await open();
    socket.fire('connect_error', new Error('unauthorized'));
    expect(signedOut).toBe(1);
    stop();
  });

  it('does not sign out on an api fault at the handshake; it shows offline and asks again', async () => {
    setToken(jwt({ kind: 'user' }));
    const { socket, stop } = await open();
    socket.fire('connect_error', new Error('auth_unavailable'));
    expect(signedOut).toBe(0);
    expect(useMeetingStore.getState().connection).toBe('offline');
    vi.advanceTimersByTime(3_000);
    expect(socket.connects).toBe(1);
    stop();
  });

  it('does not sign out on an api fault for one meeting; it resyncs later', async () => {
    setToken(jwt({ kind: 'user' }));
    const { socket, stop } = await open();
    socket.fire('meeting:error', { error: 'auth_unavailable' });
    expect(signedOut).toBe(0);
    vi.advanceTimersByTime(3_000);
    expect(socket.emitted).toContainEqual(['meeting:resync', { meetingId: 'm1', lastSeq: null }]);
    stop();
  });

  it('keeps a signed-in person signed in when one meeting is forbidden, and flags it', async () => {
    setToken(jwt({ kind: 'user' }));
    const { socket, stop } = await open();
    socket.fire('meeting:error', { error: 'forbidden' });
    expect(signedOut).toBe(0);
    expect(useMeetingStore.getState().accessDenied).toBe(true);
    stop();
  });

  it('still ends a link session on a forbidden meeting', async () => {
    setToken(jwt({ org: 'o1', role: 'viewer' }));
    const { socket, stop } = await open();
    socket.fire('meeting:error', { error: 'forbidden' });
    expect(signedOut).toBe(1);
    expect(useMeetingStore.getState().accessDenied).toBe(false);
    stop();
  });

  it('stops retrying once the room is left', async () => {
    setToken(jwt({ kind: 'user' }));
    const { socket, stop } = await open();
    socket.fire('connect_error', new Error('auth_unavailable'));
    stop();
    vi.advanceTimersByTime(10_000);
    expect(socket.connects).toBe(0);
  });
});

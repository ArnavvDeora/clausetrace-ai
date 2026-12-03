import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { attachGateway } from '../../src/socket/gateway.js';
import { createAuthenticator, type Authenticator } from '../../src/auth/session.js';
import { createSocketAuth } from '../../src/auth/socket.js';
import { makeMember, TEST_SECRET } from '../helpers/accounts.js';

// scrypt is slow on purpose; a busy machine must not turn that into a timeout.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let pool: Pool;
let url: string;
let gateway: ReturnType<typeof attachGateway>;
let authenticator: Authenticator;
let orgA: string;
let orgB: string;
let meetingA: string;
const httpServer = createHttpServer();
const open: Socket[] = [];

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'socket-acc-a');
  orgB = await createOrg(pool, 'socket-acc-b');
  meetingA = await createMeeting(pool, { orgId: orgA, title: 'Socket accounts', severity: 'SEV-3' });
  authenticator = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
  gateway = attachGateway(httpServer, {
    pool,
    onSetState: async () => undefined,
    snapshot: async () => ({ state: null, entities: [], matches: null, notes: null, meetingType: null, contradictions: [] }),
    ...createSocketAuth(pool, authenticator),
  });
  await new Promise<void>((r) => httpServer.listen(0, r));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const s of open) s.close();
  await gateway.close();
  httpServer.close();
  await pool.end();
});

function connect(token: string | null): Socket {
  const s = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false, ...(token ? { auth: { token } } : {}) });
  open.push(s);
  return s;
}

function once<T>(socket: Socket, ev: string): Promise<T> {
  return new Promise((resolve) => socket.once(ev, resolve));
}

describe('the socket handshake', () => {
  it('refuses a connection with no token', async () => {
    const err = await once<Error>(connect(null), 'connect_error');
    expect(err.message).toBe('unauthorized');
  });

  it('refuses a forged token', async () => {
    const err = await once<Error>(connect('not.a.token'), 'connect_error');
    expect(err.message).toBe('unauthorized');
  });

  it('keeps another team’s Owner out of the meeting', async () => {
    const outsider = await makeMember(pool, orgB, 'owner');
    const s = connect(outsider.token);
    await once(s, 'connect');
    s.emit('meeting:subscribe', { meetingId: meetingA });
    expect((await once<{ error: string }>(s, 'meeting:error')).error).toBe('forbidden');
  });

  it('lets a member of the team in', async () => {
    const m = await makeMember(pool, orgA, 'viewer');
    const s = connect(m.token);
    await once(s, 'connect');
    s.emit('meeting:subscribe', { meetingId: meetingA });
    expect(await once<{ meetingId: string }>(s, 'meeting:subscribed')).toEqual({ meetingId: meetingA });
  });
});

describe('state changes', () => {
  it('refuses a Viewer’s and accepts a Member’s', async () => {
    const viewer = await makeMember(pool, orgA, 'viewer');
    const v = connect(viewer.token);
    await once(v, 'connect');
    v.emit('meeting:setState', { meetingId: meetingA, state: 'INVESTIGATING', actor: null });
    expect((await once<{ error: string }>(v, 'meeting:error')).error).toBe('forbidden_role');

    const member = await makeMember(pool, orgA, 'member');
    const m = connect(member.token);
    await once(m, 'connect');
    m.emit('meeting:setState', { meetingId: meetingA, state: 'INVESTIGATING', actor: null });
    expect(await once<{ meetingId: string }>(m, 'meeting:state:ack')).toEqual({ meetingId: meetingA });
  });
});

describe('removal', () => {
  it('closes the removed person’s sockets for that team', async () => {
    const m = await makeMember(pool, orgA, 'member');
    const s = connect(m.token);
    await once(s, 'connect');
    const gone = once<string>(s, 'disconnect');
    gateway.disconnectUser(m.userId, orgA);
    expect(await gone).toBe('io server disconnect');
  });

  it('refuses a new handshake once the membership is gone', async () => {
    const m = await makeMember(pool, orgA, 'member');
    await pool.query('delete from memberships where user_id = $1', [m.userId]);
    authenticator.invalidateUser(m.userId);
    expect((await once<Error>(connect(m.token), 'connect_error')).message).toBe('unauthorized');
  });
});

describe('a failing authenticator', () => {
  it('refuses the handshake as unavailable (not unauthorized) instead of crashing, and never logs the token', async () => {
    const server = createHttpServer();
    const gw = attachGateway(server, {
      pool,
      authenticate: async () => {
        throw new Error('db down');
      },
    });
    await new Promise<void>((r) => server.listen(0, r));
    const logged: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
    try {
      const s = ioClient(`http://localhost:${(server.address() as AddressInfo).port}`, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        auth: { token: 'secret-token-value' },
      });
      open.push(s);
      expect((await once<Error>(s, 'connect_error')).message).toBe('auth_unavailable');
    } finally {
      console.error = orig;
      await gw.close();
      server.close();
    }
    expect(logged.join('\n')).toContain('db down');
    expect(logged.join('\n')).not.toContain('secret-token-value');
  });
});

describe('a fault during a meeting request', () => {
  async function withGateway(
    deps: Parameters<typeof attachGateway>[1],
    run: (s: Socket) => Promise<void>,
  ): Promise<void> {
    const server = createHttpServer();
    const gw = attachGateway(server, deps);
    await new Promise<void>((r) => server.listen(0, r));
    const s = ioClient(`http://localhost:${(server.address() as AddressInfo).port}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      auth: { token: 't' },
    });
    open.push(s);
    try {
      await once(s, 'connect');
      await run(s);
    } finally {
      s.close();
      await gw.close();
      server.close();
    }
  }
  const principal = { userId: 'u', orgId: 'o', role: 'member' as const };

  it('reports auth_unavailable, not forbidden, when the per-meeting check throws', async () => {
    await withGateway(
      {
        pool,
        authenticate: async () => principal,
        authorise: async () => {
          throw new Error('db down');
        },
      },
      async (s) => {
        s.emit('meeting:subscribe', { meetingId: meetingA });
        expect((await once<{ error: string }>(s, 'meeting:error')).error).toBe('auth_unavailable');
      },
    );
  });

  it('reports auth_unavailable when the set-state re-check throws', async () => {
    let calls = 0;
    await withGateway(
      {
        pool,
        onSetState: async () => undefined,
        authorise: async () => true,
        authenticate: async () => {
          if (++calls > 1) throw new Error('db down');
          return principal;
        },
      },
      async (s) => {
        s.emit('meeting:setState', { meetingId: meetingA, state: 'INVESTIGATING', actor: null });
        expect((await once<{ error: string }>(s, 'meeting:error')).error).toBe('auth_unavailable');
      },
    );
  });
});

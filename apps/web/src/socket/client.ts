import { io } from 'socket.io-client';
import { ServerEventSchema, type IncidentState as IncidentLifecycleState } from '@clausetrace/shared';
import { useMeetingStore, startFlushLoop } from '../store/meetingStore.js';
import { announceUnauthorised, authToken, tokenKind } from '../auth.js';

/**
 * Two channels the shared event union does not carry yet: the server closing a meeting,
 * and renaming one. Until the shared schema has them they are validated here and applied
 * straight to the store, outside the ordered queue: both are idempotent facts, not a
 * sequence.
 */
export interface MeetingClosedEvent {
  meetingId: string;
  closedAt: string;
}
export interface MeetingTitleEvent {
  meetingId: string;
  title: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function parseMeetingClosed(raw: unknown): MeetingClosedEvent | null {
  if (!isObject(raw) || raw.type !== 'meeting:closed') return null;
  if (typeof raw.meetingId !== 'string' || typeof raw.closedAt !== 'string') return null;
  return Number.isNaN(Date.parse(raw.closedAt)) ? null : { meetingId: raw.meetingId, closedAt: raw.closedAt };
}

export function parseMeetingTitle(raw: unknown): MeetingTitleEvent | null {
  if (!isObject(raw) || raw.type !== 'meeting:title') return null;
  if (typeof raw.meetingId !== 'string' || typeof raw.title !== 'string' || raw.title.trim() === '') return null;
  return { meetingId: raw.meetingId, title: raw.title };
}

/** Applies a payload from either channel; exported so tests drive the same path as the socket. */
export function applyMeetingFact(meetingId: string, raw: unknown): void {
  const closed = parseMeetingClosed(raw);
  if (closed !== null && closed.meetingId === meetingId) {
    useMeetingStore.getState().setClosed(closed.closedAt);
    return;
  }
  const titled = parseMeetingTitle(raw);
  if (titled !== null && titled.meetingId === meetingId) useMeetingStore.getState().setLiveTitle(titled.title);
}

/** Every server->client channel the dashboard listens on (§5.3). */
const SERVER_EVENTS = [
  'transcript:segment',
  'entity:extracted',
  'match:historical',
  'meeting:state',
  'state:suggested',
  'pipeline:health',
  'postmortem:ready',
  'notes:update',
  'meeting:type',
  'summary:ready',
  'memory:contradiction',
  'brief:ready',
  'agenda:update',
  'ticket:filed',
  'recommendations:update',
] as const;

/**
 * Set while a socket is open, so the header can ask for a state change without
 * threading the socket through the component tree. Null when disconnected, which is
 * what makes the stepper read-only rather than silently dropping clicks.
 */
let setState: ((state: IncidentLifecycleState) => void) | null = null;

export function requestIncidentState(state: IncidentLifecycleState): boolean {
  if (setState === null) return false;
  setState(state);
  return true;
}

/** How long to wait before asking again after the api could not check the session. */
const RETRY_MS = 3_000;

export function connectMeetingSocket(meetingId: string, url: string): () => void {
  const token = authToken();
  const socket = io(url, { transports: ['websocket'], ...(token ? { auth: { token } } : {}) });

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void): void => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, RETRY_MS);
    timers.add(id);
  };

  // `unauthorized` is the api refusing the token: only that ends the session. A fault on
  // the api's side (`auth_unavailable`) is not the person's doing, so it must not sign
  // them out; socket.io does not retry a refused handshake by itself, so ask again.
  socket.on('meeting:error', (e: { error?: string }) => {
    if (e?.error === 'forbidden') {
      // A signed-in person refused one meeting is looking at another team's meeting,
      // which is not a reason to sign them out. A link is bound to its one team.
      if (tokenKind() === 'user') useMeetingStore.getState().setAccessDenied();
      else announceUnauthorised();
    } else if (e?.error === 'auth_unavailable') {
      later(() => socket.emit('meeting:resync', { meetingId, lastSeq: useMeetingStore.getState().lastSeq }));
    }
  });
  socket.on('connect_error', (err: Error) => {
    if (err.message === 'unauthorized') announceUnauthorised();
    else if (err.message === 'auth_unavailable') {
      useMeetingStore.getState().setConnection('offline');
      later(() => socket.connect());
    }
  });
  const stopFlush = startFlushLoop(100);
  const store = useMeetingStore.getState();

  socket.on('connect', () => {
    store.setConnection('live');
    // lastSeq is null on first connect → full history; non-null after a drop → tail only.
    socket.emit('meeting:resync', { meetingId, lastSeq: useMeetingStore.getState().lastSeq });
  });

  socket.on('disconnect', (reason: string) => {
    store.setConnection('offline');
    // The server closed it on purpose: the person was removed from the team.
    if (reason === 'io server disconnect') announceUnauthorised();
  });

  for (const name of SERVER_EVENTS) {
    socket.on(name, (raw: unknown) => {
      // The envelope's `type` is what discriminates, so a payload arriving on the
      // wrong channel is rejected rather than silently mis-applied.
      const parsed = ServerEventSchema.safeParse(raw);
      if (!parsed.success) {
        console.warn(`dropped malformed ${name}`, parsed.error.issues);
        return;
      }
      useMeetingStore.getState().enqueue(parsed.data);
    });
  }

  socket.on('meeting:closed', (raw: unknown) => applyMeetingFact(meetingId, raw));
  socket.on('meeting:title', (raw: unknown) => applyMeetingFact(meetingId, raw));

  setState = (state) => {
    // Marked pending here rather than applied: the change lands through the same
    // reducer as every other client's, from the authoritative broadcast.
    useMeetingStore.getState().markPending(state);
    socket.emit('meeting:setState', { meetingId, state, actor: null });
  };

  return () => {
    setState = null;
    for (const id of timers) clearTimeout(id);
    timers.clear();
    stopFlush();
    socket.close();
  };
}

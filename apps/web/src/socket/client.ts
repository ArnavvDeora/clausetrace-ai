import { io } from 'socket.io-client';
import { ServerEventSchema, type IncidentState as IncidentLifecycleState } from '@clausetrace/shared';
import { useMeetingStore, startFlushLoop } from '../store/meetingStore.js';
import { announceUnauthorised, authToken } from '../auth.js';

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

export function connectMeetingSocket(meetingId: string, url: string): () => void {
  const token = authToken();
  const socket = io(url, { transports: ['websocket'], ...(token ? { auth: { token } } : {}) });

  // The api answers a token it will not accept with a forbidden error per meeting.
  socket.on('meeting:error', (e: { error?: string }) => {
    if (e?.error === 'forbidden') announceUnauthorised();
  });
  const stopFlush = startFlushLoop(100);
  const store = useMeetingStore.getState();

  socket.on('connect', () => {
    store.setConnection('live');
    // lastSeq is null on first connect → full history; non-null after a drop → tail only.
    socket.emit('meeting:resync', { meetingId, lastSeq: useMeetingStore.getState().lastSeq });
  });

  socket.on('disconnect', () => {
    store.setConnection('offline');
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

  setState = (state) => {
    // Marked pending here rather than applied: the change lands through the same
    // reducer as every other client's, from the authoritative broadcast.
    useMeetingStore.getState().markPending(state);
    socket.emit('meeting:setState', { meetingId, state, actor: null });
  };

  return () => {
    setState = null;
    stopFlush();
    socket.close();
  };
}

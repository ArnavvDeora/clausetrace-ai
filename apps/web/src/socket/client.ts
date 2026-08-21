import { io } from 'socket.io-client';
import { ServerEventSchema, type IncidentState as IncidentLifecycleState } from '@clausetrace/shared';
import { useIncidentStore, startFlushLoop } from '../store/incidentStore.js';

/** Every server->client channel the dashboard listens on (§5.3). */
const SERVER_EVENTS = [
  'transcript:segment',
  'entity:extracted',
  'match:historical',
  'incident:state',
  'state:suggested',
  'pipeline:health',
  'postmortem:ready',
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

export function connectIncidentSocket(incidentId: string, url: string): () => void {
  const socket = io(url, { transports: ['websocket'] });
  const stopFlush = startFlushLoop(100);
  const store = useIncidentStore.getState();

  socket.on('connect', () => {
    store.setConnection('live');
    // lastSeq is null on first connect → full history; non-null after a drop → tail only.
    socket.emit('incident:resync', { incidentId, lastSeq: useIncidentStore.getState().lastSeq });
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
      useIncidentStore.getState().enqueue(parsed.data);
    });
  }

  setState = (state) => {
    // Marked pending here rather than applied: the change lands through the same
    // reducer as every other client's, from the authoritative broadcast.
    useIncidentStore.getState().markPending(state);
    socket.emit('incident:setState', { incidentId, state, actor: null });
  };

  return () => {
    setState = null;
    stopFlush();
    socket.close();
  };
}

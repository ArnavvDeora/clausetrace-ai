import { io } from 'socket.io-client';
import { ServerEventSchema } from '@clausetrace/shared';
import { useIncidentStore, startFlushLoop } from '../store/incidentStore.js';

/** Every server->client channel the dashboard listens on (§5.3). */
const SERVER_EVENTS = [
  'transcript:segment',
  'entity:extracted',
  'match:historical',
  'incident:state',
  'pipeline:health',
  'postmortem:ready',
] as const;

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

  return () => {
    stopFlush();
    socket.close();
  };
}

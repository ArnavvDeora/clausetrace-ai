import { io } from 'socket.io-client';
import { TranscriptSegmentEventSchema } from '@clausetrace/shared';
import { useIncidentStore, startFlushLoop } from '../store/incidentStore.js';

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

  socket.on('transcript:segment', (raw: unknown) => {
    const parsed = TranscriptSegmentEventSchema.safeParse(raw);
    if (!parsed.success) {
      console.warn('dropped malformed transcript:segment', parsed.error.issues);
      return;
    }
    useIncidentStore.getState().enqueue(parsed.data);
  });

  return () => {
    stopFlush();
    socket.close();
  };
}

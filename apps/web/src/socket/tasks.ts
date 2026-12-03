import { io } from 'socket.io-client';
import { TaskUpdateEventSchema, type TaskUpdateEvent } from '@clausetrace/shared';
import { authToken } from '../auth.js';

/** The team's task changes, for pages that list tasks. Returns the disconnect. */
export function connectTaskSocket(url: string, onUpdate: (e: TaskUpdateEvent) => void): () => void {
  const token = authToken();
  const socket = io(url, { transports: ['websocket'], ...(token ? { auth: { token } } : {}) });
  socket.on('task:update', (raw: unknown) => {
    const parsed = TaskUpdateEventSchema.safeParse(raw);
    if (parsed.success) onUpdate(parsed.data);
  });
  return () => {
    socket.close();
  };
}

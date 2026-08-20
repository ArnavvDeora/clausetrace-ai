import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';

export interface FakeDeepgram {
  url: string;
  /** Number of sockets opened so far — one per speaker. */
  readonly sockets: number;
  receivedBytes(): number;
  lastQuery(): URLSearchParams;
  lastAuthHeader(): string | undefined;
  emitTranscript(o: { transcript: string; isFinal: boolean; speechFinal?: boolean }): void;
  close(): Promise<void>;
}

/** A local WebSocket server that speaks Deepgram's Results message shape. */
export async function startFakeDeepgram(): Promise<FakeDeepgram> {
  const wss = new WebSocketServer({ port: 0 });
  const clients: WebSocket[] = [];
  let bytes = 0;
  let query = new URLSearchParams();
  let auth: string | undefined;

  wss.on('connection', (socket, req) => {
    clients.push(socket);
    query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '');
    auth = req.headers.authorization;
    socket.on('message', (data: Buffer) => {
      bytes += data.length;
    });
  });

  await new Promise<void>((r) => wss.once('listening', r));
  const port = (wss.address() as AddressInfo).port;

  return {
    url: `ws://localhost:${port}`,
    get sockets() {
      return clients.length;
    },
    receivedBytes: () => bytes,
    lastQuery: () => query,
    lastAuthHeader: () => auth,
    emitTranscript({ transcript, isFinal, speechFinal = isFinal }) {
      const frame = JSON.stringify({
        type: 'Results',
        is_final: isFinal,
        speech_final: speechFinal,
        channel: { alternatives: [{ transcript, confidence: 0.97 }] },
      });
      for (const c of clients) c.send(frame);
    },
    async close() {
      for (const c of clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
    },
  };
}

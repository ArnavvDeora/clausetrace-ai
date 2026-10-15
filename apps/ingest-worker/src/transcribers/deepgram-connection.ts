import WebSocket from 'ws';

export interface DeepgramConnectionOptions {
  url: string;
  apiKey: string;
  /** Deepgram closes a socket that hears nothing for ~10 s; Discord sends nothing while a speaker is quiet. */
  keepAliveMs: number;
  maxAttempts: number;
  baseDelayMs: number;
  /** Audio held while (re)connecting. Beyond this the oldest audio is dropped: late transcript beats none. */
  maxBufferBytes: number;
  onMessage: (raw: string) => void;
  onReconnect: () => void;
  onGiveUp: (err: Error) => void;
}

/** One speaker's socket to Deepgram, kept alive through silence and short network drops. */
export class DeepgramConnection {
  private socket!: WebSocket;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private attempts = 0;
  private stopped = false;
  private keepAlive: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly opts: DeepgramConnectionOptions) {
    this.open();
  }

  send(audio: Buffer): void {
    if (this.stopped) return;
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(audio);
      return;
    }
    this.pending.push(audio);
    this.pendingBytes += audio.length;
    while (this.pendingBytes > this.opts.maxBufferBytes && this.pending.length > 0) {
      this.pendingBytes -= this.pending.shift()!.length;
    }
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimers();
    if (this.socket.readyState === WebSocket.OPEN) {
      // CloseStream tells Deepgram to flush pending audio before hanging up.
      this.socket.send(JSON.stringify({ type: 'CloseStream' }));
      this.socket.close();
    } else if (this.socket.readyState === WebSocket.CONNECTING) {
      this.socket.terminate();
    }
  }

  private open(): void {
    const socket = new WebSocket(this.opts.url, {
      headers: { Authorization: `Token ${this.opts.apiKey}` },
    });
    this.socket = socket;

    socket.on('open', () => {
      if (this.attempts > 0) this.opts.onReconnect();
      this.attempts = 0;
      for (const audio of this.pending) socket.send(audio);
      this.pending = [];
      this.pendingBytes = 0;
      this.keepAlive = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'KeepAlive' }));
      }, this.opts.keepAliveMs);
    });

    socket.on('message', (raw: Buffer) => this.opts.onMessage(raw.toString('utf8')));

    // ws always follows 'error' with 'close', so recovery is decided once, there.
    socket.on('error', () => undefined);

    socket.on('close', () => {
      this.clearTimers();
      if (this.stopped) return;
      this.attempts++;
      if (this.attempts > this.opts.maxAttempts) {
        this.stopped = true;
        this.opts.onGiveUp(
          new Error(`deepgram connection lost after ${this.opts.maxAttempts} reconnect attempts`),
        );
        return;
      }
      this.retry = setTimeout(() => this.open(), this.opts.baseDelayMs * 2 ** (this.attempts - 1));
    });
  }

  private clearTimers(): void {
    if (this.keepAlive !== null) clearInterval(this.keepAlive);
    if (this.retry !== null) clearTimeout(this.retry);
    this.keepAlive = null;
    this.retry = null;
  }
}

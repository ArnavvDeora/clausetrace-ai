/**
 * A single-consumer async queue. Producers call push/close/fail from callbacks;
 * the consumer drains it with `for await`. Buffered values are always delivered
 * before termination, so a close() immediately after a push never loses data.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private closed = false;
  private failure: unknown = null;
  private wake: (() => void) | null = null;

  push(value: T): void {
    if (this.closed || this.failure !== null) return;
    this.buffer.push(value);
    this.signal();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.signal();
  }

  fail(err: unknown): void {
    if (this.failure !== null) return;
    this.failure = err;
    this.signal();
  }

  private signal(): void {
    const w = this.wake;
    this.wake = null;
    if (w) w();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      while (this.buffer.length > 0) {
        yield this.buffer.shift() as T;
      }
      // Buffer drained first, so a value pushed just before fail() is still delivered.
      if (this.failure !== null) throw this.failure;
      if (this.closed) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}

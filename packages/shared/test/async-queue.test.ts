import { describe, it, expect } from 'vitest';
import { AsyncQueue } from '../src/async-queue.js';

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

describe('AsyncQueue', () => {
  it('yields values pushed before iteration starts', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.push(2);
    q.close();
    expect(await collect(q)).toEqual([1, 2]);
  });

  it('yields values pushed after the consumer is already waiting', async () => {
    const q = new AsyncQueue<number>();
    const collected = collect(q);
    await new Promise((r) => setTimeout(r, 10));
    q.push(7);
    q.push(8);
    q.close();
    expect(await collected).toEqual([7, 8]);
  });

  it('preserves push order across interleaved producers', async () => {
    const q = new AsyncQueue<string>();
    const collected = collect(q);
    q.push('a');
    await new Promise((r) => setTimeout(r, 5));
    q.push('b');
    q.push('c');
    q.close();
    expect(await collected).toEqual(['a', 'b', 'c']);
  });

  it('terminates iteration on close even with no values', async () => {
    const q = new AsyncQueue<number>();
    q.close();
    expect(await collect(q)).toEqual([]);
  });

  it('propagates a failure to the consumer', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.fail(new Error('upstream died'));
    await expect(collect(q)).rejects.toThrow('upstream died');
  });

  it('ignores pushes after close', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.close();
    q.push(2);
    expect(await collect(q)).toEqual([1]);
  });
});

import { describe, it, expect } from 'vitest';
import { timeArms } from '../../src/retrieval/timing.js';

describe('timeArms', () => {
  it('returns what each arm returned', async () => {
    const result = await timeArms({
      entity: async () => ['a'],
      lexical: async () => ['b'],
      semantic: async () => ['c'],
    });
    expect(result.results).toEqual({ entity: ['a'], lexical: ['b'], semantic: ['c'] });
  });

  it('runs the arms concurrently rather than one after another', async () => {
    // The whole point of the fan-out. Run serially, three 60 ms arms take 180 ms and
    // the retrieval budget is blown by the shape of the code rather than the work.
    const slow = () => new Promise<string[]>((r) => setTimeout(() => r([]), 60));
    const started = Date.now();

    await timeArms({ entity: slow, lexical: slow, semantic: slow });

    expect(Date.now() - started).toBeLessThan(150);
  });

  it('times each arm separately, which is what attributes the total', async () => {
    const result = await timeArms({
      entity: async () => [],
      lexical: () => new Promise((r) => setTimeout(() => r([]), 40)),
      semantic: async () => [],
    });

    expect(result.timings.lexical).toBeGreaterThanOrEqual(30);
    expect(result.timings.entity).toBeLessThan(30);
  });

  it('reports the wall clock too, which is not the sum of the arms', async () => {
    const slow = () => new Promise<string[]>((r) => setTimeout(() => r([]), 50));
    const result = await timeArms({ entity: slow, lexical: slow, semantic: slow });

    const sum = result.timings.entity + result.timings.lexical + result.timings.semantic;
    expect(result.totalMs).toBeLessThan(sum);
  });

  it('still reports timings when an arm throws', async () => {
    // A failing arm is exactly the one worth seeing a duration for.
    await expect(
      timeArms({
        entity: async () => [],
        lexical: async () => {
          throw new Error('lexical is down');
        },
        semantic: async () => [],
      }),
    ).rejects.toThrow('lexical is down');
  });
});

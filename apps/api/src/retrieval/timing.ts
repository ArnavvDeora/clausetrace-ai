/**
 * Runs the three arms concurrently and times each one. The measured retrieval p95 is
 * 239 ms against a §2.4 budget of 50 ms, and a single number for the whole stage
 * cannot say which arm to look at — so each is timed separately, and the wall clock
 * is reported beside them.
 *
 * The sum of the arms exceeds the total by design: they overlap. A sum that ever
 * equalled the total would mean the fan-out had stopped fanning out.
 */
export interface ArmTimings {
  entity: number;
  lexical: number;
  semantic: number;
}

export interface TimedArms<T> {
  results: { entity: T; lexical: T; semantic: T };
  timings: ArmTimings;
  totalMs: number;
}

export async function timeArms<T>(arms: {
  entity: () => Promise<T>;
  lexical: () => Promise<T>;
  semantic: () => Promise<T>;
}): Promise<TimedArms<T>> {
  const timings: ArmTimings = { entity: 0, lexical: 0, semantic: 0 };

  const run = async (name: keyof ArmTimings, arm: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      return await arm();
    } finally {
      // In a finally, so a failing arm — the one most worth seeing a duration for —
      // still reports how long it took to fail.
      timings[name] = Date.now() - started;
    }
  };

  const started = Date.now();
  const [entity, lexical, semantic] = await Promise.all([
    run('entity', arms.entity),
    run('lexical', arms.lexical),
    run('semantic', arms.semantic),
  ]);

  return {
    results: { entity, lexical, semantic },
    timings,
    totalMs: Date.now() - started,
  };
}

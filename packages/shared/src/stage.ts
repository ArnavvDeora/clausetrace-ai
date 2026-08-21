export interface StageLine {
  msg: 'stage';
  incidentId: string;
  stage: string;
  durationMs: number;
  degradeLevel: number;
}

export interface StageOptions {
  stage: string;
  incidentId: string;
  degradeLevel?: number;
  log?: (line: StageLine) => void;
}

/**
 * One structured line per stage (§7.5). This is the only evidence that the §2.4
 * latency budget holds, and the aggregate is a primary figure in the report.
 *
 * A failing stage emits before the error propagates: a stage that threw after four
 * seconds is exactly the one worth seeing in the latency report, and swallowing its
 * timing would hide the case that matters most.
 */
export async function timeStage<T>(opts: StageOptions, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const emit = (): void => {
    const line: StageLine = {
      msg: 'stage',
      incidentId: opts.incidentId,
      stage: opts.stage,
      durationMs: Date.now() - started,
      degradeLevel: opts.degradeLevel ?? 0,
    };
    if (opts.log) opts.log(line);
    else console.log(JSON.stringify(line));
  };

  try {
    const result = await fn();
    emit();
    return result;
  } catch (err) {
    emit();
    throw err;
  }
}

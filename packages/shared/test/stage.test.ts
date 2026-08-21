import { describe, it, expect, vi } from 'vitest';
import { timeStage, type StageLine } from '../src/index.js';

describe('timeStage', () => {
  it('returns what the stage returned', async () => {
    const lines: StageLine[] = [];
    const result = await timeStage(
      { stage: 'ner', incidentId: 'i-1', log: (l) => lines.push(l) },
      async () => 42,
    );
    expect(result).toBe(42);
  });

  it('emits one line naming the stage and incident', async () => {
    const lines: StageLine[] = [];
    await timeStage({ stage: 'ner', incidentId: 'i-1', log: (l) => lines.push(l) }, async () => 1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ msg: 'stage', stage: 'ner', incidentId: 'i-1' });
  });

  it('measures a duration', async () => {
    const lines: StageLine[] = [];
    await timeStage({ stage: 'ner', incidentId: 'i-1', log: (l) => lines.push(l) }, async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(lines[0]?.durationMs).toBeGreaterThanOrEqual(15);
  });

  it('records the degrade level, which is how the report explains a slow stage', async () => {
    const lines: StageLine[] = [];
    await timeStage(
      { stage: 'ner', incidentId: 'i-1', degradeLevel: 1, log: (l) => lines.push(l) },
      async () => 1,
    );
    expect(lines[0]?.degradeLevel).toBe(1);
  });

  it('still emits when the stage throws, then propagates', async () => {
    // A stage that fails is exactly the one worth seeing in the latency report.
    const lines: StageLine[] = [];
    await expect(
      timeStage({ stage: 'ner', incidentId: 'i-1', log: (l) => lines.push(l) }, async () => {
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');
    expect(lines).toHaveLength(1);
  });

  it('logs to stdout as json when no logger is given', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await timeStage({ stage: 'ner', incidentId: 'i-1' }, async () => 1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]?.[0])).toContain('"msg":"stage"');
    spy.mockRestore();
  });
});

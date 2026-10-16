import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import type { ContradictionEvent } from '@clausetrace/shared';
import type { Match } from '../../src/retrieval/search.js';
import { createContradictionChecker } from '../../src/pipeline/contradict.js';

const ID = '3f8a1c2e-0000-4000-8000-000000000501';
const earlier = (docId: string, title: string): Match => ({
  docId,
  title,
  resolution: title,
  rootCause: '',
  context: 'Decided in "Auth planning"',
  source: 'DECISION',
  sourceUrl: null,
  meetingId: 'm-old',
  createdAt: '2026-10-03T09:00:00.000Z',
  score: 0.03,
  signals: { entity: null, lexical: 0.01, semantic: 0.02 },
});
const notes = (...decisions: string[]) => ({
  decisions: decisions.map((text, i) => ({ text, segmentIds: [`s${i + 1}`] })),
});

function setup(llm: FakeLlm, similar: Match[]) {
  const events: ContradictionEvent[] = [];
  const asked: string[] = [];
  const errors: unknown[] = [];
  const checker = createContradictionChecker({
    meetingId: ID,
    llm,
    similarDecisions: async (text) => {
      asked.push(text);
      return similar;
    },
    emit: (e) => events.push(e),
    onError: (e) => errors.push(e),
  });
  return { checker, events, asked, errors };
}

describe('contradiction checker', () => {
  it('flags a decision that contradicts one the team made before, with the reason', async () => {
    const llm = new FakeLlm().reply('contradict', {
      verdicts: [
        { n: 1, relation: 'contradicts', reason: 'Sessions were to live in Redis, not Postgres.' },
      ],
    });
    const { checker, events } = setup(llm, [
      earlier('d1', 'Sessions live in Redis with a one hour expiry'),
    ]);
    await checker.check(notes('Store sessions in Postgres'));
    expect(events).toEqual([
      expect.objectContaining({
        type: 'memory:contradiction',
        meetingId: ID,
        decision: 'Store sessions in Postgres',
        segmentIds: ['s1'],
        relation: 'contradicts',
        reason: 'Sessions were to live in Redis, not Postgres.',
        previous: {
          docId: 'd1',
          title: 'Sessions live in Redis with a one hour expiry',
          date: '2026-10-03',
          meetingId: 'm-old',
        },
      }),
    ]);
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain(
      '[1] Sessions live in Redis with a one hour expiry (2026-10-03)',
    );
  });

  it('says nothing about a decision that agrees with memory', async () => {
    const llm = new FakeLlm().reply('contradict', {
      verdicts: [{ n: 1, relation: 'consistent', reason: 'Same choice.' }],
    });
    const { checker, events } = setup(llm, [earlier('d1', 'Sessions live in Redis')]);
    await checker.check(notes('Keep sessions in Redis'));
    expect(events).toEqual([]);
  });

  it('reports a revision as an update', async () => {
    const llm = new FakeLlm().reply('contradict', {
      verdicts: [{ n: 1, relation: 'updates', reason: 'Expiry moves from one hour to one day.' }],
    });
    const { checker, events } = setup(llm, [earlier('d1', 'Sessions expire after one hour')]);
    await checker.check(notes('Sessions now expire after one day'));
    expect(events[0]!.relation).toBe('updates');
  });

  it('checks each decision once, however many notes updates repeat it', async () => {
    const llm = new FakeLlm().reply('contradict', { verdicts: [] });
    const { checker, asked } = setup(llm, [earlier('d1', 'x')]);
    await checker.check(notes('Store sessions in Postgres'));
    await checker.check(notes('Store sessions in Postgres'));
    expect(asked).toEqual(['Store sessions in Postgres']);
  });

  it('makes no model call when memory holds nothing similar', async () => {
    const llm = new FakeLlm();
    const { checker } = setup(llm, []);
    await checker.check(notes('Store sessions in Postgres'));
    expect(llm.calls).toHaveLength(0);
  });

  it('ignores a verdict about a source it was not given', async () => {
    const llm = new FakeLlm().reply('contradict', {
      verdicts: [{ n: 4, relation: 'contradicts', reason: 'r' }],
    });
    const { checker, events } = setup(llm, [earlier('d1', 'x')]);
    await checker.check(notes('y'));
    expect(events).toEqual([]);
  });

  it('tries a decision again on the next update after a failure', async () => {
    const llm = new FakeLlm().reply('contradict', new Error('down'), {
      verdicts: [{ n: 1, relation: 'contradicts', reason: 'r' }],
    });
    const { checker, events, errors } = setup(llm, [earlier('d1', 'x')]);
    await checker.check(notes('y'));
    expect(errors).toHaveLength(1);
    await checker.check(notes('y'));
    expect(events).toHaveLength(1);
  });
});

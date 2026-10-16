import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import type { MeetingTypeEvent, TranscriptSegmentEvent } from '@clausetrace/shared';
import { createClassifier } from '../../src/pipeline/classify.js';

const ID = '3f8a1c2e-0000-4000-8000-000000000302';
const TEN_WORDS = 'one two three four five six seven eight nine ten';
let n = 0;
const seg = (text = TEN_WORDS): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  meetingId: ID,
  seq: `${++n}-0`,
  segmentId: `s${n}`,
  speaker: 'Dev',
  text,
  isFinal: true,
  ts: '2026-10-16T10:00:00.000Z',
});

function setup(llm: FakeLlm, source: 'ai' | 'user' = 'ai') {
  let clock = 0;
  const set: Array<[string, number]> = [];
  const events: MeetingTypeEvent[] = [];
  const c = createClassifier({
    meetingId: ID,
    llm,
    currentSource: async () => source,
    setType: async (t, conf) => (set.push([t, conf]), true),
    emit: (e) => events.push(e),
    now: () => clock,
  });
  return { c, set, events, at: (ms: number) => (clock = ms) };
}

describe('type classifier', () => {
  it('waits for a minute and forty words, then names the type with its reason', async () => {
    const llm = new FakeLlm().reply('classify', {
      type: 'standup',
      confidence: 0.9,
      reason: 'Each person gives an update.',
    });
    const { c, set, events, at } = setup(llm);
    await c.add(seg());
    at(59_000);
    for (let i = 0; i < 4; i++) await c.add(seg());
    expect(llm.calls).toHaveLength(0);
    at(61_000);
    await c.add(seg());
    expect(set).toEqual([['standup', 0.9]]);
    expect(events[0]).toMatchObject({
      type: 'meeting:type',
      meetingType: 'standup',
      source: 'ai',
      confidence: 0.9,
      reason: 'Each person gives an update.',
    });
  });

  it('checks again at three minutes when it was unsure, and not again after that', async () => {
    const llm = new FakeLlm().reply(
      'classify',
      { type: 'brainstorm', confidence: 0.5, reason: 'r1' },
      { type: 'planning', confidence: 0.85, reason: 'r2' },
    );
    const { c, set, at } = setup(llm);
    await c.add(seg());
    at(61_000);
    for (let i = 0; i < 4; i++) await c.add(seg());
    at(181_000);
    await c.add(seg());
    at(400_000);
    await c.add(seg());
    expect(set.map(([t]) => t)).toEqual(['brainstorm', 'planning']);
    expect(llm.calls).toHaveLength(2);
  });

  it('never runs when a person already chose the type', async () => {
    const llm = new FakeLlm();
    const { c, at } = setup(llm, 'user');
    await c.add(seg());
    at(61_000);
    for (let i = 0; i < 4; i++) await c.add(seg());
    expect(llm.calls).toHaveLength(0);
  });

  it('tries again on the next line after a failure', async () => {
    const llm = new FakeLlm().reply('classify', new Error('down'), {
      type: 'incident',
      confidence: 0.95,
      reason: 'Outage.',
    });
    const { c, set, at } = setup(llm);
    await c.add(seg());
    at(61_000);
    for (let i = 0; i < 4; i++) await c.add(seg());
    await c.add(seg());
    expect(set).toEqual([['incident', 0.95]]);
  });
});

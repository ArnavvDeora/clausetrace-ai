import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import type { MeetingNotes, NotesUpdateEvent, TranscriptSegmentEvent } from '@clausetrace/shared';
import { createNotesEngine } from '../../src/pipeline/notes.js';

const ID = '3f8a1c2e-0000-4000-8000-000000000301';
let n = 0;
const seg = (text: string, isFinal = true): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  meetingId: ID,
  seq: `${++n}-0`,
  segmentId: `s${n}`,
  speaker: 'Priya',
  text,
  isFinal,
  ts: '2026-10-16T10:00:00.000Z',
});

function setup(llm: FakeLlm, opts: { everySegments?: number } = {}) {
  let clock = 0;
  const saved: Array<[number, MeetingNotes]> = [];
  const events: NotesUpdateEvent[] = [];
  const errors: unknown[] = [];
  const engine = createNotesEngine({
    meetingId: ID,
    llm,
    playbook: async () => PLAYBOOKS.planning,
    save: async (v, notes) => void saved.push([v, notes]),
    emit: (e) => events.push(e),
    now: () => clock,
    onError: (e) => errors.push(e),
    ...opts,
  });
  return { engine, saved, events, errors, advance: (ms: number) => (clock += ms) };
}

describe('notes engine', () => {
  it('updates after eight final lines, citing them', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { decisions: [{ text: 'Use Postgres', segmentIds: ['s2'] }] },
    });
    const { engine, events, saved } = setup(llm);
    for (let i = 0; i < 8; i++) engine.add(seg(`line ${i}`));
    await engine.tick();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'notes:update', meetingId: ID, version: 1 });
    expect(events[0]!.notes.decisions).toEqual([{ text: 'Use Postgres', segmentIds: ['s2'] }]);
    expect(saved[0]![0]).toBe(1);
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain('[s1] Priya: line 0');
  });

  it('ignores interim lines', async () => {
    n = 0;
    const llm = new FakeLlm();
    const { engine } = setup(llm);
    for (let i = 0; i < 8; i++) engine.add(seg(`interim ${i}`, false));
    await engine.flush();
    expect(llm.calls).toHaveLength(0);
  });

  it('updates on the interval when fewer than eight lines are waiting', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { discussion: [{ text: 'Storage', segmentIds: ['s1'] }] },
    });
    const { engine, events, advance } = setup(llm);
    engine.add(seg('we need storage'));
    await engine.tick();
    expect(events).toHaveLength(0);
    advance(30_000);
    await engine.tick();
    expect(events).toHaveLength(1);
  });

  it('drops a bullet with no valid citation and strips ids that are not transcript lines', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {
        decisions: [
          { text: 'Invented', segmentIds: ['s99'] },
          { text: 'Real', segmentIds: ['s1', 's42'] },
        ],
        not_a_section: [{ text: 'x', segmentIds: ['s1'] }],
      },
    });
    const { engine, events } = setup(llm);
    engine.add(seg('we will use postgres'));
    await engine.flush();
    expect(events[0]!.notes.decisions).toEqual([{ text: 'Real', segmentIds: ['s1'] }]);
    expect(events[0]!.notes.not_a_section).toBeUndefined();
    expect(Object.keys(events[0]!.notes).sort()).toEqual(
      PLAYBOOKS.planning.sections.map((s) => s.key).sort(),
    );
  });

  it('keeps the lines for the next try and backs off when the model is unavailable', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', new Error('down'), {
      sections: { discussion: [{ text: 'Both lines', segmentIds: ['s1', 's2'] }] },
    });
    const { engine, events, errors, advance } = setup(llm);
    engine.add(seg('first'));
    await engine.flush();
    expect(errors).toHaveLength(1);
    expect(engine.intervalMs).toBe(60_000);
    engine.add(seg('second'));
    advance(60_000);
    await engine.tick();
    expect(events[0]!.notes.discussion).toEqual([{ text: 'Both lines', segmentIds: ['s1', 's2'] }]);
    expect(engine.intervalMs).toBe(30_000);
    expect(llm.calls[1]!.messages.at(-1)!.content).toContain('[s1] Priya: first');
  });

  it('sends the current notes with each update so they roll forward', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { discussion: [{ text: 'Storage', segmentIds: ['s1'] }] },
    });
    const { engine } = setup(llm, { everySegments: 1 });
    engine.add(seg('storage'));
    await engine.tick();
    llm.reply('notes', { sections: {} });
    engine.add(seg('more'));
    await engine.tick();
    expect(llm.calls[1]!.messages.at(-1)!.content).toContain('"Storage"');
  });
});

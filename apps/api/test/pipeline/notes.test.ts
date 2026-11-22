import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import type {
  AgendaItem,
  AgendaUpdateEvent,
  MeetingNotes,
  NotesUpdateEvent,
  RecommendationsEvent,
  TranscriptSegmentEvent,
} from '@clausetrace/shared';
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

  it('asks for English notes, so a Hinglish meeting is still searchable memory', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: {} });
    const { engine } = setup(llm);
    for (let i = 0; i < 8; i++) engine.add(seg(`hum log ${i} din rakhenge`));
    await engine.tick();
    expect(llm.calls[0]!.messages[0]!.content).toMatch(/in English even when people .* mix languages/);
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

describe('agenda tracking, in the same call as the notes', () => {
  function withAgenda(llm: FakeLlm, items: AgendaItem[]) {
    let stored = items;
    const updates: AgendaUpdateEvent[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      agenda: {
        read: async () => stored,
        save: async (next) => {
          stored = next;
        },
        emit: (e) => updates.push(e),
      },
    });
    return { engine, updates, stored: () => stored };
  }

  const agenda: AgendaItem[] = [
    { text: 'Session store', status: 'pending', segmentIds: [] },
    { text: 'Refresh tokens', status: 'pending', segmentIds: [] },
  ];

  it('moves an item forward when the lines cover it, citing them', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { decisions: [{ text: 'Redis', segmentIds: ['s1'] }] },
      agenda: [{ n: 1, status: 'decided', segmentIds: ['s1'] }],
    });
    const { engine, updates, stored } = withAgenda(llm, agenda);
    engine.add(seg('we decided sessions go in redis'));
    await engine.flush();

    expect(stored()[0]).toEqual({ text: 'Session store', status: 'decided', segmentIds: ['s1'] });
    expect(stored()[1]!.status).toBe('pending');
    expect(updates).toHaveLength(1);
    expect(llm.calls[0]!.messages.map((m) => m.content).join('\n')).toContain('1. Session store');
  });

  it('never moves an item backwards, or on a citation nobody said', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {},
      agenda: [
        { n: 1, status: 'discussed', segmentIds: ['s1'] },
        { n: 2, status: 'decided', segmentIds: ['s99'] },
      ],
    });
    const { engine, updates, stored } = withAgenda(llm, [
      { text: 'Session store', status: 'decided', segmentIds: ['s0'] },
      agenda[1]!,
    ]);
    engine.add(seg('more about sessions'));
    await engine.flush();

    expect(stored()[0]!.status).toBe('decided');
    expect(stored()[1]!.status).toBe('pending');
    expect(updates).toHaveLength(0);
  });

  it('keeps an item someone added while the model was thinking', async () => {
    n = 0;
    let stored: AgendaItem[] = [agenda[0]!];
    const llm = new FakeLlm().reply('notes', {
      sections: {},
      agenda: [{ n: 1, status: 'discussed', segmentIds: ['s1'] }],
    });
    let reads = 0;
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      agenda: {
        read: async () => {
          reads += 1;
          // The second read is after the model answered: a person added an item meanwhile.
          return reads === 1 ? stored : [...stored, { text: 'Rollout', status: 'pending', segmentIds: [] }];
        },
        save: async (next) => {
          stored = next;
        },
        emit: () => undefined,
      },
    });
    engine.add(seg('the session store'));
    await engine.flush();

    expect(stored.map((a) => [a.text, a.status])).toEqual([
      ['Session store', 'discussed'],
      ['Rollout', 'pending'],
    ]);
  });

  it('asks nothing about an agenda the meeting does not have', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: {} });
    const { engine } = withAgenda(llm, []);
    engine.add(seg('hello'));
    await engine.flush();
    expect(llm.calls[0]!.messages.map((m) => m.content).join('\n')).not.toContain('Agenda');
  });
});

describe('filing a ticket by voice', () => {
  it('asks for a ticket once, when someone says to file an action item', async () => {
    n = 0;
    const llm = new FakeLlm().reply(
      'notes',
      { sections: { action_items: [{ text: 'Dev builds the session store', segmentIds: ['s1'], owner: 'Dev', ticket: true }] } },
      { sections: { action_items: [{ text: 'Dev builds the session store', segmentIds: ['s1'], owner: 'Dev', ticket: true }] } },
    );
    const requested: unknown[] = [];
    const saved: MeetingNotes[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async (_v, notes) => void saved.push(notes),
      emit: () => undefined,
      onTicketRequested: (item) => requested.push(item),
    });
    engine.add(seg("Dev will build the session store, make a ticket for that"));
    await engine.flush();
    engine.add(seg('moving on'));
    await engine.flush();

    expect(requested).toEqual([{ text: 'Dev builds the session store', owner: 'Dev', segmentIds: ['s1'] }]);
    // The flag is a request, not part of the notes people read.
    expect(saved[0]!.action_items![0]).not.toHaveProperty('ticket');
    expect(llm.calls[0]!.messages[0]!.content).toMatch(/ticket/);
  });

  it('never files a decision or a question, only action items', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { decisions: [{ text: 'Use Redis', segmentIds: ['s1'], ticket: true }] },
    });
    const requested: unknown[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      onTicketRequested: (item) => requested.push(item),
    });
    engine.add(seg('we use redis, ticket it'));
    await engine.flush();
    expect(requested).toEqual([]);
  });
});

describe('recommendations', () => {
  function recommender(
    llm: FakeLlm,
    opts: { playbook?: keyof typeof PLAYBOOKS; agenda?: AgendaItem[]; conflicts?: Array<{ decision: string; reason: string; source: string }> } = {},
  ) {
    const recs: RecommendationsEvent[] = [];
    const notes: NotesUpdateEvent[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS[opts.playbook ?? 'incident'],
      save: async () => undefined,
      emit: (e) => notes.push(e),
      agenda: {
        read: async () => opts.agenda ?? [],
        save: async () => undefined,
        emit: () => undefined,
      },
      recommendations: { emit: (e) => recs.push(e), conflicts: () => opts.conflicts ?? [] },
    });
    return { engine, recs, notes };
  }

  it('sends grounded next steps after the notes, each with an action it can take', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { decisions: [{ text: 'Delete logs after 7 days', segmentIds: ['s1'] }] },
      recommendations: [
        { kind: 'advice', text: 'Archive the logs to cold storage instead of deleting them.', segmentIds: ['s1'] },
        { kind: 'agenda', text: 'Check the retention policy before closing.', segmentIds: ['s1'], agendaItem: 'Retention policy check' },
        { kind: 'state', text: 'The fix is rolling out; move to mitigating.', segmentIds: ['s1'], state: 'MITIGATING' },
      ],
    });
    const { engine, recs, notes } = recommender(llm);
    engine.add(seg('delete the payment logs after 7 days'));
    await engine.flush();

    expect(notes).toHaveLength(1);
    expect(recs).toHaveLength(1);
    expect(recs[0]!.items.map((r) => r.kind)).toEqual(['advice', 'agenda', 'state']);
    expect(recs[0]!.items[1]).toMatchObject({ agendaItem: 'Retention policy check' });
    expect(recs[0]!.items[2]).toMatchObject({ state: 'MITIGATING' });
    expect(recs[0]!.items[0]!.id).toMatch(/^r-/);
  });

  it('drops a recommendation that cites nothing said here, or is malformed, and keeps the notes', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { decisions: [{ text: 'Cap retries at 3', segmentIds: ['s1'] }] },
      recommendations: [
        { kind: 'advice', text: 'Made up', segmentIds: ['s99'] },
        { kind: 'shout', text: 'Not a kind', segmentIds: ['s1'] },
        'not even an object',
        { kind: 'agenda', text: 'No item given', segmentIds: ['s1'] },
        { kind: 'advice', text: 'Add jitter to the retries.', segmentIds: ['s1', 's99'] },
      ],
    });
    const { engine, recs, notes } = recommender(llm);
    engine.add(seg('cap retries at 3'));
    await engine.flush();

    expect(notes[0]!.notes.decisions).toHaveLength(1);
    expect(recs[0]!.items).toEqual([
      expect.objectContaining({ kind: 'advice', text: 'Add jitter to the retries.', segmentIds: ['s1'] }),
    ]);
  });

  it('offers a state change only in a meeting that walks the lifecycle', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {},
      recommendations: [{ kind: 'state', text: 'Resolve it', segmentIds: ['s1'], state: 'RESOLVED' }],
    });
    const { engine, recs } = recommender(llm, { playbook: 'planning' });
    engine.add(seg('we are done'));
    await engine.flush();
    expect(recs[0]!.items).toEqual([]);
    expect(llm.calls[0]!.messages[0]!.content).toContain('Do not use kind "state"');
  });

  it('reads a state the model put in the text back into place', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {},
      recommendations: [
        { kind: 'state', text: 'MITIGATING', segmentIds: ['s1'] },
        { kind: 'state', text: 'things look better', segmentIds: ['s1'] },
      ],
    });
    const { engine, recs } = recommender(llm);
    engine.add(seg('the patch is deploying'));
    await engine.flush();
    expect(recs[0]!.items).toEqual([
      expect.objectContaining({ kind: 'state', state: 'MITIGATING', text: expect.stringContaining('Mitigating') }),
    ]);
  });

  it('does not recommend an agenda item the agenda already has', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {},
      recommendations: [{ kind: 'agenda', text: 'Cover retention', segmentIds: ['s1'], agendaItem: 'retention policy' }],
    });
    const { engine, recs } = recommender(llm, {
      agenda: [{ text: 'Retention policy', status: 'pending', segmentIds: [] }],
    });
    engine.add(seg('and retention'));
    await engine.flush();
    expect(recs[0]!.items).toEqual([]);
  });

  it('shows the model what conflicts with team memory, so advice can address it', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: {}, recommendations: [] });
    const { engine } = recommender(llm, {
      conflicts: [{ decision: 'Delete logs after 7 days', reason: 'Policy keeps them 90 days', source: 'data-policy.md' }],
    });
    engine.add(seg('delete logs after 7 days'));
    await engine.flush();
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain('"Delete logs after 7 days" vs data-policy.md');
  });

  it('keeps a recommendation’s id while its advice stands', async () => {
    n = 0;
    const same = { kind: 'advice', text: 'Add jitter to the retries.', segmentIds: ['s1'] };
    const llm = new FakeLlm().reply('notes', { sections: {}, recommendations: [same] }, { sections: {}, recommendations: [same] });
    const { engine, recs } = recommender(llm);
    engine.add(seg('cap retries'));
    await engine.flush();
    engine.add(seg('and more'));
    await engine.flush();
    expect(recs[1]!.items[0]!.id).toBe(recs[0]!.items[0]!.id);
  });

  it('leaves the prompt as it was when recommendations are not asked for', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: {} });
    const { engine } = setup(llm);
    engine.add(seg('hello'));
    await engine.flush();
    expect(llm.calls[0]!.messages[0]!.content).not.toContain('recommendations');
  });
});

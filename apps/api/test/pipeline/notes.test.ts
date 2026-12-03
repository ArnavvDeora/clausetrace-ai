import { describe, it, expect, vi } from 'vitest';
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
import { createNotesEngine, rateLimitWait } from '../../src/pipeline/notes.js';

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
    engine.add(seg('the first line'));
    await engine.flush();
    expect(errors).toHaveLength(1);
    expect(engine.intervalMs).toBe(60_000);
    engine.add(seg('the second line'));
    advance(60_000);
    await engine.tick();
    expect(events[0]!.notes.discussion).toEqual([{ text: 'Both lines', segmentIds: ['s1', 's2'] }]);
    expect(engine.intervalMs).toBe(30_000);
    expect(llm.calls[1]!.messages.at(-1)!.content).toContain('[s1] Priya: the first line');
  });

  it('sends the current notes with each update so they roll forward', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { discussion: [{ text: 'Storage', segmentIds: ['s1'] }] },
    });
    const { engine } = setup(llm, { everySegments: 1 });
    engine.add(seg('we need storage'));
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

  it("sends attached passages in the call and turns a cited passage into a citation", async () => {
    n = 0;
    const llm = new FakeLlm().reply("notes", {
      sections: { decisions: [{ text: "Access tokens last one hour", segmentIds: ["s1"] }] },
      recommendations: [
        { kind: "advice", text: "The design doc says 15 minutes; agree which wins.", segmentIds: ["s1"], doc: 1 },
        { kind: "advice", text: "Rotate the signing key.", segmentIds: ["s1"], doc: 7 },
        { kind: "advice", text: "Review the audit log.", segmentIds: ["s1"], doc: 0 },
      ],
    });
    const recs: RecommendationsEvent[] = [];
    const asked: string[][] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      recommendations: { emit: (e) => recs.push(e), conflicts: () => [{ decision: "Access tokens last one hour", reason: "r", source: "s" }] },
      documents: {
        passages: async (queries) => {
          asked.push(queries);
          return [{ docId: "k1", label: "design doc · Tokens", filename: "auth.md", text: "Access tokens last 15 minutes." }];
        },
      },
    });
    engine.add(seg("access tokens should last one hour"));
    await engine.flush();

    expect(asked[0]).toEqual(["Access tokens last one hour"]);
    const user = llm.calls[0]!.messages[1]!.content;
    expect(user).toContain('[D1] design doc · Tokens (auth.md): "Access tokens last 15 minutes."');
    expect(user.indexOf("Conflicts with team memory")).toBeLessThan(user.indexOf("[D1]"));
    expect(user.indexOf("[D1]")).toBeLessThan(user.indexOf("New transcript lines"));
    expect(llm.calls[0]!.messages[0]!.content).toContain('"doc"');
    expect(recs[0]!.items[0]!.cites).toEqual({ docId: "k1", label: "design doc · Tokens" });
    expect(recs[0]!.items[1]!.cites).toBeUndefined();
    expect(recs[0]!.items[2]!.cites).toBeUndefined();
  });

  it("sends exactly the old prompt when no passages are found", async () => {
    n = 0;
    const llm = new FakeLlm().reply("notes", { sections: {}, recommendations: [] });
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      recommendations: { emit: () => undefined },
      documents: { passages: async () => [] },
    });
    engine.add(seg("hello"));
    await engine.flush();
    expect(llm.calls[0]!.messages[0]!.content).not.toContain('"doc"');
    expect(llm.calls[0]!.messages[1]!.content).not.toContain("Attached documents");
  });

  it("carries on with the notes when the passage selector fails", async () => {
    n = 0;
    const llm = new FakeLlm().reply("notes", { sections: { decisions: [{ text: "Ship it", segmentIds: ["s1"] }] }, recommendations: [] });
    const errors: unknown[] = [];
    const saved: number[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async (v) => void saved.push(v),
      emit: () => undefined,
      onError: (e) => errors.push(e),
      recommendations: { emit: () => undefined },
      documents: { passages: async () => { throw new Error("embedder down"); } },
    });
    engine.add(seg("ship it"));
    await engine.flush();
    expect(saved).toEqual([1]);
    expect(errors).toHaveLength(1);
    expect(llm.calls[0]!.messages[1]!.content).not.toContain("Attached documents");
  });
});

describe('Call 1 rules (CT-02, 05, 06, 07, 16)', () => {
  const logs: Array<Record<string, unknown>> = [];
  function engineWith(llm: FakeLlm, extra: Partial<Parameters<typeof createNotesEngine>[0]> = {}) {
    const events: NotesUpdateEvent[] = [];
    const requested: Array<{ text: string; owner: string | null }> = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      startedAt: '2026-12-01T07:57:00.000Z',
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: (e) => events.push(e),
      onTicketRequested: (i) => requested.push({ text: i.text, owner: i.owner }),
      log: (l) => logs.push(l),
      ...extra,
    });
    return { engine, events, requested, last: () => events.at(-1)!.notes };
  }

  it('keeps a decision the model silently dropped, and logs the counts (CT-02)', async () => {
    n = 0;
    const llm = new FakeLlm().reply(
      'notes',
      { sections: { decisions: [{ text: 'Access tokens 1 hour, refresh tokens 30 days', segmentIds: ['s1'] }] } },
      { sections: { decisions: [{ text: 'Stay on Postgres', segmentIds: ['s2'] }] } },
    );
    const { engine, last } = engineWith(llm);
    engine.add(seg('access tokens one hour and refresh tokens thirty days'));
    await engine.flush();
    engine.add(seg('we stay on Postgres, that is final'));
    await engine.flush();
    expect(last().decisions!.map((d) => d.text)).toEqual(['Stay on Postgres', 'Access tokens 1 hour, refresh tokens 30 days']);
    expect(logs.at(-1)).toMatchObject({ msg: 'notes update', before: { decisions: 1 }, after: { decisions: 2 }, restored: 1 });
  });

  it('drops a decision only when the model removes it with a reason', async () => {
    n = 0;
    const llm = new FakeLlm().reply(
      'notes',
      { sections: { decisions: [{ text: 'Move to MongoDB', segmentIds: ['s1'] }] } },
      { sections: { decisions: [] }, removed: [{ text: 'Move to MongoDB', reason: 'reversed: we stay on Postgres' }] },
    );
    const { engine, last } = engineWith(llm);
    engine.add(seg('fine, we move to MongoDB then'));
    await engine.flush();
    engine.add(seg('no wait, we stay on Postgres'));
    await engine.flush();
    expect(last().decisions).toEqual([]);
  });

  it('treats a reworded decision as the same one, not a drop', async () => {
    n = 0;
    const llm = new FakeLlm().reply(
      'notes',
      { sections: { decisions: [{ text: 'Add a composite index, then a Redis cache', segmentIds: ['s1'] }] } },
      { sections: { decisions: [{ text: 'Add a composite index, then a Redis cache with a 60-second TTL', segmentIds: ['s1', 's2'] }] } },
    );
    const { engine, last } = engineWith(llm);
    engine.add(seg('index first, then the Redis cache'));
    await engine.flush();
    engine.add(seg('TTL sixty seconds on the cart'));
    await engine.flush();
    expect(last().decisions).toHaveLength(1);
  });

  it('files a spoken "open an issue" instead of writing it as an action item (CT-07)', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {
        action_items: [
          { text: 'Open an issue for the Razorpay webhook 502', segmentIds: ['s1'], owner: 'Kabir' },
          { text: 'Fix the Nginx proxy timeout', segmentIds: ['s1'], owner: 'Kabir', due: 'this week' },
        ],
      },
    });
    const { engine, last, requested } = engineWith(llm);
    engine.add(seg('Kabir, can you fix that this week? And open an issue for the 502, please.'));
    await engine.flush();
    expect(last().action_items!.map((a) => a.text)).toEqual(['Fix the Nginx proxy timeout']);
    expect(requested).toEqual([{ text: 'The Razorpay webhook 502', owner: 'Kabir' }]);
  });

  it('files a "tickets" request for a problem with no action item, once', async () => {
    n = 0;
    const llm = new FakeLlm().reply(
      'notes',
      { sections: {}, tickets: [{ text: 'Razorpay webhook fails with 502 on staging', segmentIds: ['s1'] }] },
      { sections: {}, tickets: [{ text: 'Razorpay webhook failing with a 502 on staging', segmentIds: ['s1'] }] },
    );
    const { engine, requested } = engineWith(llm);
    engine.add(seg('open an issue for the 502 please'));
    await engine.flush();
    engine.add(seg('moving on to the release'));
    await engine.flush();
    expect(requested).toHaveLength(1);
  });

  it('resolves due phrases against the meeting day and normalises owners (CT-05, CT-06)', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {
        action_items: [
          { text: 'Build the refresh token flow', segmentIds: ['s1'], owner: 'Riya', due: 'by Friday' },
          { text: 'Add the index and the Redis cache', segmentIds: ['s1'], owner: 'Kabir', due: { phrase: 'kal tak', date: '2026-01-01' } },
          { text: 'Check the CPU graphs', segmentIds: ['s1'], owner: 'Unassigned', due: null },
        ],
      },
    });
    const { engine, last } = engineWith(llm);
    engine.add(seg('Riya by Friday, Kabir kal tak'));
    await engine.flush();
    expect(last().action_items).toEqual([
      { text: 'Build the refresh token flow', segmentIds: ['s1'], owner: 'Riya', due: { phrase: 'by Friday', date: '2026-12-04' } },
      { text: 'Add the index and the Redis cache', segmentIds: ['s1'], owner: 'Kabir', due: { phrase: 'kal tak', date: '2026-12-02' } },
      { text: 'Check the CPU graphs', segmentIds: ['s1'], owner: null },
    ]);
  });

  it('tells the model who is in the call and how to pick an owner', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: {} });
    const { engine } = engineWith(llm);
    engine.add({ ...seg('Riya, can you take that by Friday?'), speaker: 'Aditi Kapil' });
    await engine.flush();
    const [system, user] = llm.calls[0]!.messages;
    expect(user!.content).toContain('Participants (display names in the call');
    expect(user!.content).toContain('Aditi Kapil');
    expect(system!.content).toMatch(/person addressed or named/);
    expect(system!.content).toMatch(/machine-generated/);
    expect(system!.content).toMatch(/stated parameters/);
  });

  it('drops a discussion bullet that rests only on a two-word line', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { discussion: [{ text: 'Cash the card (process the card payment)', segmentIds: ['s1'] }] },
    });
    const { engine, last } = engineWith(llm);
    engine.add(seg('Cash card?'));
    await engine.flush();
    expect(last().discussion).toEqual([]);
  });

  it('sets a title once while the meeting still has the platform placeholder (CT-16)', async () => {
    n = 0;
    let title = 'Google Meet meeting';
    const titles: string[] = [];
    const llm = new FakeLlm().reply(
      'notes',
      { sections: {}, title: 'Sprint planning: login bug and v2.4' },
      { sections: {}, title: 'Something else' },
    );
    const { engine } = engineWith(llm, {
      title: {
        read: async () => title,
        save: async (from, to) => {
          if (title !== from) return false;
          title = to;
          return true;
        },
        emit: (e) => titles.push(e.title),
      },
    });
    engine.add(seg('three things today, the login bug'));
    await engine.flush();
    engine.add(seg('and the release date'));
    await engine.flush();
    expect(title).toBe('Sprint planning: login bug and v2.4');
    expect(titles).toEqual(['Sprint planning: login bug and v2.4']);
    expect(llm.calls[0]!.messages[0]!.content).toContain('"title"');
    expect(llm.calls[1]!.messages[0]!.content).not.toContain('no real title yet');
  });

  it('close pass adds what the live notes missed and resolves answered questions (CT-02)', async () => {
    n = 0;
    const llm = new FakeLlm()
      .reply('notes', {
        sections: {
          decisions: [{ text: 'Stay on Postgres', segmentIds: ['s2'] }],
          open_questions: [{ text: 'Do we need a bigger EC2 instance than the t3.medium?', segmentIds: ['s3'] }],
        },
      })
      .reply(
        'notes-close',
        {
          add: {
            decisions: [
              { text: 'Access tokens expire in 1 hour; refresh tokens last 30 days', segmentIds: ['s1'] },
              { text: 'We stay on Postgres', segmentIds: ['s2'] },
            ],
            action_items: [{ text: 'Build the refresh token flow', segmentIds: ['s1'], owner: 'Riya', due: 'by Friday' }],
          },
          resolved: [{ text: 'Do we need a bigger EC2 instance than the t3.medium?' }],
        },
        { add: { decisions: [{ text: 'Keep the t3.medium', segmentIds: ['s4'] }] } },
      );
    const { engine, events } = engineWith(llm, { closeChunkChars: 200 });
    const lines = [
      seg('decide: access tokens one hour, refresh tokens thirty days; Riya by Friday'),
      seg('we stay on Postgres, that is final'),
      seg('do we need a bigger EC2 instance or the t3.medium?'),
      seg('CPU is at twenty percent, the t3.medium is fine'),
    ];
    for (const l of lines.slice(0, 3)) engine.add(l);
    await engine.flush();
    await engine.closePass(lines);

    expect(llm.calls.filter((c) => c.tag === 'notes-close')).toHaveLength(2);
    const final = events.at(-1)!;
    expect(final.version).toBe(2);
    expect(final.notes.decisions!.map((d) => d.text)).toEqual([
      'Stay on Postgres',
      'Access tokens expire in 1 hour; refresh tokens last 30 days',
      'Keep the t3.medium',
    ]);
    expect(final.notes.action_items).toEqual([
      { text: 'Build the refresh token flow', segmentIds: ['s1'], owner: 'Riya', due: { phrase: 'by Friday', date: '2026-12-04' } },
    ]);
    expect(final.notes.open_questions).toEqual([]);
  });

  it('close pass changes nothing, and emits nothing, when the live notes were complete', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes-close', { add: {}, resolved: [] });
    const { engine, events } = engineWith(llm);
    await engine.closePass([seg('nothing new was said here')]);
    expect(events).toHaveLength(0);
  });
});

describe('owners and deadlines from the room itself (CT-06, CT-05)', () => {
  it('learns that a display name answers to a spoken name, and owns items by the spoken name', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {
        action_items: [
          { text: 'Build the refresh token flow', segmentIds: ['s2'], owner: 'Aditi Kapil' },
          { text: 'Fix the Nginx timeout', segmentIds: ['s3', 's4'], owner: null },
          { text: 'Add the index and the Redis cache', segmentIds: ['s5'] },
        ],
      },
    });
    const events: NotesUpdateEvent[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      startedAt: '2026-12-01T07:57:00.000Z',
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: (e) => events.push(e),
      log: () => undefined,
    });
    const say = (speaker: string, text: string) => engine.add({ ...seg(text), speaker });
    say('Arnav', 'Riya, can you take that? By Friday?');
    say('Aditi Kapil', "Yeah, I'll do the refresh token flow by Friday.");
    say('Arnav', 'Kabir, can you fix that this week?');
    say('Panda007', 'Yep, will do.');
    say('Panda007', 'Haan, theek hai. Main kal tak index add kar dunga.');
    await engine.flush();

    expect(llm.calls[0]!.messages[1]!.content).toContain('Aditi Kapil is Riya');
    expect(events[0]!.notes.action_items).toEqual([
      { text: 'Build the refresh token flow', segmentIds: ['s2'], owner: 'Riya', due: { phrase: 'by friday', date: '2026-12-04' } },
      { text: 'Fix the Nginx timeout', segmentIds: ['s3', 's4'], owner: 'Kabir', due: { phrase: 'this week', date: '2026-12-04' } },
      { text: 'Add the index and the Redis cache', segmentIds: ['s5'], owner: 'Kabir', due: { phrase: 'kal tak', date: '2026-12-02' } },
    ]);
  });
});

describe('spoken-name aliases survive greetings (C1)', () => {
  it('a greeting, an apology and "Actually, …" never become owners or aliases', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {
        action_items: [
          { text: 'Bump the instance size', segmentIds: ['s6'], owner: null },
          { text: 'Fix the Nginx timeout', segmentIds: ['s3', 's4'], owner: 'Panda007' },
        ],
      },
    });
    const events: NotesUpdateEvent[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      startedAt: '2026-12-01T07:57:00.000Z',
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: (e) => events.push(e),
      log: () => undefined,
    });
    const say = (speaker: string, text: string) => engine.add({ ...seg(text), speaker });
    say('Aditi Kapil', 'Hi, can you hear me?'); // s1
    say('Panda007', 'Yeah, I can hear you fine.'); // s2
    say('Aditi Kapil', 'Kabir, can you fix that this week?'); // s3
    say('Panda007', 'Yep, will do.'); // s4
    say('Aditi Kapil', 'Sorry, can you repeat that?'); // s5
    say('Panda007', 'Actually, can you bump the instance? Sure.'); // s6
    await engine.flush();

    expect(llm.calls[0]!.messages[1]!.content).toContain('Panda007 is Kabir');
    expect(llm.calls[0]!.messages[1]!.content).not.toMatch(/is (Hi|Sorry|Actually)\b/);
    const owners = events[0]!.notes.action_items!.map((a) => a.owner);
    expect(owners).toEqual([null, 'Kabir']);
  });
});

describe('close pass pacing (I2, M4)', () => {
  function paced(llm: FakeLlm, budget: { tokensPerMinute: number; maxTotalMs: number }, extra: Partial<Parameters<typeof createNotesEngine>[0]> = {}) {
    let clock = 0;
    const sleeps: number[] = [];
    const logs: Array<Record<string, unknown>> = [];
    const events: NotesUpdateEvent[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      startedAt: '2026-12-01T07:57:00.000Z',
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: (e) => events.push(e),
      log: (l) => logs.push(l),
      now: () => clock,
      closeChunkChars: 200,
      closeBudget: {
        ...budget,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
      },
      ...extra,
    });
    return { engine, sleeps, logs, events };
  }
  const longLines = () => Array.from({ length: 4 }, (_, i) => seg(`line ${i}: ${'we talked about the checkout latency and the cache '.repeat(3)}`));

  it('spaces chunks to stay inside the per-minute token budget', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes-close', { add: {} }, { add: {} }, { add: {} }, { add: {} });
    const { engine, sleeps } = paced(llm, { tokensPerMinute: 2_500, maxTotalMs: 600_000 });
    await engine.closePass(longLines());
    expect(llm.calls.filter((c) => c.tag === 'notes-close')).toHaveLength(4);
    // Each call is estimated over half the budget, so every later one waited for the window.
    expect(sleeps.length).toBeGreaterThanOrEqual(3);
    expect(sleeps.every((ms) => ms > 0 && ms <= 60_050)).toBe(true);
  });

  it('waits out a 429 and retries the same chunk instead of skipping it', async () => {
    n = 0;
    const limited = new Error('no language model answered: groq: groq 429 rate_limit_exceeded (retry after 7000 ms)');
    const llm = new FakeLlm().reply('notes-close', limited, {
      add: { decisions: [{ text: 'Keep the t3.medium', segmentIds: ['s1'] }] },
    });
    const { engine, sleeps, events } = paced(llm, { tokensPerMinute: 1_000_000, maxTotalMs: 600_000 });
    await engine.closePass([seg('the t3.medium is fine, CPU is at twenty percent')]);
    expect(sleeps).toContain(7_250);
    expect(events.at(-1)!.notes.decisions!.map((d) => d.text)).toEqual(['Keep the t3.medium']);
  });

  it('stops when the time budget runs out, keeps the live notes, and says so', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes-close', { add: {} }, { add: {} }, { add: {} }, { add: {} });
    const { engine, logs } = paced(llm, { tokensPerMinute: 2_500, maxTotalMs: 30_000 });
    await engine.closePass(longLines());
    expect(llm.calls.filter((c) => c.tag === 'notes-close').length).toBeLessThan(4);
    expect(logs).toContainEqual(expect.objectContaining({ msg: 'notes close pass stopped early', why: 'token budget' }));
  });

  it('shows the close pass what was already filed, so it does not ask again (M4)', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes-close', { add: {} });
    const { engine } = paced(llm, { tokensPerMinute: 1_000_000, maxTotalMs: 600_000 }, {
      filedTickets: async () => ['The 502 on the Razorpay webhook'],
    });
    await engine.closePass([seg('open an issue for the 502 please')]);
    expect(llm.calls[0]!.messages[1]!.content).toContain('Already filed as tickets');
    expect(llm.calls[0]!.messages[1]!.content).toContain('The 502 on the Razorpay webhook');
  });

  it('reads a rate-limit wait from the router message', () => {
    expect(rateLimitWait(new Error('groq 429 rate_limit_exceeded (retry after 3000 ms)'))).toBe(3_250);
    expect(rateLimitWait(new Error('groq 429 rate_limit_exceeded'))).toBe(20_000);
    expect(rateLimitWait(new Error('groq 400 json_validate_failed'))).toBeNull();
  });
});

describe('owners written before the room named them (C1 follow-up)', () => {
  it('a display name, or the model shortening it, becomes the spoken name once it is learned', async () => {
    n = 0;
    const llm = new FakeLlm().reply(
      'notes',
      { sections: { action_items: [{ text: 'Add the composite index by tomorrow', segmentIds: ['s1'], owner: 'Panda' }] } },
      { sections: { action_items: [{ text: 'Add the composite index by tomorrow', segmentIds: ['s1'], owner: 'Panda' }] } },
    );
    const events: NotesUpdateEvent[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: (e) => events.push(e),
      log: () => undefined,
    });
    const say = (speaker: string, text: string) => engine.add({ ...seg(text), speaker });
    say('Panda007', 'Main kal tak index add kar dunga.');
    await engine.flush();
    expect(events[0]!.notes.action_items![0]!.owner).toBe('Panda');
    say('Arnav', 'Kabir, can you fix that this week?');
    say('Panda007', 'Yep, will do.');
    await engine.flush();
    expect(events[1]!.notes.action_items![0]!.owner).toBe('Kabir');
  });
});

describe('document passages in the notes call', () => {
  it.each([['null', null], ['a label', 'D1'], ['a fraction', 2.5]])('keeps a recommendation whose "doc" is %s, without a citation', async (_n, doc) => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {},
      recommendations: [{ kind: 'advice', text: 'Agree which wins.', segmentIds: ['s1'], doc }],
    });
    const recs: RecommendationsEvent[] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      recommendations: { emit: (e) => recs.push(e) },
      documents: { passages: async () => [{ docId: 'k1', label: 'design doc', filename: 'a.md', text: 'Tokens.' }, { docId: 'k2', label: 'plan', filename: 'b.md', text: 'More.' }] },
    });
    engine.add(seg('tokens'));
    await engine.flush();
    expect(recs[0]!.items).toHaveLength(1);
    expect(recs[0]!.items[0]!.cites).toBeUndefined();
  });

  it('reads the title for passages only when nothing else is being weighed', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: {}, recommendations: [] });
    const read = vi.fn(async () => 'Auth review');
    const asked: string[][] = [];
    const engine = createNotesEngine({
      meetingId: ID,
      llm,
      playbook: async () => PLAYBOOKS.planning,
      save: async () => undefined,
      emit: () => undefined,
      title: { read, save: async () => true, emit: () => undefined },
      agenda: { read: async () => [{ text: 'Token lifetime', status: 'pending' as const, segmentIds: [] }], save: async () => undefined, emit: () => undefined },
      recommendations: { emit: () => undefined },
      documents: { passages: async (q) => { asked.push(q); return []; } },
    });
    engine.add(seg('hello'));
    await engine.flush();
    expect(asked[0]).toEqual(['Token lifetime']);
    expect(read).toHaveBeenCalledTimes(1); // only the placeholder-title check
  });
});

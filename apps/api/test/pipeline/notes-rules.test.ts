import { describe, it, expect } from 'vitest';
import {
  acceptsTask,
  addressedName,
  cleanTitle,
  commandTarget,
  isDefaultTitle,
  isTicketCommand,
  mergeAdditive,
  normalizeOwner,
} from '../../src/pipeline/notes-rules.js';
import { sameItem } from '../../src/pipeline/similar.js';

describe('notes rules', () => {
  it('knows a ticket command from an action item', () => {
    expect(isTicketCommand('Open an issue for the 502 timeout problem')).toBe(true);
    expect(isTicketCommand('Kabir to open a GitHub issue for the Razorpay 502')).toBe(true);
    expect(isTicketCommand('Make a ticket for that')).toBe(true);
    expect(isTicketCommand('Fix the Nginx timeout this week')).toBe(false);
    expect(isTicketCommand('Review the open issues list')).toBe(false);
  });

  it('reads what a command asks to file', () => {
    expect(commandTarget('Open an issue for the 502 timeout problem (Aditi Kapil)')).toBe('The 502 timeout problem');
    expect(commandTarget('Make a ticket for that')).toBeNull();
  });

  it('knows a placeholder title', () => {
    expect(isDefaultTitle('Google Meet meeting')).toBe(true);
    expect(isDefaultTitle('Zoom meeting 81234567890')).toBe(true);
    expect(isDefaultTitle('Sprint planning')).toBe(false);
    expect(cleanTitle('"Sprint planning: login bug"')).toBe('Sprint planning: login bug');
    expect(cleanTitle('Google Meet meeting')).toBeNull();
  });

  it('normalises owners', () => {
    expect(normalizeOwner('Unassigned')).toBeNull();
    expect(normalizeOwner(' Kabir ')).toBe('Kabir');
    expect(normalizeOwner(undefined)).toBeNull();
  });

  it('merges additively: decisions, action items and open questions come back', () => {
    const prev = {
      decisions: [{ text: 'Ship v2.4 on Monday 14 December', segmentIds: ['s9'] }],
      open_questions: [{ text: 'GitHub Actions straight to production?', segmentIds: ['s5'] }],
      discussion: [{ text: 'Mongo is faster, someone said', segmentIds: ['s3'] }],
    };
    const next = { decisions: [], open_questions: [], discussion: [] };
    const r = mergeAdditive(prev, next, []);
    expect(r.notes.decisions).toHaveLength(1);
    expect(r.notes.open_questions).toHaveLength(1);
    expect(r.notes.discussion).toHaveLength(0);
    expect(r.restored).toBe(2);
  });

  it('does not bring back a question that a new decision answers', () => {
    const prev = { open_questions: [{ text: 'Do we need a bigger EC2 instance than the t3.medium?', segmentIds: ['s5'] }] };
    const next = { decisions: [{ text: 'Keep the t3.medium', segmentIds: ['s5', 's8'] }], open_questions: [] };
    expect(mergeAdditive(prev, next, []).notes.open_questions).toEqual([]);
  });

  it('calls rewordings the same item and different work different', () => {
    expect(sameItem('Kabir fixes the Nginx proxy timeout', 'Fix the Nginx proxy timeout this week')).toBe(true);
    expect(sameItem('Stay on Postgres', 'Keep the t3.medium')).toBe(false);
  });
});

describe('addressedName and acceptsTask (C1)', () => {
  it('never takes a greeting or filler for a name', () => {
    for (const line of [
      'Hi, can you hear me?',
      'Hey, can you see my screen?',
      'Hello, can you all hear me?',
      'Sorry, can you repeat that?',
      'Actually, can you bump the instance?',
      'Um, could you share the doc?',
      'Listen, you should look at this.',
      'Haan, can you check?',
      'Accha, can you send it?',
      'Okay so. Basically, can you explain?',
    ]) {
      expect(addressedName(line), line).toBeNull();
    }
  });

  it('still finds a real name', () => {
    expect(addressedName('Riya, can you take that? By Friday?')).toBe('Riya');
    expect(addressedName('Okay. Kabir, can you fix that this week?')).toBe('Kabir');
  });

  it('knows acceptance from an ordinary reply', () => {
    for (const yes of ['Yep, will do.', "Yeah, I'll do the refresh token flow by Friday.", 'Sure.', 'On it.', 'Main kal tak kar dunga.', "Okay, I'll take it."]) {
      expect(acceptsTask(yes), yes).toBe(true);
    }
    for (const no of ['Yeah, I can hear you fine, the audio is clear now.', 'Yes, loud and clear, go ahead with the agenda.', 'What did you say?', 'Yeah, so the p95 latency is around 1.8 seconds.']) {
      expect(acceptsTask(no), no).toBe(false);
    }
  });
});

describe('ticket commands vs ordinary work (M2)', () => {
  it('ordinary action items that mention an issue or a bug are not commands', () => {
    for (const work of ['Raise the issue with the vendor', 'Log a bug with Deepgram support', 'Add a bug report template', 'Raise the issue at the next standup']) {
      expect(isTicketCommand(work), work).toBe(false);
    }
  });

  it('requests to file are commands', () => {
    for (const cmd of ['Make a ticket for that', 'Make a ticket', 'Open an issue for the 502', 'Kabir to open a GitHub issue', 'File a bug about the login loop', 'Create a ticket to track the Nginx timeout']) {
      expect(isTicketCommand(cmd), cmd).toBe(true);
    }
  });
});

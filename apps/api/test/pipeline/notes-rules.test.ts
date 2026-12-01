import { describe, it, expect } from 'vitest';
import {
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

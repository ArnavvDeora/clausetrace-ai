import { describe, it, expect } from 'vitest';
import { notesKey, pairBullets, type TaskCandidate } from '../../src/pipeline/task-match.js';

const t = (id: string, text: string, segmentIds: string[], filed = false): TaskCandidate => ({ id, text, segmentIds, filed });

describe('notesKey', () => {
  it('is the sorted content words, so word order and filler do not change it', () => {
    expect(notesKey('Kabir to fix the 502 on checkout')).toBe('502 checkout fix kabir');
    expect(notesKey('fix the 502 on checkout, Kabir')).toBe('502 checkout fix kabir');
  });
  it('falls back to the trimmed text when no content word is left', () => {
    expect(notesKey('  To Do  ')).toBe('to do');
  });
});

describe('pairBullets', () => {
  it('maps an unchanged bullet by its exact wording', () => {
    const map = pairBullets([t('a', 'Write the runbook', ['s1'])], [{ text: 'Write the runbook', segmentIds: ['s9'] }]);
    expect(map.get(0)).toBe('a');
  });

  it('maps a reworded bullet that cites the same line to the same task', () => {
    const map = pairBullets(
      [t('a', 'Mira to draft the rollout checklist', ['s1'])],
      [{ text: 'Draft the rollout checklist for the launch', segmentIds: ['s1', 's4'] }],
    );
    expect(map.get(0)).toBe('a');
  });

  it('maps the same item said differently even with no shared line', () => {
    const map = pairBullets([t('a', 'Fix the login timeout bug', ['s1'])], [{ text: 'Fix the login timeout bug today', segmentIds: ['s7'] }]);
    expect(map.get(0)).toBe('a');
  });

  it('does not give one line’s second, different item the first item’s task', () => {
    const map = pairBullets(
      [t('a', 'Fix the 502 on checkout', ['s1'])],
      [
        { text: 'Write the postmortem for finance', segmentIds: ['s1'] },
        { text: 'Fix the 502 on checkout', segmentIds: ['s1'] },
      ],
    );
    expect(map.get(1)).toBe('a');
    expect(map.has(0)).toBe(false);
  });

  it('joins a voice-filed task to its bullet by the shared line alone (I4)', () => {
    const map = pairBullets(
      [t('filed', 'The 502 on the Razorpay webhook', ['c1-35'], true)],
      [{ text: 'Fix the Nginx proxy timeout for the Razorpay webhook', segmentIds: ['c1-34', 'c1-35'] }],
    );
    expect(map.get(0)).toBe('filed');
  });

  it('claims each task once', () => {
    const map = pairBullets(
      [t('a', 'Write the runbook', ['s1'])],
      [{ text: 'Write the runbook', segmentIds: ['s1'] }, { text: 'Write the runbook', segmentIds: ['s1'] }],
    );
    expect([...map.values()]).toEqual(['a']);
  });
});

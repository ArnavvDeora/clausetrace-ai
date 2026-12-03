import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeLlm } from '@clausetrace/llm';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { compileSoundsLike, repair } from '@clausetrace/nlp';
import type { MeetingNotes, TranscriptSegmentEvent } from '@clausetrace/shared';
import { createNotesEngine } from '../../src/pipeline/notes.js';
// @ts-expect-error plain .mjs, shared with scripts/eval-call.mjs
import { scoreCall } from '../../../../fixtures/eval-v2/call1/score.mjs';

/**
 * CT-17 offline: the Call 1 fixture through the code paths the model cannot excuse —
 * ASR repair, the additive merge, commands, owners, due dates and the close pass — with
 * a scripted model that forgets earlier bullets the way the real one did.
 */
const DIR = join(__dirname, '..', '..', '..', '..', 'fixtures', 'eval-v2', 'call1');
const transcript = JSON.parse(readFileSync(join(DIR, 'transcript.json'), 'utf8')) as {
  meetingDate: string;
  title: string;
  lines: Array<{ id: string; speaker: string; text: string }>;
};
const gold = JSON.parse(readFileSync(join(DIR, 'gold.json'), 'utf8'));
const MID = '00000000-0000-4000-8000-0000000c0001';

const lines: TranscriptSegmentEvent[] = transcript.lines.map((l, i) => ({
  type: 'transcript:segment',
  meetingId: MID,
  seq: `${i + 1}-0`,
  segmentId: l.id,
  speaker: l.speaker,
  text: repair(l.text, []),
  isFinal: true,
  ts: transcript.meetingDate,
}));
const text = lines.map((l) => l.text).join('\n');

describe('Call 1 fixture (CT-17)', () => {
  it('repairs the ASR errors the call actually had (CT-04)', () => {
    expect(text.match(/t3\.medium/g)).toHaveLength(2);
    expect(text).toContain('TTL sixty seconds');
    expect(text).toContain('sixty second TTL');
    expect(text).toContain('Cache the card?');
    expect(text).not.toMatch(/cash the card|tv medium|t t l/i);
    for (const term of ['JWT', 'p95', 'Postgres', 'MongoDB', 'Razorpay', 'Nginx']) expect(text).toContain(term);
  });

  it('every checklist term is in the repaired transcript text', () => {
    const score = scoreCall({ notes: {}, gold, transcriptText: text });
    expect(score.entities.missingFromText).toEqual([]);
  });

  it('a forgetful model still ends with 5 decisions, 3 actions with owners and dates, 2 tickets, no junk', async () => {
    // Each update returns only what its own lines established, as if it forgot the rest.
    const llm = new FakeLlm()
      .reply(
        'notes',
        { sections: {} },
        {
          sections: {
            decisions: [{ text: 'Access tokens expire in 1 hour; refresh tokens last 30 days', segmentIds: ['c1-09'] }],
            action_items: [
              { text: 'Build the refresh token flow', segmentIds: ['c1-12', 'c1-13'], owner: 'Riya', due: 'by Friday', ticket: true },
            ],
          },
        },
        {
          sections: {
            decisions: [
              { text: 'Add a composite index on user_id and created_at, then a Redis cache with a 60-second TTL', segmentIds: ['c1-21', 'c1-24'] },
            ],
          },
        },
        {
          sections: {
            decisions: [{ text: 'Stay on Postgres; do not move to MongoDB', segmentIds: ['c1-29'] }],
            action_items: [{ text: 'Add the index and the Redis cache', segmentIds: ['c1-25'], owner: 'Kabir', due: 'kal tak' }],
            open_questions: [{ text: 'Is the t3.medium enough, or do we need a bigger EC2 instance?', segmentIds: ['c1-31'] }],
          },
        },
        {
          sections: {
            decisions: [{ text: 'Keep the t3.medium', segmentIds: ['c1-37'] }],
            action_items: [
              { text: 'Open an issue for the Razorpay webhook 502', segmentIds: ['c1-35'], owner: 'Kabir' },
              { text: 'Fix the Nginx proxy timeout (bump to 60 seconds)', segmentIds: ['c1-34', 'c1-35'], owner: 'Kabir', due: 'this week' },
            ],
            open_questions: [
              { text: 'Is the t3.medium enough, or do we need a bigger EC2 instance?', segmentIds: ['c1-31'] },
              { text: 'GitHub Actions straight to production, or keep the manual approval step?', segmentIds: ['c1-39'] },
            ],
          },
        },
        { sections: { decisions: [{ text: 'Ship v2.4 on Monday 14 December', segmentIds: ['c1-43'] }] } },
      )
      .reply('notes-close', {
        add: {},
        resolved: [{ text: 'Is the t3.medium enough, or do we need a bigger EC2 instance?', segmentIds: ['c1-37'] }],
      });

    let notes: MeetingNotes = {};
    const requested: string[] = [];
    const engine = createNotesEngine({
      meetingId: MID,
      llm,
      startedAt: transcript.meetingDate,
      playbook: async () => PLAYBOOKS.planning,
      save: async (_v, n) => {
        notes = n;
      },
      emit: () => undefined,
      onTicketRequested: (i) => requested.push(i.text),
      log: () => undefined,
    });
    for (const l of lines) {
      engine.add(l);
      await engine.tick();
    }
    await engine.flush();
    await engine.closePass(lines);

    expect(llm.calls.filter((c) => c.tag === 'notes')).toHaveLength(6);
    const score = scoreCall({ notes, requested, gold, transcriptText: text });
    expect(score.decisions).toEqual({ recall: 1, missed: [] });
    expect(score.actionItems).toEqual({ recall: 1, missed: [] });
    expect(score.openQuestions).toEqual({ recall: 1, wronglyOpen: [] });
    expect(score.owners.accuracy).toBe(1);
    expect(score.due.accuracy).toBe(1);
    expect(score.tickets.recall).toBe(1);
    expect(score.junk.count).toBe(0);
    // The command was filed, not written down.
    expect((notes.action_items ?? []).some((a) => /open an issue/i.test(a.text))).toBe(false);
  });
});

describe('Call 1 with the team glossary (spec §3 Testing)', () => {
  const glossary = JSON.parse(readFileSync(join(DIR, 'glossary.json'), 'utf8')) as Array<{ term: string; soundsLike: string[] }>;
  const repaired = transcript.lines
    .map((l) => repair(l.text, glossary.map((g) => g.term), compileSoundsLike(glossary)))
    .join('\n');

  it('fixes what only this team can say is wrong: "card" is the cart', () => {
    expect(text).toMatch(/\bcard\b/i); // the built-in repair rightly leaves it
    expect(repaired).not.toMatch(/\bcard\b/i);
    expect(repaired).toMatch(/cache the cart/i);
  });

  it('keeps every checklist term the built-in repair already found', () => {
    for (const term of gold.entities as string[]) expect(repaired.toLowerCase()).toContain(term.toLowerCase());
    expect(repaired.match(/t3\.medium/g)).toHaveLength(2);
  });
});

import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { answerQuestion, NOTHING_FOUND } from '../src/qa.js';
import type { Match, SearchRequest } from '../src/retrieval/search.js';

const match = (docId: string, title: string, source: Match['source'] = 'DECISION'): Match => ({
  docId,
  title,
  resolution: title,
  rootCause: '',
  context: 'Chosen because Redis already runs the rate limiter.',
  source,
  sourceUrl: null,
  meetingId: 'm-1',
  createdAt: '2026-10-03T09:00:00.000Z',
  score: 0.03,
  signals: { entity: null, lexical: 0.01, semantic: 0.02 },
});

function searchReturning(matches: Match[]) {
  const requests: SearchRequest[] = [];
  return {
    requests,
    search: async (req: SearchRequest) => {
      requests.push(req);
      return matches;
    },
  };
}

describe('answerQuestion', () => {
  it('answers from memory and cites only what it was given', async () => {
    const s = searchReturning([
      match('d1', 'Sessions live in Redis with a one hour expiry'),
      match('d2', 'Ship on Friday'),
    ]);
    const llm = new FakeLlm().reply('ask', {
      answer: 'Sessions are kept in Redis for an hour [1].',
      cited: [1, 7],
    });
    const a = await answerQuestion(
      { llm, search: s.search },
      { orgId: 'o', question: 'where do sessions live?' },
    );
    expect(a.answer).toBe('Sessions are kept in Redis for an hour [1].');
    expect(a.citations).toEqual([
      {
        n: 1,
        docId: 'd1',
        title: 'Sessions live in Redis with a one hour expiry',
        source: 'DECISION',
        date: '2026-10-03',
        meetingId: 'm-1',
      },
    ]);
    expect(a.answeredBy).toBe('llm');
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain('[1] Sessions live in Redis');
  });

  it('searches the team’s memory and the public corpus, never the asking meeting', async () => {
    const s = searchReturning([]);
    await answerQuestion(
      { llm: null, search: s.search },
      { orgId: 'o', question: 'q', excludeMeetingId: 'm-now' },
    );
    expect(s.requests[0]!.scope).toEqual({
      orgId: 'o',
      excludeMeetingId: 'm-now',
      sources: ['MEETING', 'DECISION', 'DOCUMENT', 'MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'],
    });
  });

  it('says it found nothing rather than guessing', async () => {
    const llm = new FakeLlm();
    const a = await answerQuestion(
      { llm, search: searchReturning([]).search },
      { orgId: 'o', question: 'q' },
    );
    expect(a).toEqual({ answer: NOTHING_FOUND, citations: [], answeredBy: 'retrieval' });
    expect(llm.calls).toHaveLength(0);
  });

  it('lists the closest memories when no model is available', async () => {
    const s = searchReturning([match('d1', 'Sessions live in Redis')]);
    const a = await answerQuestion(
      { llm: new FakeLlm().reply('ask', new Error('down')), search: s.search },
      { orgId: 'o', question: 'q' },
    );
    expect(a.answeredBy).toBe('retrieval');
    expect(a.answer).toContain('Sessions live in Redis');
    expect(a.citations[0]!.docId).toBe('d1');
  });
});

describe('grounding', () => {
  it('gives the model what each source says, so a "why" can come from memory', async () => {
    const s = searchReturning([match('d1', 'Sessions live in Redis')]);
    const llm = new FakeLlm().reply('ask', { answer: 'x', cited: [1] });
    await answerQuestion({ llm, search: s.search }, { orgId: 'o', question: 'why redis?' });
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain(
      'Chosen because Redis already runs the rate limiter.',
    );
  });

  it('forbids reasons the sources do not give', async () => {
    const s = searchReturning([match('d1', 'Sessions live in Redis')]);
    const llm = new FakeLlm().reply('ask', { answer: 'x', cited: [1] });
    await answerQuestion({ llm, search: s.search }, { orgId: 'o', question: 'why redis?' });
    expect(llm.calls[0]!.messages[0]!.content).toMatch(/never add reasons/i);
  });
});

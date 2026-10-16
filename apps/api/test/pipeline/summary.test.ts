import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { generateSummary, templateSummary } from '../../src/pipeline/summary.js';

const input = {
  title: 'Auth planning',
  playbook: PLAYBOOKS.planning,
  notes: {
    decisions: [{ text: 'Use Postgres for auth', segmentIds: ['s1'] }],
    action_items: [{ text: 'Write the migration', segmentIds: ['s2'], owner: 'Priya' }],
    open_questions: [],
    discussion: [],
  },
  transcript: ['Priya: we will use postgres for auth', 'Priya: I will write the migration'],
};

describe('summary', () => {
  it('asks the model for a short prose summary of the notes and transcript', async () => {
    const llm = new FakeLlm().reply('summary', {
      summary: 'The team chose Postgres for auth; Priya will write the migration.',
    });
    expect(await generateSummary(llm, input)).toEqual({
      summary: 'The team chose Postgres for auth; Priya will write the migration.',
      generatedBy: 'llm',
    });
    const prompt = llm.calls[0]!.messages.at(-1)!.content;
    expect(prompt).toContain('Use Postgres for auth');
    expect(prompt).toContain('Priya: we will use postgres for auth');
  });

  it('falls back to a template built from the notes when the model is unavailable', async () => {
    const result = await generateSummary(new FakeLlm().reply('summary', new Error('down')), input);
    expect(result.generatedBy).toBe('template_fallback');
    expect(result.summary).toContain('Decisions: Use Postgres for auth.');
    expect(result.summary).toContain('Action items: Write the migration (Priya).');
  });

  it('uses the template when no model is configured', async () => {
    expect((await generateSummary(null, input)).generatedBy).toBe('template_fallback');
  });

  it('says so when nothing was noted', () => {
    expect(templateSummary({ ...input, notes: {} })).toBe(
      'Planning meeting "Auth planning". No notes were taken.',
    );
  });
});

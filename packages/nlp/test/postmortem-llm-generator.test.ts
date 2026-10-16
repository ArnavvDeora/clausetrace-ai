import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { LlmPostmortemGenerator } from '../src/postmortem/llm-generator.js';
import { TemplateGenerator } from '../src/postmortem/template.js';
import type { PostmortemInput } from '../src/postmortem/types.js';

const input: PostmortemInput = {
  title: 'Checkout failures',
  severity: 'SEV-1',
  openedAt: '2026-10-16T10:00:00.000Z',
  closedAt: '2026-10-16T10:20:00.000Z',
  mttrSeconds: 1200,
  transcript: [{ speaker: 'Priya', text: 'checkout is down' }],
  entities: [],
  matches: [],
};

describe('LlmPostmortemGenerator', () => {
  it('writes the post-mortem through the router', async () => {
    const doc = await new TemplateGenerator().generate(input);
    const llm = new FakeLlm().reply('postmortem', doc);
    expect(await new LlmPostmortemGenerator(llm).generate(input)).toEqual(doc);
    expect(llm.calls[0]!.json).toBe(true);
  });

  it('throws when the model is unavailable, so the caller can fall back to the template', async () => {
    await expect(new LlmPostmortemGenerator(new FakeLlm()).generate(input)).rejects.toThrow();
  });
});

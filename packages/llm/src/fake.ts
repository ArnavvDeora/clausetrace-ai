import { LlmUnavailableError, type Llm, type LlmRequest, type LlmResponse } from './types.js';

/** Scripted replies keyed by request tag, so tests never touch a network. */
export class FakeLlm implements Llm {
  readonly calls: LlmRequest[] = [];
  private readonly scripts = new Map<string, Array<string | Error>>();

  reply(tag: string, ...answers: Array<string | object | Error>): this {
    const queue = this.scripts.get(tag) ?? [];
    for (const a of answers) {
      queue.push(typeof a === 'string' || a instanceof Error ? a : JSON.stringify(a));
    }
    this.scripts.set(tag, queue);
    return this;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.calls.push(req);
    const next = this.scripts.get(req.tag)?.shift();
    if (next === undefined) {
      throw new LlmUnavailableError([`fake: nothing scripted for ${req.tag}`]);
    }
    if (next instanceof Error) throw next;
    return { text: next, provider: 'fake' };
  }
}

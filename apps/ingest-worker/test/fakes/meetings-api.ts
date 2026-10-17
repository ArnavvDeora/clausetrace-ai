import type { MeetingsApi, OpenItem, AskAnswer } from '../../src/bot/meetings-api.js';

export class FakeMeetingsApi implements MeetingsApi {
  readonly opened: Array<{ id: string; title: string; channelId: string }> = [];
  readonly closed: string[] = [];
  readonly asked: Array<[string, string | null]> = [];
  failNextOpen: Error | null = null;
  answer: AskAnswer = {
    answer: 'Redis [1].',
    citations: [{ n: 1, title: 'Sessions live in Redis', date: '2026-10-03' }],
  };
  items: OpenItem[] = [];
  /** meeting id → the text closure has written for it so far. */
  readonly closing = new Map<string, string>();
  private n = 0;

  async open(input: { title: string; channelId: string }): Promise<string> {
    if (this.failNextOpen) {
      const err = this.failNextOpen;
      this.failNextOpen = null;
      throw err;
    }
    const id = `meeting-${++this.n}`;
    this.opened.push({ id, ...input });
    return id;
  }

  async link(): Promise<null> {
    return null;
  }

  async close(id: string): Promise<void> {
    this.closed.push(id);
  }

  async isOpen(id: string): Promise<boolean> {
    return this.opened.some((m) => m.id === id) && !this.closed.includes(id);
  }

  async ask(question: string, meetingId: string | null): Promise<AskAnswer> {
    this.asked.push([question, meetingId]);
    return this.answer;
  }

  async openItems(): Promise<OpenItem[]> {
    return this.items;
  }

  async closingText(meetingId: string): Promise<string | null> {
    return this.closing.get(meetingId) ?? null;
  }
}

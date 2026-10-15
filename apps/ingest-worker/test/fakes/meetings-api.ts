import type { MeetingsApi } from '../../src/bot/meetings-api.js';

export class FakeMeetingsApi implements MeetingsApi {
  readonly opened: Array<{ id: string; title: string; channelId: string }> = [];
  readonly closed: string[] = [];
  failNextOpen: Error | null = null;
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

  async close(id: string): Promise<void> {
    this.closed.push(id);
  }

  async isOpen(id: string): Promise<boolean> {
    return this.opened.some((m) => m.id === id) && !this.closed.includes(id);
  }
}

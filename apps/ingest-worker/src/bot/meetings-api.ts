import type { Brief } from '@clausetrace/shared';
import type { ViewerToken } from './links.js';

/**
 * The bot's only way to change meeting state. Opening goes through the api (not
 * straight to the control stream) so the meeting row, the consent record and the
 * dashboard all exist before anyone speaks.
 */
export interface AskAnswer {
  answer: string;
  citations: Array<{ n: number; title: string; date: string }>;
}

export interface OpenItem {
  text: string;
  owner: string | null;
  meetingTitle: string;
}

export interface MeetingsApi {
  open(input: { title: string; channelId: string; agenda?: string[] }): Promise<string>;
  /** Resolves for a meeting that is already closed: the outcome the caller wanted. */
  close(id: string): Promise<void>;
  isOpen(id: string): Promise<boolean>;
  ask(question: string, meetingId: string | null): Promise<AskAnswer>;
  /** What earlier meetings left open. Empty, not an error, when the api cannot say. */
  openItems(): Promise<OpenItem[]>;
  /** What to post when a meeting ends; null until closure has written it. */
  closingText(meetingId: string): Promise<string | null>;
  /** A viewer token for dashboard links; null when the api runs without auth. */
  link(): Promise<ViewerToken | null>;
  /** Where the team left off on a topic, before a meeting about it. */
  brief(topic: string): Promise<Brief>;
}

export interface HttpMeetingsApiOptions {
  apiUrl: string;
  orgId: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpMeetingsApi implements MeetingsApi {
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: HttpMeetingsApiOptions) {
    this.fetch = opts.fetchImpl ?? fetch;
  }

  private request(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`;
    return this.fetch(`${this.opts.apiUrl}${path}`, {
      ...init,
      headers,
      // A slash command has 15 minutes after deferring, but a hung api must not
      // leave the room staring at "thinking…".
      signal: AbortSignal.timeout(timeoutMs ?? this.opts.timeoutMs ?? 8_000),
    });
  }

  async open(input: { title: string; channelId: string; agenda?: string[] }): Promise<string> {
    const res = await this.request('/api/meetings', {
      method: 'POST',
      body: JSON.stringify({
        orgId: this.opts.orgId,
        title: input.title,
        severity: 'SEV-3',
        channelId: input.channelId,
        ...(input.agenda ? { agenda: input.agenda } : {}),
      }),
    });
    if (res.status !== 201) throw new Error(`api refused to open the meeting: ${res.status}`);
    return ((await res.json()) as { id: string }).id;
  }

  async close(id: string): Promise<void> {
    const res = await this.request(`/api/meetings/${id}/close`, { method: 'POST' });
    if (!res.ok && res.status !== 409) throw new Error(`api refused to close the meeting: ${res.status}`);
  }

  async isOpen(id: string): Promise<boolean> {
    const res = await this.request(`/api/meetings/${id}`);
    if (!res.ok) return false;
    return ((await res.json()) as { closedAt: string | null }).closedAt === null;
  }

  async ask(question: string, meetingId: string | null): Promise<AskAnswer> {
    const res = await this.request('/api/ask', {
      method: 'POST',
      body: JSON.stringify({ orgId: this.opts.orgId, question, ...(meetingId ? { meetingId } : {}) }),
    });
    if (!res.ok) throw new Error(`api refused the question: ${res.status}`);
    return (await res.json()) as AskAnswer;
  }

  async openItems(): Promise<OpenItem[]> {
    const res = await this.request(`/api/action-items?orgId=${this.opts.orgId}`);
    if (!res.ok) return [];
    return (await res.json()) as OpenItem[];
  }

  async brief(topic: string): Promise<Brief> {
    // A brief is one model call over the team's memory: slower than a lookup.
    const res = await this.request(
      '/api/brief',
      { method: 'POST', body: JSON.stringify({ orgId: this.opts.orgId, topic }) },
      20_000,
    );
    if (!res.ok) throw new Error(`api refused the brief: ${res.status}`);
    return (await res.json()) as Brief;
  }

  async link(): Promise<ViewerToken | null> {
    const res = await this.request('/api/links', { method: 'POST' });
    if (res.status !== 201) return null;
    return (await res.json()) as ViewerToken;
  }

  /** Its summary, or an incident's post-mortem — whichever closure wrote. */
  async closingText(meetingId: string): Promise<string | null> {
    const summary = await this.request(`/api/meetings/${meetingId}/summary`);
    if (summary.ok) return ((await summary.json()) as { summary: string }).summary;
    const pm = await this.request(`/api/meetings/${meetingId}/postmortem`);
    if (!pm.ok) return null;
    const doc = (await pm.json()) as { summary: string; resolution: string };
    return `${doc.summary} ${doc.resolution}`.trim();
  }
}

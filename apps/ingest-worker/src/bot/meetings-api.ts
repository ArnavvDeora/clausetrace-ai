/**
 * The bot's only way to change meeting state. Opening goes through the api (not
 * straight to the control stream) so the meeting row, the consent record and the
 * dashboard all exist before anyone speaks.
 */
export interface MeetingsApi {
  open(input: { title: string; channelId: string }): Promise<string>;
  /** Resolves for a meeting that is already closed: the outcome the caller wanted. */
  close(id: string): Promise<void>;
  isOpen(id: string): Promise<boolean>;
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

  private request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`;
    return this.fetch(`${this.opts.apiUrl}${path}`, {
      ...init,
      headers,
      // A slash command has 15 minutes after deferring, but a hung api must not
      // leave the room staring at "thinking…".
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 8_000),
    });
  }

  async open(input: { title: string; channelId: string }): Promise<string> {
    const res = await this.request('/api/incidents', {
      method: 'POST',
      body: JSON.stringify({
        orgId: this.opts.orgId,
        title: input.title,
        severity: 'SEV-3',
        channelId: input.channelId,
      }),
    });
    if (res.status !== 201) throw new Error(`api refused to open the meeting: ${res.status}`);
    return ((await res.json()) as { id: string }).id;
  }

  async close(id: string): Promise<void> {
    const res = await this.request(`/api/incidents/${id}/close`, { method: 'POST' });
    if (!res.ok && res.status !== 409) throw new Error(`api refused to close the meeting: ${res.status}`);
  }

  async isOpen(id: string): Promise<boolean> {
    const res = await this.request(`/api/incidents/${id}`);
    if (!res.ok) return false;
    return ((await res.json()) as { closedAt: string | null }).closedAt === null;
  }
}

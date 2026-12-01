import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMeetingStore } from '../src/store/meetingStore.js';
import { MeetingHeader } from '../src/components/MeetingHeader.js';

const meta = {
  id: 'i-1',
  title: 'Checkout failures — payment-svc',
  severity: 'SEV-1',
  state: 'INVESTIGATING' as const,
  createdAt: new Date(Date.now() - 65000).toISOString(),
};

beforeEach(() => {
  useMeetingStore.getState().reset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const doc = {
  summary: 'Checkout failed for eleven minutes',
  symptoms: 'ERR_5011 on every checkout call',
  rootCause: 'The connection pool was exhausted after a deploy',
  resolution: 'Rolled back and raised the ceiling',
  timeline: [],
  actionItems: [],
  affectedServices: [],
  generatedBy: 'llm',
  generatedAt: '2026-08-09T14:45:00.000Z',
};

function stubFetch({ postmortem = null }: { postmortem?: typeof doc | null } = {}): ReturnType<
  typeof vi.fn
> {
  const spy = vi.fn(async (url: string) => {
    if (url.endsWith('/close')) {
      return new Response(JSON.stringify({ mttrSeconds: 65 }), { status: 200 });
    }
    if (url.endsWith('/postmortem')) {
      return postmortem === null
        ? new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })
        : new Response(JSON.stringify(postmortem), { status: 200 });
    }
    return new Response(JSON.stringify(meta), { status: 200 });
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}

describe('MeetingHeader', () => {
  it('shows the severity and title once loaded', async () => {
    stubFetch();
    render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
    expect(await screen.findByText('SEV-1')).toBeInTheDocument();
    expect(screen.getByText('Checkout failures — payment-svc')).toBeInTheDocument();
  });

  it('shows the elapsed clock', async () => {
    stubFetch();
    render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
    expect(await screen.findByTestId('elapsed')).toHaveTextContent(/^0:0[01]:\d\d$/);
  });

  it('ends the meeting when End is pressed', async () => {
    const spy = stubFetch();
    render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
    await screen.findByText('SEV-1');

    await userEvent.click(screen.getByRole('button', { name: /end meeting/i }));

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith('http://api.test/api/meetings/i-1/close', {
        method: 'POST',
        headers: {},
      }),
    );
  });

  it('surfaces a failure to load rather than rendering a blank bar', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 500 })),
    );
    render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
    expect(await screen.findByTestId('meeting-error')).toBeInTheDocument();
  });
});

describe('MeetingHeader — the post-mortem', () => {
  beforeEach(() => {
    useMeetingStore.getState().reset();
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn();
  });

  it('offers nothing while the meeting is open', async () => {
    stubFetch();
    render(<MeetingHeader apiUrl="http://api" meetingId={meta.id} />);

    await screen.findByText(meta.title);
    expect(screen.queryByRole('button', { name: /post-mortem/i })).toBeNull();
  });

  it('offers the document once one exists on load', async () => {
    stubFetch({ postmortem: doc });
    render(<MeetingHeader apiUrl="http://api" meetingId={meta.id} />);

    expect(await screen.findByRole('button', { name: /post-mortem/i })).toBeInTheDocument();
  });

  it('offers it when closure finishes during the call', async () => {
    // postmortem:ready arrives over the socket minutes after the page loaded, so the
    // header cannot rely on its one fetch at mount.
    stubFetch();
    render(<MeetingHeader apiUrl="http://api" meetingId={meta.id} />);
    await screen.findByText(meta.title);

    stubFetch({ postmortem: doc });
    act(() => {
      useMeetingStore.setState({ postmortemId: 'pm-1' });
    });

    expect(await screen.findByRole('button', { name: /post-mortem/i })).toBeInTheDocument();
  });

  it('opens the document when the button is pressed', async () => {
    stubFetch({ postmortem: doc });
    render(<MeetingHeader apiUrl="http://api" meetingId={meta.id} />);

    await userEvent.click(await screen.findByRole('button', { name: /post-mortem/i }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(doc.rootCause)).toBeInTheDocument();
  });
});

describe('MeetingHeader for people', () => {
  it('says when the meeting started instead of showing its id', async () => {
    stubFetch();
    render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
    const time = new Date(meta.createdAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    expect(await screen.findByText(`Started ${time}`)).toBeInTheDocument();
    expect(screen.queryByText('i-1')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('title', 'i-1');
  });
});

describe('MeetingHeader closing', () => {
  beforeEach(() => useMeetingStore.getState().setConnection('live'));
  const started = new Date(Date.now() - 3 * 3600_000).toISOString();
  const closedAt = new Date(Date.parse(started) + 10 * 60_000 + 3_000).toISOString();

  function stubMeeting(row: Record<string, unknown>): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/postmortem') || url.endsWith('/summary')
          ? new Response('{}', { status: 404 })
          : new Response(JSON.stringify({ ...meta, createdAt: started, ...row }), { status: 200 }),
      ),
    );
  }

  it('reload of a closed meeting shows Ended and the length frozen at closed_at', async () => {
    stubMeeting({ closedAt });
    render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
    expect(await screen.findByTestId('elapsed')).toHaveTextContent('0:10:03');
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Ended');
    expect(screen.queryByRole('button', { name: /end meeting/i })).toBeNull();
  });

  it('a live meeting shows Live until the row says it closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      stubMeeting({});
      render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
      await waitFor(() => expect(screen.getByTestId('status-pill')).toHaveTextContent('Live'));
      // The server closes it (webhook); the next poll learns of it.
      stubMeeting({ closedAt });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      await waitFor(() => expect(screen.getByTestId('status-pill')).toHaveTextContent('Ended'));
      expect(screen.getByTestId('elapsed')).toHaveTextContent('0:10:03');
    } finally {
      vi.useRealTimers();
    }
  });

  it('learns of the close when the summary lands, and shows a retitled meeting', async () => {
    stubMeeting({});
    render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
    await screen.findByText('Checkout failures — payment-svc');
    stubMeeting({ closedAt, title: 'Cache layer sync' });
    act(() => {
      useMeetingStore.setState({ summaryReady: true });
    });
    expect(await screen.findByText('Cache layer sync')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('status-pill')).toHaveTextContent('Ended'));
  });
});

describe('meeting:closed and meeting:title channels', () => {
  it('a live close event ends the header at once, frozen at closedAt, and a title event renames it', async () => {
    const { applyMeetingFact } = await import('../src/socket/client.js');
    useMeetingStore.getState().setConnection('live');
    const started = new Date(Date.now() - 2 * 3600_000).toISOString();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/postmortem') || url.endsWith('/summary')
          ? new Response('{}', { status: 404 })
          : new Response(JSON.stringify({ ...meta, createdAt: started }), { status: 200 }),
      ),
    );
    render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
    await screen.findByText('SEV-1');
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Live');

    act(() => {
      applyMeetingFact('i-1', { type: 'meeting:closed', meetingId: 'i-1', seq: '1-0', reason: 'recall:bot.done', closedAt: new Date(Date.parse(started) + 3723_000).toISOString() });
      applyMeetingFact('i-1', { type: 'meeting:title', meetingId: 'i-1', seq: '2-0', title: 'Cache layer sync' });
      // another meeting's event is ignored
      applyMeetingFact('i-1', { type: 'meeting:title', meetingId: 'other', seq: '3-0', title: 'Nope' });
    });
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Ended');
    expect(screen.getByTestId('elapsed')).toHaveTextContent('1:02:03');
    expect(screen.getByText('Cache layer sync')).toBeInTheDocument();
    expect(screen.queryByText('Nope')).toBeNull();
  });
});

describe('MeetingHeader recovery', () => {
  it('recovers from a transient first-fetch failure on a later poll', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useMeetingStore.getState().setConnection('live');
      let calls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (url.endsWith('/postmortem') || url.endsWith('/summary')) return new Response('{}', { status: 404 });
          calls += 1;
          return calls === 1
            ? new Response('{}', { status: 500 })
            : new Response(JSON.stringify(meta), { status: 200 });
        }),
      );
      render(<MeetingHeader apiUrl="http://api.test" meetingId="i-1" />);
      expect(await screen.findByTestId('meeting-error')).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      expect(await screen.findByText('SEV-1')).toBeInTheDocument();
      expect(screen.queryByTestId('meeting-error')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

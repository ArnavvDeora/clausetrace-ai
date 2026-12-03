import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useMeetingStore } from '../src/store/meetingStore.js';
import { App } from '../src/App.js';
import { useSession } from '../src/session.js';

// The dashboard tests are about layout, not the socket; a real connection would only
// leave reconnect timers running after the file finishes.
vi.mock('../src/socket/client.js', () => ({
  connectMeetingSocket: () => () => undefined,
  requestIncidentState: vi.fn(),
}));

beforeEach(() => {
  useSession.setState({ status: 'open', notice: null });
  window.history.pushState({}, '', '/?meeting=i-1');
  useMeetingStore.getState().reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'i-1',
            title: 'Checkout failures',
            severity: 'SEV-1',
            state: 'DETECTED',
            createdAt: new Date().toISOString(),
          }),
          { status: 200 },
        ),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App', () => {
  it('renders the transcript and both rail panels', () => {
    render(<App />);
    expect(screen.getByLabelText('Live transcript')).toBeInTheDocument();
    expect(screen.getByLabelText('Seen before')).toBeInTheDocument();
    expect(screen.getByLabelText('Entities')).toBeInTheDocument();
  });

  it('opens on the landing page when the url names no meeting', () => {
    window.history.pushState({}, '', '/');
    render(<App />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Your team's memory, in the meeting.");
  });

  it('states plainly that nothing has matched yet, rather than showing an empty box', () => {
    render(<App />);
    expect(screen.getByText(/nothing from memory yet/i)).toBeInTheDocument();
    expect(screen.getByText(/no entities yet/i)).toBeInTheDocument();
  });
});

describe('App columns', () => {
  it('shows the entity bar in every meeting, not only incidents', () => {
    useMeetingStore.setState({
      meetingType: { type: 'planning', source: 'ai', confidence: 0.9, reason: null },
    });
    render(<App />);
    expect(screen.getByLabelText('Entities')).toBeInTheDocument();
  });

  it('keeps entities in an incident', () => {
    useMeetingStore.setState({
      meetingType: { type: 'incident', source: 'user', confidence: null, reason: null },
    });
    render(<App />);
    expect(screen.getByLabelText('Entities')).toBeInTheDocument();
  });
});

describe('App tabs', () => {
  it('keeps the incident lifecycle with the agenda', async () => {
    const userEvent = (await import('@testing-library/user-event')).default;
    render(<App />);
    await screen.findByText('Checkout failures');
    fireEvent.click(screen.getByRole('tab', { name: /agenda & state/i }));
    expect(await screen.findByRole('listitem', { current: 'step' })).toHaveTextContent('DETECTED');
  });

  it('opens the copilot on memory, which is the product', () => {
    render(<App />);
    expect(screen.getByRole('tab', { name: /seen before/i })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('a link session', () => {
  it('can reach the sign-in page', () => {
    useSession.setState({ status: 'link', notice: null });
    window.history.pushState({}, '', '/?view=signin');
    render(<App />);
    expect(screen.getByRole('heading', { name: /sign in to clausetrace/i })).toBeInTheDocument();
  });
});

describe('a meeting the api refuses to a signed-in person', () => {
  it('says the meeting is not in their team instead of showing an empty room', () => {
    useSession.setState({ status: 'user', notice: null });
    useMeetingStore.getState().setAccessDenied();
    render(<App />);
    expect(screen.getByRole('alert')).toHaveTextContent("This meeting isn't in your team");
    expect(screen.queryByLabelText('Live transcript')).not.toBeInTheDocument();
  });
});

describe('a refused token', () => {
  it('signs out and offers the sign-in page with the reason', async () => {
    const { UNAUTHORISED } = await import('../src/auth.js');
    const { act } = await import('@testing-library/react');
    render(<App />);
    act(() => {
      window.dispatchEvent(new Event(UNAUTHORISED));
    });
    expect(screen.getByRole('heading', { name: /sign in to clausetrace/i })).toBeInTheDocument();
    expect(screen.getByText('Your session has ended. Sign in again.')).toBeInTheDocument();
  });
});

describe('team insights', () => {
  const EMPTY_ANALYTICS = {
    days: 30,
    from: '2026-10-23T00:00:00.000Z',
    to: '2026-11-22T00:00:00.000Z',
    totals: {
      meetings: 0,
      minutes: 0,
      decisions: 0,
      conflicts: 0,
      actionItems: { total: 0, open: 0, done: 0, overdue: 0 },
    },
    completionRate: null,
    byWeek: [],
    byType: [],
    speakers: [],
    topics: [],
    meetings: [],
  };

  it('renders for the team in the address, and the sidebar marks it as the page', async () => {
    window.history.pushState({}, '', '/?view=insights&org=6b1c0f2e-0000-4000-8000-000000000002');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const body = String(input).includes('/api/analytics') ? EMPTY_ANALYTICS : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Team insights' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Team Insights' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Team insights' })).toBeInTheDocument();
  });
});

describe('brief and agenda in the room', () => {
  it('shows the brief and the agenda once the meeting has them', async () => {
    const { act } = await import('@testing-library/react');
    render(<App />);
    act(() => {
      const store = useMeetingStore.getState();
      store.enqueue({
        type: 'brief:ready',
        meetingId: '3f8a1c2e-0000-4000-8000-000000000001',
        seq: '1-0',
        brief: {
          topic: 't',
          headline: 'Sessions are in Redis.',
          points: [],
          openQuestions: [],
          notCovered: [],
          suggestedAgenda: [],
          sources: [],
          generatedBy: 'template',
        },
      });
      store.enqueue({
        type: 'agenda:update',
        meetingId: '3f8a1c2e-0000-4000-8000-000000000001',
        seq: '2-0',
        items: [{ text: 'Session store', status: 'discussed', segmentIds: ['s1'] }],
      });
      store.flush();
    });
    // Each lives behind its tab: the brief with the live AI, the agenda with the notes.
    const userEvent = (await import('@testing-library/user-event')).default;
    fireEvent.click(screen.getByRole('tab', { name: /suggestions/i }));
    expect(screen.getByText('Sessions are in Redis.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /agenda/i }));
    expect(screen.getByRole('button', { name: 'Session store' })).toBeInTheDocument();
  });
});

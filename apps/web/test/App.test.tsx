import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useMeetingStore } from '../src/store/meetingStore.js';
import { App } from '../src/App.js';

// The dashboard tests are about layout, not the socket; a real connection would only
// leave reconnect timers running after the file finishes.
vi.mock('../src/socket/client.js', () => ({
  connectMeetingSocket: () => () => undefined,
  requestIncidentState: vi.fn(),
}));

beforeEach(() => {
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
  it('gives notes the whole column outside incidents', () => {
    useMeetingStore.setState({
      meetingType: { type: 'planning', source: 'ai', confidence: 0.9, reason: null },
    });
    render(<App />);
    expect(screen.queryByLabelText('Entities')).not.toBeInTheDocument();
  });

  it('keeps entities in an incident', () => {
    useMeetingStore.setState({
      meetingType: { type: 'incident', source: 'user', confidence: null, reason: null },
    });
    render(<App />);
    expect(screen.getByLabelText('Entities')).toBeInTheDocument();
  });
});

describe('an expired link', () => {
  it('says how to get a new one instead of showing an empty room', async () => {
    const { UNAUTHORISED } = await import('../src/auth.js');
    const { act } = await import('@testing-library/react');
    render(<App />);
    act(() => {
      window.dispatchEvent(new Event(UNAUTHORISED));
    });
    expect(screen.getByRole('heading', { name: /link has expired/i })).toBeInTheDocument();
    expect(screen.getByText('/clausetrace dashboard')).toBeInTheDocument();
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useMeetingStore } from '../src/store/meetingStore.js';
import { App } from '../src/App.js';

beforeEach(() => {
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

  it('prompts for a meeting when the url names none', () => {
    render(<App />);
    expect(screen.getByText(/no meeting selected/i)).toBeInTheDocument();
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

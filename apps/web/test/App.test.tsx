import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useIncidentStore } from '../src/store/incidentStore.js';
import { App } from '../src/App.js';

beforeEach(() => {
  useIncidentStore.getState().reset();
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

  it('prompts for an incident when the url names none', () => {
    render(<App />);
    expect(screen.getByText(/no incident selected/i)).toBeInTheDocument();
  });

  it('states plainly that nothing has matched yet, rather than showing an empty box', () => {
    render(<App />);
    expect(screen.getByText(/no similar incidents yet/i)).toBeInTheDocument();
    expect(screen.getByText(/no entities yet/i)).toBeInTheDocument();
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useIncidentStore } from '../src/store/incidentStore.js';
import { IncidentHeader } from '../src/components/IncidentHeader.js';

const meta = {
  id: 'i-1',
  title: 'Checkout failures — payment-svc',
  severity: 'SEV-1',
  state: 'INVESTIGATING' as const,
  createdAt: new Date(Date.now() - 65000).toISOString(),
};

beforeEach(() => {
  useIncidentStore.getState().reset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(): ReturnType<typeof vi.fn> {
  const spy = vi.fn(async (url: string) =>
    url.endsWith('/close')
      ? new Response(JSON.stringify({ mttrSeconds: 65 }), { status: 200 })
      : new Response(JSON.stringify(meta), { status: 200 }),
  );
  vi.stubGlobal('fetch', spy);
  return spy;
}

describe('IncidentHeader', () => {
  it('shows the severity and title once loaded', async () => {
    stubFetch();
    render(<IncidentHeader apiUrl="http://api.test" incidentId="i-1" />);
    expect(await screen.findByText('SEV-1')).toBeInTheDocument();
    expect(screen.getByText('Checkout failures — payment-svc')).toBeInTheDocument();
  });

  it('shows the elapsed clock', async () => {
    stubFetch();
    render(<IncidentHeader apiUrl="http://api.test" incidentId="i-1" />);
    expect(await screen.findByTestId('elapsed')).toHaveTextContent(/^0[01]:\d\d$/);
  });

  it('shows the current state in the stepper', async () => {
    stubFetch();
    render(<IncidentHeader apiUrl="http://api.test" incidentId="i-1" />);
    expect(await screen.findByRole('listitem', { current: 'step' })).toHaveTextContent(
      'INVESTIGATING',
    );
  });

  it('closes the incident when Close is pressed', async () => {
    const spy = stubFetch();
    render(<IncidentHeader apiUrl="http://api.test" incidentId="i-1" />);
    await screen.findByText('SEV-1');

    await userEvent.click(screen.getByRole('button', { name: /close incident/i }));

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith('http://api.test/api/incidents/i-1/close', {
        method: 'POST',
      }),
    );
  });

  it('surfaces a failure to load rather than rendering a blank bar', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 500 })),
    );
    render(<IncidentHeader apiUrl="http://api.test" incidentId="i-1" />);
    expect(await screen.findByTestId('incident-error')).toBeInTheDocument();
  });
});

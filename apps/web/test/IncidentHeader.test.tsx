import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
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

describe('IncidentHeader — the post-mortem', () => {
  beforeEach(() => {
    useIncidentStore.getState().reset();
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn();
  });

  it('offers nothing while the incident is open', async () => {
    stubFetch();
    render(<IncidentHeader apiUrl="http://api" incidentId={meta.id} />);

    await screen.findByText(meta.title);
    expect(screen.queryByRole('button', { name: /post-mortem/i })).toBeNull();
  });

  it('offers the document once one exists on load', async () => {
    stubFetch({ postmortem: doc });
    render(<IncidentHeader apiUrl="http://api" incidentId={meta.id} />);

    expect(await screen.findByRole('button', { name: /post-mortem/i })).toBeInTheDocument();
  });

  it('offers it when closure finishes during the call', async () => {
    // postmortem:ready arrives over the socket minutes after the page loaded, so the
    // header cannot rely on its one fetch at mount.
    stubFetch();
    render(<IncidentHeader apiUrl="http://api" incidentId={meta.id} />);
    await screen.findByText(meta.title);

    stubFetch({ postmortem: doc });
    act(() => {
      useIncidentStore.setState({ postmortemId: 'pm-1' });
    });

    expect(await screen.findByRole('button', { name: /post-mortem/i })).toBeInTheDocument();
  });

  it('opens the document when the button is pressed', async () => {
    stubFetch({ postmortem: doc });
    render(<IncidentHeader apiUrl="http://api" incidentId={meta.id} />);

    await userEvent.click(await screen.findByRole('button', { name: /post-mortem/i }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(doc.rootCause)).toBeInTheDocument();
  });
});

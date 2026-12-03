import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useSession, type Role } from '../src/session.js';
import { OpenItems } from '../src/panels/OpenItems.js';
import { StateStepper } from '../src/components/StateStepper.js';
import { JoinCall } from '../src/components/JoinCall.js';
import { AgendaPanel } from '../src/panels/AgendaPanel.js';
import { DocumentsPanel } from '../src/components/DocumentsPanel.js';
import { GlossaryPanel } from '../src/components/GlossaryPanel.js';

const REASON = "Your role (Viewer) can't do this. Ask an Admin.";
const signedInAs = (role: Role): void => useSession.setState({ status: 'user', role });
const items = [
  { id: 'a1', text: 'Write the session store', owner: 'Dev', meetingId: 'm1', meetingTitle: 'Auth planning', createdAt: '2026-10-03T09:00:00.000Z' },
];

afterEach(() => {
  useSession.setState({ status: 'open', role: null });
});

describe('controls a Viewer cannot use', () => {
  it('disables marking an item done, and says why', () => {
    signedInAs('viewer');
    render(<OpenItems items={items} onDone={async () => {}} />);
    const button = screen.getByRole('button', { name: /mark done/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', REASON);
  });

  it('disables sending the bot into a call, even with a good link', () => {
    signedInAs('viewer');
    render(<JoinCall start={async () => 'm1'} onStarted={() => {}} />);
    fireEvent.change(screen.getByLabelText(/meeting link/i), { target: { value: 'https://meet.google.com/abc-defg-hij' } });
    const send = screen.getByRole('button', { name: /send clausetrace/i });
    expect(send).toBeDisabled();
    expect(send).toHaveAttribute('title', REASON);
  });

  it('makes the incident stepper read-only', () => {
    signedInAs('viewer');
    render(<StateStepper current="DETECTED" onSelect={() => {}} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByLabelText('Incident state')).toHaveAttribute('title', REASON);
  });

  it('puts the reason for a disabled upload on a wrapper that still receives the pointer', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    signedInAs('viewer');
    render(<DocumentsPanel apiUrl="http://api" orgId="o1" />);
    const input = screen.getByLabelText('Upload a document');
    expect(input).toBeDisabled();
    const label = input.closest('label')!;
    expect(label).not.toHaveAttribute('title');
    expect(label.className).toContain('pointer-events-none');
    const wrapper = label.parentElement!;
    expect(wrapper).toHaveAttribute('title', REASON);
    expect(wrapper.className).not.toContain('pointer-events-none');
    vi.unstubAllGlobals();
  });

  it('hides removing agenda items and disables adding them', () => {
    signedInAs('viewer');
    render(<AgendaPanel items={[{ text: 'Auth', status: 'pending', segmentIds: [] }]} onChange={async () => {}} onHighlight={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Remove Auth' })).toBeNull();
    expect(screen.getByPlaceholderText('Add an item…')).toBeDisabled();
  });

  it('disables changing a document’s kind, and says why', async () => {
    signedInAs('viewer');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([
      { id: 'd1', filename: 'a.md', mime: 'text/markdown', bytes: 10, pages: null, passages: 1, uploadedAt: '2026-11-14T10:00:00Z', kind: 'other' },
    ]), { status: 200 })));
    render(<DocumentsPanel apiUrl="http://api" orgId="3f8a1c2e-0000-4000-8000-0000000000aa" />);
    const select = await screen.findByLabelText('Kind of a.md');
    expect(select).toBeDisabled();
    expect(select).toHaveAttribute('title', REASON);
    vi.unstubAllGlobals();
  });

  it('lets a Viewer read the glossary but not change it', async () => {
    signedInAs('viewer');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      suggested: [{ id: 's1', term: 'Razor Pay', soundsLike: [], status: 'suggested', source: 'document', uses: 1, updatedAt: '2026-12-03T10:00:00Z' }],
      accepted: [], cap: { terms: 50, tokens: 300 },
    }), { status: 200 })));
    render(<GlossaryPanel apiUrl="http://api" orgId="3f8a1c2e-0000-4000-8000-0000000000aa" />);
    expect(await screen.findByText('Razor Pay')).toBeInTheDocument();
    for (const name of [/^accept$/i, /dismiss razor pay/i, /add term/i]) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button.closest('[title]')).toHaveAttribute('title', REASON);
    }
    vi.unstubAllGlobals();
  });
});

describe('the same controls for a Member', () => {
  it('are enabled', () => {
    signedInAs('member');
    render(<OpenItems items={items} onDone={async () => {}} />);
    expect(screen.getByRole('button', { name: /mark done/i })).toBeEnabled();
    render(<AgendaPanel items={[{ text: 'Auth', status: 'pending', segmentIds: [] }]} onChange={async () => {}} onHighlight={() => {}} />);
    expect(screen.getByRole('button', { name: 'Remove Auth' })).toBeEnabled();
    render(<StateStepper current="DETECTED" onSelect={() => {}} />);
    expect(screen.getAllByRole('button', { name: /INVESTIGATING/ })).toHaveLength(1);
  });
});

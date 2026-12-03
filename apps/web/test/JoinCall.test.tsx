import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { JoinCall } from '../src/components/JoinCall.js';

function fill(link: string, title = 'Design review') {
  fireEvent.change(screen.getByLabelText(/meeting link/i), { target: { value: link } });
  fireEvent.change(screen.getByLabelText(/what is it about/i), { target: { value: title } });
  fireEvent.click(screen.getByRole('button', { name: /send clausetrace/i }));
}

describe('JoinCall', () => {
  it('sends ClauseTrace into the call and opens its live view', async () => {
    const start = vi.fn(async () => 'm-42');
    const onStarted = vi.fn();
    render(<JoinCall start={start} onStarted={onStarted} />);
    fill('https://meet.google.com/abc-defg-hij');
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith('m-42'));
    expect(start).toHaveBeenCalledWith({ title: 'Design review', meetingUrl: 'https://meet.google.com/abc-defg-hij' });
  });

  it('names the platform as you paste, so a wrong link is caught before sending', () => {
    render(<JoinCall start={async () => 'x'} onStarted={() => {}} />);
    fireEvent.change(screen.getByLabelText(/meeting link/i), { target: { value: 'https://teams.microsoft.com/l/meetup-join/1' } });
    expect(screen.getByText(/microsoft teams/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/meeting link/i), { target: { value: 'https://example.com/call' } });
    expect(screen.getByText(/zoom, google meet or teams link/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send clausetrace/i })).toBeDisabled();
  });

  it('explains a refusal in words, not a code', async () => {
    render(
      <JoinCall
        start={async () => {
          throw new Error('recall_not_configured');
        }}
        onStarted={() => {}}
      />,
    );
    fill('https://meet.google.com/abc-defg-hij');
    expect(await screen.findByText(/not set up on this server yet/i)).toBeInTheDocument();
  });

  it('sends the picked documents with the meeting', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([
      { id: 'd1', filename: 'auth.md', mime: 'text/markdown', bytes: 10, pages: null, passages: 1, uploadedAt: '2026-11-14T10:00:00Z', kind: 'design' },
    ]), { status: 200 })));
    const start = vi.fn(async () => 'm-1');
    render(<JoinCall start={start} onStarted={() => {}} documents={{ apiUrl: 'http://api', orgId: 'o1' }} />);
    fireEvent.click(await screen.findByLabelText('auth.md'));
    fill('https://meet.google.com/abc-defg-hij');
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({ title: 'Design review', meetingUrl: 'https://meet.google.com/abc-defg-hij', documentIds: ['d1'] }),
    );
    vi.unstubAllGlobals();
  });

  it('shows an unknown_document refusal in words', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    render(
      <JoinCall
        start={async () => {
          throw new Error('unknown_document');
        }}
        onStarted={() => {}}
        documents={{ apiUrl: 'http://api', orgId: 'o1' }}
      />,
    );
    fill('https://meet.google.com/abc-defg-hij');
    expect(await screen.findByText(/no longer in your team/i)).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('reminds you to let the bot in', () => {
    render(<JoinCall start={async () => 'x'} onStarted={() => {}} />);
    expect(screen.getByText(/admit .*clausetrace.* from the lobby/i)).toBeInTheDocument();
  });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SearchApp } from '../src/SearchApp.js';

const match = {
  docId: 'd-1',
  title: 'Pool exhaustion after a deploy',
  resolution: 'Rolled back and raised the ceiling',
  source: 'MINED_PUBLIC',
  sourceUrl: 'https://example.test/pm/1',
  score: 0.8,
};

function stubSearch(matches = [match]) {
  const spy = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ matches }), { status: 200 }),
  );
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => vi.unstubAllGlobals());

describe('SearchApp — the study control condition', () => {
  it('shows nothing until somebody asks', () => {
    stubSearch();
    render(<SearchApp apiUrl="http://api" />);
    expect(screen.queryAllByTestId('search-result')).toHaveLength(0);
  });

  it('searches the same corpus the dashboard does', async () => {
    // Same endpoint, same ranking. A control that is worse than a real search box
    // would make the comparison meaningless.
    const spy = stubSearch();
    render(<SearchApp apiUrl="http://api" />);

    await userEvent.type(screen.getByLabelText(/search/i), 'pool exhausted');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));

    expect(String(spy.mock.calls[0]?.[0])).toBe('http://api/api/search');
    expect(await screen.findByTestId('search-result')).toHaveTextContent(match.title);
  });

  it('does not search for an empty query', async () => {
    const spy = stubSearch();
    render(<SearchApp apiUrl="http://api" />);
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
    expect(spy).not.toHaveBeenCalled();
  });

  it('reports the query, which is a measured event', async () => {
    const onSearch = vi.fn();
    stubSearch();
    render(<SearchApp apiUrl="http://api" onSearch={onSearch} />);

    await userEvent.type(screen.getByLabelText(/search/i), 'pool');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));

    expect(onSearch).toHaveBeenCalledWith('pool');
  });

  it('reports which result was opened, which is the primary measure', async () => {
    // Time-to-first-relevant-prior-incident is timestamped from this event.
    const onOpen = vi.fn();
    stubSearch();
    render(<SearchApp apiUrl="http://api" onOpen={onOpen} />);

    await userEvent.type(screen.getByLabelText(/search/i), 'pool');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
    await userEvent.click(await screen.findByTestId('search-result'));

    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ docId: 'd-1' }));
  });

  it('reveals the resolution only once a result is opened', async () => {
    stubSearch();
    render(<SearchApp apiUrl="http://api" />);

    await userEvent.type(screen.getByLabelText(/search/i), 'pool');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
    expect(screen.queryByText(match.resolution)).toBeNull();

    await userEvent.click(await screen.findByTestId('search-result'));
    expect(screen.getByText(match.resolution)).toBeInTheDocument();
  });

  it('says so when the search fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    render(<SearchApp apiUrl="http://api" />);

    await userEvent.type(screen.getByLabelText(/search/i), 'pool');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));

    expect(await screen.findByTestId('search-error')).toBeInTheDocument();
  });
});

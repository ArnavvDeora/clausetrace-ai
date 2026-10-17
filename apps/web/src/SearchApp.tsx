import { apiFetch } from './auth.js';
import { useState, type JSX } from 'react';

export interface SearchMatch {
  docId: string;
  title: string;
  resolution: string;
  source: string;
  sourceUrl: string | null;
  score: number;
}

/**
 * The study's control condition (§7.6): the same corpus, the same `/api/search`, the
 * same ranking — reached by typing instead of by the call being listened to. Nothing
 * here is a straw man, because a control that is worse than a real search box would
 * make the comparison meaningless.
 *
 * Deliberately plain: no entity chips, no transcript, no suggestions. The single
 * variable under test is whether the participant has to ask.
 */
export function SearchApp({
  apiUrl,
  onSearch,
  onOpen,
}: {
  apiUrl: string;
  onSearch?: (query: string) => void;
  onOpen?: (match: SearchMatch) => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);

  async function run(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (query.trim() === '') return;

    setSearching(true);
    setFailed(false);
    onSearch?.(query);

    try {
      const res = await apiFetch(`${apiUrl}/api/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ situationText: query, entities: [], limit: 10 }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { matches: SearchMatch[] };
      setMatches(body.matches);
    } catch {
      setFailed(true);
      setMatches([]);
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-3xl flex-col gap-4 bg-slate-950 p-6 text-slate-200">
      <h1 className="text-lg font-semibold text-slate-100">Team memory</h1>

      <form onSubmit={(e) => void run(e)} className="flex gap-2">
        <input
          type="search"
          aria-label="Search memory"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Describe what you are seeing"
          className="flex-1 rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm"
        />
        <button
          type="submit"
          disabled={searching}
          className="rounded border border-slate-700 px-3 py-1.5 text-sm hover:bg-slate-800 disabled:opacity-50"
        >
          {searching ? 'Searching…' : 'Search'}
        </button>
      </form>

      {failed && (
        <p data-testid="search-error" className="text-sm text-rose-300">
          Search failed. Try again.
        </p>
      )}

      {!failed && matches.length === 0 && !searching && (
        <p className="text-sm text-slate-500">No results yet — describe the failure above.</p>
      )}

      <ul className="flex flex-col gap-2">
        {matches.map((match) => (
          <li key={match.docId}>
            <button
              type="button"
              data-testid="search-result"
              aria-expanded={opened === match.docId}
              onClick={() => {
                setOpened(opened === match.docId ? null : match.docId);
                onOpen?.(match);
              }}
              className="w-full rounded border border-slate-800 p-3 text-left hover:bg-slate-900"
            >
              <span className="text-sm font-semibold text-slate-100">{match.title}</span>
              {opened === match.docId && (
                <span className="mt-1 block text-sm text-slate-300">{match.resolution}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

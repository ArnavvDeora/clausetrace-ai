import { useEffect, useState, type MouseEvent } from 'react';

/**
 * Where the reader is, kept in the query string so every view is a link someone can
 * be sent. There is no router: four views and one id do not need one.
 *
 *   ?meeting=<id>    a meeting's room
 *   ?graph=1         the knowledge graph
 *   ?view=documents  the team's documents
 *   ?view=insights   team insights
 *   ?view=tasks      the team's tasks
 *   ?view=team       the team (Owner/Admin)
 *   ?view=profile    my profile
 *   ?view=signin     sign in
 *   #invite=<token>  accept an invite
 *   #reset=<token>   set a password from a one-time link
 *   (nothing)        home
 *
 * `org` rides along on every link, so a team that arrived with ?org= keeps it.
 */
export type Route =
  | { view: 'home' }
  | { view: 'meeting'; meetingId: string }
  | { view: 'graph' }
  | { view: 'documents' }
  | { view: 'insights' }
  | { view: 'tasks' }
  | { view: 'team' }
  | { view: 'profile' }
  | { view: 'signin' }
  | { view: 'invite'; token: string }
  | { view: 'setPassword'; token: string };

const QUERY_VIEWS = ['documents', 'insights', 'tasks', 'team', 'profile', 'signin'] as const;
type QueryView = (typeof QUERY_VIEWS)[number];

/** Invite and reset tokens ride in the fragment, like the old link tokens: no server logs them. */
export function parseRoute(search: string, hash = ''): Route {
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const invite = fragment.get('invite');
  if (invite) return { view: 'invite', token: invite };
  const reset = fragment.get('reset');
  if (reset) return { view: 'setPassword', token: reset };

  const params = new URLSearchParams(search);
  const meetingId = params.get('meeting') ?? '';
  if (meetingId !== '') return { view: 'meeting', meetingId };
  if (params.get('graph') === '1') return { view: 'graph' };
  const view = params.get('view');
  if ((QUERY_VIEWS as readonly string[]).includes(view ?? '')) return { view: view as QueryView };
  return { view: 'home' };
}

export function hrefFor(route: Route): string {
  if (route.view === 'invite') return `/#invite=${route.token}`;
  if (route.view === 'setPassword') return `/#reset=${route.token}`;
  const current = new URLSearchParams(window.location.search);
  const next = new URLSearchParams();
  const org = current.get('org');
  if (org !== null) next.set('org', org);
  if (route.view === 'meeting') next.set('meeting', route.meetingId);
  if (route.view === 'graph') next.set('graph', '1');
  if ((QUERY_VIEWS as readonly string[]).includes(route.view)) next.set('view', route.view);
  const qs = next.toString();
  return qs === '' ? '/' : `/?${qs}`;
}

const CHANGED = 'clausetrace:navigate';

export function navigate(route: Route, opts: { replace?: boolean } = {}): void {
  if (opts.replace) window.history.replaceState({}, '', hrefFor(route));
  else window.history.pushState({}, '', hrefFor(route));
  window.dispatchEvent(new Event(CHANGED));
}

/** The current route, following both in-app navigation and the back button. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.search, window.location.hash));
  useEffect(() => {
    const update = (): void => setRoute(parseRoute(window.location.search, window.location.hash));
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    window.addEventListener(CHANGED, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('hashchange', update);
      window.removeEventListener(CHANGED, update);
    };
  }, []);
  return route;
}

/**
 * For plain <a> links inside the app: a normal click navigates in place, while a
 * middle or modified click still opens a new tab, as links should.
 */
export function linkProps(route: Route): { href: string; onClick: (e: MouseEvent) => void } {
  return {
    href: hrefFor(route),
    onClick: (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigate(route);
    },
  };
}

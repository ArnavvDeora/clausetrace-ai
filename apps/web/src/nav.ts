import { useEffect, useState, type MouseEvent } from 'react';

/**
 * Where the reader is, kept in the query string so every view is a link someone can
 * be sent. There is no router: four views and one id do not need one.
 *
 *   ?meeting=<id>    a meeting's room
 *   ?graph=1         the knowledge graph
 *   ?view=documents  the team's documents
 *   ?view=insights   team insights
 *   (nothing)        home
 *
 * `org` rides along on every link, so a team that arrived with ?org= keeps it.
 */
export type Route =
  | { view: 'home' }
  | { view: 'meeting'; meetingId: string }
  | { view: 'graph' }
  | { view: 'documents' }
  | { view: 'insights' };

export function parseRoute(search: string): Route {
  const params = new URLSearchParams(search);
  const meetingId = params.get('meeting') ?? '';
  if (meetingId !== '') return { view: 'meeting', meetingId };
  if (params.get('graph') === '1') return { view: 'graph' };
  if (params.get('view') === 'documents') return { view: 'documents' };
  if (params.get('view') === 'insights') return { view: 'insights' };
  return { view: 'home' };
}

export function hrefFor(route: Route): string {
  const current = new URLSearchParams(window.location.search);
  const next = new URLSearchParams();
  const org = current.get('org');
  if (org !== null) next.set('org', org);
  if (route.view === 'meeting') next.set('meeting', route.meetingId);
  if (route.view === 'graph') next.set('graph', '1');
  if (route.view === 'documents') next.set('view', 'documents');
  if (route.view === 'insights') next.set('view', 'insights');
  const qs = next.toString();
  return qs === '' ? '/' : `/?${qs}`;
}

const CHANGED = 'clausetrace:navigate';

export function navigate(route: Route): void {
  window.history.pushState({}, '', hrefFor(route));
  window.dispatchEvent(new Event(CHANGED));
}

/** The current route, following both in-app navigation and the back button. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.search));
  useEffect(() => {
    const update = (): void => setRoute(parseRoute(window.location.search));
    window.addEventListener('popstate', update);
    window.addEventListener(CHANGED, update);
    return () => {
      window.removeEventListener('popstate', update);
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

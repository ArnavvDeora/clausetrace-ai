import { useCallback, useEffect, useState, type JSX } from 'react';
import { BarChart3, FileText, Home, Moon, Network, Sparkles, Sun, UserRound } from 'lucide-react';
import { Landing } from './Landing.js';
import { useMeetingStore } from './store/meetingStore.js';
import { orgFromToken, UNAUTHORISED } from './auth.js';
import { fetchDocuments, fetchMeetings, type MeetingListItem } from './api.js';
import { GraphView } from './graph/GraphView.js';
import { DocumentsPanel } from './components/DocumentsPanel.js';
import { GlossaryPanel } from './components/GlossaryPanel.js';
import { MeetingView } from './views/MeetingView.js';
import { InsightsView } from './views/InsightsView.js';
import { Sidebar } from './shell/Sidebar.js';
import { linkProps, useRoute, type Route } from './nav.js';
import { useTheme, type Theme } from './theme.js';
import { signOut, useSession } from './session.js';
import { SignIn } from './views/SignIn.js';
import { AcceptInvite } from './views/AcceptInvite.js';
import { TasksView } from './views/TasksView.js';
import { TeamView } from './views/TeamView.js';
import { ProfileView } from './views/ProfileView.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';
/** How often the sidebar re-reads the meeting list, so a live dot goes out when a call ends. */
const REFRESH_MS = 30_000;

/**
 * One shell for every view: the sidebar on the left, the view on the right. Which view
 * is read from the address, so the same bundle serves the front door, a meeting's room,
 * the graph and the documents — and tests can choose which.
 */
export function App(): JSX.Element {
  const status = useSession((s) => s.status);
  const route = useRoute();
  useEffect(() => {
    // A refused token: expired, revoked by a password change, or the person was removed.
    const onRefused = (): void => signOut('Your session has ended. Sign in again.');
    window.addEventListener(UNAUTHORISED, onRefused);
    return () => window.removeEventListener(UNAUTHORISED, onRefused);
  }, []);
  // One-time links open whatever the session: the person following one has none yet.
  if (route.view === 'invite') return <AcceptInvite apiUrl={API_URL} token={route.token} mode="invite" />;
  if (route.view === 'setPassword') return <AcceptInvite apiUrl={API_URL} token={route.token} mode="reset" />;
  // A link session (no account yet) can still reach sign-in to move to an account.
  if (route.view === 'signin' && status === 'link') return <SignIn apiUrl={API_URL} />;
  if (status === 'loading') return <Loading />;
  if (status === 'signedOut') return <SignIn apiUrl={API_URL} />;
  return <Shell />;
}

function Loading(): JSX.Element {
  return (
    <div className="flex h-screen items-center justify-center bg-ink text-sm text-fg-mid" role="status">
      Opening ClauseTrace…
    </div>
  );
}

function useSidebarOpen(): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem('clausetrace_sidebar') !== 'closed';
    } catch {
      return true;
    }
  });
  const toggle = useCallback(() => {
    setOpen((o) => {
      try {
        localStorage.setItem('clausetrace_sidebar', o ? 'closed' : 'open');
      } catch {
        // remembered or not, it still toggles
      }
      return !o;
    });
  }, []);
  return [open, toggle];
}

function Shell(): JSX.Element {
  const route = useRoute();
  const { theme, toggle: toggleTheme } = useTheme();
  const [sidebarOpen, toggleSidebar] = useSidebarOpen();

  // The team: from the address, the viewer's token or the build — or, failing those,
  // from the meeting being viewed, once it has loaded.
  const params = new URLSearchParams(window.location.search);
  // Remembered across meetings: the store resets on every switch, and the sidebar
  // should not blink empty while the next meeting loads.
  const meetingOrg = useMeetingStore((s) => s.meeting?.orgId ?? null);
  const sessionTeam = useSession((s) => s.team?.id ?? null);
  const status = useSession((s) => s.status);
  const [lastMeetingOrg, setLastMeetingOrg] = useState<string | null>(null);
  useEffect(() => {
    if (meetingOrg !== null) setLastMeetingOrg(meetingOrg);
  }, [meetingOrg]);
  const orgId =
    params.get('org') ?? sessionTeam ?? orgFromToken() ?? import.meta.env.VITE_ORG_ID ?? meetingOrg ?? lastMeetingOrg ?? null;

  const [meetings, setMeetings] = useState<MeetingListItem[] | null>(null);
  const [documentCount, setDocumentCount] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);

  // Re-read on every navigation as well as on a timer: a meeting just started from
  // Home should be in the history by the time its room opens.
  const routeKey = route.view === 'meeting' ? `meeting:${route.meetingId}` : route.view;
  useEffect(() => {
    if (orgId === null) return;
    let cancelled = false;
    const load = (): void => {
      void fetchMeetings(API_URL, orgId)
        .then((list) => !cancelled && setMeetings(list))
        .catch(() => undefined);
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [orgId, routeKey, refresh]);

  useEffect(() => {
    if (orgId === null) return;
    let cancelled = false;
    void fetchDocuments(API_URL, orgId)
      .then((list) => !cancelled && setDocumentCount(list.length))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  return (
    <div className="flex h-screen bg-ink text-fg">
      <Sidebar
        route={route}
        open={sidebarOpen}
        onToggleOpen={toggleSidebar}
        meetings={orgId === null ? null : meetings}
        documentCount={orgId === null ? null : documentCount}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileBar route={route} theme={theme} onToggleTheme={toggleTheme} />
        <div className={`min-h-0 flex-1 ${route.view === 'meeting' ? 'overflow-hidden' : 'overflow-y-auto'}`}>
          {route.view === 'meeting' ? (
            <MeetingView
              key={route.meetingId}
              apiUrl={API_URL}
              meetingId={route.meetingId}
            />
          ) : route.view === 'graph' ? (
            orgId === null ? (
              <NeedsTeam what="the graph" />
            ) : (
              <GraphView apiUrl={API_URL} orgId={orgId} />
            )
          ) : route.view === 'documents' ? (
            orgId === null ? (
              <NeedsTeam what="your documents" />
            ) : (
              <div className="mx-auto max-w-4xl space-y-8 p-6">
                <DocumentsPanel apiUrl={API_URL} orgId={orgId} onCountChange={setDocumentCount} />
                <GlossaryPanel apiUrl={API_URL} orgId={orgId} />
              </div>
            )
          ) : route.view === 'insights' ? (
            orgId === null ? (
              <NeedsTeam what="team insights" />
            ) : (
              <InsightsView apiUrl={API_URL} orgId={orgId} />
            )
          ) : route.view === 'tasks' ? (
            orgId === null ? <NeedsTeam what="your tasks" /> : <TasksView apiUrl={API_URL} orgId={orgId} />
          ) : route.view === 'team' ? (
            status === 'user' ? <TeamView apiUrl={API_URL} /> : <NeedsAccount what="the team" />
          ) : route.view === 'profile' ? (
            status === 'user' ? <ProfileView apiUrl={API_URL} /> : <NeedsAccount what="your profile" />
          ) : (
            <Landing
              apiUrl={API_URL}
              orgId={orgId}
              meetings={meetings}
              onMeetingStarted={() => setRefresh((n) => n + 1)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** The sidebar's essentials on a phone, where there is no room for the sidebar. */
function MobileBar({
  route,
  theme,
  onToggleTheme,
}: {
  route: Route;
  theme: Theme;
  onToggleTheme: () => void;
}): JSX.Element {
  const status = useSession((s) => s.status);
  const items: Array<{ route: Route; label: string; icon: typeof Home }> = [
    { route: { view: 'home' }, label: 'Home', icon: Home },
    { route: { view: 'graph' }, label: 'Knowledge graph', icon: Network },
    { route: { view: 'insights' }, label: 'Team insights', icon: BarChart3 },
    { route: { view: 'documents' }, label: 'Team documents', icon: FileText },
  ];
  return (
    <nav
      aria-label="Navigation"
      className="flex flex-none items-center gap-1 border-b border-edge bg-ink-side px-4 py-2 md:hidden"
    >
      <span className="mr-auto flex items-center gap-2 text-[15px] font-semibold text-fg-bright">
        <span className="flex size-6 items-center justify-center rounded-lg bg-gradient-to-br from-[#1A73E8] to-[#8B5CF6] text-white">
          <Sparkles className="size-3.5" aria-hidden="true" />
        </span>
        ClauseTrace
      </span>
      {items.map(({ route: target, label, icon: Icon }) => (
        <a
          key={label}
          {...linkProps(target)}
          aria-label={label}
          aria-current={route.view === target.view ? 'page' : undefined}
          className={`rounded-lg p-2 ${route.view === target.view ? 'bg-ink-raised text-signal-info' : 'text-fg-mid'}`}
        >
          <Icon className="size-4" />
        </a>
      ))}
      <button type="button" onClick={onToggleTheme} aria-label="Toggle light or dark theme" className="rounded-lg p-2 text-fg-mid">
        {theme === 'dark' ? <Sun className="size-4 text-amber-300" /> : <Moon className="size-4 text-indigo-600" />}
      </button>
      {status === 'user' && (
        <a {...linkProps({ view: 'profile' })} aria-label="Profile" className="rounded-lg p-2 text-fg-mid">
          <UserRound className="size-4" />
        </a>
      )}
    </nav>
  );
}

function NeedsAccount({ what }: { what: string }): JSX.Element {
  return <p className="p-8 text-sm text-fg-mid">Sign in with your account to see {what}.</p>;
}

function NeedsTeam({ what }: { what: string }): JSX.Element {
  return (
    <p className="p-8 text-sm text-fg-mid">
      Open the dashboard link the bot gives your team to see {what}. In Discord, type{' '}
      <code className="rounded bg-ink-chip px-1.5 py-0.5 font-mono">/clausetrace dashboard</code>.
    </p>
  );
}

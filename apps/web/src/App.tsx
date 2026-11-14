import { useEffect, useState, type JSX } from 'react';
import { connectMeetingSocket } from './socket/client.js';
import { MeetingHeader } from './components/MeetingHeader.js';
import { AskBox } from './components/AskBox.js';
import { TranscriptPanel } from './panels/TranscriptPanel.js';
import { MatchesPanel } from './panels/MatchesPanel.js';
import { EntitiesPanel } from './panels/EntitiesPanel.js';
import { NotesPanel } from './panels/NotesPanel.js';
import { Landing } from './Landing.js';
import { OpenItems } from './panels/OpenItems.js';
import { Contradictions } from './panels/Contradictions.js';
import { useMeetingStore } from './store/meetingStore.js';
import { orgFromToken, UNAUTHORISED } from './auth.js';
import {
  askMemory,
  fetchIntegrations,
  fetchOpenItems,
  fileAllTickets,
  fileTicket,
  markItemDone,
  setAgenda,
  type OpenActionItem,
} from './api.js';
import { TicketsFeed } from './panels/TicketsFeed.js';
import { BriefCard } from './panels/BriefCard.js';
import { AgendaPanel } from './panels/AgendaPanel.js';
import { GraphView } from './graph/GraphView.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';
/**
 * Read at render, not at module load, so the same bundle serves the front door and a
 * meeting's room — and tests can choose which.
 */
export function App(): JSX.Element {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const onRefused = (): void => setExpired(true);
    window.addEventListener(UNAUTHORISED, onRefused);
    return () => window.removeEventListener(UNAUTHORISED, onRefused);
  }, []);
  if (expired) return <Expired />;

  const params = new URLSearchParams(window.location.search);
  const meetingId = params.get('meeting') ?? '';
  if (meetingId === '') {
    const orgId = params.get('org') ?? orgFromToken() ?? import.meta.env.VITE_ORG_ID ?? null;
    if (params.get('graph') === '1' && orgId !== null) {
      return <GraphView apiUrl={API_URL} orgId={orgId} />;
    }
    return <Landing apiUrl={API_URL} orgId={orgId} />;
  }
  return <Dashboard meetingId={meetingId} />;
}

/** The only login there is: a fresh link from the bot. */
function Expired(): JSX.Element {
  return (
    <div className="flex h-screen items-center justify-center bg-ink px-4 text-fg">
      <div className="max-w-md text-center">
        <h1 className="text-[22px] font-semibold text-fg-bright">This link has expired</h1>
        <p className="mt-3 text-[14px] text-fg-mid">
          Dashboard links from the bot work for 30 days. In your team&apos;s Discord, type{' '}
          <code className="rounded bg-ink-chip px-1.5 py-0.5 font-mono text-fg">/clausetrace dashboard</code> for a
          new one.
        </p>
      </div>
    </div>
  );
}

function Dashboard({ meetingId }: { meetingId: string }): JSX.Element {
  useEffect(() => connectMeetingSocket(meetingId, API_URL), [meetingId]);

  // Memory belongs to the team, so it waits for the meeting to say which team that is.
  const orgId = useMeetingStore((s) => s.meeting?.orgId);
  // Error codes, paths and services are what an incident is made of; in any other
  // meeting the panel would sit empty, so the notes get the room instead. Shown until
  // the type is known, so an incident never loses it while the snapshot is in flight.
  const meetingType = useMeetingStore((s) => s.meetingType);
  const showEntities = meetingType === null || meetingType.type === 'incident';
  const brief = useMeetingStore((s) => s.brief);
  const agenda = useMeetingStore((s) => s.agenda);
  const highlightSegments = useMeetingStore((s) => s.highlightSegments);
  const [openItems, setOpenItems] = useState<OpenActionItem[]>([]);
  const [github, setGithub] = useState(false);
  useEffect(() => {
    void fetchIntegrations(API_URL).then((i) => setGithub(i.github));
  }, []);
  useEffect(() => {
    if (orgId === undefined) return;
    let cancelled = false;
    void fetchOpenItems(API_URL, orgId)
      .then((items) => {
        if (!cancelled) setOpenItems(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  return (
    <div className="flex h-screen flex-col bg-ink text-fg">
      <MeetingHeader apiUrl={API_URL} meetingId={meetingId} />

      {/*
        Memory, then what is being said, then what it amounts to: "Seen before" stays
        widest because it is the product, the transcript is the evidence, and the live
        notes are the meeting distilled, with entities beneath them.
      */}
      <main className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto px-5 pb-4 pt-3 xl:grid-cols-[1.25fr_1fr_1fr] xl:overflow-hidden">
        <div className="flex min-h-[24rem] flex-col gap-3 xl:min-h-0 xl:overflow-y-auto">
          <Contradictions />
          <TicketsFeed />
          {brief !== null && (
            <BriefCard
              brief={brief}
              hasAgenda={agenda.length > 0}
              onUseAgenda={(items) => setAgenda(API_URL, meetingId, items)}
            />
          )}
          {orgId !== undefined && (
            <>
              <AskBox
                ask={(question) =>
                  askMemory(API_URL, { orgId, question, meetingId: meetingId })
                }
              />
              <OpenItems
                items={openItems}
                onDone={(id) => markItemDone(API_URL, id, meetingId)}
              />
            </>
          )}
          <div className="min-h-[18rem] flex-1">
            <MatchesPanel />
          </div>
        </div>
        <div className="min-h-[24rem] xl:min-h-0">
          <TranscriptPanel />
        </div>
        <div className="flex min-h-[28rem] flex-col gap-3 xl:min-h-0">
          <AgendaPanel
            items={agenda}
            onChange={(items) => setAgenda(API_URL, meetingId, items)}
            onHighlight={highlightSegments}
          />
          <div className="min-h-0 flex-1">
            <NotesPanel
              {...(github
                ? {
                    fileTicket: (b) => fileTicket(API_URL, meetingId, b),
                    fileAll: () => fileAllTickets(API_URL, meetingId),
                  }
                : {})}
            />
          </div>
          {showEntities && (
            <div className="h-56 flex-none">
              <EntitiesPanel />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

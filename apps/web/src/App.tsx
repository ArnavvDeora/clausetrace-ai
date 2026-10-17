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
import { askMemory, fetchOpenItems, markItemDone, type OpenActionItem } from './api.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';
/**
 * Read at render, not at module load, so the same bundle serves the front door and a
 * meeting's room — and tests can choose which.
 */
export function App(): JSX.Element {
  const params = new URLSearchParams(window.location.search);
  const meetingId = params.get('meeting') ?? '';
  if (meetingId === '') {
    const orgId = params.get('org') ?? import.meta.env.VITE_ORG_ID ?? null;
    return <Landing apiUrl={API_URL} orgId={orgId} />;
  }
  return <Dashboard meetingId={meetingId} />;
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
  const [openItems, setOpenItems] = useState<OpenActionItem[]>([]);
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
        <div className="flex min-h-[24rem] flex-col gap-3 xl:min-h-0">
          <Contradictions />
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
          <div className="min-h-0 flex-1">
            <MatchesPanel />
          </div>
        </div>
        <div className="min-h-[24rem] xl:min-h-0">
          <TranscriptPanel />
        </div>
        <div className="flex min-h-[28rem] flex-col gap-3 xl:min-h-0">
          <div className="min-h-0 flex-1">
            <NotesPanel />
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

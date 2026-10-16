import { useEffect, useState, type JSX } from 'react';
import { connectMeetingSocket } from './socket/client.js';
import { MeetingHeader } from './components/MeetingHeader.js';
import { AskBox } from './components/AskBox.js';
import { TranscriptPanel } from './panels/TranscriptPanel.js';
import { MatchesPanel } from './panels/MatchesPanel.js';
import { EntitiesPanel } from './panels/EntitiesPanel.js';
import { NotesPanel } from './panels/NotesPanel.js';
import { OpenItems } from './panels/OpenItems.js';
import { Contradictions } from './panels/Contradictions.js';
import { useMeetingStore } from './store/meetingStore.js';
import { askMemory, fetchOpenItems, markItemDone, type OpenActionItem } from './api.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';
const MEETING_ID = new URLSearchParams(window.location.search).get('meeting') ?? '';

/**
 * Shown instead of the header, not instead of the app: the panels below still say
 * plainly what would fill them, which is more use than a dead end.
 */
function NoMeeting(): JSX.Element {
  return (
    <header className="flex flex-none flex-wrap items-center gap-x-5 gap-y-2 border-b border-edge bg-ink-header px-5 py-3.5">
      <span className="font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-faint">
        ClauseTrace
      </span>
      <span className="text-[15px] font-semibold text-fg">No meeting selected</span>
      <span className="text-[13px] text-fg-mid">
        ClauseTrace opens against one live meeting, and this URL names none.
      </span>
      <span className="rounded border border-edge bg-ink-sunken px-2.5 py-1.5 font-mono text-[12px] text-fg-dim">
        ?meeting=<span className="text-signal-info">&lt;meeting-id&gt;</span>
      </span>
    </header>
  );
}

export function App(): JSX.Element {
  useEffect(() => {
    if (MEETING_ID === '') return;
    return connectMeetingSocket(MEETING_ID, API_URL);
  }, []);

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
      {MEETING_ID === '' ? (
        <NoMeeting />
      ) : (
        <MeetingHeader apiUrl={API_URL} meetingId={MEETING_ID} />
      )}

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
                  askMemory(API_URL, { orgId, question, meetingId: MEETING_ID })
                }
              />
              <OpenItems
                items={openItems}
                onDone={(id) => markItemDone(API_URL, id, MEETING_ID)}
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

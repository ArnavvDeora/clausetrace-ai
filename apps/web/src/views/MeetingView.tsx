import { useEffect, useLayoutEffect, useState, type JSX, type ReactNode } from 'react';
import { History, Lightbulb, Sparkles } from 'lucide-react';
import { connectMeetingSocket, requestIncidentState } from '../socket/client.js';
import { MeetingHeader } from '../components/MeetingHeader.js';
import { AskBox } from '../components/AskBox.js';
import { MeetingDocuments } from '../components/MeetingDocuments.js';
import { StateStepper } from '../components/StateStepper.js';
import { TranscriptPanel } from '../panels/TranscriptPanel.js';
import { MatchesPanel } from '../panels/MatchesPanel.js';
import { EntityTagBar } from '../panels/EntityTagBar.js';
import { NotesPanel } from '../panels/NotesPanel.js';
import { OpenItems } from '../panels/OpenItems.js';
import { Contradictions } from '../panels/Contradictions.js';
import { TicketsFeed } from '../panels/TicketsFeed.js';
import { BriefCard } from '../panels/BriefCard.js';
import { AgendaPanel } from '../panels/AgendaPanel.js';
import { Recommendations } from '../panels/Recommendations.js';
import { useMeetingStore } from '../store/meetingStore.js';
import {
  askMemory,
  fetchIntegrations,
  fetchOpenItems,
  fileAllTickets,
  fileTicket,
  markItemDone,
  setAgenda,
  type OpenActionItem,
} from '../api.js';
import { MeetingColumns, type Column } from '../components/MeetingColumns.js';

/** A segmented control, the design's way of keeping a column to one thing at a time. */
function Tabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  small = false,
}: {
  label: string;
  tabs: Array<{ id: T; label: string; badge?: number }>;
  value: T;
  onChange: (id: T) => void;
  small?: boolean;
}): JSX.Element {
  return (
    <div role="tablist" aria-label={label} className={`inline-flex rounded-xl bg-ink-chip ${small ? 'p-0.5' : 'p-1'}`}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={`inline-flex items-center gap-1 rounded-lg font-medium ${
            small ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1 text-xs'
          } ${value === t.id ? 'bg-ink-panel text-fg-bright shadow-sm' : 'text-fg-mid hover:text-fg'}`}
        >
          {t.label}
          {t.badge !== undefined && t.badge > 0 && (
            <span className="rounded-full bg-signal-info px-1.5 text-[10px] leading-4 text-ink">{t.badge}</span>
          )}
        </button>
      ))}
    </div>
  );
}

function Card({ children, className = '' }: { children: ReactNode; className?: string }): JSX.Element {
  return (
    <section className={`flex min-h-0 flex-col overflow-hidden rounded-2xl border border-edge bg-ink-panel shadow-sm ${className}`}>
      {children}
    </section>
  );
}

function SectionLabel({ icon, children }: { icon: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-label text-fg-faint">
      {icon}
      {children}
    </h3>
  );
}

/** The meeting whose events the store holds, so switching meetings knows to clear it. */
let shownMeetingId: string | null = null;

export function MeetingView({ apiUrl, meetingId }: { apiUrl: string; meetingId: string }): JSX.Element {
  // Each meeting starts from nothing: what the last room said must not leak into this one.
  // Only a different meeting starts from nothing; resetting on every mount would
  // throw away what StrictMode's second mount, a test or a harness set first. A layout
  // effect, so the last meeting's lines are never painted under this one's title.
  useLayoutEffect(() => {
    if (shownMeetingId !== null && shownMeetingId !== meetingId) useMeetingStore.getState().reset();
    shownMeetingId = meetingId;
  }, [meetingId]);
  useEffect(() => connectMeetingSocket(meetingId, apiUrl), [meetingId, apiUrl]);

  // A link from the Tasks page names the line a task came from: light it up once.
  useEffect(() => {
    const line = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('line');
    if (line) useMeetingStore.getState().setHighlightedSegments([line]);
  }, [meetingId]);

  // Memory belongs to the team, so it waits for the meeting to say which team that is.
  const orgId = useMeetingStore((s) => s.meeting?.orgId);
  // Incident-only affordances (lifecycle, severity) stay until the type is known, so an
  // incident never loses them mid-snapshot. The entity tag bar is for every meeting.
  const meetingType = useMeetingStore((s) => s.meetingType);
  const isIncident = meetingType === null || meetingType.type === 'incident';
  const brief = useMeetingStore((s) => s.brief);
  const agenda = useMeetingStore((s) => s.agenda);
  const meeting = useMeetingStore((s) => s.meeting);
  const pendingState = useMeetingStore((s) => s.pendingState);
  const highlightSegments = useMeetingStore((s) => s.highlightSegments);
  const matchCount = useMeetingStore((s) => s.matches.length);
  const [openItems, setOpenItems] = useState<OpenActionItem[]>([]);
  const [github, setGithub] = useState(false);
  const [middleTab, setMiddleTab] = useState<'notes' | 'agenda'>('notes');
  // Memory first: "seen before" is the product.
  const [rightTab, setRightTab] = useState<'memory' | 'live'>('memory');

  useEffect(() => {
    void fetchIntegrations(apiUrl)
      .then((i) => setGithub(i.github))
      .catch(() => undefined);
  }, [apiUrl]);
  useEffect(() => {
    if (orgId === undefined) return;
    let cancelled = false;
    void fetchOpenItems(apiUrl, orgId)
      .then((items) => {
        if (!cancelled) setOpenItems(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  const accessDenied = useMeetingStore((s) => s.accessDenied);
  const recommendations = useMeetingStore((s) => s.recommendations);
  const dismissed = useMeetingStore((s) => s.dismissedRecommendations);
  const advice = recommendations.filter((r) => !dismissed.includes(r.id)).length;
  const notes = useMeetingStore((s) => s.notes);
  const noteCount = (notes?.sections.decisions?.length ?? 0) + (notes?.sections.action_items?.length ?? 0);
  const liveCount = advice + (brief !== null ? 1 : 0) + openItems.length;

  const transcriptNode = (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <EntityTagBar />
      <div className="min-h-0 flex-1">
        <TranscriptPanel />
      </div>
    </div>
  );
  const notesNode = (
    <Card className="min-h-0 flex-1">
      <div className="flex flex-none items-center justify-between gap-2 border-b border-edge p-2.5">
        <Tabs
          label="Meeting record"
          value={middleTab}
          onChange={setMiddleTab}
          tabs={[
            { id: 'notes', label: 'Notes & actions' },
            { id: 'agenda', label: isIncident ? 'Agenda & state' : 'Agenda' },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {middleTab === 'notes' ? (
          <NotesPanel
            bare
            apiUrl={apiUrl}
            meetingId={meetingId}
            {...(orgId !== undefined ? { orgId } : {})}
            {...(github
              ? {
                  fileTicket: (b) => fileTicket(apiUrl, meetingId, b),
                  fileAll: () => fileAllTickets(apiUrl, meetingId),
                }
              : {})}
          />
        ) : (
          <div className="flex flex-col gap-6 p-4">
            <AgendaPanel
              items={agenda}
              onChange={(items) => setAgenda(apiUrl, meetingId, items)}
              onHighlight={highlightSegments}
            />
            {isIncident && meeting !== null && (
              <section aria-label="Incident lifecycle">
                <h2 className="mb-2.5 text-[11px] font-semibold uppercase tracking-label text-fg-faint">
                  Incident lifecycle
                </h2>
                <StateStepper
                  current={meeting.state}
                  pending={pendingState}
                  onSelect={(state) => requestIncidentState(state)}
                />
              </section>
            )}
          </div>
        )}
      </div>
    </Card>
  );
  const copilotNode = (
    <Card className="min-h-0 flex-1">
      <div className="flex flex-none items-center justify-between gap-2 border-b border-edge px-3.5 py-2.5">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-fg-bright">
          <Sparkles className="size-4 text-signal-info" aria-hidden="true" />
          AI Copilot
        </span>
        <Tabs
          small
          label="Copilot"
          value={rightTab}
          onChange={setRightTab}
          tabs={[
            { id: 'memory', label: 'Seen before', badge: matchCount },
            { id: 'live', label: 'Suggestions', badge: liveCount },
          ]}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <Contradictions />
        {rightTab === 'memory' ? (
          <div className="-mx-3 flex min-h-[12rem] flex-1 flex-col">
            <div className="px-3">
              <SectionLabel icon={<History className="size-3.5" aria-hidden="true" />}>
                Seen before
              </SectionLabel>
            </div>
            <div className="min-h-0 flex-1">
              <MatchesPanel bare />
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <SectionLabel icon={<Lightbulb className="size-3.5" aria-hidden="true" />}>
              For this meeting
            </SectionLabel>
            <Recommendations
              onAddAgenda={(item) =>
                setAgenda(apiUrl, meetingId, [
                  // The latest list, read at the click: the api keeps the progress of every
                  // item it already has, so only the new one starts from "not yet".
                  ...useMeetingStore.getState().agenda.map((a) => a.text),
                  item,
                ])
              }
              {...(isIncident ? { onSetState: (state) => requestIncidentState(state) } : {})}
              {...(github ? { onFileAll: () => fileAllTickets(apiUrl, meetingId) } : {})}
            />
            <TicketsFeed />
            {orgId !== undefined && <MeetingDocuments apiUrl={apiUrl} orgId={orgId} meetingId={meetingId} />}
            {brief !== null && (
              <BriefCard
                brief={brief}
                hasAgenda={agenda.length > 0}
                onUseAgenda={(items) => setAgenda(apiUrl, meetingId, items)}
              />
            )}
            <OpenItems items={openItems} onDone={(id) => markItemDone(apiUrl, id, meetingId)} />
            {brief === null && openItems.length === 0 && advice === 0 && (
              <p className="text-xs text-fg-faint">
                Recommendations, the brief, open items from earlier meetings and filed tickets appear here as the meeting talks.
              </p>
            )}
          </div>
        )}
      </div>

      {orgId !== undefined && (
        <div className="flex-none border-t border-edge p-3">
          <AskBox pinned ask={(question) => askMemory(apiUrl, { orgId, question, meetingId })} />
        </div>
      )}
    </Card>
  );
  const columns: Column[] = [
    { id: 'transcript', label: 'Transcript', content: transcriptNode },
    { id: 'notes', label: 'Notes', badge: noteCount, content: notesNode },
    { id: 'copilot', label: 'Copilot', badge: matchCount + liveCount, content: copilotNode },
  ];

  if (accessDenied) {
    return (
      <div className="flex h-full items-center justify-center p-8" role="alert">
        <div className="max-w-sm text-center">
          <h1 className="text-base font-semibold text-fg-bright">This meeting isn't in your team</h1>
          <p className="mt-2 text-sm text-fg-mid">
            It belongs to another team, or it no longer exists. Pick one of your team's meetings from the sidebar.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <MeetingHeader apiUrl={apiUrl} meetingId={meetingId} />

      <main className="flex min-h-0 flex-1 flex-col">
        <MeetingColumns columns={columns} />
      </main>
    </div>
  );
}

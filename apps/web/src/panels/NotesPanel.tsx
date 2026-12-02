import { useState, type JSX } from 'react';
import type { NoteBullet } from '@clausetrace/shared';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { PanelShell } from '../components/PanelShell.js';
import { useMeetingStore } from '../store/meetingStore.js';
import { NotesSections } from './NotesSections.js';
import { useCan } from '../session.js';

/**
 * The sections come from the meeting's playbook, so a standup and an incident read
 * differently. Each bullet keeps the ids of the lines it rests on.
 */
export function NotesPanel({
  fileTicket,
  fileAll,
  bare = false,
}: {
  fileTicket?: (bullet: NoteBullet) => Promise<void>;
  fileAll?: () => Promise<void>;
  bare?: boolean;
} = {}): JSX.Element {
  const can = useCan('member');
  const notes = useMeetingStore((s) => s.notes);
  const tickets = useMeetingStore((s) => s.tickets);
  const [filingAll, setFilingAll] = useState(false);
  const unfiled = (notes?.sections.action_items ?? []).filter((a) => tickets[a.text] === undefined);
  const type = useMeetingStore((s) => s.meetingType?.type ?? 'brainstorm');
  const playbook = PLAYBOOKS[type];

  return (
    <PanelShell
      title="Live notes"
      subtitle={`${playbook.label} · every line is cited`}
      status={notes === null ? 'empty' : 'ready'}
      bare={bare}
      emptyMessage="Notes appear here as the meeting talks — decisions, action items and the rest, each tied to what was said."
    >
      <NotesSections playbook={playbook} sections={notes?.sections ?? {}} {...(fileTicket ? { fileTicket } : {})} />
      {fileAll && unfiled.length > 1 && (
        <div className="px-4 pb-3">
          <button
            type="button"
            disabled={filingAll || !can.allowed}
            title={can.allowed ? undefined : can.reason}
            onClick={() => {
              setFilingAll(true);
              void fileAll().finally(() => setFilingAll(false));
            }}
            className="rounded-full border border-edge-btn bg-ink-panel px-3 py-1 text-[11px] font-medium text-signal-info hover:border-signal-info disabled:opacity-50"
          >
            {filingAll ? 'Filing…' : `File all ${unfiled.length} action items in GitHub`}
          </button>
        </div>
      )}
    </PanelShell>
  );
}

import type { JSX } from 'react';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { PanelShell } from '../components/PanelShell.js';
import { useMeetingStore } from '../store/meetingStore.js';
import { NotesSections } from './NotesSections.js';

/**
 * The sections come from the meeting's playbook, so a standup and an incident read
 * differently. Each bullet keeps the ids of the lines it rests on.
 */
export function NotesPanel(): JSX.Element {
  const notes = useMeetingStore((s) => s.notes);
  const type = useMeetingStore((s) => s.meetingType?.type ?? 'brainstorm');
  const playbook = PLAYBOOKS[type];

  return (
    <PanelShell
      title="Live notes"
      subtitle={`${playbook.label} · every line is cited`}
      status={notes === null ? 'empty' : 'ready'}
      emptyMessage="Notes appear here as the meeting talks — decisions, action items and the rest, each tied to what was said."
    >
      <NotesSections playbook={playbook} sections={notes?.sections ?? {}} />
    </PanelShell>
  );
}

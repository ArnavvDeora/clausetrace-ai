import { useCallback, useEffect, useState, type JSX } from 'react';
import type { NoteBullet, Task } from '@clausetrace/shared';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { PanelShell } from '../components/PanelShell.js';
import { useMeetingStore } from '../store/meetingStore.js';
import { NotesSections } from './NotesSections.js';
import { useCan, useSession, loadMembers } from '../session.js';
import { fetchTasks, patchTask } from '../tasksApi.js';
import { connectTaskSocket } from '../socket/tasks.js';

/**
 * The sections come from the meeting's playbook, so a standup and an incident read
 * differently. Each bullet keeps the ids of the lines it rests on.
 */
export function NotesPanel({
  fileTicket,
  fileAll,
  bare = false,
  apiUrl,
  meetingId,
  orgId,
}: {
  fileTicket?: (bullet: NoteBullet) => Promise<void>;
  fileAll?: () => Promise<void>;
  bare?: boolean;
  apiUrl?: string;
  meetingId?: string;
  orgId?: string;
} = {}): JSX.Element {
  const can = useCan('member');
  const notes = useMeetingStore((s) => s.notes);
  const tickets = useMeetingStore((s) => s.tickets);
  const [filingAll, setFilingAll] = useState(false);
  const unfiled = (notes?.sections.action_items ?? []).filter((a) => tickets[a.text] === undefined);
  const type = useMeetingStore((s) => s.meetingType?.type ?? 'brainstorm');
  const playbook = PLAYBOOKS[type];
  const [tasks, setTasks] = useState<Task[]>([]);
  const members = useSession((s) => s.members) ?? [];
  const status = useSession((s) => s.status);
  const loadTasks = useCallback(() => {
    if (!apiUrl || !meetingId) return;
    void fetchTasks(apiUrl, { meeting: meetingId, ...(orgId ? { orgId } : {}) }).then(setTasks).catch(() => undefined);
  }, [apiUrl, meetingId, orgId]);
  useEffect(loadTasks, [loadTasks]);
  useEffect(() => (apiUrl ? connectTaskSocket(apiUrl, (e) => e.meetingId === meetingId && loadTasks()) : undefined), [apiUrl, meetingId, loadTasks]);
  // New bullets become tasks a moment after the notes arrive: refetch on each notes version too.
  const version = useMeetingStore((s) => s.notes?.version ?? 0);
  useEffect(loadTasks, [version, loadTasks]);
  useEffect(() => {
    if (status === 'user' || status === 'link') void loadMembers().catch(() => undefined);
  }, [status]);

  return (
    <PanelShell
      title="Live notes"
      subtitle={`${playbook.label} · every line is cited`}
      status={notes === null ? 'empty' : 'ready'}
      bare={bare}
      emptyMessage="Notes appear here as the meeting talks — decisions, action items and the rest, each tied to what was said."
    >
      <NotesSections
        playbook={playbook}
        sections={notes?.sections ?? {}}
        {...(fileTicket ? { fileTicket } : {})}
        tasks={tasks}
        members={members.map((m) => ({ userId: m.userId, name: m.name || m.email }))}
        {...(apiUrl ? { editTask: (task: Task, patch: Parameters<typeof patchTask>[2]) => patchTask(apiUrl, task.id, patch, orgId).then(loadTasks) } : {})}
      />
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

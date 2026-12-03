import type { Pool } from 'pg';
import type { TaskUpdateEvent, TicketFiledEvent } from '@clausetrace/shared';
import { getMeeting } from '../db/meetings.js';
import { ensureActionItem, meetingActionItems, setIssue } from '../db/actions.js';
import type { TicketAgent, TicketItem, TicketResult } from './tickets.js';

export interface TicketService {
  file(meetingId: string, item: TicketItem): Promise<TicketResult>;
}

/**
 * Between the agent and the world: the meeting and the lines an item cites go in, the
 * issue it became is recorded against the item, and the room is told. An item is filed
 * once, whether asked for by a button, by voice, or by both at the same moment.
 */
export function createTicketService(deps: {
  pool: Pool;
  agent: TicketAgent;
  publicUrl?: string;
  emit: (event: TicketFiledEvent) => void;
  /** A task was made or got its issue: the team's open pages refetch. */
  onTaskChanged?: (event: TaskUpdateEvent) => void;
}): TicketService {
  const inFlight = new Map<string, Promise<TicketResult>>();
  /** One filing at a time per meeting, so each sees the issues the one before it made. */
  const queues = new Map<string, Promise<unknown>>();

  async function fileOnce(meetingId: string, item: TicketItem): Promise<TicketResult> {
    const meeting = await getMeeting(deps.pool, meetingId);
    if (meeting === null) throw new Error(`meeting ${meetingId} not found`);
    const row = await ensureActionItem(deps.pool, meetingId, item);
    if (row.issue !== null) {
      return { action: 'created', number: row.issue.number, url: row.issue.url, steps: 0, decidedBy: 'llm' };
    }
    deps.onTaskChanged?.({ type: 'task:update', orgId: meeting.orgId, meetingId, taskIds: [row.id], action: 'upsert' });

    const { rows } = await deps.pool.query<{ external_id: string; speaker: string | null; text: string }>(
      `select external_id, speaker, text from transcript_segments
        where meeting_id = $1 and external_id = any($2::text[]) and is_final
        order by seq`,
      [meetingId, item.segmentIds],
    );
    const filedInMeeting = (await meetingActionItems(deps.pool, meetingId))
      .filter((a) => a.id !== row.id && a.issue !== null)
      .map((a) => ({ number: a.issue!.number, text: a.text }));
    const result = await deps.agent.file(item, {
      filedInMeeting,
      meetingTitle: meeting.title,
      meetingDate: meeting.createdAt.slice(0, 10),
      dashboardUrl: deps.publicUrl ? `${deps.publicUrl.replace(/\/$/, '')}/?meeting=${meetingId}` : null,
      lines: rows.map((r) => ({ id: r.external_id, speaker: r.speaker, text: r.text })),
    });

    if (result.number !== undefined && result.url !== undefined) {
      const updated = await setIssue(deps.pool, row.id, result.number, result.url);
      if (updated === 0) console.error(JSON.stringify({ msg: 'issue filed but task missing', meetingId, taskId: row.id, issueNumber: result.number }));
      deps.onTaskChanged?.({ type: 'task:update', orgId: meeting.orgId, meetingId, taskIds: [row.id], action: 'upsert' });
    }
    deps.emit({
      type: 'ticket:filed',
      meetingId,
      seq: `${Date.now()}-0`,
      text: item.text,
      action: result.action,
      number: result.number ?? null,
      url: result.url ?? null,
      reason: result.reason ?? null,
    });
    return result;
  }

  return {
    file(meetingId, item) {
      const key = `${meetingId}\u0000${item.text}`;
      let running = inFlight.get(key);
      if (running === undefined) {
        const prior = queues.get(meetingId) ?? Promise.resolve();
        running = prior
          .catch(() => undefined)
          .then(() => fileOnce(meetingId, item))
          .finally(() => inFlight.delete(key));
        const tail = running.catch(() => undefined);
        queues.set(meetingId, tail);
        void tail.then(() => {
          if (queues.get(meetingId) === tail) queues.delete(meetingId);
        });
        inFlight.set(key, running);
      }
      return running;
    },
  };
}

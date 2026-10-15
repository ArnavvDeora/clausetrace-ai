import type { Pool } from 'pg';
import type { IncidentState } from '@clausetrace/shared';

export interface MeetingRow {
  id: string;
  orgId: string;
  title: string;
  severity: string;
  state: IncidentState;
  channelId: string | null;
  createdAt: string;
  closedAt: string | null;
}

export async function createOrg(pool: Pool, name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'insert into orgs (name) values ($1) returning id',
    [name],
  );
  return rows[0]!.id;
}

export async function createMeeting(
  pool: Pool,
  input: { orgId: string; title: string; severity: string; channelId?: string | null },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into meetings (org_id, title, severity, channel_id)
     values ($1,$2,$3,$4) returning id`,
    [input.orgId, input.title, input.severity, input.channelId ?? null],
  );
  return rows[0]!.id;
}

export async function getMeeting(pool: Pool, id: string): Promise<MeetingRow | null> {
  const { rows } = await pool.query(
    `select id, org_id, title, severity, state, channel_id, created_at, closed_at
       from meetings where id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    orgId: r.org_id,
    title: r.title,
    severity: r.severity,
    state: r.state,
    channelId: r.channel_id,
    createdAt: new Date(r.created_at).toISOString(),
    closedAt: r.closed_at === null ? null : new Date(r.closed_at).toISOString(),
  };
}

export async function setConsentMessageId(
  pool: Pool,
  meetingId: string,
  messageId: string,
): Promise<void> {
  await pool.query('update meetings set consent_message_id = $2 where id = $1', [
    meetingId,
    messageId,
  ]);
}

/**
 * Closes an open meeting. The `closed_at is null` guard makes this idempotent-safe:
 * a second call affects no rows and returns null, which the endpoint maps to 409.
 */
export async function closeMeeting(
  pool: Pool,
  meetingId: string,
): Promise<{ mttrSeconds: number } | null> {
  const { rows } = await pool.query<{ mttr_seconds: number }>(
    `update meetings
        set state = 'RESOLVED',
            closed_at = now(),
            mttr_seconds = greatest(0, extract(epoch from (now() - created_at))::int)
      where id = $1 and closed_at is null
      returning mttr_seconds`,
    [meetingId],
  );
  const r = rows[0];
  return r ? { mttrSeconds: r.mttr_seconds } : null;
}

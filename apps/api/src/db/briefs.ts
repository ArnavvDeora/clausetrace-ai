import type { Pool } from 'pg';
import type { AgendaItem, Brief } from '@clausetrace/shared';

export async function saveBrief(pool: Pool, meetingId: string, brief: Brief): Promise<void> {
  await pool.query(
    `insert into meeting_briefs (meeting_id, brief) values ($1, $2::jsonb)
     on conflict (meeting_id) do update set brief = excluded.brief, generated_at = now()`,
    [meetingId, JSON.stringify(brief)],
  );
}

export async function readBrief(pool: Pool, meetingId: string): Promise<Brief | null> {
  const { rows } = await pool.query<{ brief: Brief }>(
    'select brief from meeting_briefs where meeting_id = $1',
    [meetingId],
  );
  return rows[0]?.brief ?? null;
}

export async function readAgenda(pool: Pool, meetingId: string): Promise<AgendaItem[]> {
  const { rows } = await pool.query<{ agenda: AgendaItem[] | null }>(
    'select agenda from meetings where id = $1',
    [meetingId],
  );
  return rows[0]?.agenda ?? [];
}

export async function saveAgenda(pool: Pool, meetingId: string, items: AgendaItem[]): Promise<void> {
  await pool.query('update meetings set agenda = $2::jsonb where id = $1', [
    meetingId,
    JSON.stringify(items),
  ]);
}

interface FromMeeting {
  meetingId: string;
  title: string;
  /** YYYY-MM-DD: what a person reads, and what a citation shows. */
  date: string;
}

export interface BriefMaterial {
  summaries: Array<FromMeeting & { summary: string }>;
  openQuestions: Array<FromMeeting & { text: string }>;
  notCovered: Array<FromMeeting & { text: string }>;
}

const day = (d: Date | string): string => new Date(d).toISOString().slice(0, 10);

/**
 * The team's recent past, as a brief needs it: what was summed up, what was asked and
 * never answered, what an agenda promised and never reached. Recent meetings only: a
 * brief is about where the team left off, not everything it ever said.
 */
export async function briefMaterial(
  pool: Pool,
  orgId: string,
  opts: { excludeMeetingId?: string; meetings?: number } = {},
): Promise<BriefMaterial> {
  const { rows } = await pool.query(
    `select m.id, m.title, m.created_at, m.agenda,
            coalesce(s.summary, p.summary) as summary,
            n.notes -> 'open_questions' as open_questions
       from meetings m
       left join meeting_summaries s on s.meeting_id = m.id
       left join postmortems p on p.meeting_id = m.id
       left join meeting_notes n on n.meeting_id = m.id
      where m.org_id = $1
        and m.id is distinct from $2::uuid
      order by m.created_at desc
      limit $3`,
    [orgId, opts.excludeMeetingId ?? null, opts.meetings ?? 5],
  );

  const material: BriefMaterial = { summaries: [], openQuestions: [], notCovered: [] };
  for (const r of rows) {
    const from = { meetingId: r.id as string, title: r.title as string, date: day(r.created_at) };
    if (r.summary) material.summaries.push({ ...from, summary: r.summary as string });
    for (const q of (r.open_questions ?? []) as Array<{ text: string }>) {
      material.openQuestions.push({ ...from, text: q.text });
    }
    for (const a of (r.agenda ?? []) as AgendaItem[]) {
      if (a.status === 'pending') material.notCovered.push({ ...from, text: a.text });
    }
  }
  return material;
}

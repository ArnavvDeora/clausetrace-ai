import type { Pool } from 'pg';

export interface PersistableSegment {
  incidentId: string;
  externalId: string;
  speaker: string | null;
  text: string;
  isFinal: boolean;
  ts: string;
  seq: string;
}

export async function insertSegment(pool: Pool, s: PersistableSegment): Promise<void> {
  await pool.query(
    `insert into transcript_segments
       (incident_id, external_id, speaker, text, is_final, ts, seq)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (incident_id, external_id) do nothing`,
    [s.incidentId, s.externalId, s.speaker, s.text, s.isFinal, s.ts, s.seq],
  );
}

export async function readSegmentsAfter(
  pool: Pool,
  incidentId: string,
  afterSeq: string | null,
  limit: number,
): Promise<PersistableSegment[]> {
  const { rows } = await pool.query(
    `select incident_id, external_id, speaker, text, is_final, ts, seq
       from transcript_segments
      where incident_id = $1
        and ($2::text is null or seq > $2)
      order by seq asc
      limit $3`,
    [incidentId, afterSeq, limit],
  );
  return rows.map((r) => ({
    incidentId: r.incident_id,
    externalId: r.external_id,
    speaker: r.speaker,
    text: r.text,
    isFinal: r.is_final,
    ts: new Date(r.ts).toISOString(),
    seq: r.seq,
  }));
}

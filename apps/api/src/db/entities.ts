import type { Pool } from 'pg';
import type { LiveEntity, Redaction } from '@clausetrace/nlp';

/**
 * Returns the entities that were new or gained a mention — the ones worth telling the
 * browser about. Re-emitting an unchanged entity on every segment would make the rail
 * flicker and waste the socket.
 */
export async function upsertEntities(
  pool: Pool,
  incidentId: string,
  entities: LiveEntity[],
): Promise<LiveEntity[]> {
  const changed: LiveEntity[] = [];

  for (const entity of entities) {
    const { rows } = await pool.query(
      `insert into entities (incident_id, type, canonical_value, raw_value, confidence)
       values ($1,$2,$3,$4,$5)
       on conflict (incident_id, type, canonical_value) do update
         set confidence = greatest(entities.confidence, excluded.confidence)
       returning id, (xmax = 0) as inserted`,
      [incidentId, entity.type, entity.canonicalValue, entity.rawValue, entity.confidence],
    );

    const row = rows[0];
    if (row === undefined) continue;
    let touched = row.inserted === true;

    for (const mention of entity.mentions) {
      // Interim segments are never persisted, so a mention can name a segment with no
      // row. Losing one highlight is better than losing the entity.
      const inserted = await pool.query(
        `insert into entity_mentions (entity_id, segment_id, char_start, char_end)
         select $1, s.id, $3, $4
           from transcript_segments s
          where s.incident_id = $5 and s.external_id = $2
         on conflict (entity_id, segment_id, char_start, char_end) do nothing`,
        [row.id, mention.segmentId, mention.charStart, mention.charEnd, incidentId],
      );
      if ((inserted.rowCount ?? 0) > 0) touched = true;
    }

    if (touched) changed.push(entity);
  }

  return changed;
}

export async function activeEntities(pool: Pool, incidentId: string): Promise<LiveEntity[]> {
  const { rows } = await pool.query(
    `select e.type, e.canonical_value, e.raw_value, e.confidence,
            coalesce(
              json_agg(
                json_build_object('segmentId', s.external_id,
                                  'charStart', m.char_start,
                                  'charEnd', m.char_end)
                order by s.external_id, m.char_start
              ) filter (where m.id is not null),
              '[]'
            ) as mentions
       from entities e
       left join entity_mentions m on m.entity_id = e.id
       left join transcript_segments s on s.id = m.segment_id
      where e.incident_id = $1
      group by e.id
      order by e.created_at`,
    [incidentId],
  );

  return rows.map((r) => ({
    type: r.type as LiveEntity['type'],
    canonicalValue: r.canonical_value as string,
    rawValue: r.raw_value as string,
    confidence: Number(r.confidence ?? 0),
    mentions: r.mentions as LiveEntity['mentions'],
  }));
}

export async function logRedactions(
  pool: Pool,
  incidentId: string,
  redactions: Redaction[],
): Promise<void> {
  for (const redaction of redactions) {
    await pool.query('insert into redaction_log (incident_id, kind, count) values ($1,$2,$3)', [
      incidentId,
      redaction.kind,
      redaction.count,
    ]);
  }
}

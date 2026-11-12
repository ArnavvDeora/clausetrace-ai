import type { Pool } from 'pg';
import type { AudioPlatform } from '@clausetrace/bus';

export async function linkPlatform(
  pool: Pool,
  meetingId: string,
  platform: AudioPlatform,
  externalId: string | null,
): Promise<void> {
  await pool.query('update meetings set platform = $2, external_id = $3 where id = $1', [
    meetingId,
    platform,
    externalId,
  ]);
}

export async function meetingPlatform(
  pool: Pool,
  meetingId: string,
): Promise<{ platform: AudioPlatform; externalId: string | null } | null> {
  const { rows } = await pool.query<{ platform: AudioPlatform | null; external_id: string | null }>(
    'select platform, external_id from meetings where id = $1',
    [meetingId],
  );
  const r = rows[0];
  return r?.platform ? { platform: r.platform, externalId: r.external_id } : null;
}

export async function findMeetingByExternal(
  pool: Pool,
  platform: AudioPlatform,
  externalId: string,
): Promise<string | null> {
  const { rows } = await pool.query<{ id: string }>(
    'select id from meetings where platform = $1 and external_id = $2',
    [platform, externalId],
  );
  return rows[0]?.id ?? null;
}

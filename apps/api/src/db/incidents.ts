import type { Pool } from 'pg';
import type { IncidentState } from '@clausetrace/shared';

export interface IncidentRow {
  id: string;
  orgId: string;
  title: string;
  severity: string;
  state: IncidentState;
  createdAt: string;
}

export async function createOrg(pool: Pool, name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'insert into orgs (name) values ($1) returning id',
    [name],
  );
  return rows[0]!.id;
}

export async function createIncident(
  pool: Pool,
  input: { orgId: string; title: string; severity: string },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'insert into incidents (org_id, title, severity) values ($1,$2,$3) returning id',
    [input.orgId, input.title, input.severity],
  );
  return rows[0]!.id;
}

export async function getIncident(pool: Pool, id: string): Promise<IncidentRow | null> {
  const { rows } = await pool.query(
    `select id, org_id, title, severity, state, created_at from incidents where id = $1`,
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
    createdAt: new Date(r.created_at).toISOString(),
  };
}

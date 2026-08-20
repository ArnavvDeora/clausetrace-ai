import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import {
  createOrg,
  createIncident,
  getIncident,
  setConsentMessageId,
  closeIncident,
} from '../../src/db/incidents.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'incidents-org');
});
afterAll(async () => {
  await pool.end();
});

describe('createIncident', () => {
  it('stores the voice channel id when supplied', async () => {
    const id = await createIncident(pool, {
      orgId,
      title: 'With channel',
      severity: 'SEV-1',
      channelId: 'chan-42',
    });
    expect((await getIncident(pool, id))!.channelId).toBe('chan-42');
  });

  it('leaves channelId null when omitted', async () => {
    const id = await createIncident(pool, { orgId, title: 'No channel', severity: 'SEV-3' });
    expect((await getIncident(pool, id))!.channelId).toBeNull();
  });
});

describe('setConsentMessageId', () => {
  it('records the consent notice message id', async () => {
    const id = await createIncident(pool, { orgId, title: 'Consent', severity: 'SEV-2' });
    await setConsentMessageId(pool, id, 'msg-99');
    const { rows } = await pool.query('select consent_message_id from incidents where id=$1', [id]);
    expect(rows[0].consent_message_id).toBe('msg-99');
  });
});

describe('closeIncident', () => {
  it('resolves the incident and returns a non-negative mttr', async () => {
    const id = await createIncident(pool, { orgId, title: 'Close me', severity: 'SEV-1' });
    const result = await closeIncident(pool, id);
    expect(result).not.toBeNull();
    expect(result!.mttrSeconds).toBeGreaterThanOrEqual(0);

    const row = await getIncident(pool, id);
    expect(row!.state).toBe('RESOLVED');
    expect(row!.closedAt).not.toBeNull();
  });

  it('returns null when the incident is already closed', async () => {
    const id = await createIncident(pool, { orgId, title: 'Twice', severity: 'SEV-1' });
    await closeIncident(pool, id);
    expect(await closeIncident(pool, id)).toBeNull();
  });

  it('returns null for an unknown incident', async () => {
    expect(await closeIncident(pool, '3f8a1c2e-0000-4000-8000-0000000000cc')).toBeNull();
  });
});

import type { Pool, PoolClient } from 'pg';

/**
 * Runs a callback inside a transaction with the org claim set, so row-level security
 * policies apply. The claim is set with `set_config(..., true)` — local to the
 * transaction — so a pooled connection cannot carry one tenant's claim into the next
 * caller's query, which is the failure mode that makes connection-pooled RLS
 * dangerous rather than merely fiddly.
 *
 * The production tables enable RLS but do not force it, and the api connects as their
 * owner — so today this is defence in depth rather than the only barrier. Turning it
 * into the barrier is one `alter table ... force row level security` per table, once
 * every query path goes through here.
 */
export async function withOrgClaim<T>(
  pool: Pool,
  orgId: string,
  fn: (client: PoolClient) => Promise<T>,
  options: { role?: string } = {},
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    // A superuser bypasses row-level security outright, force or no force, so the
    // policy only bites once the query runs as an ordinary role. `set local` reverts
    // with the transaction, which is what keeps this safe on a pooled connection.
    if (options.role !== undefined) {
      // SET ROLE takes no bind parameter, so the name is validated rather than
      // escaped — anything that is not a plain identifier is refused outright.
      if (!/^[a-z_][a-z0-9_]*$/i.test(options.role)) {
        throw new Error(`unsafe role name: ${options.role}`);
      }
      await client.query(`set local role "${options.role}"`);
    }
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ org: orgId }),
    ]);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

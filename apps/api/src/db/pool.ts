import pg from 'pg';

export function createPool(): pg.Pool {
  const connectionString =
    process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/clausetrace_test';
  return new pg.Pool({ connectionString, max: 10 });
}

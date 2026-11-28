// One small interface over two drivers: `pg` when DATABASE_URL is set,
// otherwise PGlite (Postgres compiled to WebAssembly) so no server is needed locally.
import { readFileSync } from 'node:fs';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

export async function openDatabase({ databaseUrl, dataDir } = {}) {
  if (databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: databaseUrl });
    await pool.query(schema);
    const run = (client) => async (sql, params) => (await client.query(sql, params)).rows;
    return {
      query: run(pool),
      async transaction(work) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await work(run(client));
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(dataDir);
  await lite.exec(schema);
  const run = (client) => async (sql, params) => (await client.query(sql, params)).rows;
  return {
    query: run(lite),
    transaction: (work) => lite.transaction((tx) => work(run(tx))),
    close: () => lite.close(),
  };
}

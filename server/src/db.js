// Postgres when DATABASE_URL is set; otherwise PGlite (embedded Postgres) so the app runs with no setup.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  password_hash TEXT NOT NULL, role TEXT NOT NULL);
-- The match row doubles as the lock that serialises ball writes and predictions.
CREATE TABLE IF NOT EXISTS matches (id TEXT PRIMARY KEY, name TEXT NOT NULL);
-- Each ball carries the score after it, so the scoreboard is just the latest row.
CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL, seq INT NOT NULL, game INT NOT NULL, innings INT NOT NULL, over_no INT NOT NULL,
  data JSONB NOT NULL, commentary TEXT, PRIMARY KEY (match_id, seq));
CREATE INDEX IF NOT EXISTS balls_over ON balls (match_id, game, innings, over_no);
CREATE TABLE IF NOT EXISTS predictions (
  match_id TEXT NOT NULL, game INT NOT NULL, innings INT NOT NULL, over_no INT NOT NULL,
  user_id INT NOT NULL, bucket TEXT NOT NULL, points INT,
  PRIMARY KEY (match_id, game, innings, over_no, user_id));
CREATE TABLE IF NOT EXISTS chat (
  id SERIAL PRIMARY KEY, match_id TEXT NOT NULL, user_id INT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_attempts (user_id INT NOT NULL, at_ms BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS chat_attempts_user ON chat_attempts (user_id, at_ms);
CREATE TABLE IF NOT EXISTS summaries (
  match_id TEXT NOT NULL, game INT NOT NULL, innings INT NOT NULL, highlights JSONB NOT NULL,
  PRIMARY KEY (match_id, game, innings));
INSERT INTO matches (id, name) VALUES ('demo', 'Pune Panthers vs Mumbai Mavericks') ON CONFLICT DO NOTHING;
`;

export async function openDb(url, dataDir) {
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 20 });
    pool.on('error', (e) => console.error('postgres', e.message));
    await pool.query(SCHEMA);
    const query = async (sql, params) => (await pool.query(sql, params)).rows;
    return {
      query,
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const out = await fn(async (sql, params) => (await client.query(sql, params)).rows);
          await client.query('COMMIT');
          return out;
        } catch (e) {
          await client.query('ROLLBACK');
          throw e;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(dataDir);
  await lite.exec(SCHEMA);
  return {
    query: async (sql, params) => (await lite.query(sql, params)).rows,
    tx: (fn) => lite.transaction((t) => fn(async (sql, params) => (await t.query(sql, params)).rows)),
    close: () => lite.close(),
  };
}

import { BUCKETS, nextBall, openOver, overEnded, points, toMessage } from './rules.js';

const GAMES_KEPT = 10;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createEngine(db, onBall) {
  const latestWith = async (q, matchId) =>
    (await q('SELECT data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1', [matchId]))[0]?.data ?? null;

  async function lock(q, matchId) {
    const rows = await q('SELECT id FROM matches WHERE id=$1 FOR UPDATE', [matchId]);
    if (!rows.length) throw new HttpError(404, 'No such match');
  }

  async function bowl(matchId) {
    const ball = await db.tx(async (q) => {
      await lock(q, matchId);
      const b = nextBall(await latestWith(q, matchId));
      await q('INSERT INTO balls (match_id, seq, game, innings, over_no, data) VALUES ($1,$2,$3,$4,$5,$6)',
        [matchId, b.seq, b.game, b.innings, b.over, JSON.stringify(b)]);
      if (overEnded(b)) await score(q, matchId, b);
      // The demo loops forever, so old games are dropped to keep replay and storage bounded.
      if (b.inningsEnd && b.innings === 2) {
        await q('DELETE FROM balls WHERE match_id=$1 AND game<=$2', [matchId, b.game - GAMES_KEPT]);
      }
      return b;
    });
    // Published only after commit, so whoever receives seq N can read every seq <= N.
    onBall(matchId, ball);
    return ball;
  }

  async function score(q, matchId, b) {
    const key = [matchId, b.game, b.innings, b.over];
    const [{ runs }] = await q(
      `SELECT COALESCE(SUM((data->>'runs')::int + (data->>'extraRuns')::int),0)::int AS runs
       FROM balls WHERE match_id=$1 AND game=$2 AND innings=$3 AND over_no=$4`, key);
    for (const bucket of BUCKETS) {
      await q(`UPDATE predictions SET points=$5 WHERE match_id=$1 AND game=$2 AND innings=$3 AND over_no=$4
               AND bucket=$6 AND points IS NULL`, [...key, points(bucket, runs), bucket]);
    }
  }

  async function predict(matchId, userId, { innings, over, bucket } = {}) {
    if (!Number.isInteger(innings) || !Number.isInteger(over) || !BUCKETS.includes(bucket)) {
      throw new HttpError(400, 'Send innings, over and bucket (0-5, 6-10 or 11+)');
    }
    await db.tx(async (q) => {
      await lock(q, matchId); // same lock as bowl(): the over cannot start while we insert
      const open = openOver(await latestWith(q, matchId));
      if (open.innings !== innings || open.over !== over) {
        throw new HttpError(409, `Predictions are open only for innings ${open.innings}, over ${open.over}`);
      }
      const rows = await q(`INSERT INTO predictions (match_id, game, innings, over_no, user_id, bucket)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING user_id`,
        [matchId, open.game, innings, over, userId, bucket]);
      if (!rows.length) throw new HttpError(409, 'You already predicted this over');
    });
  }

  return {
    bowl,
    predict,
    latest: (matchId) => latestWith(db.query, matchId),
    async requireMatch(matchId) {
      const rows = await db.query('SELECT id FROM matches WHERE id=$1', [matchId]);
      if (!rows.length) throw new HttpError(404, 'No such match');
    },
    async since(matchId, seq) {
      const rows = await db.query('SELECT data, commentary FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq', [matchId, seq]);
      return rows.map((r) => toMessage(matchId, r.data, r.commentary));
    },
    async innings(matchId, game, innings) {
      const rows = await db.query('SELECT data FROM balls WHERE match_id=$1 AND game=$2 AND innings=$3 ORDER BY seq',
        [matchId, game, innings]);
      return rows.map((r) => r.data);
    },
  };
}

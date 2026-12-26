// Pure cricket and prediction rules: no database, no clock.
export const BUCKETS = ['0-5', '6-10', '11+'];
export const HOME = ['A. Deshmukh', 'R. Kulkarni', 'S. Iyer', 'V. Rao', 'K. Menon', 'P. Joshi',
  'N. Shaikh', 'D. Patil', 'M. Nair', 'T. Gill', 'J. Fernandes'];
export const AWAY = ['H. Verma', 'I. Khan', 'B. Reddy', 'G. Sandhu', 'Y. Bose', 'C. Pillai',
  'L. Chauhan', 'O. Dsouza', 'U. Thakur', 'E. Mathew', 'F. Ansari'];

/** The delivery that follows `last` (null for the very first ball). */
export function nextBall(last, rnd = Math.random) {
  const fresh = !last || last.inningsEnd;
  const game = !last ? 1 : fresh && last.innings === 2 ? last.game + 1 : last.game;
  const innings = !last ? 1 : fresh ? 3 - last.innings : last.innings;
  const target = fresh ? (innings === 2 ? last.total + 1 : null) : last.target;
  const [batting, bowling] = innings === 1 ? [HOME, AWAY] : [AWAY, HOME];

  let total = fresh ? 0 : last.total;
  let wickets = fresh ? 0 : last.wickets;
  let legalBalls = fresh ? 0 : last.legalBalls;
  const batter = fresh ? batting[0] : last.nextStriker;
  const nonStriker = fresh ? batting[1] : last.nextNonStriker;
  const over = Math.floor(legalBalls / 6) + 1;
  const bowler = bowling[10 - ((over - 1) % 5)];

  let runs = 0, extraRuns = 0, extra = null, wicket = false;
  const roll = Math.floor(rnd() * 100);
  if (roll < 4) { extra = 'wide'; extraRuns = 1; }
  else if (roll < 6) { extra = 'noball'; extraRuns = 1; runs = Math.floor(rnd() * 3); }
  else if (roll < 11) wicket = true;
  else if (roll < 41) runs = 0;
  else if (roll < 71) runs = 1;
  else if (roll < 81) runs = 2;
  else if (roll < 82) runs = 3;
  else if (roll < 93) runs = 4;
  else runs = 6;

  total += runs + extraRuns;
  if (!extra) legalBalls++;
  let nextStriker = batter, nextNonStriker = nonStriker;
  if (wicket) {
    wickets++;
    if (wickets < 10) nextStriker = batting[wickets + 1];
  } else if (runs % 2 === 1) {
    [nextStriker, nextNonStriker] = [nonStriker, batter];
  }
  if (!extra && legalBalls % 6 === 0) [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];

  return {
    seq: last ? last.seq + 1 : 1, game, innings, over, ball: legalBalls - (over - 1) * 6,
    batter, nonStriker, bowler, runs, extra, extraRuns, wicket, nextStriker, nextNonStriker,
    total, wickets, legalBalls, target,
    inningsEnd: wickets === 10 || legalBalls === 120 || (target !== null && total >= target),
  };
}

export const overEnded = (b) => b.inningsEnd || (!b.extra && b.legalBalls % 6 === 0);
export const oversText = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;
export const runRate = (total, legal) => (legal ? Math.round((total * 600) / legal) / 100 : 0);

/** The one over fans may predict right now: the next over that has not started. */
export function openOver(last) {
  if (!last) return { game: 1, innings: 1, over: 1 };
  const afterInnings = last.innings === 1
    ? { game: last.game, innings: 2, over: 1 }
    : { game: last.game + 1, innings: 1, over: 1 };
  if (last.inningsEnd) return afterInnings;
  const upcoming = Math.floor(last.legalBalls / 6) + 1;
  if (last.over !== upcoming) return { game: last.game, innings: last.innings, over: upcoming };
  return upcoming === 20 ? afterInnings : { game: last.game, innings: last.innings, over: upcoming + 1 };
}

/** 10 for the right bucket, 3 for a neighbouring one, otherwise 0. */
export function points(predicted, overRuns) {
  const actual = overRuns <= 5 ? 0 : overRuns <= 10 ? 1 : 2;
  const distance = Math.abs(BUCKETS.indexOf(predicted) - actual);
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

/** The wire format, shared by REST and the WebSocket. */
export function toMessage(matchId, b, commentary = null) {
  const { nextStriker, nextNonStriker, legalBalls, ...rest } = b;
  return { type: 'ball', matchId, ...rest, overs: oversText(legalBalls), runRate: runRate(b.total, legalBalls), commentary };
}

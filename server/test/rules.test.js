import assert from 'node:assert/strict';
import { test } from 'node:test';
import { numbersGrounded } from '../src/ai.js';
import { nextBall, openOver, overEnded, points } from '../src/rules.js';

test('scoreboard stays consistent over many games', () => {
  let last = null, total = 0, wickets = 0, legal = 0;
  for (let i = 0; i < 5000; i++) {
    const b = nextBall(last);
    if (!last || last.inningsEnd) total = wickets = legal = 0;
    total += b.runs + b.extraRuns;
    wickets += b.wicket ? 1 : 0;
    legal += b.extra ? 0 : 1;
    assert.deepEqual([b.seq, b.total, b.wickets, b.legalBalls], [i + 1, total, wickets, legal]);
    assert.ok(b.wickets <= 10 && b.legalBalls <= 120);
    assert.notEqual(b.nextStriker, b.nextNonStriker);
    last = b;
  }
  assert.ok(last.game > 1, 'the demo loops');
});

test('the open over is never one already in progress', () => {
  let last = null;
  for (let i = 0; i < 3000; i++) {
    const open = openOver(last);
    const b = nextBall(last);
    const bowled = { game: b.game, innings: b.innings, over: b.over };
    if (!last || overEnded(last)) assert.deepEqual(open, bowled);
    else assert.notDeepEqual(open, bowled);
    last = b;
  }
});

test('prediction points', () => {
  assert.deepEqual([points('0-5', 5), points('6-10', 6), points('11+', 11), points('6-10', 11), points('11+', 0)],
    [10, 10, 10, 3, 0]);
});

test('invented numbers are rejected', () => {
  assert.ok(numbersGrounded('FOUR! 24/1 now', 'FOUR by X. 24/1.'));
  assert.ok(!numbersGrounded('That is his 50!', 'FOUR by X. 24/1.'));
});

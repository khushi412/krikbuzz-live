import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { REFUSAL } from '../src/ai.js';
import { createApp } from '../src/app.js';

let app, base, admin;

before(async () => {
  app = await createApp({ simulator: false, adminEmail: 'admin@test.io', adminPassword: 'admin-pass',
    databaseUrl: process.env.TEST_DATABASE_URL });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://localhost:${app.server.address().port}`;
  admin = (await call('POST', '/api/auth/login', { email: 'admin@test.io', password: 'admin-pass' })).body.token;
});
after(() => app.close());

async function call(method, path, body, token) {
  const res = await fetch(base + path, { method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } });
  return { status: res.status, body: await res.json() };
}
const fan = async (name) => (await call('POST', '/api/auth/signup',
  { email: `${name}-${Date.now()}@test.io`, password: 'secret123', name, role: 'admin' })).body.token;
const simulate = (balls) => call('POST', '/api/matches/demo/simulate', { balls }, admin);

test('health, auth and roles', async () => {
  assert.deepEqual((await call('GET', '/api/health')).body, { status: 'ok' });
  const token = await fan('roles'); // asks for role=admin, must be ignored
  assert.equal((await call('POST', '/api/matches/demo/simulate')).status, 401);
  assert.equal((await call('POST', '/api/matches/demo/simulate', {}, token)).status, 403);
  assert.equal((await simulate(1)).status, 200);
});

test('predictions: no duplicates, locked once the over starts, scored', async () => {
  const token = await fan('predict');
  const { open } = (await call('GET', '/api/matches/demo')).body;
  const pick = { innings: open.innings, over: open.over, bucket: '6-10' };
  const post = (t) => call('POST', '/api/matches/demo/predictions', pick, t);
  const both = await Promise.all([post(token), post(token)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  // bowl until the predicted over has started (predictions have moved on to another one)
  while ((await call('GET', '/api/matches/demo')).body.open.over === pick.over) await simulate(1);
  assert.equal((await post(await fan('late'))).status, 409);
  await simulate(12); // finishes the predicted over
  const { leaderboard } = (await call('GET', '/api/matches/demo/leaderboard')).body;
  assert.ok(leaderboard.some((r) => r.name === 'predict' && [0, 3, 10].includes(r.points)));
});

test('chat is moderated and rate limited', async () => {
  const token = await fan('chat');
  const say = async (text) => (await call('POST', '/api/matches/demo/chat', { text }, token)).status;
  assert.equal(await say('you idiot'), 422);
  for (let i = 0; i < 4; i++) assert.equal(await say('Go Panthers'), 201);
  assert.equal(await say('Go'), 429);
});

test('ask answers from data and refuses the rest', async () => {
  const token = await fan('ask');
  await simulate(30);
  const ask = async (question) => (await call('POST', '/api/matches/demo/ask', { question }, token)).body.answer;
  assert.match(await ask('who is the top scorer?'), /^(Top scorer|No runs)/);
  assert.equal(await ask('who will win?'), REFUSAL);
  assert.equal(await ask('what is the pitch like?'), REFUSAL);
});

test('reconnect replays missed balls in order, then goes live', async () => {
  await simulate(20);
  const got = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=demo&since=5`);
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type === 'ball') got.push(m.seq);
  });
  await new Promise((r) => ws.once('open', r));
  const head = (await simulate(10)).body.seq; // bowled while the replay may still be running
  for (let i = 0; i < 100 && got.at(-1) !== head; i++) await new Promise((r) => setTimeout(r, 50));
  ws.close();
  assert.deepEqual(got, Array.from({ length: head - 5 }, (_, i) => i + 6));
});

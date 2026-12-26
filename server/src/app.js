import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createAsk, createCommentator, createLlm, isAbusive } from './ai.js';
import { openDb } from './db.js';
import { createEngine, HttpError } from './engine.js';
import { createHub } from './hub.js';
import { openOver, toMessage } from './rules.js';

export async function createApp(config) {
  const db = await openDb(config.databaseUrl, config.dataDir);
  // Random per start: tokens expire on restart. Set JWT_SECRET in production.
  const secret = config.jwtSecret || randomBytes(32).toString('hex');
  const llm = createLlm(config.llm ?? {});

  let hub, commentate;
  const engine = createEngine(db, (matchId, ball) => {
    hub.broadcast(matchId, toMessage(matchId, ball));
    commentate(matchId, ball);
  });
  const app = express();
  app.use(express.json({ limit: '10kb' }));
  const server = createServer(app);
  hub = await createHub(server, engine, config.redisUrl);
  commentate = createCommentator({ llm, db, engine, broadcast: hub.broadcast });
  const ask = createAsk({ llm, engine });

  async function addUser(email, password, name, role) {
    const hash = await bcrypt.hash(password, 10);
    return (await db.query(`INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4)
      ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`, [email.toLowerCase(), name, hash, role]))[0];
  }
  // An existing fan account with this email is deliberately not promoted.
  if (config.adminEmail && config.adminPassword) await addUser(config.adminEmail, config.adminPassword, 'Admin', 'admin');

  const session = (user) => ({ token: jwt.sign({ sub: String(user.id) }, secret, { expiresIn: '7d' }), user });

  // The role is read from the database on every request, never from the token or the client.
  const auth = (role) => async (req, res, next) => {
    let id;
    try {
      id = Number(jwt.verify(req.headers.authorization?.replace(/^Bearer /, ''), secret, { algorithms: ['HS256'] }).sub);
    } catch {
      throw new HttpError(401, 'Log in first');
    }
    [req.user] = await db.query('SELECT id, email, name, role FROM users WHERE id=$1', [id]);
    if (!req.user) throw new HttpError(401, 'Log in first');
    if (role && req.user.role !== role) throw new HttpError(403, 'Admins only');
    next();
  };

  const match = express.Router({ mergeParams: true });
  match.use(async (req, res, next) => {
    await engine.requireMatch(req.params.id);
    next();
  });

  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  app.post('/api/auth/signup', async (req, res) => {
    const { email, password, name } = req.body ?? {};
    if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(email) || email.length > 200) throw new HttpError(400, 'A valid email is required');
    if (typeof password !== 'string' || password.length < 6 || password.length > 72) throw new HttpError(400, 'Password must be 6 to 72 characters');
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new HttpError(400, 'Name is required (80 characters at most)');
    const user = await addUser(email, password, name.trim(), 'fan'); // role is never taken from the request
    if (!user) throw new HttpError(409, 'Email already registered');
    res.status(201).json(session(user));
  });

  app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string') throw new HttpError(400, 'Email and password are required');
    const [row] = await db.query('SELECT * FROM users WHERE email=$1', [email.toLowerCase()]);
    if (!row || !(await bcrypt.compare(password, row.password_hash))) throw new HttpError(401, 'Wrong email or password');
    res.json(session({ id: row.id, email: row.email, name: row.name, role: row.role }));
  });

  app.get('/api/matches', async (req, res) => {
    const rows = await db.query('SELECT id, name FROM matches ORDER BY id');
    res.json({ matches: rows.map((m) => ({ ...m, status: 'live' })) });
  });

  match.get('/', async (req, res) => {
    const last = await engine.latest(req.params.id);
    res.json({ id: req.params.id, last: last && toMessage(req.params.id, last), open: openOver(last) });
  });

  match.get('/balls', async (req, res) => {
    const since = Number(req.query.since ?? 0);
    if (!Number.isInteger(since) || since < 0 || since > 2 ** 31 - 1) throw new HttpError(400, 'since must be a sequence number');
    res.json({ balls: await engine.since(req.params.id, since) });
  });

  match.post('/predictions', auth(), async (req, res) => {
    await engine.predict(req.params.id, req.user.id, req.body);
    const { innings, over, bucket } = req.body;
    res.status(201).json({ innings, over, bucket });
  });

  match.get('/leaderboard', async (req, res) => {
    const rows = await db.query(`SELECT u.id AS "userId", u.name, SUM(p.points)::int AS points
      FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id=$1 AND p.points IS NOT NULL
      GROUP BY u.id, u.name ORDER BY points DESC, u.id LIMIT 20`, [req.params.id]);
    res.json({ leaderboard: rows.map((r, i) => ({ ...r, rank: i + 1 })) });
  });

  match.get('/chat', async (req, res) => {
    const rows = await db.query('SELECT id, name, text FROM chat WHERE match_id=$1 ORDER BY id DESC LIMIT 50', [req.params.id]);
    res.json({ messages: rows.reverse() });
  });

  match.post('/chat', auth(), async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 300) throw new HttpError(400, 'Message must be 1 to 300 characters');
    // Sliding window held in the database, so it holds across instances. Blocked messages count too.
    await db.tx(async (q) => {
      await q('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
      const now = Date.now();
      await q('DELETE FROM chat_attempts WHERE user_id=$1 AND at_ms<=$2', [req.user.id, now - 10_000]);
      const [{ used }] = await q('SELECT COUNT(*)::int AS used FROM chat_attempts WHERE user_id=$1', [req.user.id]);
      if (used >= 5) throw new HttpError(429, 'Slow down: 5 messages per 10 seconds');
      await q('INSERT INTO chat_attempts (user_id, at_ms) VALUES ($1,$2)', [req.user.id, now]);
    });
    if (await isAbusive(llm, text)) throw new HttpError(422, 'Message blocked by moderation');
    const [{ id }] = await db.query('INSERT INTO chat (match_id, user_id, name, text) VALUES ($1,$2,$3,$4) RETURNING id',
      [req.params.id, req.user.id, req.user.name, text]);
    const message = { type: 'chat', id, name: req.user.name, text };
    hub.broadcast(req.params.id, message);
    res.status(201).json(message);
  });

  // Requires login: each call may cost a model request.
  match.post('/ask', auth(), async (req, res) => {
    const question = req.body?.question;
    if (typeof question !== 'string' || !question.trim() || question.length > 300) throw new HttpError(400, 'Question must be 1 to 300 characters');
    res.json({ answer: await ask(req.params.id, question) });
  });

  match.get('/summaries', async (req, res) => {
    res.json({ summaries: await db.query(
      'SELECT innings, highlights FROM summaries WHERE match_id=$1 ORDER BY game DESC, innings DESC LIMIT 2', [req.params.id]) });
  });

  match.post('/simulate', auth('admin'), async (req, res) => {
    const count = Math.min(Math.max(Number.parseInt(req.body?.balls, 10) || 1, 1), 60);
    let seq;
    for (let i = 0; i < count; i++) ({ seq } = await engine.bowl(req.params.id));
    res.json({ bowled: count, seq });
  });

  app.use('/api/matches/:id', match);
  app.use('/api', () => { throw new HttpError(404, 'Not found'); });

  const dist = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(dist)) app.use(express.static(dist));

  app.use((err, req, res, next) => {
    const status = err.status ?? 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong' : err.message });
  });

  // One ball at a time: the next is scheduled only after the previous commit.
  let timer, stopped = false;
  const loop = () => {
    timer = setTimeout(async () => {
      try {
        await engine.bowl('demo');
      } catch (e) {
        console.error('simulator', e.message);
      }
      if (!stopped) loop();
    }, config.tickMs ?? 2500);
  };
  if (config.simulator) loop();

  return {
    server,
    async close() {
      stopped = true;
      clearTimeout(timer);
      hub.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await new Promise((r) => setTimeout(r, 100)); // let pending commentary writes finish
      await db.close();
    },
  };
}

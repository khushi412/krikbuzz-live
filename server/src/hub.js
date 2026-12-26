// WebSocket fan-out. Each client has its own promise chain and a cursor: duplicates are dropped and gaps are
// filled from the database, so replay-then-live order holds even if a ball is published during the replay.
import { WebSocketServer } from 'ws';

const CHANNEL = 'krikbuzz';
const MAX_PENDING = 500;

export async function createHub(server, engine, redisUrl) {
  const clients = new Set();
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });

  function deliver(message) {
    for (const client of clients) {
      if (client.matchId === message.matchId) client.push(message);
    }
  }

  let pub, sub;
  if (redisUrl) {
    const { default: Redis } = await import('ioredis');
    pub = new Redis(redisUrl);
    sub = new Redis(redisUrl);
    await sub.subscribe(CHANNEL);
    sub.on('message', (_, raw) => deliver(JSON.parse(raw)));
  }

  wss.on('connection', async (ws, req) => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    const params = new URL(req.url, 'http://x').searchParams;
    const matchId = params.get('matchId');
    let client;
    ws.on('close', () => clients.delete(client));

    const send = (m) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    };
    let cursor = 0;
    let pending = 0;
    let chain;
    const replay = async (before) => {
      for (const ball of await engine.since(matchId, cursor)) {
        if (ball.seq >= before) break;
        send(ball);
        cursor = ball.seq;
      }
    };
    const fail = () => ws.close(1011);
    client = {
      matchId,
      push(message) {
        // A client too far behind is dropped; it reconnects with its last seq.
        if (++pending > MAX_PENDING || ws.bufferedAmount > 1_000_000) return ws.terminate();
        chain = chain.then(async () => {
          pending--;
          if (message.type === 'ball') {
            if (message.seq <= cursor) return;
            if (message.seq > cursor + 1) await replay(message.seq);
            cursor = message.seq;
          }
          send(message);
        }).catch(fail);
      },
    };

    // Register before reading the database so no live ball can slip past the replay.
    let release;
    chain = new Promise((resolve) => { release = resolve; });
    clients.add(client);
    try {
      await engine.requireMatch(matchId);
      const head = (await engine.latest(matchId))?.seq ?? 0;
      const raw = params.get('since');
      // No "since" means live only. A cursor ahead of the server (data reset) is clamped.
      cursor = raw === null ? head : Math.min(Math.max(Number.parseInt(raw, 10) || 0, 0), head);
      await replay(Infinity);
      release();
    } catch {
      clients.delete(client);
      ws.close(1008, 'bad request');
    }
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 30_000);

  return {
    broadcast(matchId, message) {
      const tagged = { ...message, matchId };
      if (pub) pub.publish(CHANNEL, JSON.stringify(tagged)).catch((e) => console.error('redis', e.message));
      else deliver(tagged);
    },
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      pub?.disconnect();
      sub?.disconnect();
    },
  };
}

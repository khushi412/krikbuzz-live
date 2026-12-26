// 50 clients on a running server: every client must get every ball, in order, within 1 s of the first receiver,
// then one client drops, reconnects with its last seq and must miss nothing.
// Usage: node scripts/load50.mjs http://localhost:8080   (Node 22+, no dependencies)
const base = process.argv[2] ?? 'http://localhost:8080';
const url = (since) => `${base.replace(/^http/, 'ws')}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(since) {
  const got = new Map();
  const ws = new WebSocket(url(since));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'ball') got.set(m.seq, performance.now());
  };
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ ws, got });
    ws.onerror = () => reject(new Error('could not connect'));
  });
}

const clients = await Promise.all(Array.from({ length: 50 }, () => connect()));
await sleep(12_000);
const seqs = [...clients[0].got.keys()].slice(1, -1); // skip balls at the edges of the window
let worst = 0, missing = 0;
for (const seq of seqs) {
  const times = clients.map((c) => c.got.get(seq));
  missing += times.filter((t) => t === undefined).length;
  worst = Math.max(worst, Math.max(...times.filter(Boolean)) - Math.min(...times.filter(Boolean)));
}
console.log(`balls checked: ${seqs.length}, missing: ${missing}, worst spread: ${worst.toFixed(0)} ms`);

const first = clients[0];
const lastSeq = Math.max(...first.got.keys());
first.ws.close();
await sleep(8_000);
const back = await connect(lastSeq);
await sleep(4_000);
const replayed = [...back.got.keys()];
const inOrder = replayed.every((s, i) => s === lastSeq + 1 + i);
console.log(`reconnect: ${replayed.length} balls after seq ${lastSeq}, contiguous and in order: ${inOrder}`);

[...clients, back].forEach((c) => c.ws.close());
process.exit(seqs.length && !missing && worst < 1000 && replayed.length && inOrder ? 0 : 1);

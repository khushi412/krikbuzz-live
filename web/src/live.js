import { useEffect, useState } from 'react';

const MATCH = 'demo';
const CACHE_KEY = 'krikbuzz-feed';
const KEEP = 60;

export const store = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
  },
};

export async function api(path, { body, token } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    });
  } catch {
    throw new Error('You seem to be offline');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
  return data;
}

/** One socket for balls, commentary, chat and summaries, resuming from the last seq after any drop. */
export function useLive() {
  const [balls, setBalls] = useState(() => store.get(CACHE_KEY) ?? []);
  const [chat, setChat] = useState([]);
  const [summary, setSummary] = useState(null);
  const [status, setStatus] = useState('connecting');

  useEffect(() => {
    let ws, retry, closed = false, lastSeq = 0, attempt = 0;
    const addBalls = (incoming) => setBalls((old) => {
      const merged = new Map(old.map((b) => [b.seq, b]));
      for (const b of incoming) merged.set(b.seq, b);
      const next = [...merged.values()].sort((a, b) => a.seq - b.seq).slice(-KEEP);
      store.set(CACHE_KEY, next);
      return next;
    });
    const addChat = (incoming) => setChat((old) => {
      const merged = new Map(old.map((m) => [m.id, m]));
      for (const m of incoming) merged.set(m.id, m);
      return [...merged.values()].sort((a, b) => a.id - b.id).slice(-100);
    });

    const connect = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${scheme}://${location.host}/ws?matchId=${MATCH}&since=${lastSeq}`);
      ws.onopen = () => {
        attempt = 0;
        setStatus('live');
        api(`/matches/${MATCH}/chat`).then((d) => addChat(d.messages)).catch(() => {});
      };
      ws.onmessage = (event) => {
        const m = JSON.parse(event.data);
        if (m.type === 'ball') { lastSeq = m.seq; addBalls([m]); }
        else if (m.type === 'commentary') setBalls((old) => old.map((b) => (b.seq === m.seq ? { ...b, commentary: m.text } : b)));
        else if (m.type === 'chat') addChat([m]);
        else if (m.type === 'summary') setSummary(m);
      };
      ws.onclose = () => {
        if (closed) return;
        setStatus('reconnecting');
        retry = setTimeout(connect, Math.min(8000, 500 * 2 ** attempt++) + Math.random() * 500);
      };
    };

    // First load: fetch only the recent tail instead of replaying the whole history over the socket.
    api(`/matches/${MATCH}`)
      .then(async ({ last }) => {
        if (!last) return;
        const { balls: recent } = await api(`/matches/${MATCH}/balls?since=${Math.max(0, last.seq - KEEP)}`);
        lastSeq = recent.at(-1)?.seq ?? 0;
        // drop a cached feed from before a server reset
        setBalls((old) => old.filter((b) => b.seq <= lastSeq));
        addBalls(recent);
      })
      .catch(() => {})
      .finally(() => { if (!closed) connect(); });

    return () => {
      closed = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, []);

  return { balls, chat, summary, status, matchId: MATCH };
}

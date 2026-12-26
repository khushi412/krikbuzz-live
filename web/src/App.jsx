import { useEffect, useRef, useState } from 'react';
import { api, store, useLive } from './live.js';

const TABS = ['Commentary', 'Predict', 'Chat', 'Ask'];
const BUCKETS = ['0-5', '6-10', '11+'];
const TEAMS = { 1: 'Pune Panthers', 2: 'Mumbai Mavericks' };

const mark = (b) => (b.wicket ? 'W' : b.extra === 'wide' ? 'Wd' : b.extra === 'noball' ? 'Nb' : String(b.runs));

/** Same rule as the server: the next over that has not started. The server has the final say. */
function openOver(last) {
  if (!last) return { innings: 1, over: 1 };
  const next = { innings: last.innings === 1 ? 2 : 1, over: 1 };
  if (last.inningsEnd) return next;
  const legal = Number(last.overs.split('.')[0]) * 6 + Number(last.overs.split('.')[1]);
  const upcoming = Math.floor(legal / 6) + 1;
  if (last.over !== upcoming) return { innings: last.innings, over: upcoming };
  return upcoming === 20 ? next : { innings: last.innings, over: upcoming + 1 };
}

export default function App() {
  const { balls, chat, summary, status, matchId } = useLive();
  const [session, setSession] = useState(() => store.get('krikbuzz-session'));
  const [tab, setTab] = useState(TABS[0]);
  const last = balls.at(-1);

  const signIn = (value) => { store.set('krikbuzz-session', value); setSession(value); };
  // An expired token sends the fan back to the login form.
  const call = (path, body) => api(path, { body, token: session?.token }).catch((e) => {
    if (e.status === 401) signIn(null);
    throw e;
  });

  return (
    <main>
      <header>
        <h1>Krikbuzz Live</h1>
        <span role="status" className={`dot ${status}`}>{status === 'live' ? 'Live' : 'Reconnecting…'}</span>
        {session && <button className="link" onClick={() => signIn(null)}>Log out</button>}
      </header>

      <Scoreboard last={last} balls={balls} />
      {summary && (
        <section className="card" aria-label="Innings summary">
          <h2>Innings {summary.innings} summary</h2>
          <p>{summary.text}</p>
          <ul>{summary.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
        </section>
      )}

      <nav aria-label="Sections">
        {TABS.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>
        ))}
      </nav>

      {tab === 'Commentary' && <Feed balls={balls} />}
      {tab !== 'Commentary' && !session && <Login onDone={signIn} />}
      {tab === 'Predict' && <Predict session={session} call={call} matchId={matchId} last={last} />}
      {tab === 'Chat' && <Chat session={session} call={call} matchId={matchId} messages={chat} />}
      {tab === 'Ask' && session && <AskBox call={call} matchId={matchId} />}
    </main>
  );
}

function Scoreboard({ last, balls }) {
  if (!last) return <section className="score"><p>Waiting for the first ball…</p></section>;
  const thisOver = balls.filter((b) => b.game === last.game && b.innings === last.innings && b.over === last.over);
  return (
    <section className="score" aria-label="Scoreboard">
      <h2>{TEAMS[last.innings]}</h2>
      <p className="runs" aria-live="polite">{last.total}/{last.wickets}</p>
      <p>Overs {last.overs} · Run rate {last.runRate.toFixed(2)}{last.target && ` · Target ${last.target}`}</p>
      <p>Last ball: {last.bowler} to {last.batter}</p>
      <ol className="over" aria-label="This over">
        {thisOver.map((b) => <li key={b.seq} className={b.wicket ? 'w' : b.runs >= 4 ? 'big' : ''}>{mark(b)}</li>)}
      </ol>
    </section>
  );
}

function Feed({ balls }) {
  if (!balls.length) return <p className="card">No balls yet.</p>;
  return (
    <ul className="card feed" aria-label="Ball by ball">
      {[...balls].reverse().map((b) => (
        <li key={b.seq}>
          <b>{b.over - 1}.{b.ball}</b>
          <span className="mark">{mark(b)}</span>
          <span>{b.commentary ?? `${b.bowler} to ${b.batter}`}</span>
        </li>
      ))}
    </ul>
  );
}

function Login({ onDone }) {
  const [isNew, setNew] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onDone(await api(`/auth/${isNew ? 'signup' : 'login'}`, { body: Object.fromEntries(new FormData(e.target)) }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>{isNew ? 'Sign up to join in' : 'Log in'}</h2>
      {isNew && <label>Name<input name="name" required maxLength="80" autoComplete="name" /></label>}
      <label>Email<input name="email" type="email" required autoComplete="email" /></label>
      <label>Password<input name="password" type="password" required minLength="6" autoComplete={isNew ? 'new-password' : 'current-password'} /></label>
      {error && <p role="alert" className="error">{error}</p>}
      <button disabled={busy}>{busy ? 'Please wait…' : isNew ? 'Sign up' : 'Log in'}</button>
      <button type="button" className="link" onClick={() => setNew(!isNew)}>
        {isNew ? 'I have an account' : 'Create an account'}
      </button>
    </form>
  );
}

function Predict({ session, call, matchId, last }) {
  const open = openOver(last);
  const key = `${last?.game ?? 1}-${open.innings}-${open.over}`;
  const [picked, setPicked] = useState({});
  const [error, setError] = useState('');
  const [board, setBoard] = useState(null);

  useEffect(() => {
    api(`/matches/${matchId}/leaderboard`).then((d) => setBoard(d.leaderboard)).catch(() => {});
  }, [matchId, last?.over, last?.innings]);

  async function predict(bucket) {
    setError('');
    try {
      await call(`/matches/${matchId}/predictions`, { innings: open.innings, over: open.over, bucket });
      setPicked((p) => ({ ...p, [key]: bucket, latest: { over: open.over, innings: open.innings, bucket } }));
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <>
      {session && (
        <section className="card">
          <h2>Runs in over {open.over}, innings {open.innings}?</h2>
          <div className="row">
            {BUCKETS.map((b) => (
              <button key={b} disabled={!!picked[key]} aria-pressed={picked[key] === b} onClick={() => predict(b)}>{b}</button>
            ))}
          </div>
          {picked.latest && (
            <p role="status">Your last pick: {picked.latest.bucket} for over {picked.latest.over}, innings {picked.latest.innings}. 10 points if right, 3 if one band off.</p>
          )}
          {error && <p role="alert" className="error">{error}</p>}
        </section>
      )}
      <section className="card">
        <h2>Leaderboard</h2>
        {board === null ? <p>Loading…</p> : board.length === 0 ? <p>No scored predictions yet.</p> : (
          <table>
            <thead><tr><th>#</th><th>Fan</th><th>Points</th></tr></thead>
            <tbody>{board.map((r) => <tr key={r.userId}><td>{r.rank}</td><td>{r.name}</td><td>{r.points}</td></tr>)}</tbody>
          </table>
        )}
      </section>
    </>
  );
}

function Chat({ session, call, matchId, messages }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const box = useRef(null);
  useEffect(() => { box.current?.scrollTo(0, box.current.scrollHeight); }, [messages]);

  async function send(e) {
    e.preventDefault();
    setError('');
    try {
      await call(`/matches/${matchId}/chat`, { text });
      setText('');
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <section className="card">
      <ul className="chat" ref={box} role="log" aria-label="Fan chat">
        {messages.length === 0 && <li>No messages yet. Say something.</li>}
        {messages.map((m) => <li key={m.id}><b>{m.name}</b> {m.text}</li>)}
      </ul>
      {session && (
        <form className="row" onSubmit={send}>
          <input aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} maxLength="300" required />
          <button>Send</button>
        </form>
      )}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}

function AskBox({ call, matchId }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;

  async function ask(q) {
    setBusy(true);
    try {
      setAnswer((await call(`/matches/${matchId}/ask`, { question: q })).answer);
    } catch (e) {
      setAnswer(e.message);
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    const rec = new Speech();
    rec.lang = 'en-IN';
    rec.onresult = (e) => {
      const said = e.results[0][0].transcript;
      setQuestion(said);
      ask(said);
    };
    rec.onerror = () => setAnswer('Could not hear that. Try typing.');
    rec.start();
  }

  return (
    <section className="card">
      <h2>Ask the match</h2>
      <form className="row" onSubmit={(e) => { e.preventDefault(); ask(question); }}>
        <input aria-label="Question" placeholder="Who is the top scorer?" value={question}
          onChange={(e) => setQuestion(e.target.value)} maxLength="300" required />
        <button disabled={busy}>Ask</button>
        {Speech && <button type="button" onClick={listen} aria-label="Ask by voice">🎤</button>}
      </form>
      <p role="status">{busy ? 'Checking the scorecard…' : answer}</p>
    </section>
  );
}

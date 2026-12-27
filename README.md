# Krikbuzz Live

Real-time cricket match centre: live scoreboard, predictions, leaderboard, fan chat and "Ask the match".
Node 22 + Express + ws, React (Vite), Postgres, optional Redis and any OpenAI-compatible LLM.

**Live:** https://krikbuzz-live-389z.onrender.com · **Design:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test logins

Demo accounts for evaluation only.

| Role | Email | Password |
|---|---|---|
| Fan | demo-fan@krikbuzz.test | KrikFan-2027 |
| Admin | demo-admin@krikbuzz.test | KrikAdmin-2027 |

## Feature status

| Item | Status |
|---|---|
| M1 Auth and roles | Done, covered by contract tests |
| M2 Sequenced live feed and scoreboard | Done, covered by tests |
| M3 Realtime fan-out and replay | Done; 50-client script passed on the live link |
| M4 Predictions and leaderboard | Done, covered by tests |
| M5 Chat, rate limit, moderation | Done; tests cover the word list and rate limit, not the model |
| M6 AI commentary and "Ask" | Done; falls back to templates and keywords when the model is unavailable or rate limited |
| M7 Responsive UI and states | Done |
| G1 Redis pub/sub across 2 instances | Done, tested locally; the live deployment is one instance |
| G2 Innings summary with 3 highlights | Implemented, no automated test |
| Voice "Ask" and offline scorecard | Implemented, see Bonus |
| Wicket push notifications | Not done |

## Run

See `.env.example` for all settings.

```bash
cd web && npm ci && npm run build
cd ../server && npm ci
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=change-me npm start   # http://localhost:8080
```

Without `DATABASE_URL` it uses PGlite (embedded Postgres) in `server/data`.

| Variable | Purpose |
|---|---|
| DATABASE_URL | Postgres connection string (use this in production) |
| REDIS_URL | Enables pub/sub fan-out across instances |
| SIMULATOR_ENABLED | Set `false` on every instance except one |
| JWT_SECRET | Required in production and identical on all instances |
| ADMIN_EMAIL, ADMIN_PASSWORD | Seeds the admin account |
| LLM_BASE_URL, LLM_API_KEY, LLM_MODEL | e.g. base URL `https://api.groq.com/openai/v1`; take a current model name from the provider |
| TICK_MS | Ball interval, default 2500 (keep at or below 3000) |

Without an LLM, commentary is template text, "Ask" uses keyword matching and moderation uses a word list.

## Deploy

Any host that runs a Docker container with WebSockets works: build the `Dockerfile`, attach a managed
Postgres, set the variables above, health check `/api/health`. Use a plan that does not sleep, or the
demo match stops. `docker compose up --build` starts Postgres, Redis and two app instances
(ports 8080 and 8081).

## Test

```bash
cd server && npm test                              # unit and contract tests
TEST_DATABASE_URL=postgresql://... npm test        # same tests on real Postgres (use an empty database)
node scripts/load50.mjs https://your-live-link     # 50 clients plus reconnect replay
```

## Walkthrough answers

**How does a reconnecting fan get missed balls?** Every ball has a per-match `seq`. The client reconnects
with `/ws?since=<last seq>`. The server registers the socket first, then replays from the database. Live
balls queue behind the replay. Each socket keeps a cursor: a `seq` at or below it is dropped, and a jump
is filled from the database (this also covers lost Redis messages, once the next ball arrives).

**How is the AI stopped from inventing stats?** In "Ask", the model never writes the answer. It may only
pick one intent from a fixed list; code computes the number from stored balls, and everything else is
refused. For commentary and summaries the model gets only the facts, and any output containing a number
that is not in those facts is replaced by a template. This checks digits only: a number spelled as a word
or an invented descriptive detail can get through.

**What breaks first at 100,000 fans?** The fan-out. One Node process serialises and writes every ball to
every socket on one thread. Next is a reconnect storm, since each reconnect queries the database. Fixes,
in order: serialise once per ball instead of once per socket; run many hub instances behind a load
balancer (Redis pub/sub is already in place); keep the recent balls in memory for replay; serve score and
history reads from a CDN or cache; move commentary to one worker with its own queue.

## Assumptions

- Overs in the API are numbered from 1. Only the next over that has not started accepts predictions.
- "3 points for the next one" means a neighbouring bucket.
- The demo keeps the last 10 games, so `since=0` returns those.
- A wide or no-ball counts 1 extra and is not a legal ball. There are no byes, run-outs or free hits.
- Commentary arrives as a separate `"type": "commentary"` message with the ball's `seq`.
- Chat and "Ask" need a login. Reading balls and the socket are public.
- A second instance can serve predictions, chat and `simulate`; only one runs the timer.

## Bonus

- Voice "Ask the match" (microphone button on the Ask tab, tested in Chrome)
- PWA that shows the last scorecard offline

## Not done

Wicket push notifications. Login attempts are not rate limited.

## AI usage log

| Who | What |
|---|---|
| Claude (Anthropic, Claude Code) | Wrote the server, web client, tests, load script, Docker files and documentation from the problem statement |
| Me | Ran the tests and the 50-client check, set up Groq, pushed to GitHub and deployed on Render |

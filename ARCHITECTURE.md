# Architecture

## Diagram

```mermaid
flowchart LR
  Fan[React web client] -- REST --> API[Express API]
  Fan <-- WebSocket --> Hub[WebSocket hub]
  Sim[Ball simulator] --> Engine[Match engine]
  API --> Engine
  Engine --> DB[(Postgres)]
  Engine -- after commit --> Hub
  Engine -- after commit --> AI[Commentary worker]
  AI --> LLM[LLM API]
  AI --> Hub
  API --> LLM
  Hub <-. optional .-> Redis[(Redis pub/sub)]
```

Everything runs in one Node process, which also serves the built web client.

## Data model

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat : writes
  users ||--o{ chat_attempts : "rate limit"
  matches ||--o{ balls : has
  matches ||--o{ predictions : has
  matches ||--o{ chat : has
  matches ||--o{ summaries : has
  users { int id PK
          text email UK
          text name
          text password_hash
          text role }
  matches { text id PK
            text name }
  balls { text match_id PK
          int seq PK
          int game
          int innings
          int over_no
          jsonb data
          text commentary }
  predictions { text match_id PK
                int game PK
                int innings PK
                int over_no PK
                int user_id PK
                text bucket
                int points }
  chat { int id PK
         text match_id
         int user_id
         text name
         text text }
  chat_attempts { int user_id
                  bigint at_ms }
  summaries { text match_id PK
              int game PK
              int innings PK
              jsonb highlights }
```

These relationships are enforced by the application, not by foreign keys.

## A ball, end to end

1. The timer calls `bowl()`, which opens a transaction and locks the match row.
2. The next delivery is computed from the previous one (`rules.js`) and inserted with `seq + 1`.
3. If the over ended, predictions for it are scored in the same transaction.
4. After commit, the hub sends the ball to every socket. Commentary is queued and sent later.

## Reconnect

The client connects with `/ws?since=<last seq>`. The hub registers the socket, replays newer balls from
the database, and queues live ones behind the replay. A per-socket cursor drops duplicates and fills gaps.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| Match row lock for balls and predictions | An over cannot start while a prediction is being saved | Writes for one match are serialised |
| Whole ball stored as JSONB with the score after it | Scoreboard is just the latest row | Harder to query statistics in SQL |
| Replay from the database | Correct after restarts and across instances | Reconnect storms hit the database |
| Model picks an intent, code computes the answer | No invented numbers in "Ask" | Only a fixed set of questions |
| Commentary queue drops old jobs when full | The feed never waits for the model | Some balls get no AI line |
| Template and word-list fallbacks | App works when the model is down or rate limited | Weaker commentary and moderation |
| One instance runs the simulator | No duplicate balls from two timers | That instance is a single point of failure |

## Scaling to 100,000 fans

The single-process fan-out breaks first. Next steps: serialise each ball once, run more hub instances with
Redis pub/sub, keep recent balls in memory for replay, cache read endpoints, and move commentary to its own worker.

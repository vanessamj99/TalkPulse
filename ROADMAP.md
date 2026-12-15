# Roadmap

TalkPulse already runs live rooms: create a session, join with a code or QR, tap anonymous reactions, and read sharded counters back in under a second. The hosted demo uses Next.js on Vercel and Amazon DynamoDB. That is a working public instance, and it is also proprietary cloud lock-in. The work below is the 2027–2028 public-interest plan.

## 2027–2028 Fellowship Roadmap

### 1. Leave the proprietary cloud

Ship a single-command self-hosted deployment: Docker Compose plus SQLite, with Postgres as the same adapter behind a connection string.

What exists now:

- `Dockerfile` and `docker-compose.yml` build and run the Next.js app on a SQLite file. `docker compose up --build` needs no AWS account.
- `lib/storage/` is the repository port. API routes call `getSessionRepository()`.
- `STORAGE_DRIVER=dynamodb` binds the write-sharded engine in `lib/dynamo.ts`.
- `STORAGE_DRIVER=sqlite` binds `lib/storage/sqlite-adapter.ts` (aggregate counters, join codes, sharding).
- `STORAGE_DRIVER=postgres` still fails closed. It does not write to SQLite or DynamoDB.

The adapter must keep aggregate-on-write counters and write sharding. SQLite does that today. Postgres should use the same shape. A room should still feel immediate, and it should still avoid a per-person event log.

### 2. Wipe memory when the room closes

Today, reaction counters carry a 30-day DynamoDB TTL, and room metadata (topic, optional facilitator name, join code, timestamps) stays after **Close room**.

The target is automatic deletion of that room's metadata and counters when the facilitator ends the session, plus a short grace window only if the organizer asks to export the aggregate recap first. Nothing in that export should be a participant list, because the database does not have one.

### 3. Cryptographic anti-censorship and anonymity

Two upgrades, both absent from the code today:

- **Blind-token rate limiting.** Participants fetch unlinkable tokens and spend one per tap. The server can throttle floods without keying a limiter on IP address. This replaces `lib/ratelimit.ts`.
- **Signed Merkle-tree append-only audit logs** for submitted questions. Once rooms accept question text, each question is appended under a signed root the room can recompute. A moderator can hide a question from the projected screen and cannot do so silently: the log still shows that an entry existed.

Reaction taps stay counts. The audit log is for text that moderators might be tempted to delete.

## Explicitly out of scope

- Accounts, profiles, or email capture.
- Selling the hosted service or adding a surveillance SDK to fund it.
- Storing a row per participant.

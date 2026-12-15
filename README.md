# TalkPulse

**Open-source, zero-surveillance live consensus and dissent.**

Real-time feedback and Q&A for town halls, union meetings, classrooms, and community assemblies. No accounts, no tracking cookies, and no vendor lock-in as the destination — the hosted demo still runs on Vercel and DynamoDB while the self-hosted database adapter is built. See [ROADMAP.md](ROADMAP.md).

Licensed under [Apache-2.0](LICENSE). Source: [github.com/vanessamj99/TalkPulse](https://github.com/vanessamj99/TalkPulse).

## The problem

Grassroots organizers, tenant unions, educators, and town halls need a way for a room to show agreement, confusion, and questions while a meeting is happening. The tools people reach for — Slido, Mentimeter, and the rest of the live-polling market — are priced for conferences and built to collect audiences: accounts, emails, cookies, and a vendor that holds the meeting afterward.

A union meeting is not a keynote. A student who taps "confused" should not become a profile. A tenant who disagrees with a landlord's slide should not be identifiable from the software. TalkPulse is the public-infrastructure alternative: a join code, anonymous counters, and an app a community can run itself.

## What a room does

1. A facilitator **creates a room** (topic, optional organizer name, time resolution).
2. Participants **join with a code or QR**. There is no account.
3. They tap reactions. The facilitator sees **live consensus, confusion, and questions**. Closing the room opens an aggregate recap.

| Route | Who | What |
| --- | --- | --- |
| `/` | Facilitator | Open a room, show the join QR |
| `/t/[joinCode]` | Participant | Reaction pad. Stateless. No login |
| `/present/[talkId]` | Facilitator | Live timeline. Start the room, close the room |
| `/present/[talkId]/recap` | Facilitator | Aggregate heatmap for the session |
| `/privacy` | Anyone | What is stored and what is not |

Internal names still say `talk` and `speaker` because those are the stored fields. The interface calls them a room and a facilitator. Renaming the keys would break live sessions, so the schema stays.

## Architecture

The live path is aggregate-on-write counters, not a log of people.

A tap does not insert a row with an identity. `POST /api/react` computes a time bucket from the room clock and issues one DynamoDB `UpdateItem ADD count` on a random shard. The write does its increment with no read-modify-write. Ten shards (`SHARD_COUNT` in `lib/config.ts`) spread a busy room across ten items so one popular moment does not pin a single counter. The facilitator view polls a short time window and **sums the shards**. A full-session recap is the same query without the window.

That is why the chart can move in well under a second while the database still has nothing to join back to a participant. There is no secondary index: the join code is a mapping item (`JOIN#<code>` → room id) read with one `GetItem`.

```
Facilitator  →  POST /api/talks           →  room metadata + join-code item
Participant  →  GET  /api/join/:code      →  topic, status, clock (no identity)
Participant  →  POST /api/react           →  ADD count on a random shard
Facilitator  →  GET  /api/talks/:id/timeline →  sum shards into the live chart
```

API routes call `getSessionRepository()` in [`lib/storage/`](lib/storage/index.ts). With no `STORAGE_DRIVER` set, that is a single-file SQLite database: same sharded counters, no AWS account. `STORAGE_DRIVER=dynamodb` binds [`lib/dynamo.ts`](lib/dynamo.ts) when a live AWS account and table exist. Postgres is not built yet and will not fall through to either store.

Counters carry a 30-day TTL. Room metadata is not deleted on close yet. Both are called out in [PRIVACY.md](PRIVACY.md).

Abuse control on the reaction route is an in-memory token bucket. It may see an IP and then forget it. It does not store that IP with the counts. The replacement is blind tokens ([ROADMAP.md](ROADMAP.md)).

## Privacy

- No accounts.
- No tracking cookies, no `localStorage` identity, no third-party analytics.
- Next.js telemetry is disabled.
- Participants are not rows. Reactions are counts.
- The threat model — workers, students, and whistleblowers — is in [PRIVACY.md](PRIVACY.md). The same notice is on `/privacy`.

## Quickstart

Requirements: Node 22.13+ (for the built-in SQLite module) and npm.

No env file is required. Rooms are stored in `data/talkpulse.sqlite`:

```bash
npm install
npm run dev                   # http://localhost:3000
```

The DynamoDB engine is unchanged. Use it only when the AWS account and table are live: set `STORAGE_DRIVER=dynamodb` and fill in the table variables in [`.env.example`](.env.example). There are no static AWS access keys in the repo.

These commands talk to DynamoDB. Skip them for a normal SQLite room.

Check the table description (the integration creates the table; this script does not):

```bash
npm run create-table
```

Prove the counter loop against the real table — create a room, join it, write reactions, and assert the shard sums match:

```bash
npm run verify
```

A facilitator can also press **Demo mode** on the live view. That drives the same write path on a shortened clock so a room fills in about a minute. The CLI does the same:

```bash
npm run simulate -- <talkId> --duration 75 --intensity 1.2
```

## Self-hosting the web app today

Docker runs the app on SQLite. No AWS account and no `.env` file are required.

```bash
docker compose up --build
```

Open `http://localhost:3000`. The database file lives in the `talkpulse-data` volume (`/data/talkpulse.sqlite`). Set `STORAGE_DRIVER=dynamodb` and supply the table variables only after the AWS account is restored.

## 2027–2028 Fellowship Roadmap

Detailed notes: [ROADMAP.md](ROADMAP.md).

1. **Decouple from proprietary cloud lock-in.** Replace the AWS DynamoDB and Vercel dependency with a single-command self-hosted Docker deployment on SQLite or Postgres. SQLite is in place (`lib/storage/sqlite-adapter.ts`, `docker compose up`). Postgres and retiring the hosted Vercel deploy are the remaining work.
2. **Ephemeral memory.** Wipe room metadata and counters when the session closes, instead of a 30-day counter TTL and metadata that lingers.
3. **Cryptographic anti-censorship and anonymity.** Blind-token rate limiting, plus a signed Merkle-tree append-only audit log so a moderator cannot silently delete a submitted question once question text exists.

## Project layout

```
app/                     Next.js App Router — rooms, join pad, facilitator, /privacy
lib/dynamo.ts            Write-sharded counter engine (do not fork the hot path casually)
lib/storage/             SessionRepository + DynamoDB adapter + SQLite file adapter
lib/ratelimit.ts         In-memory abuse guard (IPs are not persisted)
components/              Privacy badge and public-infrastructure footer
Dockerfile               Self-hosted web container
PRIVACY.md               Threat model
ROADMAP.md               Fellowship milestones
```

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Local app |
| `npm run build` | Production build (telemetry off) |
| `npm run verify` | End-to-end counter proof on DynamoDB |
| `npm run loadtest` | Concurrent writes against one hot bucket; checks shard spread |
| `npm run simulate -- <talkId>` | Scripted demo reactions |

## License

Apache License 2.0. See [LICENSE](LICENSE).

# 💓 TalkPulse — the emotional EKG of a talk

**Live audience-engagement timeline + heatmap for conference talks, built on a single Amazon DynamoDB table.**

During a talk, the audience taps reactions on their phones. The speaker watches a real-time **engagement arc** form; after the talk, a **heatmap** ("the EKG") shows where the talk landed, lost people, or spiked.

> Hackathon: **H0 — Vercel v0 + AWS Databases**. Target track: **Million-Scale Global App (Track 3)**.
> Primary data store: **Amazon DynamoDB** (single-table). Deployed on **Vercel** (Next.js 14).

---

## Why this is interesting for a database track

Audience reactions are a **high-frequency, write-heavy, spiky** workload: a popular talk can produce thousands of taps per second, all landing on the *same talk*. A naive design (store every raw tap, scan to render a chart) creates hot partitions and expensive reads. TalkPulse is built around a DynamoDB data model that makes this workload cheap and horizontally scalable:

- **Aggregate-on-write atomic counters** instead of raw-event storage.
- **Write-sharding** to eliminate hot partitions on popular talks.
- **On-demand billing** to absorb spikes with zero capacity planning.
- **TTL** for zero-ops data cleanup.
- A documented **DynamoDB Streams → Lambda roll-up** path for extreme scale.

The data layer is the centerpiece: see [`lib/dynamo.ts`](lib/dynamo.ts) — one clean, commented function per access pattern.

---

## The single-table design

Everything lives in **one** table, `TalkPulse`:

| Property | Value |
| --- | --- |
| Partition key | `PK` (S) |
| Sort key | `SK` (S) |
| TTL attribute | `ttl` (N, epoch seconds) |
| GSI1 | `GSI1PK` (S) / `GSI1SK` (S) — join-code lookups, projection `ALL` |
| Billing | **PAY_PER_REQUEST** (on-demand) — auto-scales |

### Item shapes

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ TalkPulse (single table)                                                       │
├───────────────────────┬───────────────────────────────┬──────────────────────┤
│ PK                     │ SK                             │ attributes           │
├───────────────────────┼───────────────────────────────┼──────────────────────┤
│ TALK#<talkId>          │ META                           │ title, speaker,      │
│   GSI1PK=JOIN#<code>   │   GSI1SK=TALK#<talkId>         │ status, joinCode,    │
│                        │                                │ startedAt, endedAt,  │
│                        │                                │ bucketMs             │
├───────────────────────┼───────────────────────────────┼──────────────────────┤
│ TALK#<talkId>          │ AGG#<bucket>#<TYPE>#<shard>    │ count (N), ttl (N)   │
│                        │   bucket = floor((now-start)/  │                      │
│                        │           bucketMs), 6-digit   │                      │
│                        │   TYPE  ∈ {MINDBLOWN, AGREE,   │                      │
│                        │           FIRE, CONFUSED,      │                      │
│                        │           LOST, QUESTION}      │                      │
│                        │   shard ∈ 0..9                 │                      │
└───────────────────────┴───────────────────────────────┴──────────────────────┘
```

The **reaction aggregate bucket** is the heart of the design. `bucketIndex` is a
talk-relative time bucket, zero-padded to 6 digits so the sort key sorts
**lexically == chronologically** — which makes a time window a single tight
`SK BETWEEN` range query (no scans, no filters).

### Data flow

```
                 ┌──────────────┐   POST /api/talks            ┌─────────────────────┐
   Speaker  ───▶ │  Create (/)  │ ───────────────────────────▶│  Put TALK#id / META  │
                 └──────────────┘   (also writes GSI1 join)    └─────────────────────┘
                        │ shows QR + join code
                        ▼
                 ┌──────────────────────┐  GET /api/join/:code  ┌──────────────────────┐
  Audience  ───▶ │ Reaction pad         │ ─────────────────────▶│ Query GSI1 JOIN#code │
  (phones)       │ /t/[joinCode]        │                       └──────────────────────┘
                 │  tap 🤯👍🔥😕😵🙋     │  POST /api/react       ┌──────────────────────────────────┐
                 └──────────────────────┘ ─────────────────────▶│ UpdateItem ADD count  (random     │
                        (fire-and-forget,  optimistic UI)        │ shard, ZERO reads on write path)  │
                                                                 └──────────────────────────────────┘
                 ┌──────────────────────┐  GET .../timeline?     ┌──────────────────────────────────┐
  Speaker  ───▶  │ Presenter            │  window=180  (poll 1.5s)│ Query PK=TALK#id,                 │
                 │ /present/[talkId]    │ ─────────────────────▶ │ SK BETWEEN AGG#lo..AGG#hi,        │
                 │  live engagement arc │                        │ sum across shards → timeline      │
                 └──────────────────────┘                        └──────────────────────────────────┘
                        │ End talk (UpdateItem status=ended)
                        ▼
                 ┌──────────────────────┐  GET .../timeline      ┌──────────────────────────────────┐
                 │ Recap heatmap        │  (full range)          │ Query begins_with(SK, AGG#),      │
                 │ /present/.../recap   │ ─────────────────────▶ │ sum across shards → heatmap + EKG │
                 └──────────────────────┘                        └──────────────────────────────────┘
```

---

## Access patterns (each = one function in `lib/dynamo.ts`)

| # | Pattern | DynamoDB operation | Function |
| --- | --- | --- | --- |
| 1 | Create / read talk meta | `PutItem` / `GetItem` on `PK=TALK#id, SK=META` | `createTalk` / `getTalk` |
| 2 | Resolve join code → talk | `Query` **GSI1** `GSI1PK = JOIN#<code>` | `resolveJoinCode` |
| 3 | Record a reaction | `UpdateItem ADD count :1` on `SK=AGG#<bucket>#<type>#<randomShard>` | `recordReaction` |
| 4 | Live timeline (recent window) | `Query PK=TALK#id, SK BETWEEN AGG#lo..AGG#hi#~`, sum shards | `queryTimeline({fromBucket,toBucket})` |
| 5 | Post-talk heatmap (full range) | `Query PK=TALK#id, begins_with(SK, AGG#)`, sum shards | `queryTimeline()` |
| 6 | End a talk | `UpdateItem SET status=ended` | `endTalk` |
| 7 | Auto-expire old data | **TTL** on `ttl` (endedAt + 30 days) | (DynamoDB managed) |

---

## Why this design wins on database craft

**1. Aggregate-on-write with atomic counters.**
Reactions are high-frequency events. Rather than storing every raw tap and
scanning it later (expensive, hot reads, unbounded item counts), we increment a
per-`(bucket, type)` counter with `UpdateItem ADD count :1`. This is an **atomic
counter** — never a read-modify-write — so concurrent taps never lose updates and
the write path needs **zero reads**. Reads stay cheap and bounded: rendering a
chart touches at most `(#buckets × #types × #shards)` small items.

**2. Write-sharding for hot partitions.**
A popular talk would hammer one partition key (`TALK#<id>`) and one logical
counter (`AGG#<bucket>#<type>`). We append a random `shard ∈ 0..9` suffix to the
sort key so concurrent writes for the *same* bucket/type spread across
`SHARD_COUNT` distinct items (and partitions), removing the hot-partition
bottleneck. Reads sum across shards.
**Tradeoff:** more shards = better write distribution but more items to sum on
read. `SHARD_COUNT = 10` balances this for talk-scale traffic; it's a single
constant in [`lib/config.ts`](lib/config.ts).

**3. On-demand billing (PAY_PER_REQUEST).**
A talk starting can take a workload from 0 → thousands of writes/sec in seconds.
On-demand capacity absorbs that spike with no capacity planning, no throttling
config, and no idle cost between talks — a core part of the million-scale story.

**4. TTL for zero-ops cleanup.**
Every aggregate item carries `ttl = endedAt + 30 days`. DynamoDB deletes expired
items automatically at no cost, so the table never accumulates dead talk data.

**5. Time-bucketing via a lexically-sortable sort key.**
Zero-padded `bucketIndex` means a time range is a contiguous `SK BETWEEN` query.
The live presenter only pulls the **recent window** (pattern 4); the recap pulls
the **whole talk** (pattern 5) — both are single-partition `Query`s, never Scans.

### Production scale path (million-scale roadmap)

At extreme scale, summing 10 shards per `(bucket, type)` on every poll still
grows read fan-out. The production path:

- A **DynamoDB Streams**-triggered **Lambda** rolls the sharded counters
  (`AGG#<bucket>#<type>#<shard>`) into an **un-sharded total**
  (`ROLL#<bucket>#<type>`) so live reads hit **one item per (bucket, type)**.
- Real-time transport upgrades from polling to a **WebSocket/SSE** layer
  (e.g. API Gateway WebSockets or Ably/Pusher) fed by the same stream.

Polling + client-side shard summation is the **hackathon-appropriate** transport
(reliable on Vercel serverless, no long-lived connections); the roll-up + socket
layer is the documented next step, not required for the core experience.

---

## Real-time approach

The presenter view **polls** access pattern #4 every 1.5s for the recent window
and re-renders the arc. Audience taps are **fire-and-forget** writes with
optimistic UI (the emoji floats up instantly; the count bumps locally before the
network call resolves). Polling is deliberate: it's reliable on Vercel's
serverless model and avoids long-lived-connection limits. Streams + a WebSocket
layer is the production real-time path (see roadmap above).

---

## App views

| Route | Who | What |
| --- | --- | --- |
| `/` | Speaker | Create a talk → get a join QR, 6-char code, and presenter link |
| `/t/[joinCode]` | Audience | Mobile-first reaction pad, 6 big thumb-friendly buttons, anonymous |
| `/present/[talkId]` | Speaker | Live engagement arc (stacked area), energy + friction readouts, **Demo mode**, **End talk** |
| `/present/[talkId]/recap` | Speaker | Post-talk heatmap (the EKG) with auto-highlighted peak + friction moments |

---

## Getting started

### 0. Prerequisites
- Node 18+ and npm
- An AWS account with DynamoDB access (via the Vercel AWS Databases integration **or** an IAM user)

### 1. Install
```bash
npm install
```

### 2. Connect DynamoDB (credentials are env-only, never hardcoded)

**Preferred — Vercel AWS Databases integration** (also produces the
storage-configuration screenshot required for submission):
1. In your Vercel project, add the **AWS / DynamoDB** integration and connect your AWS account.
2. Pull the resulting env vars locally:
   ```bash
   vercel env pull .env.local
   ```

**Fallback — IAM user:** copy `.env.example` to `.env.local` and fill in:
```bash
cp .env.example .env.local
# AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, DYNAMODB_TABLE=TalkPulse
```
The IAM user needs `CreateTable`, `UpdateTimeToLive`, `Describe*`, `GetItem`,
`PutItem`, `UpdateItem`, and `Query` on the `TalkPulse` table and its index.

### 3. Provision the table (idempotent)
```bash
npm run create-table
```
Creates `TalkPulse` (PK/SK, GSI1, TTL on `ttl`, PAY_PER_REQUEST). Safe to re-run.

### 4. Prove the core loop against real DynamoDB
```bash
npm run verify
```
Creates a talk, resolves its join code via GSI1, fires 50 reactions across
random shards, queries the timeline, and **asserts the shard-summed totals match
what was fired** — proving the data layer before any UI.

### 5. Run the app
```bash
npm run dev
# open http://localhost:3000
```

### 6. Drive a demo arc
Either click **Demo mode** on the presenter view, or run the CLI simulator:
```bash
npm run simulate -- <talkId> --duration 75 --intensity 1.2
# or against a deployed instance, through the API:
npm run simulate -- <talkId> --url https://your-app.vercel.app
```
The simulator follows a scripted curve (early ramp → 🤯 spike at the "key
moment" → 😕/😵 dip during a "hard section" → 🔥 finale) on an **accelerated
clock** so a full arc forms in ~75s — perfect for a sub-3-minute submission
video. Use a small `bucketMs` (2–5s) for demos so the chart gains resolution
quickly; larger buckets (e.g. 10s) are appropriate for real talks.

---

## Deploy to Vercel
```bash
vercel            # link/deploy
# set the same env vars in the Vercel project (or via the AWS integration):
#   AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, DYNAMODB_TABLE
vercel --prod
```

---

## Project structure
```
lib/
  dynamo.ts          ← THE CENTERPIECE: single-table data layer, one fn per access pattern
  config.ts          ← reaction types, SHARD_COUNT, bucket math, id/code generators
  sim.ts             ← shared scripted demo curve (Demo mode + CLI simulator)
scripts/
  create-table.ts    ← idempotent table provisioning (PK/SK, GSI1, TTL, on-demand)
  verify.ts          ← end-to-end core-loop proof against real DynamoDB
  simulate.ts        ← demo reaction simulator (accelerated clock)
app/
  page.tsx                         ← create talk (/)
  t/[joinCode]/page.tsx            ← audience reaction pad
  present/[talkId]/page.tsx        ← presenter live arc
  present/[talkId]/recap/page.tsx  ← post-talk heatmap (EKG)
  api/
    talks/route.ts                 ← create talk
    talks/[talkId]/route.ts        ← read meta
    talks/[talkId]/end/route.ts    ← end talk
    talks/[talkId]/timeline/route.ts ← timeline (windowed live + full recap)
    join/[joinCode]/route.ts       ← resolve join code (GSI1)
    react/route.ts                 ← record reaction (atomic ADD)
```

## Tech stack
Next.js 14 (App Router) · TypeScript · Tailwind CSS · Recharts · qrcode.react ·
`@aws-sdk/client-dynamodb` + `@aws-sdk/lib-dynamodb` (DocumentClient) · Vercel.

## Guardrails honored
- AWS credentials come **only** from env (SDK default provider chain) — no hardcoded secrets.
- Every reaction write is an atomic `ADD` — **no read-modify-write counters**.
- Audience pad is mobile-first; audience is anonymous (no accounts/auth).
- `lib/dynamo.ts` is kept clean and commented — deliberate data modeling first.

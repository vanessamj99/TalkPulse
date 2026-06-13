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

Everything lives in **one** table (provisioned by the Vercel AWS Databases
integration; its name and key-attribute names are injected via env):

| Property | Value |
| --- | --- |
| Partition key | attr named by `DYNAMODB_TABLE_PARTITION_KEY` (S) — referred to as `<pk>` below |
| Sort key | attr named by `DYNAMODB_TABLE_SORT_KEY` (S) — referred to as `<sk>` below |
| TTL attribute | `ttl` (N, epoch seconds) |
| Secondary index | **none** — join-code lookups use a single-table mapping item (see below) |
| Billing | **PAY_PER_REQUEST** (on-demand) — auto-scales |
| Auth | role-based **Vercel OIDC** (`AWS_ROLE_ARN`) — no static access keys |

> The key **value** scheme (`TALK#<id>`, `META`, `AGG#…`, `JOIN#<code>`) is
> ours; only the key **attribute names** come from env, so the same code works
> whatever the integration named the keys.

### Item shapes

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ TalkPulse (single table)        <pk> / <sk> = env-named key attributes         │
├───────────────────────┬───────────────────────────────┬──────────────────────┤
│ <pk>                   │ <sk>                           │ attributes           │
├───────────────────────┼───────────────────────────────┼──────────────────────┤
│ TALK#<talkId>          │ META                           │ title, speaker,      │
│                        │                                │ status, joinCode,    │
│                        │                                │ startedAt, endedAt,  │
│                        │                                │ bucketMs             │
├───────────────────────┼───────────────────────────────┼──────────────────────┤
│ JOIN#<joinCode>        │ JOIN                           │ talkId               │
│   (join-code mapping — replaces a GSI; resolved with a single GetItem)        │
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
                 ┌──────────────┐   POST /api/talks            ┌──────────────────────────────┐
   Speaker  ───▶ │  Create (/)  │ ───────────────────────────▶│ Put TALK#id/META +           │
                 └──────────────┘   (2 writes, in parallel)    │ Put JOIN#code/JOIN {talkId}  │
                        │ shows QR + join code                 └──────────────────────────────┘
                        ▼
                 ┌──────────────────────┐  GET /api/join/:code  ┌──────────────────────────┐
  Audience  ───▶ │ Reaction pad         │ ─────────────────────▶│ GetItem JOIN#code/JOIN → │
  (phones)       │ /t/[joinCode]        │                       │ talkId → GetItem META    │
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
| 1 | Create / read talk meta | `PutItem` (meta + join mapping) / `GetItem` on `<pk>=TALK#id, <sk>=META` | `createTalk` / `getTalk` |
| 2 | Resolve join code → talk | `GetItem` on `<pk>=JOIN#<code>, <sk>=JOIN` → `talkId`, then `getTalk` | `resolveJoinCode` |
| 3 | Record a reaction | `UpdateItem ADD count :1` on `<sk>=AGG#<bucket>#<type>#<randomShard>` | `recordReaction` |
| 4 | Live timeline (recent window) | `Query <pk>=TALK#id, <sk> BETWEEN AGG#lo..AGG#hi#~`, sum shards | `queryTimeline({fromBucket,toBucket})` |
| 5 | Post-talk heatmap (full range) | `Query <pk>=TALK#id, begins_with(<sk>, AGG#)`, sum shards | `queryTimeline()` |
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
Zero-padded `bucketIndex` means a time range is a contiguous `<sk> BETWEEN`
query. The live presenter only pulls the **recent window** (pattern 4); the
recap pulls the **whole talk** (pattern 5) — both are single-partition
`Query`s, never Scans.

**6. Single-table join lookups (no secondary index needed).**
The join code → talk lookup is served by a tiny mapping item
(`<pk>=JOIN#<code>, <sk>=JOIN → talkId`) resolved with a single `GetItem`,
rather than a GSI. This keeps the design to one table with **no index to
provision or pay for**, and a point `GetItem` is cheaper and lower-latency than
a GSI `Query`. `createTalk` writes the meta and mapping items together (two
parallel `PutItem`s); the small write-amplification is well worth removing the
index.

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

### Proven at load (not just claimed)

`npm run loadtest` exercises the worst case — thousands of concurrent writes to a
**single hot counter** (one time bucket, one reaction type) — against real
DynamoDB, then reads the raw per-shard counts back. A representative run
(5,000 writes, concurrency 64, from a single laptop):

```
WRITE PHASE
  wrote        : 4998/5000
  throughput   : ~1040 writes/sec     (client-bound; not a DynamoDB ceiling)
  latency      : p50=18ms p95=302ms p99=638ms

SHARD DISTRIBUTION (read back from DynamoDB)   bucket 0, FIRE, across 10 shards
  shard 0..9 : 495 466 467 506 500 558 518 481 491 516
  ideal/shard=499.8  min=466 max=558  spread(CV)=5.2%  ✓ evenly distributed
  → without sharding these 4998 writes hit ONE item/partition; sharding makes it 10.

READ PHASE (one Query sums all shards)
  read latency : 13 ms
  correctness  : ✓ summed(4998) == wrote(4998)
```

So the hot-counter writes spread evenly (~5% variance) across all shards, and a
single bounded `Query` reconstructs the exact total in ~13ms. The ~1k/sec
throughput is the single Node client's limit, not DynamoDB's — on-demand
capacity scales the table far beyond this.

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
- A Vercel project with the **AWS Databases (DynamoDB)** integration connected
  (role-based OIDC auth — no static access keys)

### 1. Install
```bash
npm install
```

### 2. Connect DynamoDB (credentials are env-only, never hardcoded)

This project uses the **Vercel AWS Databases integration** with **role-based
OIDC auth** — there are no static access keys. The SDK assumes `AWS_ROLE_ARN`
via `awsCredentialsProvider` from `@vercel/functions`, which works on Vercel and
locally using a short-lived `VERCEL_OIDC_TOKEN`.

1. In your Vercel project, connect the **AWS / DynamoDB** integration (this also
   provisions the table and produces the storage-configuration screenshot
   required for submission).
2. Pull the env vars locally:
   ```bash
   vercel env pull .env.local
   ```
   This writes `AWS_REGION`, `AWS_ROLE_ARN`, `AWS_ACCOUNT_ID`,
   `AWS_RESOURCE_ARN`, `DYNAMODB_TABLE_NAME`, `DYNAMODB_TABLE_PARTITION_KEY`,
   `DYNAMODB_TABLE_SORT_KEY`, and a `VERCEL_OIDC_TOKEN`. See `.env.example`.

> The OIDC token is short-lived (~12h). If local AWS calls start returning auth
> errors, re-run `vercel env pull .env.local` to refresh it (or use
> `vercel dev`, which manages it for you — see step 5).

### 3. Verify the (pre-provisioned) table
```bash
npm run create-table
```
The table is created by the integration, so this is **describe-only** (the OIDC
role typically can't create tables). It prints the table's key schema, billing
mode, and TTL status, and warns if your env key-attribute names don't match the
real schema.

### 4. Prove the core loop against real DynamoDB
```bash
npm run verify
```
Creates a talk, resolves its join code via the mapping item, fires 50 reactions
across random shards, queries the timeline, and **asserts the shard-summed
totals match what was fired** — proving the data layer before any UI. (Needs a
fresh `VERCEL_OIDC_TOKEN` in `.env.local`.)

### 5. Run the app

Use **`vercel dev`** for the smoothest local OIDC experience — it injects and
refreshes the `VERCEL_OIDC_TOKEN` automatically:
```bash
vercel dev
# open http://localhost:3000
```
Plain `npm run dev` also works **as long as `.env.local` has a current
`VERCEL_OIDC_TOKEN`** (Next.js loads `.env.local` automatically); just re-pull
when the token expires:
```bash
npm run dev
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
vercel --prod
```
The AWS Databases integration supplies all env vars (`AWS_ROLE_ARN`,
`DYNAMODB_TABLE_NAME`, key-attribute names, …) and the OIDC token to the
deployment automatically — nothing to configure by hand.

---

## Project structure
```
lib/
  dynamo.ts          ← THE CENTERPIECE: single-table data layer, one fn per access pattern
  config.ts          ← reaction types, SHARD_COUNT, bucket math, id/code generators
  sim.ts             ← shared scripted demo curve (Demo mode + CLI simulator)
scripts/
  create-table.ts    ← describe-only check of the pre-provisioned table
  verify.ts          ← end-to-end core-loop proof against real DynamoDB
  loadtest.ts        ← concurrency + write-sharding proof (throughput, even shards, bounded reads)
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
    join/[joinCode]/route.ts       ← resolve join code (JOIN# mapping item)
    react/route.ts                 ← record reaction (atomic ADD)
```

## Tech stack
Next.js 14 (App Router) · TypeScript · Tailwind CSS · Recharts · qrcode.react ·
`@aws-sdk/client-dynamodb` + `@aws-sdk/lib-dynamodb` (DocumentClient) ·
`@vercel/functions` (OIDC role assumption) · Vercel.

## Abuse protection

The anonymous `/api/react` endpoint has a best-effort **token-bucket rate
limiter** per client IP (`lib/ratelimit.ts`), tunable via env:

```
REACTION_RATE_BURST=80     # max burst per IP
REACTION_RATE_PER_SEC=40   # sustained allowed rate per IP
```

These defaults let a human (or Demo mode) tap at tens/sec while throttling a
spam loop down to the refill rate; `429`s are safe because audience writes are
fire-and-forget with optimistic UI. **Tradeoff:** the bucket state is
per-lambda-instance (in memory), so it's a first line of defense, not a global
guarantee. The production path is a distributed limiter (Upstash Redis or a
DynamoDB atomic-counter bucket keyed by IP+window) so limits hold across all
serverless instances.

## Guardrails honored
- AWS auth is **role-based OIDC** (`AWS_ROLE_ARN` via `@vercel/functions`) — no static keys, no hardcoded secrets.
- Every reaction write is an atomic `ADD` — **no read-modify-write counters**.
- Write-sharding is **load-tested**, not just asserted (`npm run loadtest`).
- Anonymous reaction endpoint is rate-limited (best-effort) against spam.
- Audience pad is mobile-first; audience is anonymous (no accounts/auth).
- `lib/dynamo.ts` is kept clean and commented — deliberate data modeling first.

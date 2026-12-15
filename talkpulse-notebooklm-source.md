# TalkPulse: Write-Sharded Counters and Rate Limiting on Amazon DynamoDB

> A first-person technical source document describing a real project, written so it can
> be narrated as a podcast and used to prepare for a system-design / backend interview.
> Everything below reflects the actual implementation.

---

## 1. What the project is (the context for the design)

TalkPulse is a real-time audience-engagement tool for live talks — "the emotional EKG of
a talk." During a presentation, the audience taps emoji reactions on their phones (six
types: mind-blown, agree, fire, confused, lost, question). The speaker watches a live
engagement chart form in real time, and after the talk gets a heatmap showing where the
talk landed and where it lost the room.

The interesting backend problem is the **write path for reactions**. During a popular
talk, thousands of people can tap the *same* reaction in the *same* few-second window.
That is the classic "hot key / hot partition" problem in a distributed database. The two
techniques this document focuses on are how I solved that with **write-sharded atomic
counters**, and how I protected the endpoint with a **token-bucket rate limiter**.

The whole system runs on a single Amazon DynamoDB table, on-demand capacity, deployed as
serverless functions on Vercel, authenticated to AWS with role-based OIDC (no static
access keys).

---

## 2. The data model (single-table design)

Everything lives in one DynamoDB table, distinguished by the value of the partition key
(PK) and sort key (SK). There are three item types:

- **Talk metadata**: PK = `TALK#<talkId>`, SK = `META`. Holds title, speaker, status
  (lobby / live / ended), join code, start time, and the bucket width.
- **Join-code mapping**: PK = `JOIN#<joinCode>`, SK = `JOIN`. Maps a short human-typable
  code to a talk ID. This replaces a secondary index — it's just another item.
- **Reaction aggregate counter (the core idea)**: PK = `TALK#<talkId>`,
  SK = `AGG#<bucketIndex>#<reactionType>#<shard>`. Holds an integer `count` and a `ttl`.

A "bucket" is a fixed time slice of the talk (for example 10 seconds). Each reaction is
assigned to a bucket based on how long after the start it arrived:
`bucketIndex = floor((now - startedAt) / bucketMs)`. The bucket index is zero-padded to
six digits so that lexicographic sort order equals numeric order, which lets me do
range queries over time with a `BETWEEN` on the sort key.

---

## 3. The hot-partition problem (why sharding is needed)

DynamoDB spreads a table's data across many physical partitions living on many servers.
It decides which partition an item goes to by **hashing the partition key**. That hashing
only spreads load if the keys are *different*.

DynamoDB has a hard per-partition limit: a single physical partition can sustain only
about **1,000 write units per second** (and about 3,000 read units per second). If you
exceed that on one partition you get throttling errors, no matter how much total capacity
the table has.

Now consider the naive design: one counter item per (bucket, reaction type). During a
viral moment, every person tapping "fire" in the same 10-second window increments the
**same** item, which has the **same** partition key, which hashes to the **same**
partition on **one** server. That one partition becomes a bottleneck and starts
throttling. Adding capacity to the table does not help, because the ceiling is per
partition, not per table.

It's worth noting DynamoDB has "adaptive capacity" and "split for heat," which can
automatically give a hot partition more throughput or split it. But those features cannot
exceed the single-item / single-partition-key ceiling, and they react over time. For a
known, structurally hot key like a live counter, you design around it explicitly.

---

## 4. The solution: write-sharded atomic counters

Instead of one counter per (bucket, reaction type), I split each logical counter into
**N physical counters** using a shard suffix. In this project N is a constant called
`SHARD_COUNT`, set to **10**.

So the logical counter for "fire reactions in bucket 0" is physically stored as ten
separate items:

```
AGG#000000#FIRE#0
AGG#000000#FIRE#1
...
AGG#000000#FIRE#9
```

### The write path

When a reaction comes in, the server:

1. Picks a shard at random: `shard = floor(random() * 10)`.
2. Issues a single DynamoDB `UpdateItem` with an atomic `ADD count :1` on that one
   sharded item. It also stamps a 30-day TTL once, using `if_not_exists`, so old data
   auto-expires and the TTL isn't rewritten on every increment.

Two properties make this fast and correct:

- **It is a pure atomic add, never a read-modify-write.** The server does not read the
  current value, add one, and write it back (which would have a race condition). It tells
  DynamoDB "increase this attribute by 1," and DynamoDB serializes concurrent adds on the
  item with no lost updates.
- **It needs zero reads on the hot path.** The bucket index is computed from the start
  time and bucket width that the client already has, so recording a reaction is a single
  network round trip.

The key insight about sharding and routing: **my application never chooses a server.** By
appending a random suffix, I give DynamoDB ten *different* partition-key-adjacent values,
which hash to (likely) different partitions on different servers. The database's own
hashing does the spreading. I'm just making the keys diverse enough for that hashing to
work. It's like mailing ten letters to ten addresses instead of stacking ten letters in
one mailbox — I don't drive them to the post office, I just address them differently.

### Random vs. calculated shard suffix

There are two standard ways to choose the shard:

- **Random suffix** (what I use): simplest, gives perfectly even write distribution. The
  cost is you can't read one specific item directly — you must read all shards. That's
  fine here because I always want the *aggregate* count, never a single shard.
- **Calculated suffix**: derive the shard from some attribute you already query on (for
  example hash of an order ID, modulo N). This lets you read one specific item without
  scanning all shards, while still spreading writes. Use this when you need targeted
  single-item reads.

### Sizing the shard count

The rule of thumb from AWS: number of shards ≈ peak writes per second for the hot key,
divided by the 1,000-writes-per-second partition limit. To support 20,000 writes/sec on
one logical key you'd want at least 20 shards. I chose 10 because it comfortably covers
talk-scale traffic while keeping reads cheap. The trade-off below is why you don't just
pick a huge number.

---

## 5. The read path: scatter-gather (fan-in)

Because writes were spread across ten items, reads must gather them back and sum. To get
the total "fire" count for a bucket, the server reads all ten `AGG#...#FIRE#0..9` items
and adds them up.

In practice this is a single DynamoDB `Query` on the talk's partition key, with a sort-key
range covering the buckets of interest (a recent window for the live view, or the whole
range for the post-talk heatmap). The query returns all the sharded items, and the
application folds them into one number per (bucket, reaction type). The query paginates
with `LastEvaluatedKey` because a single response page is capped at 1 MB.

### The central trade-off

**Sharding makes writes cheaper but reads more expensive.** With 10 shards and 6 reaction
types, a window of B buckets returns up to B × 6 × 10 items instead of B × 6 — a 10×
read multiplier. That's the price of avoiding the hot partition. At talk scale the reads
are cheap, which is exactly why 10 shards is the right balance: more shards would spread
writes even better but multiply read fan-out further for no real benefit.

---

## 6. Proving it works: the load test

To make the sharding benefit measurable instead of just asserted, I wrote a load test
that hammers the data layer directly (bypassing HTTP and the rate limiter, so it measures
the DynamoDB design itself). It does three things:

1. **Engineers the worst case.** It creates a talk with a roughly one-year bucket width so
   that *every* write lands in bucket 0. With a single reaction type, that means every
   write targets one logical counter — the worst possible hot key.

2. **Drives a concurrent burst.** A fixed pool of worker "threads" (cooperative async
   workers, default 64) drains a shared counter of N writes (default 5,000), each doing
   the real atomic-add write. It records per-write latency and computes throughput and
   p50 / p95 / p99 latency.

3. **Proves even distribution and correctness.** It then reads the *raw* per-shard counts
   back (without summing) and computes the spread across the ten shards using the
   **coefficient of variation** — standard deviation divided by the mean, as a percent.
   A perfectly even split is 0%. The test flags success when it's under 10%. Coefficient
   of variation is the right metric because it's scale-invariant: it measures evenness
   regardless of how many writes you threw. Finally it does a normal sum-the-shards read
   and asserts the summed total exactly equals the number of successful writes — proving
   the fan-in loses nothing. It exits non-zero on any mismatch, so it's a real pass/fail.

The headline takeaway: those N writes that would have hit one item / one partition are
now spread evenly across ten, and reconstructing the exact total from the shards is
lossless.

---

## 7. Rate limiting: protecting the write endpoint

The reaction endpoint is anonymous and fire-and-forget, which makes it a target for
abuse — a script could hammer thousands of writes per second to inflate the counts. I put
a **token-bucket rate limiter** in front of it.

### The token-bucket algorithm

The mental model: each client has a bucket that holds up to `capacity` tokens. Every
request spends one token. Tokens refill continuously at a steady `refillPerSec` rate, up
to the capacity cap. If the bucket is empty, the request is denied.

The two knobs are the whole point of token bucket:

- **Capacity** = the maximum *burst* allowed in an instant. In my config this is 80.
- **Refill rate** = the *sustained* rate once the burst is spent. In my config this is 40
  per second.

This is why token bucket is the default for user-facing APIs: it cleanly separates burst
from sustained rate. A real human enthusiastically tapping, or the app's demo mode,
bursts at tens per second and stays under the limit. A spam loop blows through the 80-token
burst and then gets throttled down to the sustained 40/sec.

### Implementation details

- The refill is computed **lazily**, not with a background timer. On each request the
  limiter adds `elapsedSeconds × refillRate` tokens (capped at capacity) since the last
  request, then tries to spend one. This is O(1) and needs no scheduler.
- Each identity gets its own bucket, keyed by client IP, namespaced per endpoint
  (for example `react:<ip>`). The IP comes from the `x-forwarded-for` header because the
  app runs behind a proxy.
- The limiter runs **first**, before parsing the body or touching DynamoDB, so rejecting
  spam is cheap.
- A denied request returns HTTP **429 Too Many Requests** with a `Retry-After` header.
  This is safe here specifically because reaction writes are fire-and-forget with
  optimistic UI — a dropped spam write never breaks the experience.
- There's an opportunistic cleanup sweep (at most every 30 seconds) that evicts buckets
  idle for over a minute, so the map can't grow unbounded across many IPs.

### The honest limitation

The bucket state lives **in the memory of a single serverless instance**, so the limit is
**per-instance, not global**. With several warm instances, a determined attacker could get
roughly N times the limit, and a cold start resets the bucket. That's an acceptable
first line of defense for this project, but the production-grade fix is a **distributed
limiter backed by a shared store** — for example Redis with an atomic Lua script doing the
read-modify-write of the token count in one operation, or a DynamoDB atomic-counter item
keyed by IP and time window (which would reuse the exact same atomic-`ADD` primitive the
rest of the app is built on). Notably, this is how Stripe does it: a token bucket in Redis
via an atomic Lua script, designed to "fail open" if Redis is unavailable so the limiter
can never take down the API.

### Other rate-limiting algorithms (for interview comparison)

- **Fixed window**: count requests per clock interval. Simplest, but has a boundary
  exploit — a client can do a full window's worth at the end of one window and again at
  the start of the next, effectively doubling the rate.
- **Sliding window log**: store every request timestamp for exact accuracy, at O(n)
  memory. Precise but memory-heavy.
- **Sliding window counter**: approximate the log with two fixed-window counters at O(1)
  memory; a good general-purpose default for large APIs.
- **Leaky bucket**: forces a perfectly smooth output rate by draining a queue at a fixed
  rate; used to protect a fragile fixed-throughput downstream rather than to allow bursts.
- **Token bucket** (mine): best when you want to allow bursts up to a cap but enforce a
  sustained average — the typical shape of real user traffic.

---

## 8. How sharding relates to consistent hashing (the layer underneath)

My application-level sharding works *because* DynamoDB distributes partitions using
consistent hashing under the hood. Worth knowing for interviews:

- **Consistent hashing** maps both keys and nodes onto a circular hash space ("ring"). A
  key is owned by the next node clockwise. When a node is added or removed, only about
  1/N of the keys move, instead of nearly all of them as with naive `hash % N`.
- **Virtual nodes** place each physical server at many points on the ring, which evens out
  the distribution and spreads a failed node's load across many successors rather than
  dumping it all on one neighbor.
- DynamoDB partitions are replicated (typically three replicas across three Availability
  Zones). Modern DynamoDB elects a leader per partition using Multi-Paxos; writes go to
  the leader, which logs durably and replicates to a quorum before acknowledging.

So when people ask "how does the database pick the server," the answer is: it hashes the
partition key to a point on the ring, looks up which partition owns that range, and routes
to that partition's leader replica. My code never names a server — it only shapes keys.

---

## 9. Interview soundbites (the lines to be able to say confidently)

- "A hot key concentrates writes on one partition, and DynamoDB caps a partition at about
  1,000 writes per second. So I write-shard the counter: a random suffix fans one logical
  counter across ten items, sized roughly as peak-writes divided by 1,000. Reads
  scatter-gather and sum. The trade-off is cheaper writes for a constant-factor more
  expensive reads."

- "The write is a pure atomic ADD, never a read-modify-write, so there's no race and no
  read on the hot path. I proved the design with a load test that forces every write onto
  one logical counter, then shows the per-shard spread has a coefficient of variation
  under 10% and that summing the shards reproduces the exact write count."

- "Token bucket decouples burst capacity from sustained refill rate, which matches real
  traffic better than fixed or sliding windows. My limiter is per-instance in-memory,
  which is fine as a first line of defense; the production version moves the bucket to
  Redis with an atomic Lua script and fails open if Redis is down."

- "Consistent hashing is why resharding is cheap: only about 1/N keys remap when the
  cluster changes, versus nearly all of them with modulo hashing. Virtual nodes keep the
  distribution even."

---

## 10. Key numbers to remember

- Shard count: **10**.
- DynamoDB per-partition limits: **~1,000 writes/sec**, **~3,000 reads/sec**.
- Rate limiter: burst capacity **80**, sustained **40/sec**, response **HTTP 429**.
- TTL on reaction items: **30 days**.
- Load-test defaults: **5,000** writes, concurrency **64**, evenness threshold **CV < 10%**.
- DynamoDB query page cap: **1 MB** (hence pagination on reads).

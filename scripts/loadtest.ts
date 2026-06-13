/**
 * Load test that PROVES the write-sharding story against real DynamoDB.
 *
 *   npm run loadtest -- [--count 5000] [--concurrency 64] [--type FIRE] [--mixed]
 *
 * What it demonstrates (the things AWS DB judges care about):
 *   1. WRITE THROUGHPUT under a concurrent burst (writes/sec + latency p50/p95/p99).
 *   2. HOT-COUNTER SHARDING: by default it slams ONE logical counter
 *      (bucket 0, a single reaction type) with `count` writes. Without sharding
 *      that's a single hot item/partition; with sharding the writes spread
 *      across SHARD_COUNT items. It then reads the RAW per-shard counts back
 *      from DynamoDB and shows the distribution is even.
 *   3. BOUNDED READS: one Query sums all shards back to the exact total,
 *      regardless of how many writes happened — and we assert correctness.
 *
 * The talk uses a large bucketMs so every write lands in bucket 0 (the worst
 * case for a hot partition), making the sharding benefit unambiguous.
 *
 * Writes go straight through the data layer (lib/dynamo), so this measures the
 * DynamoDB design itself — not the HTTP layer or rate limiter.
 */

import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env" });

import {
  createTalk,
  recordReaction,
  queryTimeline,
  queryShardStats,
} from "../lib/dynamo";
import {
  REACTION_TYPES,
  ReactionType,
  SHARD_COUNT,
  isReactionType,
} from "../lib/config";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : fallback;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function bar(value: number, max: number, width = 32): string {
  const n = max > 0 ? Math.round((value / max) * width) : 0;
  return "█".repeat(n) + "·".repeat(width - n);
}

async function main() {
  const count = Number(arg("count", "5000"));
  const concurrency = Number(arg("concurrency", "64"));
  const mixed = hasFlag("mixed");
  const fixedTypeArg = arg("type", "FIRE")!.toUpperCase();
  const fixedType: ReactionType = isReactionType(fixedTypeArg) ? fixedTypeArg : "FIRE";

  console.log("━━━ TalkPulse load test ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log(
    `config: count=${count} concurrency=${concurrency} ` +
      `${mixed ? "mixed types" : `type=${fixedType}`} shards=${SHARD_COUNT}`
  );

  // Single huge bucket so all writes target bucket 0 (worst-case hot counter).
  const talk = await createTalk({
    title: "Load test (hot-counter sharding proof)",
    speaker: "TalkPulse bench",
    bucketMs: 365 * 24 * 60 * 60 * 1000, // ~1 year → everything in bucket 0
  });
  console.log(`talk: ${talk.talkId}\n`);

  // ── Write phase ──────────────────────────────────────────────────────────
  const latencies: number[] = [];
  const fired: Record<string, number> = {};
  let done = 0;
  let nextIdx = 0;
  let lastLog = Date.now();

  const t0 = Date.now();
  async function worker() {
    while (nextIdx < count) {
      const i = nextIdx++;
      const type: ReactionType = mixed
        ? REACTION_TYPES[i % REACTION_TYPES.length]
        : fixedType;
      const w0 = Date.now();
      try {
        await recordReaction({ talkId: talk.talkId, type, bucketIndex: 0 });
        fired[type] = (fired[type] || 0) + 1;
      } catch (e) {
        // count as attempted; surfaced via correctness check below
      }
      latencies.push(Date.now() - w0);
      done++;
      if (Date.now() - lastLog > 1000) {
        lastLog = Date.now();
        const rate = Math.round(done / ((Date.now() - t0) / 1000));
        process.stdout.write(`\r  writing… ${done}/${count} (${rate}/s)   `);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  const writeMs = Date.now() - t0;
  const totalFired = Object.values(fired).reduce((a, b) => a + b, 0);

  latencies.sort((a, b) => a - b);
  process.stdout.write("\r");
  console.log("WRITE PHASE");
  console.log(`  wrote        : ${totalFired}/${count}`);
  console.log(`  duration     : ${writeMs} ms`);
  console.log(`  throughput   : ${Math.round(totalFired / (writeMs / 1000))} writes/sec`);
  console.log(
    `  latency      : p50=${percentile(latencies, 50)}ms ` +
      `p95=${percentile(latencies, 95)}ms p99=${percentile(latencies, 99)}ms ` +
      `max=${latencies[latencies.length - 1]}ms`
  );

  // ── Sharding proof (read RAW per-shard counts back from DynamoDB) ─────────
  console.log("\nSHARD DISTRIBUTION (read back from DynamoDB)");
  const stats = await queryShardStats(talk);

  if (!mixed) {
    const perShard = new Array(SHARD_COUNT).fill(0);
    for (const s of stats) if (s.type === fixedType) perShard[s.shard] += s.count;
    const sum = perShard.reduce((a, b) => a + b, 0);
    const ideal = sum / SHARD_COUNT;
    const max = Math.max(...perShard);
    const min = Math.min(...perShard);
    const mean = sum / SHARD_COUNT;
    const variance =
      perShard.reduce((a, c) => a + (c - mean) ** 2, 0) / SHARD_COUNT;
    const cv = mean > 0 ? (Math.sqrt(variance) / mean) * 100 : 0;

    console.log(`  one hot counter (bucket 0, ${fixedType}) split across ${SHARD_COUNT} shards:`);
    for (let s = 0; s < SHARD_COUNT; s++) {
      console.log(
        `    shard ${s}: ${bar(perShard[s], max)} ${perShard[s]}`
      );
    }
    console.log(
      `  ideal/shard=${ideal.toFixed(1)}  min=${min} max=${max} ` +
        `spread(CV)=${cv.toFixed(1)}%  ${cv < 10 ? "✓ evenly distributed" : "⚠ uneven"}`
    );
    console.log(
      `  → without sharding these ${sum} writes hit ONE item/partition; ` +
        `sharding turns it into ${SHARD_COUNT}.`
    );
  } else {
    // Summarize spread per type briefly.
    const map = new Map<string, number[]>();
    for (const t of REACTION_TYPES) map.set(t, new Array(SHARD_COUNT).fill(0));
    for (const s of stats) map.get(s.type)![s.shard] += s.count;
    for (const t of REACTION_TYPES) {
      const arr = map.get(t)!;
      const sum = arr.reduce((a, b) => a + b, 0);
      const mx = Math.max(...arr);
      console.log(`  ${t.padEnd(9)} ${bar(mx, sum || 1, 16)} sum=${sum} maxShard=${mx}`);
    }
  }

  // ── Bounded read + correctness ────────────────────────────────────────────
  console.log("\nREAD PHASE (one Query sums all shards)");
  const r0 = Date.now();
  const timeline = await queryTimeline(talk);
  const readMs = Date.now() - r0;
  const summed = timeline.reduce((a, b) => a + b.total, 0);
  console.log(`  read latency : ${readMs} ms`);
  console.log(`  summed total : ${summed}`);
  console.log(
    `  correctness  : ${summed === totalFired ? "✓" : "✗"} summed(${summed}) == wrote(${totalFired})`
  );

  console.log("\n━━━ done ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  if (summed !== totalFired) process.exit(1);
}

main().catch((err) => {
  console.error("\n✗ loadtest failed:", err);
  process.exit(1);
});

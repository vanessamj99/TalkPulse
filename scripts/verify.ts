/**
 * End-to-end core-loop check against REAL DynamoDB. Proves the data layer
 * before any UI is built:
 *
 *   1. createTalk                       (Put)
 *   2. resolveJoinCode -> same talk     (GetItem JOIN# mapping item)
 *   3. fire N reactions across types    (UpdateItem ADD, random shards)
 *   4. queryTimeline window + full      (Query + sum shards)
 *   5. assert the aggregated totals == what we fired
 *   6. endTalk                          (UpdateItem)
 *
 *   npm run verify         (add to package.json) or: npx tsx scripts/verify.ts
 */

import { config } from "dotenv";
config({ path: ".env.local" }); // vercel env pull writes here (incl. VERCEL_OIDC_TOKEN)
config({ path: ".env" }); // fallback; does not override already-set vars
import {
  createTalk,
  startTalk,
  resolveJoinCode,
  recordReaction,
  queryTimeline,
  endTalk,
  getTalk,
} from "../lib/dynamo";
import { REACTION_TYPES, computeBucketIndex, ReactionType } from "../lib/config";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
  console.log("  ✓ " + msg);
}

async function main() {
  console.log("→ Creating talk (small bucketMs for visible resolution)…");
  const created = await createTalk({
    title: "Verify: DynamoDB core loop",
    speaker: "TalkPulse CI",
    bucketMs: 2000,
  });
  console.log(`  talkId=${created.talkId} joinCode=${created.joinCode}`);
  assert(created.status === "lobby", "new talk opens in 'lobby'");
  assert(created.startedAt === undefined, "lobby talk has no startedAt yet");

  console.log("→ Starting talk (lobby -> live, stamps startedAt)…");
  const talk = (await startTalk(created.talkId))!;
  assert(talk?.status === "live", "talk status is 'live' after start");
  assert(typeof talk.startedAt === "number", "startedAt is set after start");

  console.log("→ startTalk is idempotent (re-press must not reset startedAt)…");
  const restarted = await startTalk(created.talkId);
  assert(restarted?.startedAt === talk.startedAt, "re-start keeps the same startedAt");

  console.log("→ Resolving join code via JOIN# mapping item…");
  const resolved = await resolveJoinCode(talk.joinCode);
  assert(resolved?.talkId === talk.talkId, "join code resolves to the same talk");

  console.log("→ Firing reactions (atomic ADD across random shards)…");
  const fired: Record<ReactionType, number> = {
    MINDBLOWN: 0, AGREE: 0, FIRE: 0, CONFUSED: 0, LOST: 0, QUESTION: 0,
  };
  const N = 50;
  for (let i = 0; i < N; i++) {
    const type = REACTION_TYPES[i % REACTION_TYPES.length];
    const bucketIndex = computeBucketIndex(talk.startedAt!, talk.bucketMs);
    await recordReaction({ talkId: talk.talkId, type, bucketIndex });
    fired[type]++;
  }
  console.log("  fired:", fired);

  console.log("→ Querying full timeline (sums across shards & buckets)…");
  const tl = await queryTimeline(talk);
  const summed: Record<string, number> = {};
  let grand = 0;
  for (const b of tl) {
    for (const t of REACTION_TYPES) {
      summed[t] = (summed[t] || 0) + b.counts[t];
      grand += b.counts[t];
    }
  }
  console.log("  summed:", summed, "grandTotal:", grand);
  for (const t of REACTION_TYPES) {
    assert(summed[t] === fired[t], `summed ${t} (${summed[t]}) == fired (${fired[t]})`);
  }
  assert(grand === N, `grand total (${grand}) == ${N}`);

  console.log("→ Windowed timeline query (recent bucket only)…");
  const nowBucket = computeBucketIndex(talk.startedAt!, talk.bucketMs);
  const windowed = await queryTimeline(talk, {
    fromBucket: Math.max(0, nowBucket - 1),
    toBucket: nowBucket,
  });
  assert(windowed.length >= 1, "windowed query returns at least the current bucket");

  console.log("→ Ending talk…");
  const ended = await endTalk(talk.talkId);
  assert(ended?.status === "ended", "talk status is 'ended'");
  const reread = await getTalk(talk.talkId);
  assert(reread?.status === "ended" && !!reread?.endedAt, "re-read confirms ended + endedAt");

  console.log("\n✅ CORE LOOP VERIFIED against real DynamoDB.");
}

main().catch((err) => {
  console.error("\n✗ verify failed:", err);
  process.exit(1);
});

/**
 * Demo reaction simulator. Drives a realistic, scripted engagement arc for a
 * talk on an ACCELERATED clock so a full arc forms in ~60–90s for the demo
 * video (not a real hour).
 *
 *   npm run simulate -- <talkId> [--duration 75] [--intensity 1.2] [--url <baseUrl>]
 *
 *   --duration   wall-clock seconds for the whole arc (default 75)
 *   --intensity  crowd-size multiplier (default 1.2)
 *   --url        if given, POST reactions through the app's /api/react
 *                (e.g. https://talkpulse.vercel.app); otherwise writes
 *                straight to DynamoDB via the data layer.
 *
 * The curve (early ramp → MINDBLOWN spike → CONFUSED dip → FIRE finale) lives
 * in lib/sim.ts and is shared with the in-browser "Demo mode" toggle.
 */

import { config } from "dotenv";
config({ path: ".env.local" }); // vercel env pull writes here (incl. VERCEL_OIDC_TOKEN)
config({ path: ".env" }); // fallback; does not override already-set vars
import { getTalk, startTalk, recordReaction } from "../lib/dynamo";
import { buildReactionPlan } from "../lib/sim";
import { computeBucketIndex, REACTION_META } from "../lib/config";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : fallback;
}

async function main() {
  const talkId = process.argv[2];
  if (!talkId || talkId.startsWith("--")) {
    console.error("Usage: npm run simulate -- <talkId> [--duration 75] [--intensity 1.2] [--url <baseUrl>]");
    process.exit(1);
  }

  const durationSec = Number(arg("duration", "75"));
  const intensity = Number(arg("intensity", "1.2"));
  const baseUrl = arg("url");

  let talk = await getTalk(talkId);
  if (!talk) {
    console.error(`✗ talk ${talkId} not found`);
    process.exit(1);
  }

  // Auto-start so the accelerated demo runs unchanged even on a fresh "lobby"
  // talk. Idempotent: a talk that's already live keeps its original startedAt.
  if (talk.status === "lobby") {
    console.log("→ talk is in lobby; starting it (lobby -> live)…");
    talk = (await startTalk(talkId)) ?? talk;
  }

  const plan = buildReactionPlan({ durationMs: durationSec * 1000, intensity });
  console.log(
    `→ Simulating ${plan.length} reactions over ${durationSec}s for "${talk.title}"` +
      (baseUrl ? ` via ${baseUrl}` : " (direct to DynamoDB)")
  );

  const tally: Record<string, number> = {};
  const t0 = Date.now();

  async function fire(type: keyof typeof REACTION_META) {
    tally[type] = (tally[type] || 0) + 1;
    if (baseUrl) {
      await fetch(`${baseUrl.replace(/\/$/, "")}/api/react`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          talkId,
          type,
          startedAt: talk!.startedAt,
          bucketMs: talk!.bucketMs,
        }),
      }).catch(() => {});
    } else {
      const bucketIndex = computeBucketIndex(talk!.startedAt!, talk!.bucketMs);
      await recordReaction({ talkId, type, bucketIndex }).catch(() => {});
    }
  }

  // Schedule everything; await the last one so the process stays alive.
  await new Promise<void>((resolve) => {
    let pending = plan.length;
    if (pending === 0) resolve();
    let lastLog = 0;
    plan.forEach((ev) => {
      setTimeout(() => {
        void fire(ev.type).finally(() => {
          if (--pending === 0) resolve();
        });
        const elapsed = Math.round((Date.now() - t0) / 1000);
        if (elapsed !== lastLog) {
          lastLog = elapsed;
          process.stdout.write(`\r  ${elapsed}s / ${durationSec}s …`);
        }
      }, ev.atMs);
    });
  });

  console.log("\n✅ Simulation complete:", tally);
}

main().catch((err) => {
  console.error("\n✗ simulate failed:", err);
  process.exit(1);
});

import { NextRequest, NextResponse } from "next/server";
import { getSessionRepository } from "@/lib/storage";
import { computeBucketIndex } from "@/lib/config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "iad1";

/**
 * GET /api/talks/:talkId/timeline
 *   ?window=<seconds>   live mode (pattern 4): only the recent N seconds
 *   (no params)         recap mode (pattern 5): the whole talk
 *
 * Returns aggregated buckets with shard sums already folded in.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { talkId: string } }
) {
  try {
    const sessions = getSessionRepository();
    const talk = await sessions.getTalk(params.talkId);
    if (!talk) {
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    }

    const windowParam = req.nextUrl.searchParams.get("window");
    let opts: { fromBucket?: number; toBucket?: number } = {};

    // In "lobby" the clock hasn't started (no startedAt) and there are no
    // aggregate items yet — return an empty timeline without querying.
    const hasStarted = typeof talk.startedAt === "number";

    if (windowParam && hasStarted) {
      const windowSec = Math.max(1, Number(windowParam) || 60);
      // For a live talk the "now" edge is current time; for an ended talk,
      // clamp to endedAt so the window covers the tail of the recorded arc.
      const edge = talk.status === "ended" && talk.endedAt ? talk.endedAt : Date.now();
      const toBucket = computeBucketIndex(talk.startedAt!, talk.bucketMs, edge);
      const span = Math.ceil((windowSec * 1000) / talk.bucketMs);
      opts = { fromBucket: Math.max(0, toBucket - span), toBucket };
    }

    const buckets = hasStarted ? await sessions.queryTimeline(talk, opts) : [];
    return NextResponse.json({
      talk: {
        talkId: talk.talkId,
        status: talk.status,
        startedAt: talk.startedAt ?? null,
        endedAt: talk.endedAt ?? null,
        bucketMs: talk.bucketMs,
      },
      buckets,
      serverNow: Date.now(),
    });
  } catch (err) {
    console.error("timeline query failed", err);
    return NextResponse.json({ error: "failed to load timeline" }, { status: 500 });
  }
}

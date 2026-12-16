import { NextRequest, NextResponse } from "next/server";
import { getSessionRepository } from "@/lib/storage";
import { computeBucketIndex, isReactionType } from "@/lib/config";
import { allow } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "iad1";

// Best-effort abuse guard. Defaults allow enthusiastic tapping + Demo mode
// (bursts of tens/sec) while throttling scripted spam. Tunable via env.
const RATE_BURST = Number(process.env.REACTION_RATE_BURST || 80);
const RATE_PER_SEC = Number(process.env.REACTION_RATE_PER_SEC || 40);

function clientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim();
  return req.ip || "local";
}

/**
 * POST /api/react — Access pattern 3: record a reaction.
 *
 * Body: { talkId, type, startedAt, bucketMs }
 *   startedAt + bucketMs are carried over from the join step so the server can
 *   compute the time bucket WITHOUT reading talk meta. The write is then a pure
 *   atomic `ADD count` on a random shard — no read-modify-write anywhere.
 *
 * Fire-and-forget from the client; we keep it fast and forgiving.
 */
export async function POST(req: NextRequest) {
  try {
    // Best-effort per-IP rate limit (abuse guard). 429s are safe: audience
    // writes are fire-and-forget with optimistic UI, so a dropped spam write
    // never breaks the experience.
    if (!allow(`react:${clientIp(req)}`, RATE_BURST, RATE_PER_SEC)) {
      return NextResponse.json(
        { error: "rate limited" },
        { status: 429, headers: { "Retry-After": "1" } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { talkId, type, startedAt, bucketMs } = body ?? {};

    if (typeof talkId !== "string" || !talkId) {
      return NextResponse.json({ error: "room id required" }, { status: 400 });
    }
    if (!isReactionType(type)) {
      return NextResponse.json({ error: "invalid reaction type" }, { status: 400 });
    }
    if (typeof startedAt !== "number" || typeof bucketMs !== "number" || bucketMs <= 0) {
      return NextResponse.json({ error: "startedAt/bucketMs required" }, { status: 400 });
    }

    // Defensive lifecycle guard: only accept reactions while the talk is live.
    // This is a backstop (a lobby talk has no startedAt for the client to send,
    // and the audience pad disables tapping off-live) — the counter write below
    // is still the same pure atomic ADD with no read-modify-write.
    const sessions = getSessionRepository();
    const talk = await sessions.getTalk(talkId);
    if (!talk) {
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    }
    if (talk.status !== "live") {
      return NextResponse.json(
        { error: `Room is ${talk.status}, not live` },
        { status: 409 }
      );
    }

    const bucketIndex = computeBucketIndex(startedAt, bucketMs);
    const res = await sessions.recordReaction({ talkId, type, bucketIndex });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    console.error("record reaction failed", err);
    return NextResponse.json({ error: "failed to record reaction" }, { status: 500 });
  }
}

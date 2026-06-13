import { NextRequest, NextResponse } from "next/server";
import { recordReaction } from "@/lib/dynamo";
import { computeBucketIndex, isReactionType } from "@/lib/config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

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
    const body = await req.json().catch(() => ({}));
    const { talkId, type, startedAt, bucketMs } = body ?? {};

    if (typeof talkId !== "string" || !talkId) {
      return NextResponse.json({ error: "talkId required" }, { status: 400 });
    }
    if (!isReactionType(type)) {
      return NextResponse.json({ error: "invalid reaction type" }, { status: 400 });
    }
    if (typeof startedAt !== "number" || typeof bucketMs !== "number" || bucketMs <= 0) {
      return NextResponse.json({ error: "startedAt/bucketMs required" }, { status: 400 });
    }

    const bucketIndex = computeBucketIndex(startedAt, bucketMs);
    const res = await recordReaction({ talkId, type, bucketIndex });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    console.error("record reaction failed", err);
    return NextResponse.json({ error: "failed to record reaction" }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { resolveJoinCode } from "@/lib/dynamo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/join/:joinCode — Access pattern 2: resolve a join code to a talk
 * via the single-table JOIN# mapping item. Returns just what the audience pad
 * needs (incl. startedAt/bucketMs so the reaction write path can stay zero-read).
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: { joinCode: string } }
) {
  try {
    const talk = await resolveJoinCode(params.joinCode);
    if (!talk) {
      return NextResponse.json({ error: "invalid join code" }, { status: 404 });
    }
    return NextResponse.json({
      talkId: talk.talkId,
      title: talk.title,
      speaker: talk.speaker,
      status: talk.status,
      joinCode: talk.joinCode,
      startedAt: talk.startedAt,
      bucketMs: talk.bucketMs,
    });
  } catch (err) {
    console.error("resolve join failed", err);
    return NextResponse.json({ error: "failed to resolve join code" }, { status: 500 });
  }
}

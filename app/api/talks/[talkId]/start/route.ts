import { NextRequest, NextResponse } from "next/server";
import { getSessionRepository } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "iad1";

// POST /api/talks/:talkId/start — lifecycle: lobby -> live (+ stamp startedAt).
// Idempotent: re-pressing Start never resets startedAt (enforced in startTalk).
export async function POST(
  _req: NextRequest,
  { params }: { params: { talkId: string } }
) {
  try {
    const talk = await getSessionRepository().startTalk(params.talkId);
    if (!talk) {
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    }
    return NextResponse.json({ talk });
  } catch (err) {
    console.error("start talk failed", err);
    return NextResponse.json({ error: "Could not start the room" }, { status: 500 });
  }
}

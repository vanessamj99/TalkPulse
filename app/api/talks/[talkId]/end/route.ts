import { NextRequest, NextResponse } from "next/server";
import { getSessionRepository } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "iad1";

// POST /api/talks/:talkId/end — Access pattern 6: end a talk (UpdateItem).
export async function POST(
  _req: NextRequest,
  { params }: { params: { talkId: string } }
) {
  try {
    const talk = await getSessionRepository().endTalk(params.talkId);
    if (!talk) {
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    }
    return NextResponse.json({ talk });
  } catch (err) {
    console.error("end talk failed", err);
    return NextResponse.json({ error: "Could not close the room" }, { status: 500 });
  }
}

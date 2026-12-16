import { NextRequest, NextResponse } from "next/server";
import { getSessionRepository } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "iad1";

// GET /api/talks/:talkId — Access pattern 1: read talk meta (GetItem).
export async function GET(
  _req: NextRequest,
  { params }: { params: { talkId: string } }
) {
  try {
    const talk = await getSessionRepository().getTalk(params.talkId);
    if (!talk) {
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    }
    return NextResponse.json({ talk });
  } catch (err) {
    console.error("get talk failed", err);
    return NextResponse.json({ error: "Could not load the room" }, { status: 500 });
  }
}

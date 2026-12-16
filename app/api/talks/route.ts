import { NextRequest, NextResponse } from "next/server";
import { getSessionRepository } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Rooms live in the regional runtime cache. Every route must use the same region.
export const preferredRegion = "iad1";

// POST /api/talks  — Access pattern 1: create a talk (status=live, joinCode).
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const title = typeof body.title === "string" ? body.title : "";
    if (!title.trim()) {
      return NextResponse.json({ error: "title is required" }, { status: 400 });
    }
    const talk = await getSessionRepository().createTalk({
      title,
      speaker: typeof body.speaker === "string" ? body.speaker : undefined,
      bucketMs:
        typeof body.bucketMs === "number" ? body.bucketMs : undefined,
    });
    return NextResponse.json({ talk }, { status: 201 });
  } catch (err) {
    console.error("create talk failed", err);
    const message =
      err instanceof Error &&
      err.message.length > 0 &&
      err.message.length < 180 &&
      !/arn:|secret|token|password/i.test(err.message)
        ? err.message
        : "Could not create the room";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

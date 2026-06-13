import { NextRequest, NextResponse } from "next/server";
import { endTalk } from "@/lib/dynamo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/talks/:talkId/end — Access pattern 6: end a talk (UpdateItem).
export async function POST(
  _req: NextRequest,
  { params }: { params: { talkId: string } }
) {
  try {
    const talk = await endTalk(params.talkId);
    if (!talk) {
      return NextResponse.json({ error: "talk not found" }, { status: 404 });
    }
    return NextResponse.json({ talk });
  } catch (err) {
    console.error("end talk failed", err);
    return NextResponse.json({ error: "failed to end talk" }, { status: 500 });
  }
}

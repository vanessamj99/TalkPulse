import { NextRequest, NextResponse } from "next/server";
import { startTalk } from "@/lib/dynamo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/talks/:talkId/start — lifecycle: lobby -> live (+ stamp startedAt).
// Idempotent: re-pressing Start never resets startedAt (enforced in startTalk).
export async function POST(
  _req: NextRequest,
  { params }: { params: { talkId: string } }
) {
  try {
    const talk = await startTalk(params.talkId);
    if (!talk) {
      return NextResponse.json({ error: "talk not found" }, { status: 404 });
    }
    return NextResponse.json({ talk });
  } catch (err) {
    console.error("start talk failed", err);
    return NextResponse.json({ error: "failed to start talk" }, { status: 500 });
  }
}

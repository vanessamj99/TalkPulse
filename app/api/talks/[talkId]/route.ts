import { NextRequest, NextResponse } from "next/server";
import { getTalk } from "@/lib/dynamo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/talks/:talkId — Access pattern 1: read talk meta (GetItem).
export async function GET(
  _req: NextRequest,
  { params }: { params: { talkId: string } }
) {
  try {
    const talk = await getTalk(params.talkId);
    if (!talk) {
      return NextResponse.json({ error: "talk not found" }, { status: 404 });
    }
    return NextResponse.json({ talk });
  } catch (err) {
    console.error("get talk failed", err);
    return NextResponse.json({ error: "failed to load talk" }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { toSafeError } from "@/lib/google/errors";
import { syncYoutube } from "@/lib/youtube/sync";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** "Refresh now" on the YouTube pages: re-pulls channel, videos and comments (~25 quota units). */
export async function POST() {
  try {
    const result = await syncYoutube();
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return NextResponse.json({ ok: false, error: toSafeError(err) }, { status: 500 });
  }
}

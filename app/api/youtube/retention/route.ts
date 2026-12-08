import { NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import { toSafeError } from "@/lib/google/errors";
import { todayInTimeZone } from "@/lib/metrics/periods";
import { getRetention } from "@/lib/modules/youtube";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** Audience retention curve for one video (YouTube Analytics; one video per query by API rule). */
export async function GET(req: Request) {
  const video = new URL(req.url).searchParams.get("video") ?? "";
  try {
    const points = await getRetention(video, todayInTimeZone(getEnv().REPORT_TIMEZONE));
    if (points === null) return NextResponse.json({ connected: false, points: [] });
    return NextResponse.json({ connected: true, points });
  } catch (err) {
    return NextResponse.json({ connected: true, error: toSafeError(err) }, { status: 500 });
  }
}

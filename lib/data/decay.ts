import "server-only";
import { getSqlite } from "@/lib/db/client";
import { addDays } from "@/lib/metrics/periods";
import { normalizePath } from "@/lib/metrics/url";

export interface PageDecay {
  path: string;
  clicksNow: number;
  clicksBefore: number;
  impNow: number;
  impBefore: number;
  posNow: number;
  posBefore: number;
}

/**
 * Decay analysis from local snapshots: organic clicks per page over the last 90 days vs the
 * 90 days before, ending at the latest final Search Console date. Uses query×page rows
 * (anonymized-query clicks are excluded consistently in both windows).
 */
export function decayFromSnapshots(pageContains?: string): { rows: PageDecay[]; window: { now: string; before: string; end: string } | null } {
  const db = getSqlite();
  const latest = (db.prepare("SELECT MAX(date) d FROM gsc_query_page_daily").get() as { d: string | null }).d;
  if (!latest) return { rows: [], window: null };
  const end = addDays(latest, -2); // skip preliminary days
  const mid = addDays(end, -90);
  const start = addDays(mid, -90);
  const rows = db
    .prepare(
      `SELECT page,
        SUM(CASE WHEN date > @mid THEN clicks ELSE 0 END) cn,
        SUM(CASE WHEN date <= @mid THEN clicks ELSE 0 END) cb,
        SUM(CASE WHEN date > @mid THEN impressions ELSE 0 END) inow,
        SUM(CASE WHEN date <= @mid THEN impressions ELSE 0 END) ib,
        SUM(CASE WHEN date > @mid THEN position * impressions ELSE 0 END) pn,
        SUM(CASE WHEN date <= @mid THEN position * impressions ELSE 0 END) pb
      FROM gsc_query_page_daily WHERE date > @start AND date <= @end GROUP BY page`,
    )
    .all({ mid, start, end }) as { page: string; cn: number; cb: number; inow: number; ib: number; pn: number; pb: number }[];
  const merged = new Map<string, PageDecay>();
  for (const r of rows) {
    const path = normalizePath(r.page);
    if (pageContains && !path.includes(pageContains.toLowerCase())) continue;
    const m = merged.get(path) ?? { path, clicksNow: 0, clicksBefore: 0, impNow: 0, impBefore: 0, posNow: 0, posBefore: 0 };
    m.clicksNow += r.cn;
    m.clicksBefore += r.cb;
    m.posNow += r.pn;
    m.posBefore += r.pb;
    m.impNow += r.inow;
    m.impBefore += r.ib;
    merged.set(path, m);
  }
  const out = [...merged.values()].map((m) => ({
    ...m,
    posNow: m.impNow ? m.posNow / m.impNow : 0,
    posBefore: m.impBefore ? m.posBefore / m.impBefore : 0,
  }));
  return { rows: out, window: { now: `${addDays(mid, 1)} – ${end}`, before: `${addDays(start, 1)} – ${mid}`, end } };
}

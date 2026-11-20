import "server-only";
import type { Granularity } from "@/lib/filters";
import { bucketSeries } from "@/lib/metrics/buckets";
import { addDays, daysInclusive, ga4DateToIso, type DateRange } from "@/lib/metrics/periods";
import type { Notices, ViewContext } from "./context";
import { ga4Range, type Ga4Query } from "./ga4q";
import { gscRange, type GscQuery } from "./gscq";

export function datesOf(range: DateRange): string[] {
  return Array.from({ length: daysInclusive(range) }, (_, i) => addDays(range.start, i));
}

export interface DailySeries {
  dates: string[];
  cur: Record<string, number[]>;
  /** Comparison values aligned by day index (same length as `dates`), or null. */
  prev: Record<string, number[]> | null;
}

function align(dates: string[], rows: { date: string; values: Record<string, number> }[], metrics: string[]) {
  const byDate = new Map(rows.map((r) => [r.date, r.values]));
  return Object.fromEntries(metrics.map((m) => [m, dates.map((d) => byDate.get(d)?.[m] ?? 0)]));
}

/** GA4 daily series for current + comparison periods (two cached requests). */
export async function ga4Daily(
  ctx: ViewContext,
  metrics: string[],
  q: Omit<Ga4Query, "metrics" | "dimensions"> = {},
  notices?: Notices,
): Promise<DailySeries> {
  const { range, comparison } = ctx.period;
  const fetch = async (r: DateRange) => {
    const rows = await ga4Range(ctx, { ...q, metrics, dimensions: ["date"], limit: 1000 }, r, notices);
    const dates = datesOf(r);
    return align(
      dates,
      rows.map((row) => ({ date: ga4DateToIso(String(row.date)), values: Object.fromEntries(metrics.map((m) => [m, Number(row[m] ?? 0)])) })),
      metrics,
    );
  };
  const [cur, prev] = await Promise.all([fetch(range), comparison ? fetch(comparison) : Promise.resolve(null)]);
  // GA4 metrics used in trends are additive per day, so buckets are plain sums.
  return bucketSeries({ dates: datesOf(range), cur, prev }, ctx.filters.view ?? "day");
}

const GSC_METRICS = ["clicks", "impressions", "ctr", "position"] as const;

/** GSC daily series (queried with the date dimension = per-day values, no aggregation distortion). */
export async function gscDaily(ctx: ViewContext, q: Omit<GscQuery, "dimensions"> = {}): Promise<DailySeries> {
  const { range, comparison } = ctx.period;
  const fetch = async (r: DateRange) => {
    const rows = await gscRange(ctx, { ...q, dimensions: ["date"] }, r);
    return align(
      datesOf(r),
      rows.map((row) => ({
        date: row.keys.date ?? "",
        values: { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position },
      })),
      [...GSC_METRICS],
    );
  };
  const [cur, prev] = await Promise.all([fetch(range), comparison ? fetch(comparison) : Promise.resolve(null)]);
  // CTR is re-derived from clicks ÷ impressions and position is impression-weighted per bucket.
  // Position 0 means "no data that day"; pages show it as a gap rather than rank 0.
  return bucketSeries({ dates: datesOf(range), cur, prev }, ctx.filters.view ?? "day", {
    ratios: { ctr: ["clicks", "impressions"] },
    weighted: { position: "impressions" },
  });
}

export type { Granularity };

export function nullZeroPositions(values: number[]) {
  return values.map((v) => (v > 0 ? v : null));
}

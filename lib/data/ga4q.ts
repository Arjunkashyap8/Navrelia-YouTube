import "server-only";
import { cached, TTL, ttlForRangeEnd } from "@/lib/cache";
import { getEnv } from "@/lib/env";
import type { DashboardFilters } from "@/lib/filters";
import { reportRows, runRealtimeReport, runReport, type RunReportRequest } from "@/lib/google/ga4";
import type { DateRange } from "@/lib/metrics/periods";
import type { Notices, ViewContext } from "./context";

/**
 * Cached GA4 query helpers that apply the global filters.
 * Filter mapping: country → countryId, device → deviceCategory, channel → sessionDefaultChannelGroup,
 * page → landingPage (or pagePath for page/event-scoped reports) "contains", state → region,
 * customers → newVsReturning. All case-insensitive.
 */

type FilterKey = "country" | "device" | "channel" | "page" | "state" | "customer";

export interface Ga4Query {
  dimensions?: string[];
  metrics: string[];
  limit?: number;
  orderBy?: { metric?: string; dimension?: string; desc?: boolean };
  /** Extra GA4 FilterExpression ANDed with the global filters. */
  extraFilter?: unknown;
  /** Which dimension the "page contains" filter applies to. */
  pageDimension?: "landingPage" | "pagePath";
  /** Global filters this report should ignore (e.g. channel breakdowns ignore the channel filter). */
  ignore?: FilterKey[];
  keepEmptyRows?: boolean;
}

export type Ga4Row = Record<string, string | number>;

function stringFilter(fieldName: string, value: string, matchType: "EXACT" | "CONTAINS" = "EXACT") {
  return { filter: { fieldName, stringFilter: { matchType, value, caseSensitive: false } } };
}

export function ga4FilterExpression(f: DashboardFilters, q: Pick<Ga4Query, "ignore" | "pageDimension" | "extraFilter">) {
  const ignore = new Set(q.ignore ?? []);
  const parts: unknown[] = [];
  if (f.country && !ignore.has("country")) parts.push(stringFilter("countryId", f.country));
  if (f.device && !ignore.has("device")) parts.push(stringFilter("deviceCategory", f.device));
  if (f.channel && !ignore.has("channel")) parts.push(stringFilter("sessionDefaultChannelGroup", f.channel));
  if (f.page && !ignore.has("page")) parts.push(stringFilter(q.pageDimension ?? "landingPage", f.page, "CONTAINS"));
  if (f.state && !ignore.has("state")) parts.push(stringFilter("region", f.state));
  if (f.customer && !ignore.has("customer")) parts.push(stringFilter("newVsReturning", f.customer));
  if (q.extraFilter) parts.push(q.extraFilter);
  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  return { andGroup: { expressions: parts } };
}

function buildRequest(ctx: ViewContext, q: Ga4Query, ranges: { startDate: string; endDate: string; name: string }[]) {
  const req: RunReportRequest = {
    dateRanges: ranges,
    dimensions: (q.dimensions ?? []).map((name) => ({ name })),
    metrics: q.metrics.map((name) => ({ name })),
    dimensionFilter: ga4FilterExpression(ctx.filters, q),
    limit: q.limit ?? 10_000,
    keepEmptyRows: q.keepEmptyRows,
  };
  if (q.orderBy) {
    req.orderBys = [
      q.orderBy.metric
        ? { metric: { metricName: q.orderBy.metric }, desc: q.orderBy.desc ?? true }
        : { dimension: { dimensionName: q.orderBy.dimension }, desc: q.orderBy.desc ?? false },
    ];
  }
  return req;
}

interface Ga4Result {
  rows: Ga4Row[];
  thresholded: boolean;
  sampled: boolean;
  otherRow: boolean;
  rowCount: number;
}

async function run(req: RunReportRequest, endDate: string): Promise<Ga4Result> {
  const { value } = await cached("ga4", { p: getEnv().GA4_PROPERTY_ID, req }, ttlForRangeEnd(endDate), async () => {
    const res = await runReport(req);
    return {
      rows: reportRows(res),
      thresholded: res.metadata?.subjectToThresholding ?? false,
      sampled: (res.metadata?.samplingMetadatas?.length ?? 0) > 0,
      otherRow: res.metadata?.dataLossFromOtherRow ?? false,
      rowCount: res.rowCount ?? 0,
    } satisfies Ga4Result;
  });
  return value;
}

function noteFlags(r: Ga4Result, notices?: Notices) {
  if (!notices) return;
  if (r.thresholded)
    notices.add("GA4 applied data thresholding to some reports (Google Signals / small counts), so low numbers may be hidden.");
  if (r.sampled) notices.add("Some GA4 reports are sampled; figures are estimates.");
  if (r.otherRow) notices.add("GA4 grouped some low-volume rows into “(other)” because of cardinality limits.");
}

/** Single range. */
export async function ga4Range(ctx: ViewContext, q: Ga4Query, range: DateRange, notices?: Notices): Promise<Ga4Row[]> {
  const r = await run(buildRequest(ctx, q, [{ startDate: range.start, endDate: range.end, name: "cur" }]), range.end);
  noteFlags(r, notices);
  return r.rows.map((row) => {
    const { dateRange: _drop, ...rest } = row;
    void _drop;
    return rest;
  });
}

export interface CompareRow {
  key: string;
  dims: Record<string, string>;
  cur: Record<string, number>;
  prev: Record<string, number> | null;
}

/**
 * Current vs comparison period in ONE request (GA4 supports multiple dateRanges; it adds a
 * `dateRange` dimension). Rows are merged by the dimension key. prev is null when compare = none.
 */
export async function ga4Compare(ctx: ViewContext, q: Ga4Query, notices?: Notices): Promise<CompareRow[]> {
  const { range, comparison } = ctx.period;
  const ranges = [{ startDate: range.start, endDate: range.end, name: "cur" }];
  if (comparison) ranges.push({ startDate: comparison.start, endDate: comparison.end, name: "prev" });
  const query = comparison && q.limit ? { ...q, limit: q.limit * 2 } : q;
  const r = await run(buildRequest(ctx, query, ranges), range.end);
  noteFlags(r, notices);

  const dims = q.dimensions ?? [];
  const zero = Object.fromEntries(q.metrics.map((m) => [m, 0]));
  const map = new Map<string, CompareRow>();
  for (const row of r.rows) {
    const d = Object.fromEntries(dims.map((k) => [k, String(row[k] ?? "")]));
    const key = dims.map((k) => d[k]).join("\u0001") || "_total";
    const entry = map.get(key) ?? { key, dims: d, cur: { ...zero }, prev: comparison ? { ...zero } : null };
    const metrics = Object.fromEntries(q.metrics.map((m) => [m, Number(row[m] ?? 0)]));
    if (row.dateRange === "prev" && entry.prev) entry.prev = metrics;
    else if (row.dateRange !== "prev") entry.cur = metrics;
    map.set(key, entry);
  }
  const rows = [...map.values()];
  // Keep current-period ordering; rows only present in the comparison period go last.
  return rows;
}

/** Totals (no dimensions) for current and comparison. */
export async function ga4Totals(ctx: ViewContext, metrics: string[], notices?: Notices, opts: Partial<Ga4Query> = {}) {
  const rows = await ga4Compare(ctx, { ...opts, metrics }, notices);
  const zero = Object.fromEntries(metrics.map((m) => [m, 0]));
  const row = rows[0];
  return { cur: row?.cur ?? zero, prev: ctx.period.comparison ? (row?.prev ?? zero) : null };
}

export async function ga4Realtime(req: Omit<RunReportRequest, "dateRanges">) {
  const { value, fetchedAt } = await cached("ga4-rt", { p: getEnv().GA4_PROPERTY_ID, req }, TTL.realtime, async () =>
    reportRows(await runRealtimeReport(req)),
  );
  return { rows: value, fetchedAt };
}

/* ───────────── Pivot + funnel helpers (cached, global filters applied) ───────────── */

import { pivotRows, runFunnelReport, runPivotReport, type FunnelRequest } from "@/lib/google/ga4";

export interface PivotQuery {
  dimensions: string[];
  metrics: string[];
  /** One pivot per dimension group, e.g. [["dayOfWeekName"], ["hour"]]. */
  pivots: { fields: string[]; limit: number }[];
  ignore?: FilterKey[];
  extraFilter?: unknown;
}

export async function ga4Pivot(ctx: ViewContext, q: PivotQuery, range: DateRange) {
  const req = {
    dateRanges: [{ startDate: range.start, endDate: range.end }],
    dimensions: q.dimensions.map((name) => ({ name })),
    metrics: q.metrics.map((name) => ({ name })),
    pivots: q.pivots.map((p) => ({ fieldNames: p.fields, limit: p.limit })),
    dimensionFilter: ga4FilterExpression(ctx.filters, { ignore: q.ignore, extraFilter: q.extraFilter }),
  };
  const fixed = withFilterDimensions(req);
  const { value } = await cached("ga4-pivot", { p: getEnv().GA4_PROPERTY_ID, req: fixed }, ttlForRangeEnd(range.end), async () =>
    pivotRows(await runPivotReport(fixed), fixed.dimensions.map((d) => d.name)),
  );
  return value;
}

export async function ga4Funnel(
  ctx: ViewContext,
  q: { steps: string[]; open?: boolean; breakdown?: string; nextAction?: boolean; ignore?: FilterKey[] },
  range: DateRange,
) {
  const req: FunnelRequest = {
    dateRanges: [{ startDate: range.start, endDate: range.end }],
    funnel: {
      isOpenFunnel: q.open ?? false,
      steps: q.steps.map((e) => ({ name: e, filterExpression: { funnelEventFilter: { eventName: e } } })),
    },
    ...(q.breakdown ? { funnelBreakdown: { breakdownDimension: { name: q.breakdown }, limit: 8 } } : {}),
    ...(q.nextAction ? { funnelNextAction: { nextActionDimension: { name: "eventName" }, limit: 5 } } : {}),
    dimensionFilter: ga4FilterExpression(ctx.filters, { ignore: q.ignore }),
  };
  const { value } = await cached("ga4-funnel", { p: getEnv().GA4_PROPERTY_ID, req }, ttlForRangeEnd(range.end), () => runFunnelReport(req));
  return value;
}

/** Field names referenced by a GA4 filter expression (pivot reports require them as dimensions). */
export function filterFields(expr: unknown): string[] {
  const out = new Set<string>();
  const walk = (e: unknown) => {
    if (!e || typeof e !== "object") return;
    const o = e as Record<string, unknown>;
    if (o.filter && typeof (o.filter as { fieldName?: unknown }).fieldName === "string") out.add((o.filter as { fieldName: string }).fieldName);
    for (const k of ["andGroup", "orGroup"]) {
      const g = o[k] as { expressions?: unknown[] } | undefined;
      g?.expressions?.forEach(walk);
    }
    if (o.notExpression) walk(o.notExpression);
  };
  walk(expr);
  return [...out];
}

/**
 * Make a pivot request valid when it carries a dimensionFilter: every filtered field is appended
 * to the dimensions and to the last pivot (with a raised limit). Callers must SUM rows that share
 * the original dimension values, since extra fields can split them.
 */
export function withFilterDimensions<T extends { dimensions: { name: string }[]; pivots: { fieldNames: string[]; limit: number }[]; dimensionFilter?: unknown }>(req: T): T {
  const have = new Set(req.dimensions.map((d) => d.name));
  const extra = filterFields(req.dimensionFilter).filter((f) => !have.has(f));
  if (!extra.length) return req;
  const pivots = req.pivots.map((p, i) => (i === req.pivots.length - 1 ? { ...p, fieldNames: [...p.fieldNames, ...extra], limit: Math.min(p.limit * 50, 10_000) } : p));
  return { ...req, dimensions: [...req.dimensions, ...extra.map((name) => ({ name }))], pivots };
}

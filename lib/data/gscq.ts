import "server-only";
import countries from "i18n-iso-countries";
import { cached, ttlForRangeEnd } from "@/lib/cache";
import type { DashboardFilters } from "@/lib/filters";
import { queryAllSearchAnalytics, resolveSite, type GscDimension } from "@/lib/google/gsc";
import type { DateRange } from "@/lib/metrics/periods";
import type { ViewContext } from "./context";

/**
 * Cached Search Console helpers that apply the global filters.
 * - dataState "all": freshest data; the last 2–3 days are preliminary (labelled in the UI).
 * - Filters: country (alpha-2 → alpha-3), device, page contains, brand / non-brand regex on query,
 *   search type. GA4-only filters (channel) are ignored here.
 */

type FilterKey = "country" | "device" | "page" | "brand";

export interface GscQuery {
  dimensions?: GscDimension[];
  aggregationType?: "auto" | "byPage" | "byProperty";
  maxRows?: number;
  ignore?: FilterKey[];
  extraFilters?: { dimension: string; operator: string; expression: string }[];
}

export interface GscRow {
  keys: Record<string, string>;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

function escapeRe2(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function brandRegex(terms: string[]) {
  const parts = terms.map((t) => t.trim()).filter(Boolean).map(escapeRe2);
  return parts.length ? `(?i)(${parts.join("|")})` : null;
}

export function isBrandQuery(query: string, terms: string[]) {
  const q = query.toLowerCase();
  return terms.some((t) => t && q.includes(t.toLowerCase()));
}

export function toAlpha3(alpha2: string) {
  return countries.alpha2ToAlpha3(alpha2.toUpperCase())?.toLowerCase();
}

export function countryName(code: string) {
  const a2 = code.length === 3 ? countries.alpha3ToAlpha2(code.toUpperCase()) : code.toUpperCase();
  if (!a2) return code.toUpperCase();
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(a2) ?? a2;
  } catch {
    return a2;
  }
}

export function gscFilterGroups(f: DashboardFilters, brandTerms: string[], q: GscQuery) {
  const ignore = new Set(q.ignore ?? []);
  const filters: { dimension: string; operator: string; expression: string }[] = [];
  if (f.country && !ignore.has("country")) {
    const a3 = toAlpha3(f.country);
    if (a3) filters.push({ dimension: "country", operator: "equals", expression: a3 });
  }
  if (f.device && !ignore.has("device"))
    filters.push({ dimension: "device", operator: "equals", expression: f.device.toUpperCase() });
  if (f.page && !ignore.has("page")) filters.push({ dimension: "page", operator: "contains", expression: f.page });
  if (f.brand && !ignore.has("brand")) {
    const re = brandRegex(brandTerms);
    if (re)
      filters.push({
        dimension: "query",
        operator: f.brand === "brand" ? "includingRegex" : "excludingRegex",
        expression: re,
      });
  }
  filters.push(...(q.extraFilters ?? []));
  return filters.length ? [{ groupType: "and", filters }] : undefined;
}

export async function gscRange(ctx: ViewContext, q: GscQuery, range: DateRange): Promise<GscRow[]> {
  const { siteUrl } = await resolveSite();
  const req = {
    startDate: range.start,
    endDate: range.end,
    dimensions: q.dimensions ?? [],
    type: ctx.filters.searchType,
    aggregationType: q.aggregationType,
    dimensionFilterGroups: gscFilterGroups(ctx.filters, ctx.settings.brandTerms, q),
    dataState: "all" as const,
  };
  const { value } = await cached("gsc", { siteUrl, req, max: q.maxRows }, ttlForRangeEnd(range.end), async () => {
    const rows = await queryAllSearchAnalytics(siteUrl, req, q.maxRows ?? 100_000);
    return rows.map((r) => ({
      keys: Object.fromEntries((q.dimensions ?? []).map((d, i) => [d, r.keys?.[i] ?? ""])),
      clicks: r.clicks,
      impressions: r.impressions,
      ctr: r.ctr,
      position: r.position,
    }));
  });
  return value;
}

export interface GscCompareRow {
  key: string;
  keys: Record<string, string>;
  cur: { clicks: number; impressions: number; ctr: number; position: number } | null;
  prev: { clicks: number; impressions: number; ctr: number; position: number } | null;
}

const pick = (r: GscRow) => ({ clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });

/** Current vs comparison, merged by dimension keys (rows may exist in only one period). */
export async function gscCompare(ctx: ViewContext, q: GscQuery): Promise<GscCompareRow[]> {
  const { range, comparison } = ctx.period;
  const [cur, prev] = await Promise.all([
    gscRange(ctx, q, range),
    comparison ? gscRange(ctx, q, comparison) : Promise.resolve([] as GscRow[]),
  ]);
  const dims = q.dimensions ?? [];
  const keyOf = (r: GscRow) => dims.map((d) => r.keys[d]).join("\u0001") || "_total";
  const map = new Map<string, GscCompareRow>();
  for (const r of cur) map.set(keyOf(r), { key: keyOf(r), keys: r.keys, cur: pick(r), prev: null });
  for (const r of prev) {
    const k = keyOf(r);
    const e = map.get(k);
    if (e) e.prev = pick(r);
    else map.set(k, { key: k, keys: r.keys, cur: null, prev: pick(r) });
  }
  return [...map.values()];
}

export async function gscTotals(ctx: ViewContext, q: GscQuery = {}) {
  const rows = await gscCompare(ctx, { ...q, dimensions: [] });
  const empty = { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  const row = rows[0];
  return { cur: row?.cur ?? empty, prev: ctx.period.comparison ? (row?.prev ?? empty) : null };
}

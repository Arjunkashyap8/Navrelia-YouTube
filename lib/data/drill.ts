import "server-only";
import type { DrillType } from "@/components/drill/drill-context";
import { computeDelta, ratio } from "@/lib/metrics/delta";
import { normalizePath } from "@/lib/metrics/url";
import { changeWord, pctText, type Insight } from "@/lib/insights/types";
import { expectedCtr } from "@/lib/metrics/ctr-curve";
import type { ViewContext } from "./context";
import type { DrillProfile } from "./drill-types";
import { ga4Compare, ga4Totals, type Ga4Query } from "./ga4q";
import { countryName, gscCompare, gscTotals, type GscQuery } from "./gscq";
import { ga4Daily, gscDaily, nullZeroPositions } from "./series";

/**
 * Entity profiles for the right-side drill-down drawer. Each reuses the module helpers with an
 * extra filter, so the global date range, comparison and filters still apply.
 */

const GA4_METRICS = ["sessions", "totalUsers", "engagedSessions", "keyEvents", "purchaseRevenue", "transactions"];

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ga4Kpis(t: { cur: Record<string, number>; prev: Record<string, number> | null }) {
  const er = (x: Record<string, number> | null) => (x ? ratio(x.engagedSessions, x.sessions) : null);
  return [
    { label: "Sessions", glossary: "sessions", value: t.cur.sessions ?? 0, previous: t.prev?.sessions ?? null },
    { label: "Engagement rate", glossary: "engagementRate", value: er(t.cur), previous: er(t.prev), format: "percent" as const },
    { label: "Key events", glossary: "keyEvents", value: t.cur.keyEvents ?? 0, previous: t.prev?.keyEvents ?? null },
    { label: "Revenue", glossary: "revenue", value: t.cur.purchaseRevenue ?? 0, previous: t.prev?.purchaseRevenue ?? null, format: "currencyCompact" as const },
  ].map((k) => (t.prev ? k : { ...k, previous: undefined }));
}

function gscKpis(t: { cur: { clicks: number; impressions: number; ctr: number; position: number }; prev: { clicks: number; impressions: number; ctr: number; position: number } | null }) {
  const p = t.prev;
  return [
    { label: "Organic clicks", glossary: "clicks", value: t.cur.clicks, previous: p?.clicks },
    { label: "Impressions", glossary: "impressions", value: t.cur.impressions, previous: p?.impressions },
    { label: "CTR", glossary: "ctr", value: t.cur.ctr, previous: p?.ctr, format: "percent" as const },
    { label: "Avg. position", glossary: "position", value: t.cur.position || null, previous: p?.position || null, format: "position" as const, polarity: "down_good" as const },
  ];
}

function trendInsight(label: string, cur: number, prev: number | null | undefined): Insight | null {
  if (prev === null || prev === undefined) return null;
  const d = computeDelta(cur, prev);
  if (d.direction === "flat") return { tone: "info", text: `${label} held steady versus the comparison period.` };
  return {
    tone: d.sentiment === "good" ? "positive" : "negative",
    text: `${label} ${changeWord(d.pct)} ${pctText(d.pct)} (${Math.round(prev).toLocaleString("en-IN")} → ${Math.round(cur).toLocaleString("en-IN")}).`,
  };
}

export async function buildDrill(ctx: ViewContext, type: DrillType, id: string): Promise<DrillProfile> {
  switch (type) {
    case "page":
      return drillPage(ctx, id);
    case "query":
      return drillQuery(ctx, id);
    default:
      return drillSegment(ctx, type, id);
  }
}

async function drillPage(ctx: ViewContext, rawId: string): Promise<DrillProfile> {
  const path = normalizePath(rawId, ctx.siteOrigin);
  const host = new URL(ctx.siteOrigin).hostname.replace(/^www\./, "");
  const ga4Filter: Partial<Ga4Query> = {
    ignore: ["page"],
    extraFilter: { filter: { fieldName: "landingPage", stringFilter: { matchType: "FULL_REGEXP", value: `(?i)${escapeRe(path)}/?`, caseSensitive: false } } },
  };
  const gscFilter: GscQuery = {
    ignore: ["page"],
    extraFilters: [{ dimension: "page", operator: "includingRegex", expression: `^https?://(www\\.)?${escapeRe(host)}${escapeRe(path === "/" ? "" : path)}/?(\\?.*)?$` }],
  };
  const [ga4t, gsct, ga4d, gscd, queries] = await Promise.all([
    ga4Totals(ctx, GA4_METRICS, undefined, ga4Filter),
    gscTotals(ctx, gscFilter),
    ga4Daily(ctx, ["sessions", "keyEvents"], ga4Filter),
    gscDaily(ctx, gscFilter),
    gscCompare(ctx, { ...gscFilter, dimensions: ["query"], maxRows: 500 }),
  ]);
  const qRows = queries
    .filter((r) => r.cur)
    .map((r) => ({
      query: r.keys.query,
      clicks: r.cur!.clicks,
      clicksPrev: r.prev?.clicks ?? null,
      impressions: r.cur!.impressions,
      ctr: r.cur!.ctr,
      position: r.cur!.position,
      positionPrev: r.prev?.position ?? null,
    }));
  const lowCtr = qRows.filter((q) => q.impressions >= 100 && q.ctr < expectedCtr(q.position, 0.5) * 0.6).length;
  const insights = [
    trendInsight("Organic clicks to this page", gsct.cur.clicks, gsct.prev?.clicks),
    trendInsight("Sessions landing on this page", ga4t.cur.sessions ?? 0, ga4t.prev?.sessions),
    (ga4t.cur.sessions ?? 0) > 50 && (ga4t.cur.keyEvents ?? 0) === 0
      ? ({ tone: "warning", text: "This page gets traffic but no key events.", action: "Review its calls-to-action and add-to-cart path." } as Insight)
      : null,
    lowCtr ? ({ tone: "action", text: `${lowCtr} queries show this page with a CTR well below what their position should get.`, action: "Rewrite the title and meta description." } as Insight) : null,
  ].filter((x): x is Insight => Boolean(x));

  return {
    title: path,
    url: `${ctx.siteOrigin.replace(/\/$/, "")}${path === "/" ? "/" : path}`,
    insights,
    kpis: [...gscKpis(gsct), ...ga4Kpis(ga4t)],
    trend: {
      dates: ga4d.dates,
      series: [
        { name: "Sessions", data: ga4d.cur.sessions!, compare: ga4d.prev?.sessions },
        { name: "Organic clicks", data: gscd.cur.clicks!, compare: gscd.prev?.clicks },
        { name: "Key events", data: ga4d.cur.keyEvents!, type: "bar", axis: 1 },
      ],
    },
    tables: [
      {
        title: "Search queries for this page",
        note: "From Search Console. Anonymized queries are not listed.",
        columns: [
          { key: "query", label: "Query", wide: true },
          { key: "clicks", label: "Clicks", format: "number", bar: true, delta: { prevKey: "clicksPrev" } },
          { key: "impressions", label: "Impressions", format: "number" },
          { key: "ctr", label: "CTR", format: "percent" },
          { key: "position", label: "Position", format: "position", delta: { prevKey: "positionPrev", polarity: "down_good" } },
        ],
        rows: qRows,
      },
    ],
  };
}

async function drillQuery(ctx: ViewContext, query: string): Promise<DrillProfile> {
  const filter: GscQuery = { ignore: ["brand"], extraFilters: [{ dimension: "query", operator: "equals", expression: query }] };
  const [tot, daily, pages, devices] = await Promise.all([
    gscTotals(ctx, filter),
    gscDaily(ctx, filter),
    gscCompare(ctx, { ...filter, dimensions: ["page"] }),
    gscCompare(ctx, { ...filter, dimensions: ["device"] }),
  ]);
  const pageRows = pages
    .filter((p) => p.cur)
    .map((p) => ({ page: normalizePath(p.keys.page, ctx.siteOrigin), clicks: p.cur!.clicks, impressions: p.cur!.impressions, ctr: p.cur!.ctr, position: p.cur!.position }))
    .sort((a, b) => b.impressions - a.impressions);
  const insights: Insight[] = [];
  const t = trendInsight("Clicks for this query", tot.cur.clicks, tot.prev?.clicks);
  if (t) insights.push(t);
  if (tot.prev && tot.prev.position && tot.cur.position) {
    const d = tot.cur.position - tot.prev.position;
    if (Math.abs(d) >= 0.5)
      insights.push({ tone: d < 0 ? "positive" : "negative", text: `Average position ${d < 0 ? "improved" : "worsened"} from ${tot.prev.position.toFixed(1)} to ${tot.cur.position.toFixed(1)}.` });
  }
  if (pageRows.length > 1)
    insights.push({ tone: "warning", text: `${pageRows.length} different pages rank for this query, which can split clicks (cannibalization).`, action: "Pick one primary page and link to it from the others." });
  if (tot.cur.position >= 4 && tot.cur.position <= 20)
    insights.push({ tone: "action", text: `At position ${tot.cur.position.toFixed(1)}, this query is in striking distance of the top 3.`, action: "Strengthen the ranking page's content and internal links." });
  return {
    title: `“${query}”`,
    insights,
    kpis: gscKpis(tot),
    trend: {
      dates: daily.dates,
      series: [
        { name: "Clicks", data: daily.cur.clicks!, compare: daily.prev?.clicks },
        { name: "Avg. position", data: nullZeroPositions(daily.cur.position!), axis: 1, format: "position" },
      ],
    },
    tables: [
      {
        title: "Ranking pages",
        columns: [
          { key: "page", label: "Page", wide: true },
          { key: "clicks", label: "Clicks", format: "number", bar: true },
          { key: "impressions", label: "Impressions", format: "number" },
          { key: "ctr", label: "CTR", format: "percent" },
          { key: "position", label: "Position", format: "position" },
        ],
        rows: pageRows,
      },
      {
        title: "By device",
        columns: [
          { key: "device", label: "Device" },
          { key: "clicks", label: "Clicks", format: "number" },
          { key: "impressions", label: "Impressions", format: "number" },
          { key: "ctr", label: "CTR", format: "percent" },
          { key: "position", label: "Position", format: "position" },
        ],
        rows: devices.filter((d) => d.cur).map((d) => ({ device: d.keys.device?.toLowerCase(), ...d.cur })),
      },
    ],
  };
}

async function drillSegment(ctx: ViewContext, type: "channel" | "country" | "device", id: string): Promise<DrillProfile> {
  const sub: ViewContext = { ...ctx, filters: { ...ctx.filters, [type]: type === "device" ? id.toLowerCase() : id } };
  const usesGsc = type !== "channel";
  const [t, daily, pages, extra, gsct] = await Promise.all([
    ga4Totals(sub, GA4_METRICS),
    ga4Daily(sub, ["sessions", "keyEvents"]),
    ga4Compare(sub, { dimensions: ["landingPage"], metrics: ["sessions", "engagedSessions", "keyEvents", "purchaseRevenue"], limit: 200, orderBy: { metric: "sessions" } }),
    ga4Compare(sub, {
      dimensions: [type === "channel" ? "sessionSourceMedium" : type === "country" ? "region" : "operatingSystem"],
      metrics: ["sessions", "keyEvents", "purchaseRevenue"],
      limit: 50,
      orderBy: { metric: "sessions" },
    }),
    usesGsc ? gscTotals(sub) : Promise.resolve(null),
  ]);
  const title = type === "country" ? countryName(id) : type === "device" ? id[0]!.toUpperCase() + id.slice(1).toLowerCase() : id;
  const extraDim = type === "channel" ? "sessionSourceMedium" : type === "country" ? "region" : "operatingSystem";
  const insights = [
    trendInsight("Sessions", t.cur.sessions ?? 0, t.prev?.sessions),
    trendInsight("Key events", t.cur.keyEvents ?? 0, t.prev?.keyEvents),
    gsct ? trendInsight("Organic clicks (Search Console)", gsct.cur.clicks, gsct.prev?.clicks) : null,
  ].filter((x): x is Insight => Boolean(x));
  return {
    title,
    insights,
    kpis: [...ga4Kpis(t), ...(gsct ? gscKpis(gsct).slice(0, 2) : [])],
    trend: {
      dates: daily.dates,
      series: [
        { name: "Sessions", data: daily.cur.sessions!, compare: daily.prev?.sessions },
        { name: "Key events", data: daily.cur.keyEvents!, type: "bar", axis: 1 },
      ],
    },
    tables: [
      {
        title: type === "channel" ? "Source / medium" : type === "country" ? "Regions (states)" : "Operating systems",
        columns: [
          { key: "name", label: type === "channel" ? "Source / medium" : type === "country" ? "Region" : "OS", wide: true },
          { key: "sessions", label: "Sessions", format: "number", bar: true, delta: { prevKey: "sessionsPrev" } },
          { key: "keyEvents", label: "Key events", format: "number" },
          { key: "revenue", label: "Revenue", format: "currency" },
        ],
        rows: extra.map((r) => ({ name: r.dims[extraDim], sessions: r.cur.sessions, sessionsPrev: r.prev?.sessions ?? null, keyEvents: r.cur.keyEvents, revenue: r.cur.purchaseRevenue })),
      },
      {
        title: "Top landing pages",
        columns: [
          { key: "page", label: "Landing page", wide: true },
          { key: "sessions", label: "Sessions", format: "number", bar: true, delta: { prevKey: "sessionsPrev" } },
          { key: "engagementRate", label: "Engagement rate", format: "percent" },
          { key: "keyEvents", label: "Key events", format: "number" },
          { key: "revenue", label: "Revenue", format: "currency" },
        ],
        rows: pages.map((r) => ({
          page: r.dims.landingPage,
          sessions: r.cur.sessions,
          sessionsPrev: r.prev?.sessions ?? null,
          engagementRate: ratio(r.cur.engagedSessions, r.cur.sessions),
          keyEvents: r.cur.keyEvents,
          revenue: r.cur.purchaseRevenue,
        })),
      },
    ],
  };
}

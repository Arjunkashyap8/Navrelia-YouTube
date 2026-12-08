import "server-only";
import type { ViewContext } from "@/lib/data/context";
import { datesOf } from "@/lib/data/series";
import { getGoogleCredentials } from "@/lib/env";
import type { SafeError } from "@/lib/google/connection-types";
import { toSafeError } from "@/lib/google/errors";
import type { Insight } from "@/lib/insights/types";
import { bucketSeries } from "@/lib/metrics/buckets";
import { addDays, type DateRange } from "@/lib/metrics/periods";
import { safe, type Settled } from "@/lib/safe";
import { getSqlite } from "@/lib/db/client";
import { getYoutubeConfig, type YtChannel } from "@/lib/youtube/data";
import { isYoutubeAnalyticsConfigured, ytReport, type YtRow } from "@/lib/youtube/analytics";
import {
  ageDays,
  ageLabel,
  averageGapDays,
  benchmark,
  CREATOR_TYPE_LABEL,
  DEVICE_LABEL,
  engagementRate,
  median,
  monthlyCadence,
  PLAYBACK_LOCATION_LABEL,
  prettyEnum,
  publishDayStats,
  TRAFFIC_SOURCE_LABEL,
  TYPE_LABEL,
  youtubeInsights,
  type ContentType,
  type PerformanceLabel,
} from "@/lib/youtube/insights";
import { ensureYoutubeFresh, storedChannel } from "@/lib/youtube/sync";

/**
 * YouTube module (Social Media → YouTube).
 * Two tiers, chosen automatically:
 * - Public (API key + channel ID): lifetime stats per video and channel, synced into SQLite.
 * - Analytics (OAuth refresh token): period metrics — watch time, traffic sources, audience.
 */

export interface YtStatus {
  configured: boolean;
  analytics: boolean;
  missing: string[];
  channelIdError: string | null;
  syncError: SafeError | null;
  fetchedAt: number | null;
}

export interface YtVideoRow {
  id: string;
  title: string;
  publishedAt: string;
  publishedDate: string;
  thumbnail: string | null;
  durationSec: number;
  type: ContentType;
  typeLabel: string;
  views: number;
  likes: number | null;
  comments: number | null;
  engagementRate: number | null;
  ageDays: number;
  viewsPerDay: number;
  vsTypical: number | null;
  performance: PerformanceLabel;
  tags: string[];
  hasCaptions: boolean;
  isHd: boolean;
  /** Analytics API, selected period. */
  periodViews?: number;
  watchHours?: number;
  avgViewDuration?: number;
  avgViewPct?: number;
  subsGained?: number;
}

function localDate(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

async function status(): Promise<YtStatus> {
  const cfg = getYoutubeConfig();
  const env = process.env;
  const missing = [
    !cfg.apiKey && "YT_API_KEY",
    !env.YT_CHANNEL_ID?.trim() && "YT_CHANNEL_ID",
  ].filter((m): m is string => Boolean(m));
  const configured = Boolean(cfg.apiKey && cfg.channelId);
  let syncError: SafeError | null = null;
  if (configured) {
    const r = await ensureYoutubeFresh();
    if (r.error) syncError = toSafeError(r.error);
  }
  return {
    configured,
    analytics: configured && isYoutubeAnalyticsConfigured(),
    missing,
    channelIdError: cfg.channelIdError,
    syncError,
    fetchedAt: storedChannel()?.fetchedAt ?? null,
  };
}

function loadVideos(timeZone: string): YtVideoRow[] {
  const rows = getSqlite()
    .prepare(
      `SELECT id, title, published_at, thumbnail, duration_sec, type, tags, has_captions, is_hd, views, likes, comments
       FROM yt_video WHERE privacy = 'public' ORDER BY published_at DESC`,
    )
    .all() as {
    id: string;
    title: string;
    published_at: string;
    thumbnail: string | null;
    duration_sec: number;
    type: ContentType;
    tags: string;
    has_captions: number;
    is_hd: number;
    views: number;
    likes: number | null;
    comments: number | null;
  }[];
  const now = Date.now();
  const base = rows.map((r) => ({
    id: r.id,
    title: r.title,
    publishedAt: r.published_at,
    type: r.type,
    views: r.views,
    likes: r.likes,
    comments: r.comments,
    extra: r,
  }));
  return benchmark(base, now).map((v) => {
    const age = ageDays(v.publishedAt, now);
    return {
      id: v.id,
      title: v.title,
      publishedAt: v.publishedAt,
      publishedDate: localDate(v.publishedAt, timeZone),
      thumbnail: v.extra.thumbnail,
      durationSec: v.extra.duration_sec,
      type: v.type,
      typeLabel: TYPE_LABEL[v.type],
      views: v.views,
      likes: v.likes,
      comments: v.comments,
      engagementRate: engagementRate(v),
      ageDays: age,
      viewsPerDay: v.views / age,
      vsTypical: v.vsTypical,
      performance: v.performance,
      tags: JSON.parse(v.extra.tags) as string[],
      hasCaptions: Boolean(v.extra.has_captions),
      isHd: Boolean(v.extra.is_hd),
    };
  });
}

// ---------------------------------------------------------------- Analytics helpers

const DAILY_METRICS = [
  "views",
  "estimatedMinutesWatched",
  "averageViewDuration",
  "subscribersGained",
  "subscribersLost",
  "likes",
  "comments",
  "shares",
];

async function dailySeries(ctx: ViewContext) {
  const fetch = async (r: DateRange) => {
    const rows = await ytReport({ metrics: DAILY_METRICS, dimensions: ["day"], sort: "day" }, r);
    const by = new Map(rows.map((x) => [String(x.day), x]));
    const dates = datesOf(r);
    return Object.fromEntries(
      DAILY_METRICS.map((m) => [m, dates.map((d) => Number(by.get(d)?.[m] ?? 0))]),
    );
  };
  const { range, comparison } = ctx.period;
  const [cur, prev] = await Promise.all([
    fetch(range),
    comparison ? fetch(comparison) : Promise.resolve(null),
  ]);
  const totals = (s: Record<string, number[]> | null) => {
    if (!s) return null;
    const sum = (m: string) => s[m]!.reduce((a, b) => a + b, 0);
    const views = sum("views");
    const minutes = sum("estimatedMinutesWatched");
    return {
      views,
      watchHours: minutes / 60,
      avgViewDuration: views ? (minutes * 60) / views : 0,
      netSubs: sum("subscribersGained") - sum("subscribersLost"),
      subsGained: sum("subscribersGained"),
      subsLost: sum("subscribersLost"),
      engagements: sum("likes") + sum("comments") + sum("shares"),
      engagementRate: views ? (sum("likes") + sum("comments") + sum("shares")) / views : 0,
    };
  };
  const t = { cur: totals(cur)!, prev: totals(prev) };
  // Watch hours and net subs per bucket; avg duration re-derived from minutes ÷ views.
  const withDerived = (s: Record<string, number[]>): Record<string, number[]> => ({
    ...s,
    watchHours: s.estimatedMinutesWatched!.map((m) => m / 60),
    netSubs: s.subscribersGained!.map((g, i) => g - s.subscribersLost![i]!),
    avdSeconds: s.estimatedMinutesWatched!.map((m) => m * 60),
  });
  const series = bucketSeries(
    { dates: datesOf(range), cur: withDerived(cur), prev: prev ? withDerived(prev) : null },
    ctx.filters.view ?? "day",
    {
      ratios: { averageViewDuration: ["avdSeconds", "views"] },
    },
  );
  return { totals: t, series };
}

// ---------------------------------------------------------------- Overview

export interface YtKpi {
  key: string;
  label: string;
  value: number | null;
  previous?: number | null;
  format?: "number" | "percent" | "duration" | "decimal";
  polarity?: "up_good" | "down_good" | "neutral";
  spark?: number[];
  sparkPrev?: number[];
  note?: string;
  info: string;
}

export async function getYoutubeOverview(ctx: ViewContext) {
  const st = await status();
  if (!st.configured) return { status: st } as const;
  const tz = ctx.timeZone;
  const channel = storedChannel()?.channel ?? null;
  const videos = loadVideos(tz);
  const now = Date.now();
  const { range, comparison } = ctx.period;
  const inRange = (v: YtVideoRow, r: DateRange) =>
    v.publishedDate >= r.start && v.publishedDate <= r.end;
  const uploads = videos.filter((v) => inRange(v, range));
  const uploadsPrev = comparison ? videos.filter((v) => inRange(v, comparison)).length : null;

  const [daily, mix, top] = st.analytics
    ? await Promise.all([
        safe(() => dailySeries(ctx)),
        safe(() =>
          ytReport(
            { metrics: ["views", "estimatedMinutesWatched"], dimensions: ["creatorContentType"] },
            range,
          ),
        ),
        safe(() =>
          ytReport(
            {
              metrics: [
                "views",
                "estimatedMinutesWatched",
                "averageViewPercentage",
                "likes",
                "comments",
                "subscribersGained",
              ],
              dimensions: ["video"],
              sort: "-views",
              maxResults: 10,
            },
            range,
          ),
        ),
      ])
    : [null, null, null];

  const hasCmp = Boolean(comparison);
  const kpis: YtKpi[] = [];
  if (daily?.ok) {
    const { totals: t, series: s } = daily.data;
    const pv = <K extends keyof typeof t.cur>(k: K) => (hasCmp ? (t.prev?.[k] ?? null) : undefined);
    kpis.push(
      {
        key: "views",
        label: "Views",
        value: t.cur.views,
        previous: pv("views"),
        spark: s.cur.views,
        sparkPrev: s.prev?.views,
        info: "Times your videos were watched in this period (YouTube Analytics).",
      },
      {
        key: "watch",
        label: "Watch time (hours)",
        value: t.cur.watchHours,
        previous: pv("watchHours"),
        spark: s.cur.watchHours,
        sparkPrev: s.prev?.watchHours,
        info: "Total hours viewers spent watching. YouTube's strongest ranking signal.",
      },
      {
        key: "avd",
        label: "Avg. view duration",
        value: t.cur.avgViewDuration,
        previous: pv("avgViewDuration"),
        format: "duration",
        spark: s.cur.averageViewDuration,
        info: "Average time per view (watch time ÷ views).",
      },
      {
        key: "subs",
        label: "Net subscribers",
        value: t.cur.netSubs,
        previous: pv("netSubs"),
        spark: s.cur.netSubs,
        sparkPrev: s.prev?.netSubs,
        note: `+${t.cur.subsGained} gained · −${t.cur.subsLost} lost`,
        info: "Subscribers gained minus subscribers lost in this period.",
      },
      {
        key: "er",
        label: "Engagement rate",
        value: t.cur.engagementRate,
        previous: hasCmp ? (t.prev?.engagementRate ?? null) : undefined,
        format: "percent",
        info: "(Likes + comments + shares) ÷ views in this period.",
      },
      {
        key: "uploads",
        label: "Videos published",
        value: uploads.length,
        previous: hasCmp ? uploadsPrev : undefined,
        polarity: "neutral",
        info: "Public uploads with a publish date in this period.",
      },
    );
  } else {
    const mature = videos.filter((v) => v.ageDays >= 7);
    const totViews = videos.reduce((a, v) => a + v.views, 0);
    const totEng = videos.reduce((a, v) => a + (v.likes ?? 0) + (v.comments ?? 0), 0);
    const snap = snapshotTrend(range);
    kpis.push(
      {
        key: "subs",
        label: "Subscribers",
        value: channel?.subscribers ?? null,
        previous: snap.first && hasCmp ? snap.first.subscribers : undefined,
        note:
          channel?.subscribers === null
            ? "Hidden on this channel"
            : snap.first && hasCmp
              ? `Change since ${snap.first.date.slice(8)}/${snap.first.date.slice(5, 7)} · rounded by YouTube`
              : "Lifetime · rounded by YouTube",
        info: "Current subscriber count from the YouTube Data API (rounded to 3 significant figures by YouTube).",
      },
      {
        key: "views",
        label: "Total views",
        value: channel?.views ?? totViews,
        previous: snap.first && hasCmp ? snap.first.views : undefined,
        note:
          snap.first && hasCmp
            ? `Lifetime · change since ${snap.first.date.slice(8)}/${snap.first.date.slice(5, 7)}`
            : "Lifetime, all videos",
        info: "Lifetime views across the channel.",
      },
      {
        key: "uploads",
        label: "Videos published",
        value: uploads.length,
        previous: hasCmp ? uploadsPrev : undefined,
        polarity: "neutral",
        note: "In this period",
        info: "Public uploads with a publish date in this period.",
      },
      {
        key: "typical",
        label: "Typical views / video",
        value: median(mature.map((v) => v.views)),
        note: "Median, videos 7+ days old",
        info: "The median lifetime views of a video. Half your videos do better, half worse. Less skewed by one viral hit than an average.",
      },
      {
        key: "er",
        label: "Engagement rate",
        value: totViews ? totEng / totViews : null,
        format: "percent",
        note: "Likes + comments per view, lifetime",
        info: "(Likes + comments) ÷ views across all public videos.",
      },
      {
        key: "videos",
        label: "Public videos",
        value: videos.length,
        polarity: "neutral",
        note: (() => {
          const g = averageGapDays(videos);
          return g === null ? undefined : `Posts about every ${Math.max(1, Math.round(g))} days`;
        })(),
        info: "Public videos on the channel. Upload frequency is the average gap between the last 10 uploads.",
      },
    );
  }

  // Content mix: period views by format (Analytics) or lifetime views by format (public).
  const typeOrder: ContentType[] = ["video", "short", "live"];
  const lifetimeMix = typeOrder
    .map((t) => {
      const vs = videos.filter((v) => v.type === t);
      return {
        label: TYPE_LABEL[t],
        value: vs.reduce((a, v) => a + v.views, 0),
        count: vs.length,
        median: median(vs.filter((v) => v.ageDays >= 7).map((v) => v.views)),
        er: (() => {
          const tv = vs.reduce((a, v) => a + v.views, 0);
          return tv ? vs.reduce((a, v) => a + (v.likes ?? 0) + (v.comments ?? 0), 0) / tv : null;
        })(),
      };
    })
    .filter((m) => m.count > 0);
  const periodMix =
    mix?.ok && mix.data.length
      ? mix.data
          .map((r) => ({
            label: prettyEnum(CREATOR_TYPE_LABEL, String(r.creatorContentType)),
            value: Number(r.views),
          }))
          .filter((m) => m.value > 0)
          .sort((a, b) => b.value - a.value)
      : null;

  // Top videos: period (Analytics) or lifetime top by views/day among the last 50 uploads (public).
  const byId = new Map(videos.map((v) => [v.id, v]));
  let topVideos: (YtVideoRow & { metric: number; metricLabel: string })[];
  if (top?.ok) {
    topVideos = top.data
      .map((r) => {
        const v = byId.get(String(r.video));
        return v
          ? {
              ...v,
              periodViews: Number(r.views),
              watchHours: Number(r.estimatedMinutesWatched) / 60,
              avgViewPct: Number(r.averageViewPercentage) / 100,
              subsGained: Number(r.subscribersGained),
              metric: Number(r.views),
              metricLabel: "views in period",
            }
          : null;
      })
      .filter((v): v is NonNullable<typeof v> => v !== null)
      .slice(0, 8);
  } else {
    topVideos = videos
      .slice(0, 50)
      .filter((v) => v.ageDays >= 1)
      .sort((a, b) => b.viewsPerDay - a.viewsPerDay)
      .slice(0, 8)
      .map((v) => ({ ...v, metric: v.views, metricLabel: "views" }));
  }

  const cadence = monthlyCadence(videos, ctx.today, 12);
  const publishDays = publishDayStats(videos, tz, now);
  const comments = recentComments(byId, 6);

  const insights: Insight[] = youtubeInsights({
    videos,
    now,
    timeZone: tz,
    periodViews: daily?.ok
      ? { cur: daily.data.totals.cur.views, prev: daily.data.totals.prev?.views ?? null }
      : null,
    netSubscribers: daily?.ok
      ? { cur: daily.data.totals.cur.netSubs, prev: daily.data.totals.prev?.netSubs ?? null }
      : null,
  });

  const latest = videos[0] ?? null;
  return {
    status: st,
    channel,
    kpis,
    analyticsError: daily && !daily.ok ? toSafeError(daily.error) : null,
    trend: daily?.ok ? daily.data.series : null,
    snapshot: daily?.ok ? null : snapshotTrend(range),
    preliminaryFrom: addDays(ctx.today, -2),
    insights,
    periodMix,
    lifetimeMix,
    topVideos,
    topFromAnalytics: Boolean(top?.ok),
    cadence: {
      months: cadence.months,
      series: typeOrder
        .filter((t) => cadence.counts[t].some((c) => c > 0))
        .map((t) => ({ name: TYPE_LABEL[t], data: cadence.counts[t] })),
    },
    publishDays,
    comments,
    latest,
    recent20: videos
      .slice(0, 20)
      .reverse()
      .map((v) => ({ title: v.title, views: v.views, publishedDate: v.publishedDate })),
    totalVideos: videos.length,
  } as const;
}

/** Daily lifetime-total snapshots inside the period (one per sync day). */
function snapshotTrend(range: DateRange) {
  const rows = getSqlite()
    .prepare(
      "SELECT date, subscribers, views FROM yt_channel_daily WHERE date BETWEEN ? AND ? ORDER BY date",
    )
    .all(range.start, range.end) as { date: string; subscribers: number | null; views: number }[];
  return { rows, first: rows[0] ?? null, last: rows.at(-1) ?? null };
}

function recentComments(byId: Map<string, YtVideoRow>, limit: number) {
  const rows = getSqlite()
    .prepare(
      "SELECT id, video_id, author, author_image, text, likes, replies, published_at FROM yt_comment ORDER BY published_at DESC LIMIT ?",
    )
    .all(limit) as {
    id: string;
    video_id: string | null;
    author: string;
    author_image: string | null;
    text: string;
    likes: number;
    replies: number;
    published_at: string;
  }[];
  return rows.map((r) => ({
    id: r.id,
    author: r.author,
    authorImage: r.author_image,
    text: r.text,
    likes: r.likes,
    replies: r.replies,
    publishedAt: r.published_at,
    videoId: r.video_id,
    videoTitle: r.video_id ? (byId.get(r.video_id)?.title ?? null) : null,
  }));
}

// ---------------------------------------------------------------- Videos

export async function getYoutubeVideos(ctx: ViewContext) {
  const st = await status();
  if (!st.configured) return { status: st } as const;
  const videos = loadVideos(ctx.timeZone);
  let periodError: SafeError | null = null;
  if (st.analytics) {
    const r = await safe(() =>
      ytReport(
        {
          metrics: [
            "views",
            "estimatedMinutesWatched",
            "averageViewDuration",
            "averageViewPercentage",
            "subscribersGained",
          ],
          dimensions: ["video"],
          sort: "-views",
          maxResults: 200,
        },
        ctx.period.range,
      ),
    );
    if (r.ok) {
      const by = new Map(r.data.map((x) => [String(x.video), x]));
      for (const v of videos) {
        const x = by.get(v.id);
        v.periodViews = Number(x?.views ?? 0);
        v.watchHours = Number(x?.estimatedMinutesWatched ?? 0) / 60;
        v.avgViewDuration = x ? Number(x.averageViewDuration) : undefined;
        v.avgViewPct = x ? Number(x.averageViewPercentage) / 100 : undefined;
        v.subsGained = Number(x?.subscribersGained ?? 0);
      }
    } else periodError = toSafeError(r.error);
  }
  const counts = {
    all: videos.length,
    short: videos.filter((v) => v.type === "short").length,
    video: videos.filter((v) => v.type === "video").length,
    live: videos.filter((v) => v.type === "live").length,
    breakout: videos.filter((v) => v.performance === "Breakout").length,
  };
  return {
    status: st,
    videos,
    counts,
    periodError,
    hasPeriod: st.analytics && !periodError,
  } as const;
}

// ---------------------------------------------------------------- Audience & discovery

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryName = (code: string) => {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
};

export async function getYoutubeAudience(ctx: ViewContext) {
  const st = await status();
  if (!st.configured || !st.analytics) return { status: st } as const;
  const { range, comparison } = ctx.period;
  const q = (query: Parameters<typeof ytReport>[0], r: DateRange = range) =>
    safe(() => ytReport(query, r));

  const [
    traffic,
    trafficPrev,
    trafficDaily,
    search,
    external,
    countries,
    devices,
    demo,
    subscribed,
    playback,
    sharing,
  ] = await Promise.all([
    q({
      metrics: ["views", "estimatedMinutesWatched"],
      dimensions: ["insightTrafficSourceType"],
      sort: "-views",
    }),
    comparison
      ? q({ metrics: ["views"], dimensions: ["insightTrafficSourceType"] }, comparison)
      : Promise.resolve(null),
    q({ metrics: ["views"], dimensions: ["day", "insightTrafficSourceType"], sort: "day" }),
    q({
      metrics: ["views"],
      dimensions: ["insightTrafficSourceDetail"],
      filters: "insightTrafficSourceType==YT_SEARCH",
      sort: "-views",
      maxResults: 25,
    }),
    q({
      metrics: ["views"],
      dimensions: ["insightTrafficSourceDetail"],
      filters: "insightTrafficSourceType==EXT_URL",
      sort: "-views",
      maxResults: 25,
    }),
    q({
      metrics: ["views", "estimatedMinutesWatched", "averageViewDuration"],
      dimensions: ["country"],
      sort: "-views",
      maxResults: 25,
    }),
    q({
      metrics: ["views", "estimatedMinutesWatched"],
      dimensions: ["deviceType"],
      sort: "-views",
    }),
    q({ metrics: ["viewerPercentage"], dimensions: ["ageGroup", "gender"], sort: "ageGroup" }),
    q({
      metrics: ["views", "estimatedMinutesWatched", "averageViewDuration"],
      dimensions: ["subscribedStatus"],
    }),
    q({
      metrics: ["views", "estimatedMinutesWatched"],
      dimensions: ["insightPlaybackLocationType"],
      sort: "-views",
    }),
    q({ metrics: ["shares"], dimensions: ["sharingService"], sort: "-shares", maxResults: 10 }),
  ]);

  const map = <T>(s: Settled<YtRow[]> | null, fn: (rows: YtRow[]) => T): Settled<T> | null =>
    s ? (s.ok ? { ok: true, data: fn(s.data) } : s) : null;

  const prevBy = trafficPrev?.ok
    ? new Map(trafficPrev.data.map((r) => [String(r.insightTrafficSourceType), Number(r.views)]))
    : null;
  const trafficRows = map(traffic, (rows) => {
    const total = rows.reduce((a, r) => a + Number(r.views), 0);
    return rows.map((r) => {
      const key = String(r.insightTrafficSourceType);
      return {
        source: prettyEnum(TRAFFIC_SOURCE_LABEL, key),
        views: Number(r.views),
        viewsPrev: prevBy ? (prevBy.get(key) ?? 0) : null,
        watchHours: Number(r.estimatedMinutesWatched) / 60,
        share: total ? Number(r.views) / total : 0,
        avgMinutesPerView: Number(r.views)
          ? Number(r.estimatedMinutesWatched) / Number(r.views)
          : 0,
      };
    });
  });

  // Stacked trend of the top 5 sources + "Other".
  const trafficTrend = map(trafficDaily, (rows) => {
    const totals = new Map<string, number>();
    for (const r of rows)
      totals.set(
        String(r.insightTrafficSourceType),
        (totals.get(String(r.insightTrafficSourceType)) ?? 0) + Number(r.views),
      );
    const topKeys = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k]) => k);
    const dates = datesOf(range);
    const idx = new Map(dates.map((d, i) => [d, i]));
    const cur: Record<string, number[]> = Object.fromEntries(
      [...topKeys, "OTHER"].map((k) => [k, dates.map(() => 0)]),
    );
    for (const r of rows) {
      const i = idx.get(String(r.day));
      if (i === undefined) continue;
      const k = topKeys.includes(String(r.insightTrafficSourceType))
        ? String(r.insightTrafficSourceType)
        : "OTHER";
      cur[k]![i]! += Number(r.views);
    }
    const b = bucketSeries({ dates, cur, prev: null }, ctx.filters.view ?? "day");
    return {
      dates: b.dates,
      series: Object.entries(b.cur)
        .filter(([, d]) => d.some((x) => x > 0))
        .map(([k, d]) => ({
          name: k === "OTHER" ? "Other sources" : prettyEnum(TRAFFIC_SOURCE_LABEL, k),
          data: d,
        })),
    };
  });

  const demoData = map(demo, (rows) => {
    const ages = [...new Set(rows.map((r) => String(r.ageGroup)))].sort();
    const genders = ["female", "male", "user_specified"].filter((gd) =>
      rows.some((r) => r.gender === gd),
    );
    const pct = (a: string, gd: string) =>
      Number(rows.find((r) => r.ageGroup === a && r.gender === gd)?.viewerPercentage ?? 0) / 100;
    return {
      ages: ages.map(ageLabel),
      series: genders.map((gd) => ({
        name: gd === "user_specified" ? "Other" : gd === "female" ? "Female" : "Male",
        data: ages.map((a) => pct(a, gd)),
      })),
      genderTotals: genders.map((gd) => ({
        label: gd === "user_specified" ? "Other" : gd === "female" ? "Female" : "Male",
        value: ages.reduce((t, a) => t + pct(a, gd), 0),
      })),
    };
  });

  return {
    status: st,
    traffic: trafficRows,
    trafficTrend,
    search: map(search, (rows) =>
      rows.map((r) => ({ label: String(r.insightTrafficSourceDetail), value: Number(r.views) })),
    ),
    external: map(external, (rows) =>
      rows.map((r) => ({ label: String(r.insightTrafficSourceDetail), value: Number(r.views) })),
    ),
    countries: map(countries, (rows) =>
      rows.map((r) => ({
        country: countryName(String(r.country)),
        views: Number(r.views),
        watchHours: Number(r.estimatedMinutesWatched) / 60,
        avgViewDuration: Number(r.averageViewDuration),
      })),
    ),
    devices: map(devices, (rows) =>
      rows.map((r) => ({
        label: prettyEnum(DEVICE_LABEL, String(r.deviceType)),
        value: Number(r.views),
      })),
    ),
    demographics: demoData,
    subscribed: map(subscribed, (rows) =>
      rows.map((r) => ({
        label: r.subscribedStatus === "SUBSCRIBED" ? "Subscribers" : "Not subscribed",
        views: Number(r.views),
        watchHours: Number(r.estimatedMinutesWatched) / 60,
        avgViewDuration: Number(r.averageViewDuration),
      })),
    ),
    playback: map(playback, (rows) =>
      rows.map((r) => ({
        label: prettyEnum(PLAYBACK_LOCATION_LABEL, String(r.insightPlaybackLocationType)),
        value: Number(r.views),
      })),
    ),
    sharing: map(sharing, (rows) =>
      rows.map((r) => ({
        label: prettyEnum({}, String(r.sharingService)),
        value: Number(r.shares),
      })),
    ),
  } as const;
}

// ---------------------------------------------------------------- Retention (per video, on demand)

export async function getRetention(videoId: string, today: string) {
  if (!/^[\w-]{11}$/.test(videoId)) throw new Error("Invalid video ID.");
  if (!getGoogleCredentials("youtube").ok) return null;
  const row = getSqlite().prepare("SELECT published_at FROM yt_video WHERE id = ?").get(videoId) as
    { published_at: string } | undefined;
  const start = row ? row.published_at.slice(0, 10) : addDays(today, -365);
  const rows = await ytReport(
    {
      metrics: ["audienceWatchRatio", "relativeRetentionPerformance"],
      dimensions: ["elapsedVideoTimeRatio"],
      filters: `video==${videoId}`,
      sort: "elapsedVideoTimeRatio",
    },
    { start, end: today },
  );
  return rows.map((r) => ({
    at: Number(r.elapsedVideoTimeRatio),
    watch: Number(r.audienceWatchRatio),
    relative: Number(r.relativeRetentionPerformance),
  }));
}

export type YtOverview = Awaited<ReturnType<typeof getYoutubeOverview>>;
export type YtVideos = Awaited<ReturnType<typeof getYoutubeVideos>>;
export type YtAudience = Awaited<ReturnType<typeof getYoutubeAudience>>;
export type { YtChannel };

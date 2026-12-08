/**
 * Pure YouTube analysis helpers (no I/O): benchmarks, cadence, best publish day and
 * plain-language insights. Kept free of server-only imports so they are unit-tested.
 */
import type { Insight } from "@/lib/insights/types";

export type ContentType = "short" | "video" | "live";

export const TYPE_LABEL: Record<ContentType, string> = {
  short: "Shorts",
  video: "Long-form",
  live: "Live streams",
};

export interface VideoFacts {
  id: string;
  title: string;
  publishedAt: string; // ISO timestamp (UTC)
  type: ContentType;
  views: number;
  likes: number | null;
  comments: number | null;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Likes + comments per view (public engagement; YouTube Studio uses a similar ratio). */
export function engagementRate(v: {
  views: number;
  likes: number | null;
  comments: number | null;
}): number | null {
  if (!v.views) return null;
  return ((v.likes ?? 0) + (v.comments ?? 0)) / v.views;
}

/** Whole days between an ISO timestamp and `now` (min 1 so views/day is finite). */
export function ageDays(publishedAt: string, now: number): number {
  return Math.max(1, Math.floor((now - Date.parse(publishedAt)) / 86_400_000));
}

export type PerformanceLabel =
  "Breakout" | "Above typical" | "Typical" | "Below typical" | "Too new";

/**
 * Compare each video with the median of the same content type (Shorts vs Shorts, etc.).
 * Videos under 3 days old are "Too new": early views say little about final performance.
 */
export function benchmark<T extends VideoFacts>(videos: T[], now: number) {
  const medians = new Map<ContentType, number | null>();
  for (const type of ["short", "video", "live"] as ContentType[]) {
    medians.set(
      type,
      median(
        videos
          .filter((v) => v.type === type && ageDays(v.publishedAt, now) >= 3)
          .map((v) => v.views),
      ),
    );
  }
  return videos.map((v) => {
    const m = medians.get(v.type) ?? null;
    const vsTypical = m ? v.views / m : null;
    let label: PerformanceLabel;
    if (ageDays(v.publishedAt, now) < 3) label = "Too new";
    else if (vsTypical === null) label = "Typical";
    else if (vsTypical >= 3) label = "Breakout";
    else if (vsTypical >= 1.5) label = "Above typical";
    else if (vsTypical <= 0.5) label = "Below typical";
    else label = "Typical";
    return { ...v, vsTypical, performance: label };
  });
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** Weekday (Mon = 0) and hour of a UTC timestamp in the report time zone. */
export function localWeekdayHour(iso: string, timeZone: string): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  return { weekday: Math.max(0, WEEKDAYS.indexOf(wd as (typeof WEEKDAYS)[number])), hour };
}

/** Median views by publish weekday, for videos at least 7 days old (so new uploads don't drag it down). */
export function publishDayStats(videos: VideoFacts[], timeZone: string, now: number) {
  const buckets: number[][] = WEEKDAYS.map(() => []);
  for (const v of videos) {
    if (ageDays(v.publishedAt, now) < 7) continue;
    buckets[localWeekdayHour(v.publishedAt, timeZone).weekday]!.push(v.views);
  }
  return WEEKDAYS.map((day, i) => ({
    day,
    videos: buckets[i]!.length,
    medianViews: median(buckets[i]!) ?? 0,
  }));
}

/** Upload counts per calendar month (YYYY-MM) for the last `months` months, split by type. */
export function monthlyCadence(videos: VideoFacts[], today: string, months = 12) {
  const keys: string[] = [];
  const [y, m] = today.split("-").map(Number) as [number, number];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  const counts: Record<ContentType, number[]> = {
    short: keys.map(() => 0),
    video: keys.map(() => 0),
    live: keys.map(() => 0),
  };
  for (const v of videos) {
    const i = keys.indexOf(v.publishedAt.slice(0, 7));
    if (i >= 0) counts[v.type][i]! += 1;
  }
  return { months: keys, counts };
}

/** Average days between the last N uploads (null with fewer than 2). */
export function averageGapDays(videos: VideoFacts[], n = 10): number | null {
  const t = videos
    .map((v) => Date.parse(v.publishedAt))
    .sort((a, b) => b - a)
    .slice(0, n);
  if (t.length < 2) return null;
  return (t[0]! - t[t.length - 1]!) / 86_400_000 / (t.length - 1);
}

const fmtN = (n: number) =>
  n >= 1e7
    ? `${(n / 1e7).toFixed(1)} Cr`
    : n >= 1e5
      ? `${(n / 1e5).toFixed(1)} L`
      : n >= 1e3
        ? `${(n / 1e3).toFixed(1)}K`
        : String(Math.round(n));

export interface InsightInput {
  videos: VideoFacts[];
  now: number;
  timeZone: string;
  /** Period views from the Analytics API, current and comparison (when connected). */
  periodViews?: { cur: number; prev: number | null } | null;
  netSubscribers?: { cur: number; prev: number | null } | null;
}

/** Plain-language observations, strongest first. Each says what happened and what to do. */
export function youtubeInsights(input: InsightInput): Insight[] {
  const { videos, now, timeZone } = input;
  const out: (Insight | null)[] = [];
  if (!videos.length) return [];

  // 1) Upload cadence: how long since the last upload vs the usual gap.
  const latest = Math.max(...videos.map((v) => Date.parse(v.publishedAt)));
  const sinceLast = Math.floor((now - latest) / 86_400_000);
  const gap = averageGapDays(videos);
  if (gap !== null && sinceLast > Math.max(7, gap * 1.5)) {
    out.push({
      tone: "warning",
      weight: 90,
      text: `No upload for ${sinceLast} days; the channel usually posts every ${Math.max(1, Math.round(gap))} days.`,
      action:
        "Schedule the next upload. Gaps longer than usual tend to lower reach for the next video.",
    });
  } else if (gap !== null) {
    out.push({
      tone: "positive",
      weight: 20,
      text: `On schedule: last upload ${sinceLast === 0 ? "today" : `${sinceLast} day${sinceLast === 1 ? "" : "s"} ago`}, usual gap ${Math.max(1, Math.round(gap))} days.`,
    });
  }

  // 2) Format comparison: Shorts vs long-form median views.
  const mature = videos.filter((v) => ageDays(v.publishedAt, now) >= 7);
  const mShort = median(mature.filter((v) => v.type === "short").map((v) => v.views));
  const mLong = median(mature.filter((v) => v.type === "video").map((v) => v.views));
  const nShort = mature.filter((v) => v.type === "short").length;
  const nLong = mature.filter((v) => v.type === "video").length;
  if (mShort && mLong && nShort >= 3 && nLong >= 3) {
    const r = mShort / mLong;
    if (r >= 1.5 || r <= 0.67) {
      const winner = r >= 1 ? "Shorts" : "Long-form videos";
      const x = r >= 1 ? r : 1 / r;
      out.push({
        tone: "action",
        weight: 70,
        text: `${winner} get ${x.toFixed(1)}× the views of ${r >= 1 ? "long-form videos" : "Shorts"} (median ${fmtN(Math.max(mShort, mLong))} vs ${fmtN(Math.min(mShort, mLong))}).`,
        action:
          r >= 1
            ? "Cut Shorts from your best long-form videos to pull viewers to the channel."
            : "Put more effort into long-form; use Shorts as teasers that link to them.",
      });
    }
  }

  // 3) Best publish day (needs at least 3 videos on that day and 10 overall).
  const days = publishDayStats(videos, timeZone, now).filter((d) => d.videos >= 3);
  if (days.length >= 2 && mature.length >= 10) {
    const best = days.reduce((a, b) => (b.medianViews > a.medianViews ? b : a));
    const overall = median(mature.map((v) => v.views)) ?? 0;
    if (overall && best.medianViews >= overall * 1.25) {
      out.push({
        tone: "info",
        weight: 50,
        text: `Videos published on ${best.day} get the most views (median ${fmtN(best.medianViews)}, ${Math.round((best.medianViews / overall - 1) * 100)}% above the channel median).`,
        action: `Try publishing your next important video on ${best.day}.`,
      });
    }
  }

  // 4) Breakouts among recent uploads (last 90 days).
  const recent = benchmark(videos, now).filter(
    (v) => ageDays(v.publishedAt, now) <= 90 && v.performance === "Breakout",
  );
  if (recent.length) {
    const top = recent.reduce((a, b) => ((b.vsTypical ?? 0) > (a.vsTypical ?? 0) ? b : a));
    out.push({
      tone: "positive",
      weight: 80,
      text: `"${top.title.slice(0, 70)}${top.title.length > 70 ? "…" : ""}" is a breakout: ${(top.vsTypical ?? 0).toFixed(1)}× the views of a typical ${TYPE_LABEL[top.type].toLowerCase().replace(/s$/, "")}.`,
      action:
        "Make a follow-up on the same topic while interest is high, and pin it on the channel home page.",
    });
  }

  // 5) Period momentum (Analytics API).
  const pv = input.periodViews;
  if (pv && pv.prev) {
    const ch = (pv.cur - pv.prev) / pv.prev;
    if (Math.abs(ch) >= 0.15) {
      out.push({
        tone: ch > 0 ? "positive" : "negative",
        weight: 85,
        text: `Views ${ch > 0 ? "rose" : "fell"} ${Math.round(Math.abs(ch) * 100)}% vs the comparison period (${fmtN(pv.cur)} vs ${fmtN(pv.prev)}).`,
        action:
          ch > 0
            ? "Check Discovery to see which traffic source drove the rise, and repeat it."
            : "Check Discovery for the source that dropped (search, suggested or browse).",
      });
    }
  }
  const ns = input.netSubscribers;
  if (ns && ns.cur < 0) {
    out.push({
      tone: "negative",
      weight: 75,
      text: `The channel lost ${Math.abs(ns.cur)} subscribers net in this period.`,
      action: "Look for the uploads with the most unsubscribes and the comments on them.",
    });
  }

  // 6) Engagement leaders (likes + comments per view), recent mature videos.
  const eng = mature
    .filter((v) => v.views >= 100)
    .map((v) => ({ v, er: engagementRate(v) ?? 0 }))
    .sort((a, b) => b.er - a.er);
  const chMed = median(eng.map((e) => e.er));
  if (eng.length >= 5 && chMed && eng[0]!.er >= chMed * 2) {
    out.push({
      tone: "info",
      weight: 40,
      text: `"${eng[0]!.v.title.slice(0, 70)}${eng[0]!.v.title.length > 70 ? "…" : ""}" has the most engaged audience: ${(eng[0]!.er * 100).toFixed(1)}% likes + comments per view, ${(eng[0]!.er / chMed).toFixed(1)}× the channel median.`,
      action: "Reply to its comments; they are your most engaged viewers.",
    });
  }

  return out
    .filter((i): i is Insight => Boolean(i))
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
    .slice(0, 5);
}

/** Friendly names for YouTube Analytics enum values. */
export const TRAFFIC_SOURCE_LABEL: Record<string, string> = {
  YT_SEARCH: "YouTube search",
  RELATED_VIDEO: "Suggested videos",
  YT_RELATED: "Suggested videos",
  SUBSCRIBER: "Subscriptions feed",
  YT_CHANNEL: "Channel pages",
  YT_OTHER_PAGE: "Other YouTube pages",
  YT_PLAYLIST_PAGE: "Playlist pages",
  PLAYLIST: "Playlists",
  EXT_URL: "External websites",
  NO_LINK_OTHER: "Direct or unknown",
  NO_LINK_EMBEDDED: "Embedded (no link)",
  NOTIFICATION: "Notifications",
  END_SCREEN: "End screens",
  ANNOTATION: "Annotations",
  CAMPAIGN_CARD: "Campaign cards",
  ADVERTISING: "YouTube ads",
  PROMOTED: "Promoted",
  SHORTS: "Shorts feed",
  SHORTS_CONTENT_LINKS: "Shorts related links",
  HASHTAGS: "Hashtag pages",
  SOUND_PAGE: "Sound pages",
  VIDEO_REMIXES: "Remixes",
  LIVE_REDIRECT: "Live redirects",
  PRODUCT_PAGE: "Product pages",
  IMMERSIVE_LIVE: "Immersive live",
  BROWSE: "Browse features",
  YT_BROWSE: "Browse features (home)",
};

export const PLAYBACK_LOCATION_LABEL: Record<string, string> = {
  WATCH: "YouTube watch page",
  BROWSE: "Home and browse",
  CHANNEL: "Channel page",
  EMBEDDED: "Embedded on other sites",
  EXTERNAL_APP: "External apps",
  MOBILE: "Mobile web",
  SEARCH: "Search results",
  SHORTS_FEED: "Shorts feed",
  IMMERSIVE_LIVE_FEED: "Live feed",
  YT_OTHER: "Other YouTube",
};

export const DEVICE_LABEL: Record<string, string> = {
  MOBILE: "Mobile",
  DESKTOP: "Computer",
  TABLET: "Tablet",
  TV: "TV",
  GAME_CONSOLE: "Game console",
  AUTOMOTIVE: "Car",
  WEARABLE: "Wearable",
  UNKNOWN_PLATFORM: "Unknown",
};

export const CREATOR_TYPE_LABEL: Record<string, string> = {
  VIDEO_ON_DEMAND: "Long-form",
  SHORTS: "Shorts",
  LIVE_STREAM: "Live streams",
  STORY: "Stories",
  UNSPECIFIED: "Other",
};

export function prettyEnum(map: Record<string, string>, v: string): string {
  return (
    map[v] ??
    v
      .toLowerCase()
      .replace(/_/g, " ")
      .replace(/^\w/, (c) => c.toUpperCase())
  );
}

/** "age25-34" → "25–34", "age65-" → "65+". */
export function ageLabel(a: string): string {
  const m = /^age(\d+)-(\d*)$/.exec(a);
  if (!m) return a;
  return m[2] ? `${m[1]}–${m[2]}` : `${m[1]}+`;
}

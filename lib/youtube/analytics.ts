import "server-only";
import { z } from "zod";
import { cached, ttlForRangeEnd } from "@/lib/cache";
import { getGoogleCredentials } from "@/lib/env";
import { googleJson } from "@/lib/google/request";
import type { DateRange } from "@/lib/metrics/periods";

/**
 * YouTube Analytics API v2 — private channel metrics (watch time, retention, traffic sources,
 * audience). Needs YT_CLIENT_ID / YT_CLIENT_SECRET / YT_REFRESH_TOKEN with yt-analytics.readonly.
 * One endpoint: GET /v2/reports. Responses are cached like GA4 (15 min recent, 24 h closed ranges).
 */

const URL_BASE = "https://youtubeanalytics.googleapis.com/v2/reports";

export function isYoutubeAnalyticsConfigured() {
  return getGoogleCredentials("youtube").ok;
}

export interface YtQuery {
  metrics: string[];
  dimensions?: string[];
  filters?: string;
  sort?: string;
  maxResults?: number;
}

export type YtRow = Record<string, string | number>;

const Report = z.object({
  columnHeaders: z.array(z.object({ name: z.string() })).default([]),
  rows: z.array(z.array(z.union([z.string(), z.number()]))).optional(),
});

export async function ytReport(q: YtQuery, range: DateRange): Promise<YtRow[]> {
  const params = new URLSearchParams({
    ids: "channel==MINE",
    startDate: range.start,
    endDate: range.end,
    metrics: q.metrics.join(","),
  });
  if (q.dimensions?.length) params.set("dimensions", q.dimensions.join(","));
  if (q.filters) params.set("filters", q.filters);
  if (q.sort) params.set("sort", q.sort);
  if (q.maxResults) params.set("maxResults", String(q.maxResults));
  const key = { q, range };
  const res = await cached("youtube-analytics", key, ttlForRangeEnd(range.end), () =>
    googleJson({
      client: "youtube",
      service: "youtube-analytics",
      url: `${URL_BASE}?${params.toString()}`,
      schema: Report,
    }),
  );
  const headers = res.value.columnHeaders.map((h) => h.name);
  return (res.value.rows ?? []).map((r) =>
    Object.fromEntries(headers.map((h, i) => [h, r[i] ?? 0])),
  );
}

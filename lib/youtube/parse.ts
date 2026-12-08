/** Pure parsing helpers for Data API values (client- and test-safe). */

export type YtContentType = "short" | "video" | "live";

/** ISO 8601 duration ("PT1H2M3S", "P1DT2H") → seconds. */
export function parseIsoDuration(d: string | undefined): number {
  if (!d) return 0;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(d);
  if (!m) return 0;
  const [, days, h, min, s] = m;
  return (
    Number(days ?? 0) * 86400 +
    Number(h ?? 0) * 3600 +
    Number(min ?? 0) * 60 +
    Math.round(Number(s ?? 0))
  );
}

/**
 * Shorts can't be identified from the Data API, so: a past/ongoing live broadcast = live;
 * ≤ 3 minutes = Short (YouTube's Shorts limit since Oct 2024); otherwise long-form video.
 */
export function classifyVideo(durationSec: number, wasLive: boolean): YtContentType {
  if (wasLive) return "live";
  if (durationSec > 0 && durationSec <= 180) return "short";
  return "video";
}

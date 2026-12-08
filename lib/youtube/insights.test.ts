import { describe, expect, it } from "vitest";
import { parseIsoDuration, classifyVideo } from "./parse";
import {
  ageLabel,
  averageGapDays,
  benchmark,
  engagementRate,
  localWeekdayHour,
  median,
  monthlyCadence,
  publishDayStats,
  youtubeInsights,
  type VideoFacts,
} from "./insights";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const v = (
  id: string,
  age: number,
  views: number,
  type: VideoFacts["type"] = "video",
  likes = 0,
  comments = 0,
): VideoFacts => ({
  id,
  title: `Video ${id}`,
  publishedAt: daysAgo(age),
  type,
  views,
  likes,
  comments,
});

describe("parsing", () => {
  it("parses ISO 8601 durations", () => {
    expect(parseIsoDuration("PT45S")).toBe(45);
    expect(parseIsoDuration("PT3M")).toBe(180);
    expect(parseIsoDuration("PT1H2M3S")).toBe(3723);
    expect(parseIsoDuration("P1DT1H")).toBe(90000);
    expect(parseIsoDuration("P0D")).toBe(0);
    expect(parseIsoDuration(undefined)).toBe(0);
  });
  it("classifies Shorts, long-form and live", () => {
    expect(classifyVideo(59, false)).toBe("short");
    expect(classifyVideo(180, false)).toBe("short");
    expect(classifyVideo(181, false)).toBe("video");
    expect(classifyVideo(30, true)).toBe("live");
    expect(classifyVideo(0, false)).toBe("video");
  });
});

describe("stats", () => {
  it("median", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
  it("engagement rate", () => {
    expect(engagementRate({ views: 0, likes: 5, comments: 1 })).toBeNull();
    expect(engagementRate({ views: 100, likes: 4, comments: 1 })).toBeCloseTo(0.05);
    expect(engagementRate({ views: 100, likes: null, comments: null })).toBe(0);
  });
  it("age label", () => {
    expect(ageLabel("age25-34")).toBe("25–34");
    expect(ageLabel("age65-")).toBe("65+");
  });
  it("average gap between uploads", () => {
    expect(averageGapDays([v("a", 1, 1)])).toBeNull();
    expect(averageGapDays([v("a", 0, 1), v("b", 7, 1), v("c", 14, 1)])).toBeCloseTo(7);
  });
});

describe("benchmark", () => {
  it("compares within the same content type and skips brand-new videos", () => {
    const vids = [
      v("a", 30, 100),
      v("b", 30, 100),
      v("c", 30, 400),
      v("d", 1, 5),
      v("s1", 30, 5000, "short"),
      v("s2", 30, 5000, "short"),
    ];
    const r = Object.fromEntries(benchmark(vids, NOW).map((x) => [x.id, x]));
    expect(r.c!.performance).toBe("Breakout");
    expect(r.a!.performance).toBe("Typical");
    expect(r.d!.performance).toBe("Too new");
    expect(r.s1!.performance).toBe("Typical"); // Shorts aren't judged against long-form
  });
});

describe("time helpers", () => {
  it("converts to the report time zone", () => {
    // 2026-12-06 is a Sunday; 20:00 UTC = 01:30 Monday in IST.
    expect(localWeekdayHour("2026-12-06T20:00:00Z", "Asia/Calcutta")).toEqual({
      weekday: 0,
      hour: 1,
    });
  });
  it("monthly cadence buckets the last 12 months", () => {
    const c = monthlyCadence([v("a", 3, 1), v("b", 3, 1, "short"), v("c", 400, 1)], "2026-12-08");
    expect(c.months).toHaveLength(12);
    expect(c.months.at(-1)).toBe("2026-12");
    expect(c.counts.video.at(-1)).toBe(1);
    expect(c.counts.short.at(-1)).toBe(1);
    expect(c.counts.video.reduce((a, b) => a + b, 0)).toBe(1);
  });
  it("publish day stats ignore videos under a week old", () => {
    const s = publishDayStats([v("a", 2, 999), v("b", 10, 50)], "UTC", NOW);
    expect(s.reduce((t, d) => t + d.videos, 0)).toBe(1);
  });
});

describe("insights", () => {
  it("flags a slipping upload cadence", () => {
    const vids = [v("a", 40, 10), v("b", 47, 10), v("c", 54, 10), v("d", 61, 10)];
    const ins = youtubeInsights({ videos: vids, now: NOW, timeZone: "UTC" });
    expect(ins[0]!.tone).toBe("warning");
    expect(ins[0]!.text).toMatch(/No upload for 40 days/);
  });
  it("compares Shorts with long-form", () => {
    const vids = [
      ...[1, 2, 3].map((i) => v(`s${i}`, 10 + i, 3000, "short")),
      ...[1, 2, 3].map((i) => v(`l${i}`, 10 + i, 1000)),
    ];
    const ins = youtubeInsights({ videos: vids, now: NOW, timeZone: "UTC" });
    expect(ins.some((i) => /Shorts get 3\.0× the views/.test(i.text))).toBe(true);
  });
  it("reports period view changes when Analytics is connected", () => {
    const ins = youtubeInsights({
      videos: [v("a", 1, 1), v("b", 2, 1)],
      now: NOW,
      timeZone: "UTC",
      periodViews: { cur: 1200, prev: 1000 },
    });
    expect(ins.some((i) => /Views rose 20%/.test(i.text))).toBe(true);
  });
  it("returns nothing for an empty channel", () => {
    expect(youtubeInsights({ videos: [], now: NOW, timeZone: "UTC" })).toEqual([]);
  });
});

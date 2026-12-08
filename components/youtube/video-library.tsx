"use client";

import { useQuery } from "@tanstack/react-query";
import { BarChart3, ChevronDown, Download, ExternalLink, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { TrendChart } from "@/components/charts/trend-chart";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useFmt } from "@/components/ui/fmt";
import type { YtVideoRow } from "@/lib/modules/youtube";
import { cn } from "@/lib/utils";
import { PerformanceBadge, Thumb, timeAgo, TypeBadge, ytUrl } from "./parts";

type TypeFilter = "all" | "video" | "short" | "live";
type PerfFilter = "all" | "winners" | "under";
type SortKey =
  | "periodViews"
  | "watchHours"
  | "views"
  | "newest"
  | "viewsPerDay"
  | "engagementRate"
  | "vsTypical";

const SORTS: { id: SortKey; label: string; analytics?: boolean }[] = [
  { id: "periodViews", label: "Views in period", analytics: true },
  { id: "watchHours", label: "Watch hours in period", analytics: true },
  { id: "views", label: "Lifetime views" },
  { id: "newest", label: "Newest first" },
  { id: "viewsPerDay", label: "Views per day" },
  { id: "engagementRate", label: "Engagement rate" },
  { id: "vsTypical", label: "Vs typical video" },
];

const PAGE = 25;

export function VideoLibrary({
  videos,
  counts,
  hasPeriod,
}: {
  videos: YtVideoRow[];
  counts: { all: number; short: number; video: number; live: number; breakout: number };
  hasPeriod: boolean;
}) {
  const { fmt } = useFmt();
  const [type, setType] = useState<TypeFilter>("all");
  const [perf, setPerf] = useState<PerfFilter>("all");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>(hasPeriod ? "periodViews" : "views");
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = videos.filter(
      (v) =>
        (type === "all" || v.type === type) &&
        (perf === "all" ||
          (perf === "winners"
            ? v.performance === "Breakout" || v.performance === "Above typical"
            : v.performance === "Below typical")) &&
        (!needle ||
          v.title.toLowerCase().includes(needle) ||
          v.tags.some((t) => t.toLowerCase().includes(needle))),
    );
    const val = (v: YtVideoRow): number =>
      sort === "newest"
        ? Date.parse(v.publishedAt)
        : ((v[sort as keyof YtVideoRow] as number | null | undefined) ?? -1);
    return [...list].sort((a, b) => val(b) - val(a));
  }, [videos, type, perf, q, sort]);

  const tabs: { id: TypeFilter; label: string; n: number }[] = [
    { id: "all", label: "All videos", n: counts.all },
    { id: "video", label: "Long-form", n: counts.video },
    { id: "short", label: "Shorts", n: counts.short },
    { id: "live", label: "Live", n: counts.live },
  ];

  const exportCsv = () => {
    const cols: [string, (v: YtVideoRow) => unknown][] = [
      ["Title", (v) => v.title],
      ["URL", (v) => ytUrl(v.id)],
      ["Format", (v) => v.typeLabel],
      ["Published", (v) => v.publishedDate],
      ["Duration (s)", (v) => v.durationSec],
      ["Views", (v) => v.views],
      ["Likes", (v) => v.likes],
      ["Comments", (v) => v.comments],
      ["Views per day", (v) => Math.round(v.viewsPerDay)],
      ["Engagement rate", (v) => v.engagementRate],
      ["Vs typical", (v) => v.vsTypical],
      ["Performance", (v) => v.performance],
      ...(hasPeriod
        ? ([
            ["Views in period", (v) => v.periodViews],
            ["Watch hours in period", (v) => v.watchHours],
            ["Avg % viewed", (v) => v.avgViewPct],
            ["Subscribers gained", (v) => v.subsGained],
          ] as [string, (v: YtVideoRow) => unknown][])
        : []),
    ];
    const esc = (x: unknown) => {
      const s = x === null || x === undefined ? "" : String(x);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [
      cols.map((c) => esc(c[0])).join(","),
      ...rows.map((v) => cols.map((c) => esc(c[1](v))).join(",")),
    ].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "youtube-videos.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card>
      <div className="space-y-3 border-b border-line p-4 md:p-5">
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Format">
          {tabs
            .filter((t) => t.id === "all" || t.n > 0)
            .map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={type === t.id}
                onClick={() => {
                  setType(t.id);
                  setLimit(PAGE);
                }}
                className={cn(
                  "inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600",
                  type === t.id
                    ? "border-ink bg-ink text-white"
                    : "border-line bg-white text-ink hover:bg-slate-50",
                )}
              >
                {t.label}
                <span
                  className={cn(
                    "num rounded-full px-1.5 text-caption",
                    type === t.id ? "bg-white/20" : "bg-slate-100 text-muted",
                  )}
                >
                  {t.n}
                </span>
              </button>
            ))}
        </div>
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <label className="relative flex-1">
            <span className="sr-only">Search videos</span>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
              aria-hidden
            />
            <input
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setLimit(PAGE);
              }}
              placeholder="Search titles and tags"
              className="h-10 w-full rounded-xl border border-line bg-white pl-9 pr-3 text-body text-ink placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Performance"
              className="flex h-10 rounded-xl border border-line bg-white p-1"
            >
              {(
                [
                  ["all", "All"],
                  ["winners", "Winners"],
                  ["under", "Underperformers"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  aria-pressed={perf === id}
                  onClick={() => {
                    setPerf(id);
                    setLimit(PAGE);
                  }}
                  className={cn(
                    "rounded-lg px-3 text-body transition-colors",
                    perf === id
                      ? "bg-brand-700 font-semibold text-white"
                      : "text-ink hover:bg-slate-50",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="relative">
              <span className="sr-only">Sort by</span>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                className="h-10 appearance-none rounded-xl border border-line bg-white pl-3 pr-9 text-body text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
              >
                {SORTS.filter((s) => !s.analytics || hasPeriod).map((s) => (
                  <option key={s.id} value={s.id}>
                    Sort: {s.label}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink"
                aria-hidden
              />
            </label>
            <Button variant="secondary" onClick={exportCsv} aria-label="Download CSV">
              <Download aria-hidden /> CSV
            </Button>
          </div>
        </div>
        <p className="text-caption text-muted" aria-live="polite">
          {rows.length} {rows.length === 1 ? "video" : "videos"}. Each is compared with the typical
          (median) video of the same format, so Shorts and long-form are judged fairly.
        </p>
      </div>

      {/* Column header (desktop) */}
      <div
        className={cn(
          "hidden gap-4 border-b border-line bg-slate-50/70 px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted lg:grid",
          hasPeriod
            ? "lg:grid-cols-[minmax(0,1fr)_96px_96px_96px_96px_96px_20px]"
            : "lg:grid-cols-[minmax(0,1fr)_110px_110px_110px_20px]",
        )}
      >
        <span>Video</span>
        {hasPeriod && <span className="text-right">Period views</span>}
        {hasPeriod && <span className="text-right">Avg % viewed</span>}
        <span className="text-right">Lifetime views</span>
        <span className="text-right">Views / day</span>
        <span className="text-right">Engagement</span>
        <span />
      </div>

      {rows.length === 0 ? (
        <p className="px-5 py-12 text-center text-body text-muted">
          No videos match these filters.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.slice(0, limit).map((v) => {
            const isOpen = open === v.id;
            return (
              <li key={v.id}>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setOpen(isOpen ? null : v.id)}
                  className={cn(
                    "grid w-full items-center gap-x-4 gap-y-2 px-4 py-3 text-left transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-600 md:px-5",
                    "grid-cols-[minmax(0,1fr)_20px]",
                    hasPeriod
                      ? "lg:grid-cols-[minmax(0,1fr)_96px_96px_96px_96px_96px_20px]"
                      : "lg:grid-cols-[minmax(0,1fr)_110px_110px_110px_20px]",
                    isOpen && "bg-slate-50",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Thumb video={v} className="w-32" />
                    <div className="min-w-0">
                      <p className="line-clamp-2 text-body font-medium text-ink">{v.title}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-muted">
                        <TypeBadge type={v.type} label={v.typeLabel} />
                        <PerformanceBadge label={v.performance} ratio={v.vsTypical} />
                        <span>{timeAgo(v.publishedAt)}</span>
                      </div>
                      {/* Compact metrics on small screens */}
                      <p className="num mt-1 text-caption text-muted lg:hidden">
                        {fmt(v.views, "compact")} views ·{" "}
                        {fmt(Math.round(v.viewsPerDay), "compact")}/day ·{" "}
                        {fmt(v.engagementRate, "percent")} engagement
                      </p>
                    </div>
                  </div>
                  {hasPeriod && <Metric value={fmt(v.periodViews ?? 0, "compact")} />}
                  {hasPeriod && (
                    <Metric
                      value={v.avgViewPct === undefined ? "—" : fmt(v.avgViewPct, "percent")}
                    />
                  )}
                  <Metric value={fmt(v.views, "compact")} strong />
                  <Metric value={fmt(Math.round(v.viewsPerDay), "compact")} />
                  <Metric value={fmt(v.engagementRate, "percent")} />
                  <ChevronDown
                    className={cn("size-4 text-muted transition-transform", isOpen && "rotate-180")}
                    aria-hidden
                  />
                </button>
                {isOpen && <VideoDetails v={v} hasPeriod={hasPeriod} />}
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > limit && (
        <div className="border-t border-line p-3 text-center">
          <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
            Show {Math.min(PAGE, rows.length - limit)} more of {rows.length - limit}
          </Button>
        </div>
      )}
    </Card>
  );
}

function Metric({ value, strong }: { value: string; strong?: boolean }) {
  return (
    <span
      className={cn(
        "num hidden text-right text-body lg:block",
        strong ? "font-semibold text-ink" : "text-ink",
      )}
    >
      {value}
    </span>
  );
}

function VideoDetails({ v, hasPeriod }: { v: YtVideoRow; hasPeriod: boolean }) {
  const { fmt } = useFmt();
  const published = new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }).format(new Date(v.publishedAt));
  const facts: [string, string][] = [
    ["Published", `${published} IST`],
    ["Likes", fmt(v.likes, "number")],
    ["Comments", fmt(v.comments, "number")],
    [
      "Vs typical " + v.typeLabel.toLowerCase().replace(/s$/, ""),
      v.vsTypical === null ? "—" : `${v.vsTypical.toFixed(1)}×`,
    ],
    ["Captions", v.hasCaptions ? "Yes" : "No"],
    ["Quality", v.isHd ? "HD" : "SD"],
  ];
  if (hasPeriod) {
    facts.push(
      ["Watch hours (period)", fmt(v.watchHours ?? 0, "decimal")],
      [
        "Avg view duration",
        v.avgViewDuration === undefined ? "—" : fmt(v.avgViewDuration, "duration"),
      ],
      ["Subscribers gained (period)", fmt(v.subsGained ?? 0, "number")],
    );
  }
  return (
    <div className="grid gap-5 border-t border-line bg-slate-50/60 px-4 py-4 md:px-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      <div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          {facts.map(([k, val]) => (
            <div key={k}>
              <dt className="text-caption text-muted">{k}</dt>
              <dd className="num text-body font-medium text-ink">{val}</dd>
            </div>
          ))}
        </dl>
        {v.tags.length > 0 && (
          <div className="mt-4">
            <p className="text-caption text-muted">Tags</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {v.tags.slice(0, 15).map((t) => (
                <span
                  key={t}
                  className="rounded-md border border-line bg-white px-2 py-0.5 text-caption text-ink"
                >
                  {t}
                </span>
              ))}
            </div>
          </div>
        )}
        {!v.hasCaptions && v.type !== "short" && (
          <p className="mt-3 text-caption text-amber-800">
            Tip: add captions. They make the video searchable and help viewers watching without
            sound.
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button asChild size="sm" variant="secondary">
            <a href={ytUrl(v.id)} target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden /> Watch on YouTube
            </a>
          </Button>
          <Button asChild size="sm" variant="ghost">
            <a
              href={`https://studio.youtube.com/video/${v.id}/analytics`}
              target="_blank"
              rel="noreferrer"
            >
              <BarChart3 aria-hidden /> Open in Studio
            </a>
          </Button>
        </div>
      </div>
      <Retention videoId={v.id} durationSec={v.durationSec} enabled={hasPeriod} />
    </div>
  );
}

function Retention({
  videoId,
  durationSec,
  enabled,
}: {
  videoId: string;
  durationSec: number;
  enabled: boolean;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ["yt-retention", videoId],
    enabled,
    staleTime: 30 * 60_000,
    queryFn: async () =>
      (await (
        await fetch(`/api/youtube/retention?video=${encodeURIComponent(videoId)}`)
      ).json()) as {
        connected: boolean;
        points?: { at: number; watch: number; relative: number }[];
        error?: { message: string };
      },
  });
  const box = "rounded-xl border border-line bg-white p-4";
  if (!enabled)
    return (
      <div className={cn(box, "flex items-center justify-center text-center text-body text-muted")}>
        Connect YouTube Analytics to see where viewers stop watching this video.
      </div>
    );
  if (isLoading)
    return <div className={cn(box, "h-[230px] animate-pulse bg-slate-100")} aria-busy="true" />;
  if (!data || data.error)
    return (
      <div className={cn(box, "text-body text-red-800")}>
        Couldn&apos;t load retention: {data?.error?.message ?? "unknown error"}
      </div>
    );
  const pts = data.points ?? [];
  if (!pts.length)
    return (
      <div className={cn(box, "text-body text-muted")}>
        Not enough views yet for a retention curve.
      </div>
    );
  const end = pts.at(-1)!.watch;
  const label = (r: number) => {
    const s = Math.round(r * durationSec);
    return durationSec
      ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
      : `${Math.round(r * 100)}%`;
  };
  return (
    <div className={box}>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-body font-semibold text-ink">Audience retention</p>
        <p className="text-caption text-muted">
          {Math.round(end * 100)}% still watching at the end
        </p>
      </div>
      <TrendChart
        categorical
        label="Share of viewers still watching through the video"
        dates={pts.map((p) => label(p.at))}
        height={190}
        series={[
          {
            name: "Still watching",
            data: pts.map((p) => p.watch),
            format: "percent",
            area: true,
            color: "#EF4444",
          },
        ]}
      />
    </div>
  );
}

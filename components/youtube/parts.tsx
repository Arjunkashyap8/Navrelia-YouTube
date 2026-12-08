"use client";

/* eslint-disable @next/next/no-img-element -- thumbnails come straight from YouTube's CDN */
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Info,
  Lightbulb,
  MessageCircle,
  RefreshCw,
  ThumbsUp,
  TrendingDown,
  Zap,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useFmt } from "@/components/ui/fmt";
import type { Insight } from "@/lib/insights/types";
import type { YtChannel, YtVideoRow } from "@/lib/modules/youtube";
import { cn } from "@/lib/utils";
import type { PerformanceLabel } from "@/lib/youtube/insights";

export const ytUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;

export function formatClock(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export function timeAgo(iso: string, now = Date.now()) {
  const d = Math.floor((now - Date.parse(iso)) / 86_400_000);
  if (d <= 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 30) return `${d} days ago`;
  if (d < 365) return `${Math.floor(d / 30)} mo ago`;
  const y = Math.floor(d / 365);
  return `${y} yr${y > 1 ? "s" : ""} ago`;
}

/** Video thumbnail with duration chip; Shorts get a vertical-video marker. */
export function Thumb({
  video,
  className,
}: {
  video: Pick<YtVideoRow, "thumbnail" | "durationSec" | "type" | "title">;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative aspect-video shrink-0 overflow-hidden rounded-lg bg-slate-100",
        className,
      )}
    >
      {video.thumbnail && (
        <img src={video.thumbnail} alt="" loading="lazy" className="size-full object-cover" />
      )}
      {video.durationSec > 0 && (
        <span className="num absolute bottom-1 right-1 rounded bg-black/75 px-1 text-[10px] font-medium leading-4 text-white">
          {video.type === "live" ? "LIVE" : formatClock(video.durationSec)}
        </span>
      )}
    </div>
  );
}

const TYPE_STYLE = {
  short: "bg-pink-50 text-pink-700 border-pink-200",
  video: "bg-sky-50 text-sky-700 border-sky-200",
  live: "bg-red-50 text-red-700 border-red-200",
} as const;

export function TypeBadge({ type, label }: { type: keyof typeof TYPE_STYLE; label: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-px text-[11px] font-medium",
        TYPE_STYLE[type],
      )}
    >
      {label}
    </span>
  );
}

const PERF_STYLE: Record<PerformanceLabel, string> = {
  Breakout: "bg-emerald-600 text-white border-emerald-600",
  "Above typical": "bg-positive-soft text-green-800 border-green-200",
  Typical: "bg-slate-50 text-slate-600 border-line",
  "Below typical": "bg-warning-soft text-amber-800 border-amber-200",
  "Too new": "bg-info-soft text-blue-800 border-blue-200",
};

export function PerformanceBadge({
  label,
  ratio,
}: {
  label: PerformanceLabel;
  ratio: number | null;
}) {
  const show = ratio !== null && label !== "Too new" && label !== "Typical";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-medium",
        PERF_STYLE[label],
      )}
    >
      {label === "Breakout" && <Zap className="size-3" aria-hidden />}
      {label}
      {show && (
        <span className="num opacity-80">
          · {ratio! >= 10 ? Math.round(ratio!) : ratio!.toFixed(1)}×
        </span>
      )}
    </span>
  );
}

export function RefreshButton({ fetchedAt }: { fetchedAt: number | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const label = fetchedAt
    ? `Updated ${new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" }).format(fetchedAt)}`
    : "Not synced yet";
  return (
    <div className="flex items-center gap-2">
      <span className="text-caption text-muted" title={error ?? undefined}>
        {error ? <span className="text-red-700">Refresh failed</span> : label}
      </span>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || pending}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const res = await fetch("/api/youtube/sync", { method: "POST" });
            const json = (await res.json()) as { ok: boolean; error?: { message: string } };
            if (!json.ok) setError(json.error?.message ?? "Refresh failed");
            start(() => router.refresh());
          } finally {
            setBusy(false);
          }
        }}
      >
        <RefreshCw className={cn(busy || pending ? "animate-spin" : "")} aria-hidden />
        Refresh
      </Button>
    </div>
  );
}

/** Channel identity strip: avatar, name, handle, lifetime totals and a refresh control. */
export function ChannelHeader({
  channel,
  fetchedAt,
  analytics,
}: {
  channel: YtChannel | null;
  fetchedAt: number | null;
  analytics: boolean;
}) {
  const { fmt } = useFmt();
  if (!channel) return null;
  const since = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric" }).format(
    new Date(channel.publishedAt),
  );
  const stats = [
    {
      label: "subscribers",
      value: channel.subscribers === null ? "Hidden" : fmt(channel.subscribers, "compact"),
    },
    { label: "views", value: fmt(channel.views, "compact") },
    { label: "videos", value: fmt(channel.videos, "number") },
  ];
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-4 p-4 md:flex-row md:items-center md:justify-between md:p-5">
        <div className="flex min-w-0 items-center gap-4">
          {channel.thumbnail ? (
            <img
              src={channel.thumbnail}
              alt=""
              referrerPolicy="no-referrer"
              className="size-14 shrink-0 rounded-full border border-line object-cover"
            />
          ) : (
            <div className="flex size-14 shrink-0 items-center justify-center rounded-full bg-red-600 text-xl font-bold text-white">
              {channel.title.slice(0, 1)}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-semibold text-ink">{channel.title}</h2>
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-px text-[11px] font-medium",
                  analytics
                    ? "border-green-200 bg-positive-soft text-green-800"
                    : "border-amber-200 bg-warning-soft text-amber-800",
                )}
              >
                {analytics ? (
                  <CheckCircle2 className="size-3" aria-hidden />
                ) : (
                  <Info className="size-3" aria-hidden />
                )}
                {analytics ? "Full analytics" : "Public data only"}
              </span>
            </div>
            <p className="mt-0.5 text-body text-muted">
              {channel.handle && (
                <a
                  href={`https://www.youtube.com/${channel.handle}`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-ink hover:underline"
                >
                  {channel.handle}
                </a>
              )}
              {channel.handle && " · "}
              On YouTube since {since}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <dl className="flex gap-6">
            {stats.map((s) => (
              <div key={s.label}>
                <dt className="sr-only">{s.label}</dt>
                <dd className="num text-xl font-semibold leading-6 text-ink">{s.value}</dd>
                <dd className="text-caption text-muted">{s.label}</dd>
              </div>
            ))}
          </dl>
          <RefreshButton fetchedAt={fetchedAt} />
        </div>
      </div>
    </Card>
  );
}

const TONE = {
  positive: { icon: CheckCircle2, cls: "text-green-700 bg-positive-soft" },
  negative: { icon: TrendingDown, cls: "text-red-700 bg-negative-soft" },
  warning: { icon: AlertTriangle, cls: "text-amber-700 bg-warning-soft" },
  action: { icon: Lightbulb, cls: "text-brand-700 bg-brand-50" },
  info: { icon: Info, cls: "text-blue-700 bg-info-soft" },
} as const;

/** "What to know" list: one plain sentence per insight plus the suggested action. */
export function InsightList({ items }: { items: Insight[] }) {
  if (!items.length)
    return (
      <p className="py-4 text-body text-muted">
        Not enough uploads yet to spot patterns. Insights appear after about 10 public videos.
      </p>
    );
  return (
    <ul className="space-y-3">
      {items.map((it) => {
        const t = TONE[it.tone];
        const Icon = t.icon;
        return (
          <li key={it.text} className="flex gap-3">
            <span
              className={cn(
                "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg",
                t.cls,
              )}
            >
              <Icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-body font-medium text-ink">{it.text}</p>
              {it.action && <p className="mt-0.5 text-caption text-muted">{it.action}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

type TopVideo = YtVideoRow & { metric: number; metricLabel: string };

/** Ranked video list with thumbnail, format, age and the ranking metric. */
export function TopVideos({ items, fromAnalytics }: { items: TopVideo[]; fromAnalytics: boolean }) {
  const { fmt } = useFmt();
  if (!items.length)
    return (
      <p className="py-6 text-center text-body text-muted">No views recorded in this period yet.</p>
    );
  const max = Math.max(...items.map((i) => i.metric), 1);
  return (
    <ol className="divide-y divide-line">
      {items.map((v, i) => (
        <li key={v.id}>
          <a
            href={ytUrl(v.id)}
            target="_blank"
            rel="noreferrer"
            className="group flex items-center gap-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
          >
            <span className="num w-4 shrink-0 text-center text-caption font-semibold text-muted">
              {i + 1}
            </span>
            <Thumb video={v} className="w-28" />
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-body font-medium text-ink group-hover:text-brand-800">
                {v.title}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-muted">
                <TypeBadge type={v.type} label={v.typeLabel} />
                <span>{timeAgo(v.publishedAt)}</span>
                {fromAnalytics && v.avgViewPct !== undefined && (
                  <span>· {fmt(v.avgViewPct, "percent")} watched</span>
                )}
                {!fromAnalytics && (
                  <span>· {fmt(Math.round(v.viewsPerDay), "compact")} views/day</span>
                )}
              </div>
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                <div
                  className="h-full rounded-full bg-red-500"
                  style={{ width: `${Math.max((v.metric / max) * 100, 2)}%` }}
                />
              </div>
            </div>
            <div className="shrink-0 text-right">
              <p className="num text-body font-semibold text-ink">{fmt(v.metric, "compact")}</p>
              <p className="text-[11px] text-muted">{v.metricLabel}</p>
            </div>
            <ArrowUpRight
              className="size-4 shrink-0 text-slate-300 group-hover:text-brand-700"
              aria-hidden
            />
          </a>
        </li>
      ))}
    </ol>
  );
}

export interface CommentItem {
  id: string;
  author: string;
  authorImage: string | null;
  text: string;
  likes: number;
  replies: number;
  publishedAt: string;
  videoId: string | null;
  videoTitle: string | null;
}

export function CommentsList({ items }: { items: CommentItem[] }) {
  const { fmt } = useFmt();
  if (!items.length)
    return (
      <p className="py-6 text-center text-body text-muted">
        No public comments yet, or comments are turned off.
      </p>
    );
  return (
    <ul className="space-y-4">
      {items.map((c) => (
        <li key={c.id} className="flex gap-3">
          {c.authorImage ? (
            <img
              src={c.authorImage}
              alt=""
              referrerPolicy="no-referrer"
              loading="lazy"
              className="size-8 shrink-0 rounded-full bg-slate-100"
            />
          ) : (
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-caption font-semibold text-slate-600">
              {c.author.replace(/^@/, "").slice(0, 1).toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-caption">
              <span className="font-semibold text-ink">{c.author}</span>{" "}
              <span className="text-muted">· {timeAgo(c.publishedAt)}</span>
            </p>
            <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-body text-ink">{c.text}</p>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-caption text-muted">
              <span className="inline-flex items-center gap-1">
                <ThumbsUp className="size-3" aria-hidden /> {fmt(c.likes, "compact")}
              </span>
              <span className="inline-flex items-center gap-1">
                <MessageCircle className="size-3" aria-hidden /> {fmt(c.replies, "number")}
              </span>
              {c.videoId && (
                <a
                  href={`${ytUrl(c.videoId)}&lc=${c.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="truncate hover:text-ink hover:underline"
                >
                  on “{c.videoTitle ?? "a video"}”
                </a>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Small label/value legend for mix charts (share of total). */
export function ShareList({
  items,
  format = "compact",
}: {
  items: { label: string; value: number; sub?: string }[];
  format?: "compact" | "percent";
}) {
  const { fmt } = useFmt();
  const total = items.reduce((a, i) => a + i.value, 0);
  return (
    <ul className="space-y-2">
      {items.map((it) => (
        <li key={it.label} className="flex items-center justify-between gap-3 text-body">
          <span className="text-ink">
            {it.label}
            {it.sub && <span className="ml-1.5 text-caption text-muted">{it.sub}</span>}
          </span>
          <span className="num font-semibold text-ink">
            {fmt(it.value, format)}
            {format !== "percent" && total > 0 && (
              <span className="ml-2 font-normal text-muted">
                {Math.round((it.value / total) * 100)}%
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

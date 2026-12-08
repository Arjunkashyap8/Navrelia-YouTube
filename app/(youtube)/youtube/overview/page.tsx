import type { Metadata } from "next";
import { BarChart } from "@/components/charts/bar-chart";
import { TrendChart } from "@/components/charts/trend-chart";
import { KpiCard, KpiGrid } from "@/components/kpi/kpi-card";
import { Section } from "@/components/section";
import { Donut } from "@/components/viz/donut";
import { ChannelHeader, CommentsList, InsightList, TopVideos } from "@/components/youtube/parts";
import { ConnectAnalytics, YoutubeSetup, YoutubeSyncError } from "@/components/youtube/setup";
import { getViewContext } from "@/lib/data/context";
import type { RawSearchParams } from "@/lib/filters";
import { formatPercent } from "@/lib/metrics/format";
import { formatRange } from "@/lib/metrics/periods";
import { getYoutubeOverview } from "@/lib/modules/youtube";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

const shortMonth = (ym: string) =>
  new Intl.DateTimeFormat("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" }).format(
    new Date(`${ym}-01T00:00:00Z`),
  );

export default async function YoutubeOverviewPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const ctx = getViewContext(await searchParams);
  const d = await getYoutubeOverview(ctx);
  const st = d.status;

  if (!st.configured) return <YoutubeSetup status={st} />;
  if (!("channel" in d) || !d.channel) {
    return st.syncError ? (
      <YoutubeSyncError message={st.syncError.message} hint={st.syncError.hint} />
    ) : (
      <YoutubeSetup status={st} />
    );
  }

  const period = formatRange(ctx.period.range);
  const mix = d.periodMix ?? d.lifetimeMix.map((m) => ({ label: m.label, value: m.value }));
  const bestDay = d.publishDays.some((p) => p.videos > 0)
    ? d.publishDays.reduce((a, b) => (b.medianViews > a.medianViews ? b : a))
    : null;

  return (
    <div className="space-y-5">
      <ChannelHeader channel={d.channel} fetchedAt={st.fetchedAt} analytics={st.analytics} />
      {st.syncError && <YoutubeSyncError message={st.syncError.message} hint={st.syncError.hint} />}
      {!st.analytics && <ConnectAnalytics compact />}
      {d.analyticsError && (
        <YoutubeSyncError
          message={`YouTube Analytics: ${d.analyticsError.message}`}
          hint={
            d.analyticsError.hint ??
            "Check that the YouTube Analytics API is enabled and the refresh token belongs to the channel owner. Public figures are shown meanwhile."
          }
        />
      )}

      <KpiGrid className="xl:grid-cols-3 2xl:grid-cols-6">
        {d.kpis.map(({ key, ...k }) => (
          <KpiCard key={key} {...k} />
        ))}
      </KpiGrid>

      <div className="grid gap-4 xl:grid-cols-3">
        {d.trend ? (
          <Section
            className="xl:col-span-2"
            title="Views and watch time"
            description={`${period}. The last two days are still being processed by YouTube.`}
          >
            <TrendChart
              label="YouTube views and watch hours over time"
              dates={d.trend.dates}
              height={300}
              preliminaryFrom={d.preliminaryFrom}
              series={[
                {
                  name: "Views",
                  data: d.trend.cur.views ?? [],
                  compare: d.trend.prev?.views,
                  area: true,
                },
                {
                  name: "Watch hours",
                  data: d.trend.cur.watchHours ?? [],
                  axis: 1,
                  format: "decimal",
                },
              ]}
            />
          </Section>
        ) : d.snapshot && d.snapshot.rows.length >= 3 ? (
          <Section
            className="xl:col-span-2"
            title="Daily growth"
            description="New views and subscribers per day, from the daily snapshot the dashboard saves."
            info="Calculated from lifetime totals captured at each sync. YouTube rounds subscriber counts, so small days can show 0. Connect YouTube Analytics for exact daily figures."
          >
            <TrendChart
              label="New views and subscribers per day"
              dates={d.snapshot.rows.slice(1).map((r) => r.date)}
              height={300}
              series={[
                {
                  name: "New views",
                  type: "bar",
                  data: d.snapshot.rows
                    .slice(1)
                    .map((r, i) => Math.max(0, r.views - d.snapshot!.rows[i]!.views)),
                },
                {
                  name: "New subscribers",
                  axis: 1,
                  data: d.snapshot.rows
                    .slice(1)
                    .map((r, i) =>
                      r.subscribers === null || d.snapshot!.rows[i]!.subscribers === null
                        ? null
                        : r.subscribers - d.snapshot!.rows[i]!.subscribers!,
                    ),
                },
              ]}
            />
          </Section>
        ) : (
          <Section
            className="xl:col-span-2"
            title="Your last 20 uploads"
            description="Lifetime views of each recent upload, oldest to newest. A rising row means new videos are reaching more people."
            info="Daily trends need YouTube Analytics. Until it's connected, the dashboard also saves a daily snapshot, so a growth chart appears here after a few days."
          >
            <RecentUploadsChart videos={d.recent20} />
          </Section>
        )}
        <Section
          title="What to know"
          description="Patterns found in your channel's data, with a suggested next step."
        >
          <InsightList items={d.insights} />
        </Section>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section
          title={d.topFromAnalytics ? "Top videos this period" : "Fastest-growing videos"}
          description={
            d.topFromAnalytics
              ? `Most viewed in ${period}.`
              : "Ranked by views per day since publishing, among your last 50 uploads."
          }
        >
          <TopVideos items={d.topVideos} fromAnalytics={d.topFromAnalytics} />
        </Section>
        <Section
          title="Shorts vs long-form"
          description={
            d.periodMix
              ? `Share of views in ${period}.`
              : "Share of lifetime views by format. Shorts = videos up to 3 minutes."
          }
        >
          <div className="grid items-center gap-6 lg:grid-cols-[250px_1fr]">
            <Donut items={mix} unit="views" label="Views by format" />
            <div>
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-line text-left text-caption text-muted">
                    <th className="py-2 font-medium">Format</th>
                    <th className="py-2 text-right font-medium">Videos</th>
                    <th className="py-2 text-right font-medium">Typical views</th>
                    <th className="py-2 text-right font-medium">Engagement</th>
                  </tr>
                </thead>
                <tbody>
                  {d.lifetimeMix.map((m) => (
                    <tr key={m.label} className="border-b border-line/70 last:border-0">
                      <td className="py-2 font-medium text-ink">{m.label}</td>
                      <td className="num py-2 text-right">{m.count}</td>
                      <td className="num py-2 text-right">
                        {m.median === null ? "—" : Math.round(m.median).toLocaleString("en-IN")}
                      </td>
                      <td className="num py-2 text-right">{formatPercent(m.er)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-3 text-caption text-muted">
                Typical views = median lifetime views of videos at least a week old. Engagement =
                likes + comments per view.
              </p>
            </div>
          </div>
        </Section>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section
          title="Upload cadence"
          description="Videos published per month over the last 12 months. Steady publishing helps YouTube recommend you."
        >
          {d.cadence.series.length ? (
            <BarChart
              horizontal={false}
              label="Uploads per month"
              categories={d.cadence.months.map(shortMonth)}
              series={d.cadence.series}
              stacked
              height={260}
            />
          ) : (
            <p className="py-10 text-center text-body text-muted">
              No uploads in the last 12 months.
            </p>
          )}
        </Section>
        <Section
          title="Best day to publish"
          description={
            bestDay && bestDay.medianViews > 0
              ? `Median lifetime views by publish day (IST). ${bestDay.day} leads so far.`
              : "Median lifetime views by publish day (IST)."
          }
          info="Uses videos at least 7 days old. Days with fewer than 3 videos are noisy: treat them as hints, not rules."
        >
          <BarChart
            horizontal={false}
            label="Median views by publish day"
            categories={d.publishDays.map((p) => `${p.day} (${p.videos})`)}
            series={[
              {
                name: "Median views",
                data: d.publishDays.map((p) => Math.round(p.medianViews)),
                color: "#EF4444",
              },
            ]}
            height={260}
          />
        </Section>
      </div>

      <Section
        title="Latest comments"
        description="Newest comments across all videos. Replying quickly builds a loyal audience."
      >
        <CommentsList items={d.comments} />
      </Section>
    </div>
  );
}

function RecentUploadsChart({
  videos,
}: {
  videos: { title: string; views: number; publishedDate: string }[];
}) {
  if (!videos.length)
    return <p className="py-10 text-center text-body text-muted">No public uploads yet.</p>;
  const fmt = (iso: string) =>
    new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }).format(
      new Date(`${iso}T00:00:00Z`),
    );
  return (
    <BarChart
      horizontal={false}
      label="Lifetime views of the last 20 uploads"
      categories={videos.map((v) => fmt(v.publishedDate))}
      series={[{ name: "Views", data: videos.map((v) => v.views), color: "#EF4444" }]}
      height={300}
    />
  );
}

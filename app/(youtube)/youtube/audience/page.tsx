import type { Metadata } from "next";
import { BarChart } from "@/components/charts/bar-chart";
import { TrendChart } from "@/components/charts/trend-chart";
import { Section, SectionError } from "@/components/section";
import { DataTable } from "@/components/table/data-table";
import { Donut } from "@/components/viz/donut";
import { RankedBars } from "@/components/viz/ranked-bars";
import { ChannelHeader } from "@/components/youtube/parts";
import { ConnectAnalytics, YoutubeSetup, YoutubeSyncError } from "@/components/youtube/setup";
import { getViewContext } from "@/lib/data/context";
import type { RawSearchParams } from "@/lib/filters";
import { formatRange } from "@/lib/metrics/periods";
import { getYoutubeAudience } from "@/lib/modules/youtube";
import type { Settled } from "@/lib/safe";
import { storedChannel } from "@/lib/youtube/sync";

export const metadata: Metadata = { title: "Audience & Discovery" };
export const dynamic = "force-dynamic";

/** Render a widget from a settled query, or its error. */
function W<T>({
  s,
  what,
  children,
}: {
  s: Settled<T> | null | undefined;
  what: string;
  children: (data: T) => React.ReactNode;
}) {
  if (!s) return null;
  if (!s.ok) return <SectionError what={what} error={s.error} />;
  return <>{children(s.data)}</>;
}

export default async function YoutubeAudiencePage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const ctx = getViewContext(await searchParams);
  const d = await getYoutubeAudience(ctx);
  const st = d.status;
  if (!st.configured) return <YoutubeSetup status={st} />;
  const channel = storedChannel()?.channel ?? null;

  if (!("traffic" in d)) {
    return (
      <div className="space-y-5">
        <ChannelHeader channel={channel} fetchedAt={st.fetchedAt} analytics={false} />
        {st.syncError && (
          <YoutubeSyncError message={st.syncError.message} hint={st.syncError.hint} />
        )}
        <ConnectAnalytics />
      </div>
    );
  }

  const period = formatRange(ctx.period.range);
  const hasCmp = Boolean(ctx.period.comparison);

  return (
    <div className="space-y-5">
      <ChannelHeader channel={channel} fetchedAt={st.fetchedAt} analytics />

      <Section
        title="How people find your videos"
        description={`Views by traffic source over ${period}. The top five sources are shown; the rest are grouped.`}
      >
        <W s={d.trafficTrend} what="traffic source trend">
          {(t) =>
            t.series.length ? (
              <TrendChart
                label="Views by traffic source over time"
                dates={t.dates}
                height={280}
                series={t.series.map((s) => ({ ...s, stack: "src", area: true }))}
              />
            ) : (
              <p className="py-10 text-center text-body text-muted">No views in this period.</p>
            )
          }
        </W>
      </Section>

      <div className="grid gap-4 xl:grid-cols-3">
        <Section
          className="xl:col-span-2"
          title="Traffic sources"
          description="Where views come from and how long those viewers stay."
          info="Suggested videos and Browse features mean YouTube is recommending you. YouTube search means people looked for your topic. Minutes per view shows how well each source's viewers stick around."
        >
          <W s={d.traffic} what="traffic sources">
            {(rows) => (
              <DataTable
                exportName="youtube-traffic-sources"
                searchable={false}
                pageSize={15}
                defaultSort={{ key: "views" }}
                columns={[
                  { key: "source", label: "Source" },
                  {
                    key: "views",
                    label: "Views",
                    format: "number",
                    bar: true,
                    ...(hasCmp ? { delta: { prevKey: "viewsPrev" } } : {}),
                  },
                  { key: "share", label: "Share", format: "percent" },
                  { key: "watchHours", label: "Watch hours", format: "decimal" },
                  { key: "avgMinutesPerView", label: "Minutes / view", format: "decimal" },
                ]}
                rows={rows}
              />
            )}
          </W>
        </Section>
        <Section
          title="Top YouTube searches"
          description="Search terms that led viewers to your videos."
        >
          <W s={d.search} what="search terms">
            {(items) => (
              <RankedBars
                items={items}
                limit={12}
                emptyText="No YouTube search views in this period."
              />
            )}
          </W>
        </Section>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Section className="xl:col-span-2" title="Countries" description="Where your viewers are.">
          <W s={d.countries} what="countries">
            {(rows) => (
              <DataTable
                exportName="youtube-countries"
                pageSize={10}
                defaultSort={{ key: "views" }}
                columns={[
                  { key: "country", label: "Country" },
                  { key: "views", label: "Views", format: "number", bar: true },
                  { key: "watchHours", label: "Watch hours", format: "decimal" },
                  { key: "avgViewDuration", label: "Avg. view duration", format: "duration" },
                ]}
                rows={rows}
              />
            )}
          </W>
        </Section>
        <Section
          title="Devices"
          description="Views by device. Most YouTube viewing is on phones: design thumbnails to read at small sizes."
        >
          <W s={d.devices} what="devices">
            {(items) => <Donut items={items} unit="views" label="Views by device" />}
          </W>
        </Section>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Section
          className="xl:col-span-2"
          title="Age and gender"
          description="Share of viewers (signed-in viewers only)."
          info="YouTube hides demographics when too few signed-in viewers watched in the period, to protect privacy."
        >
          <W s={d.demographics} what="age and gender">
            {(demo) =>
              demo.ages.length ? (
                <BarChart
                  horizontal={false}
                  label="Viewers by age and gender"
                  categories={demo.ages}
                  series={demo.series}
                  format="percent"
                  height={280}
                />
              ) : (
                <p className="py-10 text-center text-body text-muted">
                  Not enough signed-in viewers in this period to show demographics.
                </p>
              )
            }
          </W>
        </Section>
        <Section title="Subscribers vs everyone else" description="Who does the watching.">
          <W s={d.subscribed} what="subscriber status">
            {(rows) => (
              <div className="space-y-4">
                <Donut
                  items={rows.map((r) => ({ label: r.label, value: r.views }))}
                  unit="views"
                  label="Views by subscriber status"
                />
                <DataTable
                  exportName="youtube-subscribed"
                  searchable={false}
                  columns={[
                    { key: "label", label: "Viewer" },
                    { key: "watchHours", label: "Watch hours", format: "decimal" },
                    { key: "avgViewDuration", label: "Avg. duration", format: "duration" },
                  ]}
                  rows={rows}
                />
              </div>
            )}
          </W>
        </Section>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Section
          title="Where videos are watched"
          description="Playback location: on YouTube or embedded elsewhere."
        >
          <W s={d.playback} what="playback locations">
            {(items) => <RankedBars items={items} limit={8} />}
          </W>
        </Section>
        <Section title="External websites" description="Sites outside YouTube that sent viewers.">
          <W s={d.external} what="external websites">
            {(items) => (
              <RankedBars
                items={items}
                limit={8}
                emptyText="No views from external websites in this period."
              />
            )}
          </W>
        </Section>
        <Section title="Where videos get shared" description="Shares by app or service.">
          <W s={d.sharing} what="sharing services">
            {(items) => (
              <RankedBars items={items} limit={8} emptyText="No shares in this period." />
            )}
          </W>
        </Section>
      </div>
    </div>
  );
}

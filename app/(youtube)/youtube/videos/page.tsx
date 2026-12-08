import type { Metadata } from "next";
import { ChannelHeader } from "@/components/youtube/parts";
import { ConnectAnalytics, YoutubeSetup, YoutubeSyncError } from "@/components/youtube/setup";
import { VideoLibrary } from "@/components/youtube/video-library";
import { getViewContext } from "@/lib/data/context";
import type { RawSearchParams } from "@/lib/filters";
import { getYoutubeVideos } from "@/lib/modules/youtube";
import { storedChannel } from "@/lib/youtube/sync";

export const metadata: Metadata = { title: "Video Library" };
export const dynamic = "force-dynamic";

export default async function YoutubeVideosPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const ctx = getViewContext(await searchParams);
  const d = await getYoutubeVideos(ctx);
  const st = d.status;
  if (!st.configured) return <YoutubeSetup status={st} />;
  const channel = storedChannel()?.channel ?? null;
  if (!d.videos || !d.counts || !channel) {
    return st.syncError ? (
      <YoutubeSyncError message={st.syncError.message} hint={st.syncError.hint} />
    ) : (
      <YoutubeSetup status={st} />
    );
  }
  return (
    <div className="space-y-5">
      <ChannelHeader channel={channel} fetchedAt={st.fetchedAt} analytics={st.analytics} />
      {st.syncError && <YoutubeSyncError message={st.syncError.message} hint={st.syncError.hint} />}
      {!st.analytics && <ConnectAnalytics compact />}
      {d.periodError && (
        <YoutubeSyncError
          message={`YouTube Analytics: ${d.periodError.message}`}
          hint="Period columns are hidden; lifetime figures are shown."
        />
      )}
      <VideoLibrary videos={[...d.videos]} counts={d.counts} hasPeriod={Boolean(d.hasPeriod)} />
    </div>
  );
}

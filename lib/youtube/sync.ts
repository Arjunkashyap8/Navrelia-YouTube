import "server-only";
import { getEnv } from "@/lib/env";
import { getSqlite } from "@/lib/db/client";
import { todayInTimeZone } from "@/lib/metrics/periods";
import {
  fetchChannel,
  fetchRecentComments,
  fetchUploadIds,
  fetchVideos,
  getYoutubeConfig,
  type YtChannel,
} from "./data";

/**
 * Pulls the channel, every upload and the latest comments from the Data API into SQLite.
 * Cost for a 500-video channel ≈ 1 + 10 + 10 + 1 = 22 quota units of 10,000/day.
 * Daily snapshot rows (yt_channel_daily, yt_video_daily) give us trends without OAuth.
 */

export interface YoutubeSyncResult {
  videos: number;
  comments: number;
  units: number;
}

/** Refresh public data at most this often when someone opens a YouTube page. */
const FRESH_MS = 60 * 60_000;

const g = globalThis as unknown as { __navreliaYtSync?: Promise<YoutubeSyncResult> };

export function syncYoutube(): Promise<YoutubeSyncResult> {
  if (g.__navreliaYtSync) return g.__navreliaYtSync;
  const p = doSync().finally(() => {
    g.__navreliaYtSync = undefined;
  });
  g.__navreliaYtSync = p;
  return p;
}

async function doSync(): Promise<YoutubeSyncResult> {
  const { channelId, apiKey } = getYoutubeConfig();
  if (!apiKey || !channelId)
    throw new Error("YouTube is not configured (YT_API_KEY and YT_CHANNEL_ID).");
  const db = getSqlite();
  const today = todayInTimeZone(getEnv().REPORT_TIMEZONE);

  const channel = await fetchChannel(channelId);
  const ids = channel.uploadsPlaylist ? await fetchUploadIds(channel.uploadsPlaylist) : [];
  const videos = await fetchVideos(ids);
  const comments = await fetchRecentComments(channelId, 100);
  const now = Date.now();

  db.transaction(() => {
    db.prepare("INSERT OR REPLACE INTO yt_channel (id, payload, fetched_at) VALUES (?, ?, ?)").run(
      channel.id,
      JSON.stringify(channel),
      now,
    );
    db.prepare(
      "INSERT OR REPLACE INTO yt_channel_daily (date, subscribers, views, videos) VALUES (?, ?, ?, ?)",
    ).run(today, channel.subscribers, channel.views, channel.videos);
    const insV = db.prepare(
      `INSERT OR REPLACE INTO yt_video (id, title, published_at, thumbnail, duration_sec, type, privacy, tags, category_id,
        has_captions, is_hd, views, likes, comments, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insVD = db.prepare(
      "INSERT OR REPLACE INTO yt_video_daily (date, video_id, views, likes, comments) VALUES (?, ?, ?, ?, ?)",
    );
    for (const v of videos) {
      insV.run(
        v.id,
        v.title,
        v.publishedAt,
        v.thumbnail,
        v.durationSec,
        v.type,
        v.privacy,
        JSON.stringify(v.tags),
        v.categoryId,
        v.hasCaptions ? 1 : 0,
        v.isHd ? 1 : 0,
        v.views,
        v.likes,
        v.comments,
        now,
      );
      insVD.run(today, v.id, v.views, v.likes, v.comments);
    }
    // Uploads deleted or made private since the last sync drop out of the library.
    if (videos.length) db.prepare(`DELETE FROM yt_video WHERE updated_at < ?`).run(now);
    db.prepare("DELETE FROM yt_comment").run();
    const insC = db.prepare(
      "INSERT OR REPLACE INTO yt_comment (id, video_id, author, author_image, text, likes, replies, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const c of comments)
      insC.run(c.id, c.videoId, c.author, c.authorImage, c.text, c.likes, c.replies, c.publishedAt);
  })();

  return {
    videos: videos.length,
    comments: comments.length,
    units:
      1 +
      Math.ceil(ids.length / 50) +
      Math.ceil(ids.length / 50) +
      Math.max(1, Math.ceil(comments.length / 100)),
  };
}

export function storedChannel(): { channel: YtChannel; fetchedAt: number } | null {
  const { channelId } = getYoutubeConfig();
  if (!channelId) return null;
  const row = getSqlite()
    .prepare("SELECT payload, fetched_at FROM yt_channel WHERE id = ?")
    .get(channelId) as { payload: string; fetched_at: number } | undefined;
  return row ? { channel: JSON.parse(row.payload) as YtChannel, fetchedAt: row.fetched_at } : null;
}

/**
 * Make sure public data exists before rendering. First visit: wait for the sync.
 * Afterwards: serve what's stored and refresh in the background when older than an hour.
 */
export async function ensureYoutubeFresh(): Promise<{ error: unknown | null }> {
  const stored = storedChannel();
  if (stored && Date.now() - stored.fetchedAt < FRESH_MS) return { error: null };
  if (stored) {
    void syncYoutube().catch((err: unknown) =>
      console.error(
        "[youtube] background refresh failed:",
        err instanceof Error ? err.message : err,
      ),
    );
    return { error: null };
  }
  try {
    await syncYoutube();
    return { error: null };
  } catch (error) {
    return { error };
  }
}

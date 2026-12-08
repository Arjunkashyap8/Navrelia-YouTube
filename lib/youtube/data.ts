import "server-only";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { fetchWithRetry, GoogleApiError, toGoogleError } from "@/lib/google/http";
import { recordCall } from "@/lib/google/usage";
import { classifyVideo, parseIsoDuration, type YtContentType } from "./parse";

export type { YtContentType };

/**
 * YouTube Data API v3 — public data with the API key (no OAuth).
 * The key travels in the x-goog-api-key header, never in a URL, so it can't leak into logs.
 * Quota: every list call below costs 1 unit of the 10,000/day project budget.
 */

const BASE = "https://www.googleapis.com/youtube/v3";
const CHANNEL_ID_RE = /^UC[\w-]{22}$/;

export interface YoutubeConfig {
  apiKey: string | null;
  channelId: string | null;
  /** Set when YT_CHANNEL_ID is present but malformed. */
  channelIdError: string | null;
}

export function getYoutubeConfig(): YoutubeConfig {
  const env = getEnv();
  const id = env.YT_CHANNEL_ID ?? null;
  const valid = id !== null && CHANNEL_ID_RE.test(id);
  return {
    apiKey: env.YT_API_KEY ?? null,
    channelId: valid ? id : null,
    channelIdError:
      id && !valid
        ? "YT_CHANNEL_ID must be the 24-character ID that starts with UC (not the @handle)."
        : null,
  };
}

export function isYoutubeDataConfigured() {
  const c = getYoutubeConfig();
  return Boolean(c.apiKey && c.channelId);
}

async function ytGet<S extends z.ZodTypeAny>(
  path: string,
  params: Record<string, string>,
  schema: S,
): Promise<z.infer<S>> {
  const { apiKey } = getYoutubeConfig();
  if (!apiKey)
    throw new GoogleApiError("youtube-data", 0, "YT_API_KEY is not set.", "missing_config");
  const url = `${BASE}/${path}?${new URLSearchParams(params).toString()}`;
  const res = await fetchWithRetry(url, {
    headers: { "x-goog-api-key": apiKey, accept: "application/json" },
  });
  recordCall("youtube-data");
  if (!res.ok) throw await toGoogleError("youtube-data", res);
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new GoogleApiError(
      "youtube-data",
      res.status,
      `Unexpected YouTube response${issue ? ` at "${issue.path.join(".")}"` : ""}.`,
    );
  }
  return parsed.data;
}

const Thumbs = z
  .record(
    z.object({ url: z.string(), width: z.number().optional(), height: z.number().optional() }),
  )
  .optional();

const num = z
  .union([z.string(), z.number()])
  .optional()
  .transform((v) => (v === undefined ? null : Number(v)));

const ChannelList = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        snippet: z.object({
          title: z.string(),
          description: z.string().optional(),
          customUrl: z.string().optional(),
          publishedAt: z.string(),
          country: z.string().optional(),
          thumbnails: Thumbs,
        }),
        statistics: z
          .object({
            viewCount: num,
            subscriberCount: num,
            hiddenSubscriberCount: z.boolean().optional(),
            videoCount: num,
          })
          .optional(),
        contentDetails: z
          .object({ relatedPlaylists: z.object({ uploads: z.string().optional() }).passthrough() })
          .optional(),
        brandingSettings: z
          .object({ image: z.object({ bannerExternalUrl: z.string().optional() }).optional() })
          .passthrough()
          .optional(),
      }),
    )
    .optional(),
});

export interface YtChannel {
  id: string;
  title: string;
  handle: string | null;
  description: string;
  publishedAt: string;
  country: string | null;
  thumbnail: string | null;
  banner: string | null;
  subscribers: number | null;
  views: number;
  videos: number;
  uploadsPlaylist: string | null;
}

function bestThumb(t: z.infer<typeof Thumbs>): string | null {
  if (!t) return null;
  return (t.medium ?? t.high ?? t.default ?? Object.values(t)[0])?.url ?? null;
}

export async function fetchChannel(channelId: string): Promise<YtChannel> {
  const res = await ytGet(
    "channels",
    { id: channelId, part: "snippet,statistics,contentDetails,brandingSettings", maxResults: "1" },
    ChannelList,
  );
  const c = res.items?.[0];
  if (!c)
    throw new GoogleApiError(
      "youtube-data",
      404,
      `No channel found for ID ${channelId}. Check YT_CHANNEL_ID.`,
      "channel_not_found",
    );
  return {
    id: c.id,
    title: c.snippet.title,
    handle: c.snippet.customUrl ?? null,
    description: c.snippet.description ?? "",
    publishedAt: c.snippet.publishedAt,
    country: c.snippet.country ?? null,
    thumbnail: bestThumb(c.snippet.thumbnails),
    banner: c.brandingSettings?.image?.bannerExternalUrl ?? null,
    subscribers: c.statistics?.hiddenSubscriberCount
      ? null
      : (c.statistics?.subscriberCount ?? null),
    views: c.statistics?.viewCount ?? 0,
    videos: c.statistics?.videoCount ?? 0,
    uploadsPlaylist: c.contentDetails?.relatedPlaylists.uploads ?? null,
  };
}

const PlaylistItems = z.object({
  nextPageToken: z.string().optional(),
  items: z.array(z.object({ contentDetails: z.object({ videoId: z.string() }) })).optional(),
});

/** Every upload's video ID (50 per page, 1 unit per page). Capped to protect quota on huge channels. */
export async function fetchUploadIds(playlistId: string, cap = 2000): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const res = await ytGet(
      "playlistItems",
      { playlistId, part: "contentDetails", maxResults: "50", ...(pageToken ? { pageToken } : {}) },
      PlaylistItems,
    );
    for (const it of res.items ?? []) ids.push(it.contentDetails.videoId);
    pageToken = res.nextPageToken;
  } while (pageToken && ids.length < cap);
  return ids;
}

const VideoList = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        snippet: z.object({
          title: z.string(),
          description: z.string().optional(),
          publishedAt: z.string(),
          thumbnails: Thumbs,
          tags: z.array(z.string()).optional(),
          categoryId: z.string().optional(),
          liveBroadcastContent: z.string().optional(),
        }),
        statistics: z.object({ viewCount: num, likeCount: num, commentCount: num }).optional(),
        contentDetails: z
          .object({
            duration: z.string().optional(),
            definition: z.string().optional(),
            caption: z.string().optional(),
          })
          .optional(),
        status: z
          .object({ privacyStatus: z.string().optional(), madeForKids: z.boolean().optional() })
          .optional(),
        liveStreamingDetails: z
          .object({ actualStartTime: z.string().optional() })
          .passthrough()
          .optional(),
      }),
    )
    .optional(),
});

export interface YtVideo {
  id: string;
  title: string;
  publishedAt: string;
  thumbnail: string | null;
  durationSec: number;
  type: YtContentType;
  privacy: string;
  tags: string[];
  categoryId: string | null;
  hasCaptions: boolean;
  isHd: boolean;
  views: number;
  likes: number | null;
  comments: number | null;
}

/** Video details in batches of 50 IDs (1 unit per batch). */
export async function fetchVideos(ids: string[]): Promise<YtVideo[]> {
  const out: YtVideo[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const res = await ytGet(
      "videos",
      {
        id: ids.slice(i, i + 50).join(","),
        part: "snippet,statistics,contentDetails,status,liveStreamingDetails",
        maxResults: "50",
      },
      VideoList,
    );
    for (const v of res.items ?? []) {
      const durationSec = parseIsoDuration(v.contentDetails?.duration);
      out.push({
        id: v.id,
        title: v.snippet.title,
        publishedAt: v.snippet.publishedAt,
        thumbnail: bestThumb(v.snippet.thumbnails),
        durationSec,
        type: classifyVideo(durationSec, Boolean(v.liveStreamingDetails?.actualStartTime)),
        privacy: v.status?.privacyStatus ?? "public",
        tags: v.snippet.tags ?? [],
        categoryId: v.snippet.categoryId ?? null,
        hasCaptions: v.contentDetails?.caption === "true",
        isHd: v.contentDetails?.definition === "hd",
        views: v.statistics?.viewCount ?? 0,
        likes: v.statistics?.likeCount ?? null,
        comments: v.statistics?.commentCount ?? null,
      });
    }
  }
  return out;
}

const CommentThreads = z.object({
  nextPageToken: z.string().optional(),
  items: z
    .array(
      z.object({
        id: z.string(),
        snippet: z.object({
          videoId: z.string().optional(),
          totalReplyCount: z.number().optional(),
          topLevelComment: z.object({
            snippet: z.object({
              textOriginal: z.string().optional(),
              textDisplay: z.string().optional(),
              authorDisplayName: z.string().optional(),
              authorProfileImageUrl: z.string().optional(),
              likeCount: z.number().optional(),
              publishedAt: z.string(),
            }),
          }),
        }),
      }),
    )
    .optional(),
});

export interface YtComment {
  id: string;
  videoId: string | null;
  author: string;
  authorImage: string | null;
  text: string;
  likes: number;
  replies: number;
  publishedAt: string;
}

/** Latest top-level comments across the channel (100 per page, 1 unit per page). */
export async function fetchRecentComments(channelId: string, max = 100): Promise<YtComment[]> {
  const out: YtComment[] = [];
  let pageToken: string | undefined;
  try {
    do {
      const res = await ytGet(
        "commentThreads",
        {
          allThreadsRelatedToChannelId: channelId,
          part: "snippet",
          order: "time",
          textFormat: "plainText",
          maxResults: String(Math.min(100, max - out.length)),
          ...(pageToken ? { pageToken } : {}),
        },
        CommentThreads,
      );
      for (const t of res.items ?? []) {
        const s = t.snippet.topLevelComment.snippet;
        out.push({
          id: t.id,
          videoId: t.snippet.videoId ?? null,
          author: s.authorDisplayName ?? "Unknown",
          authorImage: s.authorProfileImageUrl ?? null,
          text: s.textOriginal ?? s.textDisplay ?? "",
          likes: s.likeCount ?? 0,
          replies: t.snippet.totalReplyCount ?? 0,
          publishedAt: s.publishedAt,
        });
      }
      pageToken = res.nextPageToken;
    } while (pageToken && out.length < max);
  } catch (err) {
    // Comments disabled on the channel → 403 commentsDisabled. Not an error for the dashboard.
    if (
      err instanceof GoogleApiError &&
      err.status === 403 &&
      /commentsDisabled/i.test(`${err.reason} ${err.message}`)
    )
      return out;
    throw err;
  }
  return out;
}

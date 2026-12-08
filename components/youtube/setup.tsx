import { AlertCircle, KeyRound, Lock, PlugZap } from "lucide-react";
import { Card } from "@/components/ui/card";
import type { YtStatus } from "@/lib/modules/youtube";

function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[12px] text-ink">
      {children}
    </code>
  );
}

/** Shown when the API key or channel ID is missing / wrong, or the first sync failed. */
export function YoutubeSetup({ status }: { status: YtStatus }) {
  return (
    <Card className="mx-auto max-w-2xl p-6 md:p-8">
      <div className="flex size-12 items-center justify-center rounded-xl bg-red-50 text-red-600">
        <KeyRound className="size-6" aria-hidden />
      </div>
      <h2 className="mt-4 text-xl font-semibold text-ink">Connect your YouTube channel</h2>
      <p className="mt-1 text-body text-muted">
        Two values are enough to see every video, its views, likes and comments, and how the channel
        is growing.
      </p>

      {status.channelIdError && (
        <p
          role="alert"
          className="mt-4 flex gap-2 rounded-lg border border-red-200 bg-negative-soft px-3 py-2 text-body text-red-900"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> {status.channelIdError}
        </p>
      )}

      <ol className="mt-6 space-y-4 text-body text-ink">
        <li className="flex gap-3">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-700 text-caption font-semibold text-white">
            1
          </span>
          <div>
            Open <Code>.env.local</Code> in the project folder and add:
            <pre className="mt-2 overflow-x-auto rounded-lg border border-line bg-slate-50 p-3 font-mono text-[12px] leading-5 text-ink">
              {"YT_API_KEY=your-api-key\nYT_CHANNEL_ID=UCxxxxxxxxxxxxxxxxxxxxxx"}
            </pre>
            <p className="mt-1.5 text-caption text-muted">
              The channel ID starts with <Code>UC</Code>. Find it in YouTube Studio → Settings →
              Channel → Advanced settings.
            </p>
          </div>
        </li>
        <li className="flex gap-3">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-700 text-caption font-semibold text-white">
            2
          </span>
          <div>
            Restart the dashboard server, then reload this page. The first sync takes a few seconds.
          </div>
        </li>
      </ol>

      {status.missing.length > 0 && (
        <p className="mt-6 text-caption text-muted">
          Missing now:{" "}
          {status.missing.map((m, i) => (
            <span key={m}>
              {i > 0 && ", "}
              <Code>{m}</Code>
            </span>
          ))}
        </p>
      )}
    </Card>
  );
}

/** Explains the sync failure on a configured channel (bad key, API not enabled, quota). */
export function YoutubeSyncError({ message, hint }: { message: string; hint?: string }) {
  return (
    <div
      role="alert"
      className="flex gap-2 rounded-card border border-red-200 bg-negative-soft px-4 py-3 text-body text-red-900"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>
        <p className="font-medium">Couldn&apos;t load data from YouTube.</p>
        <p className="text-caption">{message}</p>
        <p className="mt-1 text-caption">
          {hint ??
            "Check that YT_API_KEY is valid and the YouTube Data API v3 is enabled for its Google Cloud project."}
        </p>
      </div>
    </div>
  );
}

const UNLOCKS = [
  "Views and watch time for any period",
  "Traffic sources and the search terms people use",
  "Countries, devices, age and gender",
  "Subscribers gained and lost",
  "Retention curve for each video",
];

/** Upsell for the OAuth tier: what it unlocks and how to connect. `compact` = one-line banner. */
export function ConnectAnalytics({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return (
      <div className="flex flex-col gap-2 rounded-card border border-amber-200 bg-warning-soft px-4 py-3 md:flex-row md:items-center md:justify-between">
        <p className="flex items-start gap-2 text-body text-amber-900">
          <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <span className="font-medium">Showing public data.</span> Connect YouTube Analytics to
            see watch time, traffic sources and audience for the selected period.
          </span>
        </p>
        <a
          href="/youtube/audience"
          className="shrink-0 text-body font-semibold text-amber-900 underline underline-offset-2 hover:text-amber-950"
        >
          How to connect
        </a>
      </div>
    );
  }
  return (
    <Card className="mx-auto max-w-3xl p-6 md:p-8">
      <div className="flex size-12 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
        <PlugZap className="size-6" aria-hidden />
      </div>
      <h2 className="mt-4 text-xl font-semibold text-ink">Connect YouTube Analytics</h2>
      <p className="mt-1 text-body text-muted">
        This page needs the channel owner&apos;s permission, given once. It is read-only: the
        dashboard can never upload, edit or delete anything.
      </p>
      <div className="mt-5 grid gap-6 md:grid-cols-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
            What it unlocks
          </p>
          <ul className="mt-2 space-y-1.5 text-body text-ink">
            {UNLOCKS.map((u) => (
              <li key={u} className="flex gap-2">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-brand-600" aria-hidden />
                {u}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
            How to connect
          </p>
          <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-body text-ink">
            <li>
              In Google Cloud, enable the <span className="font-medium">YouTube Analytics API</span>{" "}
              and create an OAuth client (type: Desktop app).
            </li>
            <li>
              Add <Code>YT_CLIENT_ID</Code> and <Code>YT_CLIENT_SECRET</Code> to{" "}
              <Code>.env.local</Code>.
            </li>
            <li>
              Run <Code>node scripts/youtube-oauth.mjs</Code> and sign in with the account that owns
              the channel. It saves <Code>YT_REFRESH_TOKEN</Code> for you.
            </li>
            <li>Restart the dashboard.</li>
          </ol>
        </div>
      </div>
    </Card>
  );
}

import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { DrillProvider } from "@/components/drill/drill-context";
import { NavProvider } from "@/components/shell/nav-context";
import { Sidebar } from "@/components/shell/sidebar";
import { Topbar } from "@/components/shell/topbar";
import { NumberFormatProvider } from "@/components/ui/fmt";
import { Skeleton } from "@/components/ui/skeleton";
import { getSettings } from "@/lib/settings-store";

/**
 * Standalone YouTube dashboard: its own sidebar, header and title, with no GA4 / Search Console
 * pages, filters or badges. Shares only the data layer (SQLite, cache, OAuth helpers).
 * Data freshness is handled per request by lib/youtube/sync (hourly refresh), so the GA4/GSC
 * sync scheduler isn't started here.
 */

export const metadata: Metadata = {
  title: { default: "Navrelia YouTube", template: "%s · Navrelia YouTube" },
  description: "YouTube channel analytics for Navrelia",
};

export const maxDuration = 60;

export default async function YoutubeLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const gateEnabled = Boolean(process.env.DASHBOARD_PASSWORD?.trim());
  const { numberSystem } = getSettings();
  return (
    <NumberFormatProvider system={numberSystem}>
      {/* RankedBars expects a drill context; the YouTube pages don't open drill-downs. */}
      <DrillProvider>
        <NavProvider>
          <div className="flex min-h-screen">
            <Suspense
              fallback={<div className="hidden w-60 border-r border-line bg-white md:block" />}
            >
              <Sidebar gateEnabled={gateEnabled} brand="youtube" />
            </Suspense>
            <div className="flex min-w-0 flex-1 flex-col">
              <Suspense
                fallback={
                  <div className="h-[61px] border-b border-line bg-white px-8 py-3">
                    <Skeleton className="h-9 w-80" />
                  </div>
                }
              >
                <Topbar variant="youtube" />
              </Suspense>
              <main className="mx-auto w-full max-w-content flex-1 px-4 py-6 md:px-6 lg:px-8">
                {children}
              </main>
            </div>
          </div>
        </NavProvider>
      </DrillProvider>
    </NumberFormatProvider>
  );
}

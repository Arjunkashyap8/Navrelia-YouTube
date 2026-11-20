import "server-only";
import { getEnv } from "@/lib/env";
import { parseFilters, toParamReader, type DashboardFilters, type RawSearchParams } from "@/lib/filters";
import { parsePeriodParams, todayInTimeZone, type DashboardPeriod } from "@/lib/metrics/periods";
import { getSettings, type AppSettings } from "@/lib/settings-store";

/** Everything a module needs to answer for the current URL state. */
export interface ViewContext {
  period: DashboardPeriod;
  filters: DashboardFilters;
  today: string;
  timeZone: string;
  currency: string;
  siteOrigin: string;
  settings: AppSettings;
}

export function getViewContext(sp: RawSearchParams): ViewContext {
  const env = getEnv();
  const reader = toParamReader(sp);
  const today = todayInTimeZone(env.REPORT_TIMEZONE);
  return {
    period: parsePeriodParams(reader, today),
    filters: parseFilters(reader),
    today,
    timeZone: env.REPORT_TIMEZONE,
    currency: env.REPORT_CURRENCY,
    siteOrigin: env.SITE_ORIGIN,
    settings: getSettings(),
  };
}

/** Trust notices collected while building a view (thresholding, sampling, (other) rows…). */
export class Notices {
  private set = new Set<string>();
  add(n: string | null | undefined) {
    if (n) this.set.add(n);
  }
  list() {
    return [...this.set];
  }
}

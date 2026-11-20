import "server-only";
import { cached, TTL } from "@/lib/cache";
import { getEnv } from "@/lib/env";
import { getProperty, listKeyEvents } from "@/lib/google/admin";
import { addDays } from "@/lib/metrics/periods";
import type { Notices, ViewContext } from "./context";
import { ga4Range } from "./ga4q";
import { gscRange } from "./gscq";

export interface TrackingCheck {
  key: string;
  label: string;
  ok: boolean;
  severity: "high" | "medium" | "low";
  detail: string;
  fix?: string;
}

const PAYMENT_GATEWAYS = /razorpay|paytm|payu|phonepe|ccavenue|cashfree|billdesk|instamojo|stripe|paypal|gpay|juspay|shopify\.com\/checkout|checkout\.shopify/i;

/** Tracking-health checks used by the health score and the Data Quality panel. */
export async function getTrackingChecks(ctx: ViewContext, notices?: Notices): Promise<TrackingCheck[]> {
  const range = ctx.period.range;
  const env = getEnv();
  const host = new URL(ctx.siteOrigin).hostname.replace(/^www\./, "");
  const base = { ...ctx, filters: { searchType: "web" as const } }; // checks ignore view filters

  const [channels, sources, daily, keyEvents, property, gscTotal, titles] = await Promise.all([
    ga4Range(base, { dimensions: ["sessionDefaultChannelGroup"], metrics: ["sessions"] }, range, notices),
    ga4Range(base, { dimensions: ["sessionSource", "sessionMedium"], metrics: ["sessions"], limit: 500, orderBy: { metric: "sessions" } }, range, notices),
    ga4Range(base, { dimensions: ["date"], metrics: ["keyEvents", "sessions"] }, { start: addDays(ctx.today, -15), end: addDays(ctx.today, -1) }, notices),
    cached("admin-keyevents", { p: env.GA4_PROPERTY_ID }, TTL.closed, () => listKeyEvents()).then((r) => r.value),
    cached("admin-property", { p: env.GA4_PROPERTY_ID }, TTL.closed, () => getProperty()).then((r) => r.value),
    gscRange(base, { dimensions: [] }, range),
    ga4Range(base, { dimensions: ["pageTitle"], metrics: ["screenPageViews"], extraFilter: undefined, limit: 2000 }, range, notices).then(async (byTitle) => {
      const byPath = await ga4Range(base, { dimensions: ["pageTitle", "pagePath"], metrics: ["screenPageViews"], limit: 5000 }, range, notices);
      const pathsPerTitle = new Map<string, Set<string>>();
      for (const r of byPath) {
        const t = String(r.pageTitle);
        const path = String(r.pagePath).split("?")[0]!.replace(/\/$/, "");
        pathsPerTitle.set(t, (pathsPerTitle.get(t) ?? new Set()).add(path));
      }
      return { titles: byTitle.length, duplicates: [...pathsPerTitle.entries()].filter(([t, s]) => s.size > 1 && t && t !== "(not set)") };
    }),
  ]);

  const total = channels.reduce((s, c) => s + Number(c.sessions), 0) || 1;
  const unassigned = channels.filter((c) => /unassigned|\(not set\)/i.test(String(c.sessionDefaultChannelGroup))).reduce((s, c) => s + Number(c.sessions), 0);
  const selfRef = sources.filter((s) => String(s.sessionMedium) === "referral" && String(s.sessionSource).includes(host)).reduce((s, r) => s + Number(r.sessions), 0);
  const gatewayRef = sources.filter((s) => String(s.sessionMedium) === "referral" && PAYMENT_GATEWAYS.test(String(s.sessionSource)));
  const gatewaySessions = gatewayRef.reduce((s, r) => s + Number(r.sessions), 0);
  const notSetSource = sources.filter((s) => String(s.sessionSource) === "(not set)").reduce((s, r) => s + Number(r.sessions), 0);

  // Tag breakage: a day with zero key events after a 7-day average of ≥ 3/day.
  const ke = daily.map((d) => ({ date: String(d.date), ke: Number(d.keyEvents), s: Number(d.sessions) })).sort((a, b) => a.date.localeCompare(b.date));
  const breaks = ke.filter((d, i) => {
    const prior = ke.slice(Math.max(0, i - 7), i);
    const avg = prior.length >= 5 ? prior.reduce((s, x) => s + x.ke, 0) / prior.length : 0;
    return avg >= 3 && d.ke === 0 && d.s > 10;
  });

  const organic = sources.filter((s) => String(s.sessionSource) === "google" && String(s.sessionMedium) === "organic").reduce((s, r) => s + Number(r.sessions), 0);
  const gscClicks = gscTotal[0]?.clicks ?? 0;
  const ratio = gscClicks ? organic / gscClicks : null;

  const tzOk = property.timeZone === env.REPORT_TIMEZONE || (["Asia/Calcutta", "Asia/Kolkata"].includes(property.timeZone ?? "") && ["Asia/Calcutta", "Asia/Kolkata"].includes(env.REPORT_TIMEZONE));

  return [
    {
      key: "unassigned",
      label: "Unassigned / (not set) traffic under 5%",
      ok: unassigned / total < 0.05,
      severity: "medium",
      detail: `${((unassigned / total) * 100).toFixed(1)}% of sessions are Unassigned or (not set); (not set) source: ${((notSetSource / total) * 100).toFixed(1)}%.`,
      fix: "Tag campaign links with UTM parameters; make sure the GA4 tag fires before redirects.",
    },
    {
      key: "self_referral",
      label: "No self-referrals",
      ok: selfRef / total < 0.01,
      severity: "medium",
      detail: selfRef ? `${selfRef.toLocaleString("en-IN")} sessions referred by ${host} itself.` : "No sessions referred by the site's own domain.",
      fix: "Add the site's own domains to GA4 → Data streams → Configure tag settings → List unwanted referrals.",
    },
    {
      key: "payment_referral",
      label: "No payment-gateway referrals",
      ok: gatewaySessions / total < 0.005,
      severity: "high",
      detail: gatewaySessions
        ? `${gatewaySessions.toLocaleString("en-IN")} sessions came "from" payment gateways (${gatewayRef.slice(0, 3).map((g) => g.sessionSource).join(", ")}). Purchases are being credited to the gateway instead of the real channel.`
        : "No payment-gateway referrals detected.",
      fix: "Add the gateway domains to the unwanted-referrals list in GA4.",
    },
    {
      key: "key_events",
      label: "Key events configured",
      ok: keyEvents.length > 0,
      severity: "high",
      detail: keyEvents.length ? `${keyEvents.length} key events: ${keyEvents.map((k) => k.eventName).join(", ")}.` : "No key events are marked in GA4.",
      fix: "Mark purchase / generate_lead etc. as key events in GA4 Admin → Events.",
    },
    {
      key: "tag_breakage",
      label: "No sudden key-event drop-offs (last 14 days)",
      ok: breaks.length === 0,
      severity: "high",
      detail: breaks.length ? `Key events dropped to zero on ${breaks.map((b) => b.date).join(", ")} despite normal traffic.` : "Key events recorded every day with normal traffic.",
      fix: "Check that the GA4 / GTM tags and e-commerce data layer still fire after recent site changes.",
    },
    {
      key: "ga4_gsc_ratio",
      label: "GA4 organic sessions vs GSC clicks in a normal range",
      ok: ratio === null || (ratio >= 0.5 && ratio <= 2),
      severity: "low",
      detail:
        ratio === null
          ? "No Search Console clicks in this period."
          : `GA4 google/organic sessions are ${ratio.toFixed(2)}× Search Console clicks (normal range 0.5–2×; consent banners, ad blockers and session rules cause differences).`,
      fix: "If far below 0.5×, check consent mode and that the tag loads on every landing page.",
    },
    {
      key: "duplicate_titles",
      label: "No duplicate page titles",
      ok: titles.duplicates.length === 0,
      severity: "low",
      detail: titles.duplicates.length
        ? `${titles.duplicates.length} titles are used by more than one URL, e.g. “${titles.duplicates[0]![0]}”.`
        : "Every page title maps to a single URL.",
      fix: "Give each page a unique, descriptive <title>.",
    },
    {
      key: "timezone_currency",
      label: "Time zone and currency match reporting settings",
      ok: tzOk && property.currencyCode === env.REPORT_CURRENCY,
      severity: "low",
      detail: `GA4 property: ${property.timeZone} / ${property.currencyCode}. Dashboard: ${env.REPORT_TIMEZONE} / ${env.REPORT_CURRENCY}.`,
    },
  ];
}

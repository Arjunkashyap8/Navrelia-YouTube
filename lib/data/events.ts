import "server-only";
import type { Notices, ViewContext } from "./context";
import { ga4Compare, ga4Range, type Ga4Query } from "./ga4q";

/**
 * Users who fired each event (GA4 totalUsers by eventName), optionally split by a segment
 * dimension. This is the "event level" view: counts are people who did each thing in the period,
 * not a strict sequence (the Checkout Funnel Lab uses GA4's Funnel API for that).
 */

const inList = (values: string[]) => ({ filter: { fieldName: "eventName", inListFilter: { values } } });

export async function eventUsers(ctx: ViewContext, events: string[], notices?: Notices) {
  const rows = await ga4Compare(ctx, { dimensions: ["eventName"], metrics: ["totalUsers"], extraFilter: inList(events) }, notices);
  const cur = new Map(rows.map((r) => [r.dims.eventName!, r.cur.totalUsers ?? 0]));
  const prev = ctx.period.comparison ? new Map(rows.map((r) => [r.dims.eventName!, r.prev?.totalUsers ?? 0])) : null;
  return events.map((e) => ({ event: e, value: cur.get(e) ?? 0, previous: prev ? (prev.get(e) ?? 0) : undefined }));
}

export async function eventUsersBy(
  ctx: ViewContext,
  events: string[],
  dimension: string,
  opts: Pick<Ga4Query, "ignore"> = {},
  notices?: Notices,
): Promise<Map<string, Map<string, number>>> {
  const rows = await ga4Range(ctx, { dimensions: ["eventName", dimension], metrics: ["totalUsers"], extraFilter: inList(events), ignore: opts.ignore, limit: 5000 }, ctx.period.range, notices);
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const seg = String(r[dimension] || "(not set)");
    const m = out.get(seg) ?? new Map<string, number>();
    m.set(String(r.eventName), (m.get(String(r.eventName)) ?? 0) + Number(r.totalUsers));
    out.set(seg, m);
  }
  return out;
}

/** Events the property actually records in the period (to adapt pages to the tracking that exists). */
export async function presentEvents(ctx: ViewContext, notices?: Notices) {
  const rows = await ga4Range(ctx, { dimensions: ["eventName"], metrics: ["eventCount"], limit: 500, ignore: ["channel", "device", "country", "state", "customer", "page"] }, ctx.period.range, notices);
  return new Map(rows.map((r) => [String(r.eventName), Number(r.eventCount)]));
}

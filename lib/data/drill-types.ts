import type { TrendSeries } from "@/components/charts/trend-chart";
import type { KpiProps } from "@/components/kpi/kpi-card";
import type { Column } from "@/components/table/data-table";
import type { Insight } from "@/lib/insights/types";

export interface DrillProfile {
  title: string;
  url?: string;
  insights: Insight[];
  kpis: KpiProps[];
  trend?: { dates: string[]; series: TrendSeries[] };
  tables: { title: string; note?: string; columns: Column[]; rows: Record<string, unknown>[] }[];
}

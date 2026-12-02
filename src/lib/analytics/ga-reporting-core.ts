/**
 * Pure helpers for GA4 reporting (no I/O, no secrets, no SDK imports) so the
 * logic can be unit-tested and reused by the admin dashboard, the CSV export
 * route and the CLI report script.
 */

export const DIRECTORY_HOST = "directory.childactor101.com";

/** GA4 returns engagementRate as a 0-1 ratio; show it as a percentage. */
export function formatEngagementRate(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) {
    return "—";
  }
  return `${(ratio * 100).toFixed(1)}%`;
}

/** "YYYY-MM-DD" -> "YYYYMM" */
export function toYearMonth(isoDate: string): string {
  return `${isoDate.slice(0, 4)}${isoDate.slice(5, 7)}`;
}

/** All YYYYMM keys from start to end inclusive (ISO dates). */
export function monthKeys(startIso: string, endIso: string): string[] {
  const keys: string[] = [];
  let y = Number(startIso.slice(0, 4));
  let m = Number(startIso.slice(5, 7));
  const endKey = Number(toYearMonth(endIso));
  while (y * 100 + m <= endKey) {
    keys.push(`${y}${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return keys;
}

/**
 * Whether a month has no recorded data because tracking had not started yet,
 * or whether GA actually recorded it (possibly as zero).
 *
 *  - "no_data_before_tracking": the whole month ends before the first day GA
 *    recorded any traffic for the host. NOT the same as zero traffic.
 *  - "partial_tracking_month": tracking began inside this month.
 *  - "recorded": GA tracking was live for the full month. A missing row here
 *    means GA recorded zero for the metric/path.
 */
export type MonthStatus =
  | "no_data_before_tracking"
  | "partial_tracking_month"
  | "recorded";

export function monthStatus(
  monthKey: string,
  earliestTrafficIso: string | null,
): MonthStatus {
  if (!earliestTrafficIso) return "no_data_before_tracking";
  const first = Number(toYearMonth(earliestTrafficIso));
  const mk = Number(monthKey);
  if (mk < first) return "no_data_before_tracking";
  if (mk === first && earliestTrafficIso.slice(8, 10) !== "01") {
    return "partial_tracking_month";
  }
  return "recorded";
}

export interface MonthlyMetrics {
  views: number;
  totalUsers: number;
  activeUsers: number;
  sessions: number;
  engagementRate: number | null;
}

export interface MonthlyReportRow extends MonthlyMetrics {
  month: string; // YYYY-MM
  status: MonthStatus;
  /** true only when GA returned a row for that month */
  hasRow: boolean;
}

type GaRow = {
  dimensionValues?: Array<{ value?: string | null }> | null;
  metricValues?: Array<{ value?: string | null }> | null;
};

const num = (v?: string | null) => {
  const n = Number.parseFloat(v ?? "0");
  return Number.isFinite(n) ? n : 0;
};

/**
 * Merge GA rows (dimension 0 = yearMonth) into one row per month in the range.
 * Metric order: views, totalUsers, activeUsers, sessions, engagementRate.
 */
export function buildMonthlyRows(
  rows: GaRow[],
  startIso: string,
  endIso: string,
  earliestTrafficIso: string | null,
): MonthlyReportRow[] {
  const byMonth = new Map<string, GaRow>();
  for (const r of rows) {
    const k = r.dimensionValues?.[0]?.value;
    if (k) byMonth.set(k, r);
  }
  return monthKeys(startIso, endIso).map((k) => {
    const r = byMonth.get(k);
    const status = monthStatus(k, earliestTrafficIso);
    const label = `${k.slice(0, 4)}-${k.slice(4, 6)}`;
    if (!r) {
      return {
        month: label,
        status,
        hasRow: false,
        views: 0,
        totalUsers: 0,
        activeUsers: 0,
        sessions: 0,
        engagementRate: null,
      };
    }
    const mv = r.metricValues ?? [];
    return {
      month: label,
      status,
      hasRow: true,
      views: num(mv[0]?.value),
      totalUsers: num(mv[1]?.value),
      activeUsers: num(mv[2]?.value),
      sessions: num(mv[3]?.value),
      engagementRate: mv[4]?.value === undefined ? null : num(mv[4]?.value),
    };
  });
}

/** What a reader should see in a monthly cell: a number, "0 (recorded)" or "no data". */
export function describeMonthValue(row: MonthlyReportRow, value: number): string {
  if (row.status === "no_data_before_tracking") return "no data (tracking not started)";
  if (!row.hasRow || value === 0) return "0 (recorded)";
  return String(value);
}

/* ------------------------------ CSV helpers ------------------------------ */

export function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  // Neutralise spreadsheet formula injection from user-controlled strings
  const safe = /^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
): string {
  const lines = [headers.map(csvEscape).join(",")];
  for (const r of rows) lines.push(r.map(csvEscape).join(","));
  return `${lines.join("\n")}\n`;
}

/* --------------------------- request builders ---------------------------- */

export function hostFilter() {
  return {
    filter: {
      fieldName: "hostName",
      stringFilter: { matchType: "EXACT", value: DIRECTORY_HOST },
    },
  };
}

export function hostAndPathFilter(
  path: string,
  matchType: "EXACT" | "BEGINS_WITH" = "EXACT",
) {
  return {
    andGroup: {
      expressions: [
        hostFilter(),
        {
          filter: {
            fieldName: "pagePath",
            stringFilter: { matchType, value: path },
          },
        },
      ],
    },
  };
}

export const METRICS_FULL = [
  { name: "screenPageViews" },
  { name: "totalUsers" },
  { name: "activeUsers" },
  { name: "sessions" },
  { name: "engagementRate" },
];

import {
  DIRECTORY_HOST,
  METRICS_FULL,
  type MonthlyReportRow,
  buildMonthlyRows,
  describeMonthValue,
  formatEngagementRate,
  hostAndPathFilter,
  hostFilter,
  toCsv,
} from "./ga-reporting-core";
import { runGa4Report } from "./google-analytics";

/**
 * Historical GA4 report (read-only). Uses the deployed service account via
 * runGa4Report; never touches or logs credentials.
 */

export const HEADSHOT_CATEGORY_PATH = "/category/headshot-photographers";

export interface ListingIndexEntry {
  slug: string;
  listing_name: string;
  city?: string | null;
  state?: string | null;
  isHeadshotPhotographer: boolean;
}

export interface Totals {
  views: number;
  totalUsers: number;
  activeUsers: number;
  sessions: number;
  /** GA4 ratio 0-1 */
  engagementRate: number | null;
  recorded: boolean; // false => GA returned no row (no traffic recorded)
}

export interface HistoricalReport {
  period: { start: string; end: string };
  generatedAt: string;
  host: string;
  earliestTrafficDate: string | null;
  earliestTrafficAnyHost: string | null;
  monthlyDirectory: MonthlyReportRow[];
  monthlyCategory: MonthlyReportRow[];
  categoryPath: string;
  annualDirectory: Totals;
  annualCategory: Totals;
  topSources: Array<{ sourceMedium: string; sessions: number; totalUsers: number }>;
  categorySources: Array<{ sourceMedium: string; sessions: number }>;
  listingPeriod: Array<{
    path: string;
    slug: string;
    listing_name: string | null;
    city: string | null;
    state: string | null;
    isHeadshotPhotographer: boolean | null;
    identified: boolean;
    views: number;
    totalUsers: number;
    activeUsers: number;
  }>;
  listingMonthly: Array<{
    month: string;
    slug: string;
    listing_name: string | null;
    views: number;
    users: number;
  }>;
}


/** GA4 allows ~10 concurrent requests per property; stay well under it. */
const MAX_CONCURRENT = 4;
let active = 0;
const waiting: Array<() => void> = [];
async function run(request: any): Promise<any[]> {
  if (active >= MAX_CONCURRENT) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  try {
    return await runGa4Report(request);
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

const num = (v?: string | null) => {
  const n = Number.parseFloat(v ?? "0");
  return Number.isFinite(n) ? n : 0;
};

const ymd = (raw: string) =>
  raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : raw;

function totalsFromRows(rows: any[]): Totals {
  if (!rows.length) {
    return {
      views: 0,
      totalUsers: 0,
      activeUsers: 0,
      sessions: 0,
      engagementRate: null,
      recorded: false,
    };
  }
  const mv = rows[0].metricValues ?? [];
  return {
    views: num(mv[0]?.value),
    totalUsers: num(mv[1]?.value),
    activeUsers: num(mv[2]?.value),
    sessions: num(mv[3]?.value),
    engagementRate: num(mv[4]?.value),
    recorded: true,
  };
}

async function earliestTraffic(withHostFilter: boolean): Promise<string | null> {
  const rows = await run({
    dateRanges: [{ startDate: "2020-01-01", endDate: "today" }],
    dimensions: [{ name: "date" }],
    metrics: [{ name: "sessions" }],
    ...(withHostFilter ? { dimensionFilter: hostFilter() } : {}),
    orderBys: [{ dimension: { dimensionName: "date" }, desc: false }],
    metricFilter: {
      filter: {
        fieldName: "sessions",
        numericFilter: { operation: "GREATER_THAN", value: { int64Value: "0" } },
      },
    },
    limit: 1,
  });
  const raw = rows[0]?.dimensionValues?.[0]?.value;
  return raw ? ymd(raw) : null;
}

export async function buildHistoricalReport(opts: {
  start: string; // YYYY-MM-DD
  end: string; // YYYY-MM-DD
  categoryPath?: string;
  listings?: ListingIndexEntry[];
}): Promise<HistoricalReport> {
  const { start, end } = opts;
  const categoryPath = opts.categoryPath ?? HEADSHOT_CATEGORY_PATH;
  const dateRanges = [{ startDate: start, endDate: end }];
  const bySlug = new Map((opts.listings ?? []).map((l) => [l.slug, l]));

  const [
    earliestHost,
    earliestAny,
    monthlyDirRows,
    monthlyCatRows,
    annualDirRows,
    annualCatRows,
    sourceRows,
    catSourceRows,
    listingRows,
    listingMonthlyRows,
  ] = await Promise.all([
    earliestTraffic(true),
    earliestTraffic(false),
    run({
      dateRanges,
      dimensions: [{ name: "yearMonth" }],
      metrics: METRICS_FULL,
      dimensionFilter: hostFilter(),
      orderBys: [{ dimension: { dimensionName: "yearMonth" } }],
    }),
    run({
      dateRanges,
      dimensions: [{ name: "yearMonth" }],
      metrics: METRICS_FULL,
      dimensionFilter: hostAndPathFilter(categoryPath),
      orderBys: [{ dimension: { dimensionName: "yearMonth" } }],
    }),
    // No dimensions => users are de-duplicated across the whole period
    run({ dateRanges, metrics: METRICS_FULL, dimensionFilter: hostFilter() }),
    run({
      dateRanges,
      metrics: METRICS_FULL,
      dimensionFilter: hostAndPathFilter(categoryPath),
    }),
    run({
      dateRanges,
      dimensions: [{ name: "sessionSourceMedium" }],
      metrics: [{ name: "sessions" }, { name: "totalUsers" }],
      dimensionFilter: hostFilter(),
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: 15,
    }),
    run({
      dateRanges,
      dimensions: [{ name: "sessionSourceMedium" }],
      metrics: [{ name: "sessions" }],
      dimensionFilter: hostAndPathFilter(categoryPath),
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: 10,
    }),
    run({
      dateRanges,
      dimensions: [{ name: "pagePath" }],
      metrics: [
        { name: "screenPageViews" },
        { name: "totalUsers" },
        { name: "activeUsers" },
      ],
      dimensionFilter: hostAndPathFilter("/listing/", "BEGINS_WITH"),
      orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
      limit: 10000,
    }),
    run({
      dateRanges,
      dimensions: [{ name: "yearMonth" }, { name: "pagePath" }],
      metrics: [{ name: "screenPageViews" }, { name: "totalUsers" }],
      dimensionFilter: hostAndPathFilter("/listing/", "BEGINS_WITH"),
      orderBys: [{ dimension: { dimensionName: "yearMonth" } }],
      limit: 100000,
    }),
  ]);

  const slugOf = (path: string) => path.replace(/^\/listing\//, "").replace(/\/$/, "");

  return {
    period: { start, end },
    generatedAt: new Date().toISOString(),
    host: DIRECTORY_HOST,
    earliestTrafficDate: earliestHost,
    earliestTrafficAnyHost: earliestAny,
    monthlyDirectory: buildMonthlyRows(monthlyDirRows, start, end, earliestHost),
    monthlyCategory: buildMonthlyRows(monthlyCatRows, start, end, earliestHost),
    categoryPath,
    annualDirectory: totalsFromRows(annualDirRows),
    annualCategory: totalsFromRows(annualCatRows),
    topSources: sourceRows.map((r: any) => ({
      sourceMedium: r.dimensionValues?.[0]?.value || "(not set)",
      sessions: num(r.metricValues?.[0]?.value),
      totalUsers: num(r.metricValues?.[1]?.value),
    })),
    categorySources: catSourceRows.map((r: any) => ({
      sourceMedium: r.dimensionValues?.[0]?.value || "(not set)",
      sessions: num(r.metricValues?.[0]?.value),
    })),
    listingPeriod: listingRows.map((r: any) => {
      const path = r.dimensionValues?.[0]?.value || "";
      const slug = slugOf(path);
      const l = bySlug.get(slug);
      return {
        path,
        slug,
        listing_name: l?.listing_name ?? null,
        city: l?.city ?? null,
        state: l?.state ?? null,
        isHeadshotPhotographer: l ? l.isHeadshotPhotographer : null,
        identified: Boolean(l),
        views: num(r.metricValues?.[0]?.value),
        totalUsers: num(r.metricValues?.[1]?.value),
        activeUsers: num(r.metricValues?.[2]?.value),
      };
    }),
    listingMonthly: listingMonthlyRows
      .map((r: any) => {
        const k = r.dimensionValues?.[0]?.value || "";
        const slug = slugOf(r.dimensionValues?.[1]?.value || "");
        const l = bySlug.get(slug);
        return {
          month: `${k.slice(0, 4)}-${k.slice(4, 6)}`,
          slug,
          listing_name: l?.listing_name ?? null,
          views: num(r.metricValues?.[0]?.value),
          users: num(r.metricValues?.[1]?.value),
          _photographer: Boolean(l?.isHeadshotPhotographer),
        };
      })
      // keep monthly detail for identified photographer listings only
      .filter((r: any) => r._photographer)
      .map(({ _photographer, ...rest }: any) => rest),
  };
}

/* ------------------------------ renderers -------------------------------- */

const MONTHLY_HEADERS = [
  "month",
  "data_status",
  "page_views",
  "total_users",
  "active_users",
  "sessions",
  "engagement_rate",
];

function monthlyCsvRows(rows: MonthlyReportRow[]) {
  return rows.map((r) => [
    r.month,
    r.status,
    describeMonthValue(r, r.views),
    describeMonthValue(r, r.totalUsers),
    describeMonthValue(r, r.activeUsers),
    describeMonthValue(r, r.sessions),
    r.status === "no_data_before_tracking" || r.engagementRate === null
      ? "n/a"
      : formatEngagementRate(r.engagementRate),
  ]);
}

export function reportToCsvFiles(rep: HistoricalReport): Record<string, string> {
  const t = (x: Totals) => [
    x.recorded ? x.views : "0 (recorded)",
    x.recorded ? x.totalUsers : "0 (recorded)",
    x.recorded ? x.activeUsers : "0 (recorded)",
    x.recorded ? x.sessions : "0 (recorded)",
    x.recorded ? formatEngagementRate(x.engagementRate) : "n/a",
  ];
  return {
    "monthly_directory.csv": toCsv(MONTHLY_HEADERS, monthlyCsvRows(rep.monthlyDirectory)),
    "monthly_category_headshot_photographers.csv": toCsv(
      MONTHLY_HEADERS,
      monthlyCsvRows(rep.monthlyCategory),
    ),
    "annual_totals.csv": toCsv(
      [
        "scope",
        "period_start",
        "period_end",
        "page_views",
        "total_users_deduplicated",
        "active_users_deduplicated",
        "sessions",
        "engagement_rate",
      ],
      [
        ["directory (all pages)", rep.period.start, rep.period.end, ...t(rep.annualDirectory)],
        [`category ${rep.categoryPath}`, rep.period.start, rep.period.end, ...t(rep.annualCategory)],
      ],
    ),
    "traffic_sources.csv": toCsv(
      ["scope", "source_medium", "sessions", "total_users"],
      [
        ...rep.topSources.map((s) => ["directory", s.sourceMedium, s.sessions, s.totalUsers]),
        ...rep.categorySources.map((s) => [`category ${rep.categoryPath}`, s.sourceMedium, s.sessions, ""]),
      ],
    ),
    "listing_pages_period.csv": toCsv(
      [
        "path",
        "identified_listing",
        "listing_name",
        "city",
        "state",
        "headshot_photographer",
        "page_views",
        "total_users",
        "active_users",
      ],
      rep.listingPeriod.map((l) => [
        l.path,
        l.identified ? "yes" : "no (slug not found in database)",
        l.listing_name,
        l.city,
        l.state,
        l.isHeadshotPhotographer === null ? "unknown" : l.isHeadshotPhotographer ? "yes" : "no",
        l.views,
        l.totalUsers,
        l.activeUsers,
      ]),
    ),
    "listing_pages_monthly_photographers.csv": toCsv(
      ["month", "slug", "listing_name", "page_views", "total_users"],
      rep.listingMonthly.map((l) => [l.month, l.slug, l.listing_name, l.views, l.users]),
    ),
  };
}

export function reportToMarkdown(
  rep: HistoricalReport,
  extra?: { measurementCheck?: string },
): string {
  const e = (x: Totals) =>
    x.recorded ? formatEngagementRate(x.engagementRate) : "n/a (no traffic recorded)";
  const cell = (r: MonthlyReportRow, v: number) => describeMonthValue(r, v);
  const monthTable = (rows: MonthlyReportRow[]) =>
    [
      "| Month | Data status | Page views | Total users | Active users | Sessions | Engagement |",
      "|---|---|---:|---:|---:|---:|---:|",
      ...rows.map(
        (r) =>
          `| ${r.month} | ${r.status.replace(/_/g, " ")} | ${cell(r, r.views)} | ${cell(r, r.totalUsers)} | ${cell(r, r.activeUsers)} | ${cell(r, r.sessions)} | ${
            r.status === "no_data_before_tracking" || r.engagementRate === null
              ? "n/a"
              : formatEngagementRate(r.engagementRate)
          } |`,
      ),
    ].join("\n");

  const photog = rep.listingPeriod.filter((l) => l.isHeadshotPhotographer).slice(0, 25);

  return `# Child Actor 101 Directory — Analytics Report

**Site:** ${rep.host}
**Period:** ${rep.period.start} to ${rep.period.end}
**Generated:** ${rep.generatedAt}
**Source:** Google Analytics 4 (Data API), filtered to hostname ${rep.host}

## Data availability
- **Earliest recorded traffic for ${rep.host}:** ${rep.earliestTrafficDate ?? "none found"}
- Earliest recorded traffic on any hostname in the property: ${rep.earliestTrafficAnyHost ?? "none found"}
- ${extra?.measurementCheck ?? "Measurement ID / property check: not run."}
- Months labelled **no data (tracking not started)** predate the first recorded traffic. They are **missing data, not zero visits**.
- **0 (recorded)** means GA was collecting for that whole month and recorded none.

## Definitions
- **Page views:** GA4 screenPageViews (page_view + screen_view events).
- **Total users / Active users:** distinct users, de-duplicated *within each row's period*. Monthly users do not add up to the annual figure.
- **Sessions:** visits. **Engagement rate:** engaged sessions ÷ sessions (engaged = 10+ seconds, 2+ page views, or a conversion).

## Annual totals (${rep.period.start} to ${rep.period.end}, users de-duplicated across the whole period)
| Scope | Page views | Total users | Active users | Sessions | Engagement |
|---|---:|---:|---:|---:|---:|
| Whole directory | ${rep.annualDirectory.recorded ? rep.annualDirectory.views : "0 (recorded)"} | ${rep.annualDirectory.recorded ? rep.annualDirectory.totalUsers : "0 (recorded)"} | ${rep.annualDirectory.recorded ? rep.annualDirectory.activeUsers : "0 (recorded)"} | ${rep.annualDirectory.recorded ? rep.annualDirectory.sessions : "0 (recorded)"} | ${e(rep.annualDirectory)} |
| ${rep.categoryPath} | ${rep.annualCategory.recorded ? rep.annualCategory.views : "0 (recorded)"} | ${rep.annualCategory.recorded ? rep.annualCategory.totalUsers : "0 (recorded)"} | ${rep.annualCategory.recorded ? rep.annualCategory.activeUsers : "0 (recorded)"} | ${rep.annualCategory.recorded ? rep.annualCategory.sessions : "0 (recorded)"} | ${e(rep.annualCategory)} |

## Monthly — whole directory
${monthTable(rep.monthlyDirectory)}

## Monthly — ${rep.categoryPath}
${monthTable(rep.monthlyCategory)}

## Top traffic sources (whole directory, sessions)
${rep.topSources.map((s, i) => `${i + 1}. ${s.sourceMedium} — ${s.sessions} sessions`).join("\n") || "_none recorded_"}

## Top headshot-photographer listing pages (period totals)
| Listing | Location | Page views | Total users |
|---|---|---:|---:|
${photog.map((l) => `| ${l.listing_name} | ${[l.city, l.state].filter(Boolean).join(", ")} | ${l.views} | ${l.totalUsers} |`).join("\n") || "| _none recorded_ | | | |"}

Listing pages whose slug could not be matched to a database listing are in listing_pages_period.csv and marked "not identified".

## Caveats to read before sharing with advertisers
- **Possible duplicate page_view tracking.** The site loads the same GA tag twice (hardcoded in the page head *and* by the Next.js GA component, both using the same measurement ID). If both fire, **page views, views-per-session and engagement rate are overstated** from the date the second tag went live (unknown; the earliest possible date is 2026-03-21, when the second tag's configuration was created). **Sessions and users are not materially affected.** Treat page-view and engagement figures as upper bounds until tracking is verified.
- GA4 can apply data thresholds and attributes bot/internal traffic unless filters are set in the property; no internal-traffic filtering was verified.
`;
}

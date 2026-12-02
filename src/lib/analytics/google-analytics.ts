import { BetaAnalyticsDataClient } from "@google-analytics/data";
import {
  DIRECTORY_HOST,
  hostAndPathFilter,
  hostFilter,
} from "./ga-reporting-core";

/**
 * GA4 Data API access for the admin and vendor dashboards.
 *
 * Every public function returns a GaResult. "Analytics unavailable"
 * (missing credentials, API/permission error) is a distinct state from
 * "GA recorded zero traffic" so the UI never shows an outage as 0 visits.
 */

export type GaResult<T> = { ok: true; data: T } | { ok: false; reason: string };

export class GaUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GaUnavailableError";
  }
}

export interface TrafficMetrics {
  totalUsers: number;
  sessions: number;
  views: number;
  /** GA4 ratio between 0 and 1 (NOT a percentage). Use formatEngagementRate(). */
  engagementRate: number;
}

export interface PageMetrics {
  path: string;
  title: string;
  views: number;
  activeUsers: number;
}

export interface TrafficSource {
  sourceMedium: string;
  sessions: number;
}

export interface TrendData {
  date: string;
  views: number;
  users: number;
}

export function isGaConfigured(): boolean {
  return Boolean(
    process.env.GA4_PROPERTY_ID &&
      process.env.GOOGLE_CLIENT_EMAIL &&
      process.env.GOOGLE_PRIVATE_KEY,
  );
}

let cachedClient: BetaAnalyticsDataClient | null = null;

function getClient(): BetaAnalyticsDataClient {
  if (!cachedClient) {
    cachedClient = new BetaAnalyticsDataClient({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        // Handle escaped newlines in Vercel environment variables
        private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
      },
    });
  }
  return cachedClient;
}

/**
 * Run a GA4 report. Throws GaUnavailableError when credentials are missing or
 * the API call fails; returns [] only when GA genuinely returned no rows.
 */
export async function runGa4Report(request: any): Promise<any[]> {
  if (!isGaConfigured()) {
    throw new GaUnavailableError("GA4 credentials are not configured.");
  }
  try {
    const [response] = await getClient().runReport({
      property: `properties/${process.env.GA4_PROPERTY_ID}`,
      ...request,
    });
    return response.rows || [];
  } catch (error) {
    // Log server-side, but never include credentials in the message.
    console.error("GA4 Analytics Error:", error);
    const msg = error instanceof Error ? error.message : "unknown error";
    throw new GaUnavailableError(`GA4 request failed: ${msg.slice(0, 200)}`);
  }
}

async function safe<T>(fn: () => Promise<T>): Promise<GaResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    return {
      ok: false,
      reason:
        error instanceof GaUnavailableError
          ? error.message
          : "GA4 data is unavailable.",
    };
  }
}

const int = (v?: string | null) => Number.parseInt(v || "0", 10);

const dateRange = (days: number) => [
  { startDate: `${days}daysAgo`, endDate: "today" },
];

/**
 * Overall directory traffic (past N days)
 */
export function getOverallTraffic(days = 30): Promise<GaResult<TrafficMetrics>> {
  return safe(async () => {
    const rows = await runGa4Report({
      dateRanges: dateRange(days),
      metrics: [
        { name: "totalUsers" },
        { name: "sessions" },
        { name: "screenPageViews" },
        { name: "engagementRate" },
      ],
      dimensionFilter: hostFilter(),
    });

    // No rows from a successful call = GA recorded no traffic in the window.
    if (rows.length === 0) {
      return { totalUsers: 0, sessions: 0, views: 0, engagementRate: 0 };
    }
    const mv = rows[0].metricValues;
    return {
      totalUsers: int(mv?.[0]?.value),
      sessions: int(mv?.[1]?.value),
      views: int(mv?.[2]?.value),
      engagementRate: Number.parseFloat(mv?.[3]?.value || "0"),
    };
  });
}

/**
 * Top viewed vendor pages
 */
export function getTopVendorPages(
  days = 30,
  limit = 5,
): Promise<GaResult<PageMetrics[]>> {
  return safe(async () => {
    const rows = await runGa4Report({
      dateRanges: dateRange(days),
      dimensions: [{ name: "pagePath" }, { name: "pageTitle" }],
      metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }],
      dimensionFilter: hostAndPathFilter("/listing/", "BEGINS_WITH"),
      orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
      limit,
    });
    return rows.map((row: any) => ({
      path: row.dimensionValues?.[0]?.value || "",
      title: row.dimensionValues?.[1]?.value || "Unknown",
      views: int(row.metricValues?.[0]?.value),
      activeUsers: int(row.metricValues?.[1]?.value),
    }));
  });
}

/**
 * Traffic Sources Summary
 */
export function getTrafficSources(
  days = 30,
  limit = 5,
  path?: string,
): Promise<GaResult<TrafficSource[]>> {
  return safe(async () => {
    const rows = await runGa4Report({
      dateRanges: dateRange(days),
      dimensions: [{ name: "sessionSourceMedium" }],
      metrics: [{ name: "sessions" }],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit,
      dimensionFilter: path ? hostAndPathFilter(path) : hostFilter(),
    });
    return rows.map((row: any) => ({
      sourceMedium: row.dimensionValues?.[0]?.value || "direct / (none)",
      sessions: int(row.metricValues?.[0]?.value),
    }));
  });
}

/**
 * Date-based trend data
 */
export function getTrafficTrend(
  days = 30,
  path?: string,
): Promise<GaResult<TrendData[]>> {
  return safe(async () => {
    const rows = await runGa4Report({
      dateRanges: dateRange(days),
      dimensions: [{ name: "date" }],
      metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }],
      orderBys: [{ dimension: { dimensionName: "date" }, desc: false }],
      dimensionFilter: path ? hostAndPathFilter(path) : hostFilter(),
    });
    return rows.map((row: any) => {
      // Format YYYYMMDD to YYYY-MM-DD
      const rawDate = row.dimensionValues?.[0]?.value || "";
      const formattedDate =
        rawDate.length === 8
          ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
          : rawDate;
      return {
        date: formattedDate,
        views: int(row.metricValues?.[0]?.value),
        users: int(row.metricValues?.[1]?.value),
      };
    });
  });
}

/**
 * Get metrics for a specific vendor path
 */
export function getVendorPageMetrics(
  path: string,
  days = 30,
): Promise<GaResult<{ views: number; users: number }>> {
  return safe(async () => {
    const rows = await runGa4Report({
      dateRanges: dateRange(days),
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }],
      dimensionFilter: hostAndPathFilter(path),
    });
    if (rows.length === 0) return { views: 0, users: 0 };
    return {
      views: int(rows[0].metricValues?.[0]?.value),
      users: int(rows[0].metricValues?.[1]?.value),
    };
  });
}

export { DIRECTORY_HOST };

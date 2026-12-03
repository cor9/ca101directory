import { fetchGeoData, geoDataToCsv, renderGeoReportHtml } from "@/lib/analytics/geo-report";
import { GaUnavailableError } from "@/lib/analytics/google-analytics";
import { requireAdmin } from "@/lib/auth/guards";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Admin-only, shareable geographic traffic comparison (California vs Florida).
 *   GET /api/admin/geo-report?start=2026-03-20&end=2026-11-30
 *       &format=html (default, print-friendly: use the browser's Save as PDF)
 *       &format=json | csv
 * Read-only. Uses the deployed GA4 service account server-side; no
 * credentials appear in the response.
 */
export async function GET(request: Request) {
  const guard = await requireAdmin();
  if (!guard.authorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const start = url.searchParams.get("start") ?? "2026-03-20";
  const end = url.searchParams.get("end") ?? "2026-11-30";
  if (!ISO.test(start) || !ISO.test(end) || start > end) {
    return NextResponse.json({ error: "Invalid start/end (YYYY-MM-DD)" }, { status: 400 });
  }

  try {
    const data = await fetchGeoData(start, end);
    const format = url.searchParams.get("format");
    if (format === "json") return NextResponse.json(data);
    if (format === "csv") {
      return new NextResponse(geoDataToCsv(data), {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="geo-traffic-data.csv"',
        },
      });
    }
    return new NextResponse(renderGeoReportHtml(data), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof GaUnavailableError) {
      return NextResponse.json({ error: e.message }, { status: 503 });
    }
    console.error("geo-report failed:", e);
    return NextResponse.json({ error: "Report failed" }, { status: 500 });
  }
}

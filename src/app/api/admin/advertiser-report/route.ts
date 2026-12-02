import {
  fetchAdvertiserReport,
  renderAdvertiserReportHtml,
} from "@/lib/analytics/advertiser-report";
import { GaUnavailableError } from "@/lib/analytics/google-analytics";
import { requireAdmin } from "@/lib/auth/guards";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Admin-only, shareable advertiser traffic summary.
 *   GET /api/admin/advertiser-report?start=2026-03-20&end=2026-11-30
 *       &format=html (default, print-friendly: use the browser's Save as PDF)
 *       &format=json
 *       &internal=1   (include account/admin paths in the page ranking)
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
    const data = await fetchAdvertiserReport({
      start,
      end,
      excludeInternal: url.searchParams.get("internal") !== "1",
    });
    if (url.searchParams.get("format") === "json") {
      return NextResponse.json(data);
    }
    return new NextResponse(renderAdvertiserReportHtml(data), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof GaUnavailableError) {
      return NextResponse.json({ error: e.message }, { status: 503 });
    }
    console.error("advertiser-report failed:", e);
    return NextResponse.json({ error: "Report failed" }, { status: 500 });
  }
}

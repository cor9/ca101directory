import { checkMeasurementId } from "@/lib/analytics/ga-admin-check";
import {
  buildHistoricalReport,
  reportToCsvFiles,
  reportToMarkdown,
} from "@/lib/analytics/ga-history";
import { GaUnavailableError } from "@/lib/analytics/google-analytics";
import { loadListingIndex } from "@/lib/analytics/listing-index";
import { requireAdmin } from "@/lib/auth/guards";
import { createServerClient } from "@/lib/supabase";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Admin-only historical GA4 report.
 *   GET /api/admin/analytics-report?start=2025-12-01&end=2026-11-30
 *       &format=md                      -> readable report (default)
 *       &format=csv&file=monthly_directory.csv
 * Read-only. Uses the deployed service account server-side; no credentials
 * are ever included in the response.
 */
export async function GET(request: Request) {
  const guard = await requireAdmin();
  if (!guard.authorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const start = url.searchParams.get("start") ?? "2025-12-01";
  const end = url.searchParams.get("end") ?? "2026-11-30";
  if (!ISO.test(start) || !ISO.test(end) || start > end) {
    return NextResponse.json({ error: "Invalid start/end (YYYY-MM-DD)" }, { status: 400 });
  }

  try {
    const listings = await loadListingIndex(createServerClient());
    const report = await buildHistoricalReport({ start, end, listings });
    const files = reportToCsvFiles(report);

    if (url.searchParams.get("format") === "csv") {
      const file = url.searchParams.get("file") ?? "";
      if (!(file in files)) {
        return NextResponse.json(
          { error: "Unknown file", available: Object.keys(files) },
          { status: 400 },
        );
      }
      return new NextResponse(files[file], {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${file}"`,
        },
      });
    }

    const check = await checkMeasurementId({
      propertyId: process.env.GA4_PROPERTY_ID ?? "",
      measurementId: process.env.NEXT_PUBLIC_GOOGLE_ANALYTICS_ID ?? "G-ZKY15F9Z96",
      clientEmail: process.env.GOOGLE_CLIENT_EMAIL ?? "",
      privateKey: process.env.GOOGLE_PRIVATE_KEY ?? "",
    });
    return new NextResponse(
      reportToMarkdown(report, {
        measurementCheck: `Measurement ID check (${check.status}): ${check.detail}`,
      }),
      { headers: { "content-type": "text/markdown; charset=utf-8" } },
    );
  } catch (e) {
    if (e instanceof GaUnavailableError) {
      return NextResponse.json({ error: e.message }, { status: 503 });
    }
    console.error("analytics-report failed:", e);
    return NextResponse.json({ error: "Report failed" }, { status: 500 });
  }
}

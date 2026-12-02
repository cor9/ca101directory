/**
 * Historical GA4 report generator (read-only).
 *
 * Needs the production env values GA4_PROPERTY_ID, GOOGLE_CLIENT_EMAIL,
 * GOOGLE_PRIVATE_KEY, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 * Pull them into an untracked file without printing them, e.g.:
 *
 *   vercel env pull .env.report --environment=production
 *   npx tsx --env-file=.env.report scripts/ga-historical-report.ts \
 *     --start 2025-12-01 --end 2026-11-30 --out ./ga-report
 *   rm .env.report
 *
 * Nothing secret is printed or written to the output files.
 */
import fs from "node:fs";
import path from "node:path";
import { checkMeasurementId } from "@/lib/analytics/ga-admin-check";
import {
  buildHistoricalReport,
  reportToCsvFiles,
  reportToMarkdown,
} from "@/lib/analytics/ga-history";
import { loadListingIndex } from "@/lib/analytics/listing-index";
import { createServerClient } from "@/lib/supabase";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const start = arg("start", "2025-12-01");
  const end = arg("end", "2026-11-30");
  const outDir = path.resolve(arg("out", "./ga-report"));
  const measurementId = arg("measurement-id", "G-ZKY15F9Z96");

  const listings = await loadListingIndex(createServerClient());
  const report = await buildHistoricalReport({ start, end, listings });

  const check = await checkMeasurementId({
    propertyId: process.env.GA4_PROPERTY_ID ?? "",
    measurementId,
    clientEmail: process.env.GOOGLE_CLIENT_EMAIL ?? "",
    privateKey: process.env.GOOGLE_PRIVATE_KEY ?? "",
  });

  fs.mkdirSync(outDir, { recursive: true });
  for (const [name, body] of Object.entries(reportToCsvFiles(report))) {
    fs.writeFileSync(path.join(outDir, name), body);
  }
  fs.writeFileSync(
    path.join(outDir, "report.md"),
    reportToMarkdown(report, {
      measurementCheck: `Measurement ID check (${check.status}): ${check.detail}`,
    }),
  );
  console.log(`Report written to ${outDir}`);
  console.log(`Earliest recorded traffic: ${report.earliestTrafficDate ?? "none"}`);
  console.log(`Measurement ID check: ${check.status} - ${check.detail}`);
}

main().catch((e) => {
  console.error("Report failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});

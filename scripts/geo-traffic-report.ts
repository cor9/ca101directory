/**
 * Standalone CLI wrapper around the shared geographic report library.
 * Read-only. Credentials come from the environment only (GA4_PROPERTY_ID,
 * GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY) and are never printed or written.
 *
 *   vercel env pull .env.report --environment=production
 *   npx tsx --env-file=.env.report scripts/geo-traffic-report.ts \
 *     --start 2026-03-20 --end 2026-11-30 --out ./geo-report
 *   rm .env.report
 *
 * --sample renders fake data for a layout check.
 */
import fs from "node:fs";
import path from "node:path";
import {
  fetchGeoData,
  geoDataToCsv,
  renderGeoReportHtml,
  sampleGeoData,
} from "@/lib/analytics/geo-report";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

async function main() {
  const start = arg("start", "2026-03-20");
  const end = arg("end", "2026-11-30");
  const outDir = path.resolve(arg("out", "./geo-report"));
  const data = process.argv.includes("--sample")
    ? sampleGeoData(start, end)
    : await fetchGeoData(start, end);

  fs.mkdirSync(outDir, { recursive: true });
  const htmlPath = path.join(outDir, "geo-traffic-report.html");
  fs.writeFileSync(htmlPath, renderGeoReportHtml(data));
  fs.writeFileSync(path.join(outDir, "geo-traffic-data.csv"), geoDataToCsv(data));
  console.log(`Wrote ${htmlPath}`);
  console.log("Open the HTML and use Print > Save as PDF.");
}

main().catch((e) => {
  console.error("Report failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});

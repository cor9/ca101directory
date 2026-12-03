import assert from "node:assert/strict";
import { geoDataToCsv, renderGeoReportHtml, sampleGeoData } from "@/lib/analytics/geo-report";

// Synthetic data only: exercises rendering, never real analytics.
const d = sampleGeoData("2026-03-20", "2026-11-30");
const html = renderGeoReportHtml(d);
assert.match(html, /Google Analytics 4 \(GA4 Data API\)/);
assert.match(html, /directory\.childactor101\.com/);
assert.match(html, /Data-quality disclosure/);
assert.match(html, /upper bounds/);
assert.match(html, /California/);
assert.match(html, /Florida/);
assert.match(html, /26\.9%/); // 1400 / 5200
assert.match(html, /SAMPLE DATA/);
assert.doesNotMatch(renderGeoReportHtml({ ...d, sample: false }), /SAMPLE DATA/);

// Escaping: a hostile region name must not inject markup
const evil = renderGeoReportHtml({
  ...d,
  regions: [{ region: "<img src=x onerror=alert(1)>", activeUsers: 5, sessions: 6 }],
});
assert.doesNotMatch(evil, /<img src=x/);

// Florida outside the top 10 is still reported, with a note; zero rows render
const noFl = renderGeoReportHtml({
  ...d,
  regions: d.regions.filter((r) => r.region !== "Florida"),
});
assert.match(noFl, /Florida is outside the top 10/);

const csv = geoDataToCsv(d);
assert.match(csv, /^state,active_users,sessions,/);
assert.match(csv, /"California",1400,2300,26\.92,410/);

console.log("geo-report tests passed");

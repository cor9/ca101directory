import assert from "node:assert/strict";
import {
  type AdvertiserReportData,
  derivedMetrics,
  formatDuration,
  renderAdvertiserReportHtml,
} from "@/lib/analytics/advertiser-report";

// Synthetic data only: exercises rendering, never real analytics.
function sample(): AdvertiserReportData {
  const daily: AdvertiserReportData["daily"] = [];
  const d = new Date("2026-03-22T00:00:00Z");
  for (let i = 0; i < 100; i++) {
    daily.push({
      date: d.toISOString().slice(0, 10),
      views: 40 + ((i * 7) % 35),
      activeUsers: 15 + ((i * 3) % 14),
    });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return {
    host: "directory.childactor101.com",
    start: "2026-03-20",
    end: "2026-11-30",
    generatedAt: "2026-12-02T12:00:00.000Z",
    totals: { views: 5000, activeUsers: 1250, engagementSeconds: 150000 },
    firstRecordedDay: "2026-03-22",
    daily,
    topPages: [
      { path: "/", views: 1200, activeUsers: 700 },
      { path: "/category/headshot-photographers", views: 900, activeUsers: 450 },
      { path: '/listing/<script>alert(1)</script>"x"', views: 100, activeUsers: 60 },
    ],
    excludedPrefixes: ["/dashboard", "/auth"],
  };
}

assert.equal(formatDuration(95), "1m 35s");
assert.equal(formatDuration(8), "8s");
assert.equal(formatDuration(120), "2m 00s");
assert.equal(formatDuration(Number.NaN), "—");

const dm = derivedMetrics(sample().totals);
assert.equal(dm.viewsPerActiveUser, 4);
assert.equal(dm.avgEngagementSeconds, 120);
assert.equal(derivedMetrics({ views: 0, activeUsers: 0, engagementSeconds: 0 }).viewsPerActiveUser, null);

const html = renderAdvertiserReportHtml(sample());
assert.match(html, /Google Analytics 4 \(GA4 Data API\)/);
assert.match(html, /directory\.childactor101\.com/);
assert.match(html, /Data-quality disclosure/);
assert.match(html, /upper bounds/);
assert.match(html, /<svg[^>]+role="img"/);
assert.match(html, /5,000/);
assert.match(html, /4\.00/);
assert.match(html, /2m 00s/);
assert.doesNotMatch(html, /<script>alert/); // path text is escaped
assert.match(html, /&lt;script&gt;/);
assert.doesNotMatch(html, /SAMPLE DATA/);
assert.match(renderAdvertiserReportHtml(sample(), { sample: true }), /SAMPLE DATA/);
assert.match(html, /blank, not zero/); // days before first traffic are not shown as zero

console.log("advertiser-report tests passed");

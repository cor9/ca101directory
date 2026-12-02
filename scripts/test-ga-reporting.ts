import assert from "node:assert/strict";
import {
  buildMonthlyRows,
  csvEscape,
  describeMonthValue,
  formatEngagementRate,
  monthKeys,
  monthStatus,
  toCsv,
} from "@/lib/analytics/ga-reporting-core";

// Engagement rate: GA4 ratio (0-1) must render as a percentage.
assert.equal(formatEngagementRate(0.2), "20.0%");
assert.equal(formatEngagementRate(0.0021), "0.2%"); // a genuine 0.21% still works
assert.equal(formatEngagementRate(1), "100.0%");
assert.equal(formatEngagementRate(null), "—");
assert.equal(formatEngagementRate(Number.NaN), "—");

// Month keys across the requested year
const keys = monthKeys("2025-12-01", "2026-11-30");
assert.equal(keys.length, 12);
assert.equal(keys[0], "202512");
assert.equal(keys[11], "202611");

// Missing data vs recorded zero
assert.equal(monthStatus("202601", "2026-03-21"), "no_data_before_tracking");
assert.equal(monthStatus("202603", "2026-03-21"), "partial_tracking_month");
assert.equal(monthStatus("202604", "2026-03-21"), "recorded");
assert.equal(monthStatus("202603", "2026-03-01"), "recorded");
assert.equal(monthStatus("202612", null), "no_data_before_tracking");

const rows = [
  {
    dimensionValues: [{ value: "202604" }],
    metricValues: [
      { value: "120" },
      { value: "40" },
      { value: "38" },
      { value: "55" },
      { value: "0.25" },
    ],
  },
];
const monthly = buildMonthlyRows(rows, "2026-03-01", "2026-05-31", "2026-03-21");
assert.equal(monthly.length, 3);
assert.equal(monthly[0].status, "partial_tracking_month");
assert.equal(monthly[0].hasRow, false);
assert.equal(describeMonthValue(monthly[0], monthly[0].views), "0 (recorded)");
assert.equal(monthly[1].views, 120);
assert.equal(describeMonthValue(monthly[1], monthly[1].views), "120");
assert.equal(formatEngagementRate(monthly[1].engagementRate), "25.0%");
assert.equal(monthly[2].views, 0); // May: tracking live, no row => recorded zero
assert.equal(describeMonthValue(monthly[2], monthly[2].views), "0 (recorded)");

const before = buildMonthlyRows([], "2025-12-01", "2025-12-31", "2026-03-21");
assert.equal(
  describeMonthValue(before[0], 0),
  "no data (tracking not started)",
);

// CSV: quoting and spreadsheet-formula neutralising
assert.equal(csvEscape('a,"b"'), '"a,""b"""');
assert.equal(csvEscape("=SUM(A1)"), "'=SUM(A1)");
assert.equal(csvEscape(-5), "-5");
assert.equal(toCsv(["a", "b"], [[1, "x,y"]]), 'a,b\n1,"x,y"\n');

console.log("ga-reporting tests passed");

import { DIRECTORY_HOST, hostFilter } from "./ga-reporting-core";
import { runGa4Report } from "./google-analytics";

/**
 * Advertiser-facing traffic summary (read-only).
 * Data source: Google Analytics 4 Data API, filtered to the directory hostname.
 * The rendered HTML is self-contained (inline SVG, no external assets) and
 * print-friendly so it can be saved as a PDF from the browser.
 */

export interface AdvertiserReportData {
  host: string;
  start: string; // YYYY-MM-DD
  end: string; // YYYY-MM-DD
  generatedAt: string; // ISO
  totals: { views: number; activeUsers: number; engagementSeconds: number };
  firstRecordedDay: string | null;
  daily: Array<{ date: string; views: number; activeUsers: number }>;
  topPages: Array<{ path: string; views: number; activeUsers: number }>;
  excludedPrefixes: string[];
}

/** Account, billing and admin paths are never listed in an external report. */
export const INTERNAL_PATH_PREFIXES = [
  "/dashboard",
  "/admin",
  "/auth",
  "/api",
  "/edit",
  "/claim",
  "/verify-claim",
  "/remove",
  "/payment",
];

const num = (v?: string | null) => {
  const n = Number.parseFloat(v ?? "0");
  return Number.isFinite(n) ? n : 0;
};
const ymd = (raw: string) =>
  raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : raw;

export async function fetchAdvertiserReport(opts: {
  start: string;
  end: string;
  excludeInternal?: boolean;
}): Promise<AdvertiserReportData> {
  const { start, end } = opts;
  const excluded = opts.excludeInternal === false ? [] : INTERNAL_PATH_PREFIXES;
  const dateRanges = [{ startDate: start, endDate: end }];

  const pageFilter = {
    andGroup: {
      expressions: [
        hostFilter(),
        ...excluded.map((prefix) => ({
          notExpression: {
            filter: {
              fieldName: "pagePath",
              stringFilter: { matchType: "BEGINS_WITH", value: prefix },
            },
          },
        })),
      ],
    },
  };

  // Sequential on purpose: four small requests, well under GA's concurrency cap.
  const totalsRows = await runGa4Report({
    dateRanges,
    metrics: [
      { name: "screenPageViews" },
      { name: "activeUsers" },
      { name: "userEngagementDuration" },
    ],
    dimensionFilter: hostFilter(),
  });
  const dailyRows = await runGa4Report({
    dateRanges,
    dimensions: [{ name: "date" }],
    metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }],
    dimensionFilter: hostFilter(),
    orderBys: [{ dimension: { dimensionName: "date" } }],
    limit: 1000,
  });
  const pageRows = await runGa4Report({
    dateRanges,
    dimensions: [{ name: "pagePath" }],
    metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }],
    dimensionFilter: pageFilter,
    orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
    limit: 10,
  });

  const mv = totalsRows[0]?.metricValues ?? [];
  const daily = dailyRows.map((r: any) => ({
    date: ymd(r.dimensionValues?.[0]?.value ?? ""),
    views: num(r.metricValues?.[0]?.value),
    activeUsers: num(r.metricValues?.[1]?.value),
  }));
  const firstDay = daily.find((d: any) => d.views > 0 || d.activeUsers > 0);

  return {
    host: DIRECTORY_HOST,
    start,
    end,
    generatedAt: new Date().toISOString(),
    totals: {
      views: num(mv[0]?.value),
      activeUsers: num(mv[1]?.value),
      engagementSeconds: num(mv[2]?.value),
    },
    firstRecordedDay: firstDay?.date ?? null,
    daily,
    topPages: pageRows.map((r: any) => ({
      path: r.dimensionValues?.[0]?.value ?? "",
      views: num(r.metricValues?.[0]?.value),
      activeUsers: num(r.metricValues?.[1]?.value),
    })),
    excludedPrefixes: excluded,
  };
}

/* ------------------------------- rendering -------------------------------- */

const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
const n0 = (n: number) => Math.round(n).toLocaleString("en-US");

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "—";
  const s = Math.round(totalSeconds);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

export function derivedMetrics(t: AdvertiserReportData["totals"]) {
  return {
    viewsPerActiveUser: t.activeUsers > 0 ? t.views / t.activeUsers : null,
    avgEngagementSeconds: t.activeUsers > 0 ? t.engagementSeconds / t.activeUsers : null,
  };
}

function allDates(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (d <= last) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function chartSvg(data: AdvertiserReportData): string {
  const W = 720;
  const H = 250;
  const L = 52;
  const R = 12;
  const T = 14;
  const B = 28;
  const dates = allDates(data.start, data.end);
  const byDate = new Map(data.daily.map((d) => [d.date, d]));
  const first = data.firstRecordedDay;
  const pts = dates.map((date) => {
    // Days before the first recorded traffic are "no data", not zero.
    if (!first || date < first) return { date, views: null, users: null };
    const d = byDate.get(date);
    return { date, views: d?.views ?? 0, users: d?.activeUsers ?? 0 };
  });
  const maxY = Math.max(1, ...pts.map((p) => Math.max(p.views ?? 0, p.users ?? 0)));
  const niceMax = (() => {
    const mag = 10 ** Math.floor(Math.log10(maxY));
    return Math.ceil(maxY / mag) * mag;
  })();
  const x = (i: number) => L + (i / Math.max(1, pts.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - v / niceMax) * (H - T - B);

  const line = (key: "views" | "users", color: string) => {
    let d = "";
    let pen = false;
    pts.forEach((p, i) => {
      const v = p[key];
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
      pen = true;
    });
    return `<path d="${d.trim()}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>`;
  };

  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const v = niceMax * f;
      return `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#E5E7EB"/><text x="${L - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="#6B7280">${n0(v)}</text>`;
    })
    .join("");

  const ticks = pts
    .map((p, i) => ({ p, i }))
    .filter(
      ({ p, i }) =>
        p.date.endsWith("-01") ||
        // label the very first day only when it isn't crowding the next month label
        (i === 0 && Number(dates[0].slice(8, 10)) <= 15),
    )
    .map(
      ({ p, i }) =>
        `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#6B7280">${esc(
          new Date(`${p.date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
        )}</text>`,
    )
    .join("");

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-labelledby="ct cd">
<title id="ct">Daily page views and active users</title>
<desc id="cd">Line chart of daily page views and daily active users from ${esc(data.start)} to ${esc(data.end)}.</desc>
${grid}${line("views", "#1F4E79")}${line("users", "#D9822B")}${ticks}</svg>`;
}

export function renderAdvertiserReportHtml(
  data: AdvertiserReportData,
  opts: { sample?: boolean } = {},
): string {
  const { views, activeUsers } = data.totals;
  const dm = derivedMetrics(data.totals);
  const maxPageViews = Math.max(1, ...data.topPages.map((p) => p.views));
  const gen = new Date(data.generatedAt).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  const fmtDay = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });

  const rows = data.topPages
    .map(
      (p, i) => `<tr><td class="rank">${i + 1}</td><td class="path">${esc(p.path)}<div class="bar"><span style="width:${((p.views / maxPageViews) * 100).toFixed(1)}%"></span></div></td><td class="num">${n0(p.views)}</td><td class="num">${n0(p.activeUsers)}</td></tr>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Child Actor 101 Directory — Traffic Summary</title>
<style>
@page{size:Letter;margin:0.55in}
*{box-sizing:border-box}
body{margin:0;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#111827;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{max-width:780px;margin:0 auto;padding:28px 20px}
h1{font-size:24px;margin:0 0 4px}
.sub{color:#4B5563;margin:0 0 4px}
.src{font-size:12px;color:#6B7280;margin:0 0 20px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:0 0 22px}
.kpi{border:1px solid #E5E7EB;border-radius:8px;padding:12px}
.kpi b{display:block;font-size:22px;line-height:1.2}
.kpi span{font-size:12px;color:#4B5563}
h2{font-size:15px;margin:22px 0 8px}
table{width:100%;border-collapse:collapse}
th,td{padding:7px 8px;border-bottom:1px solid #E5E7EB;text-align:left;vertical-align:top}
th{font-size:12px;color:#4B5563;font-weight:600}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
td.rank{width:28px;color:#6B7280}
td.path{word-break:break-all}
.bar{height:4px;background:#EEF2F7;border-radius:2px;margin-top:5px}
.bar span{display:block;height:4px;background:#1F4E79;border-radius:2px}
tr{break-inside:avoid}
.legend{font-size:12px;color:#4B5563;margin:0 0 4px}
.legend i{display:inline-block;width:10px;height:3px;margin:0 5px 2px 12px;vertical-align:middle}
.notice{border:1px solid #F59E0B;background:#FFFBEB;border-radius:8px;padding:12px 14px;margin-top:22px;font-size:12.5px;break-inside:avoid}
.notice h3{margin:0 0 4px;font-size:13px}
.notes{font-size:11.5px;color:#4B5563;margin-top:14px}
.notes li{margin-bottom:3px}
.sample{background:#B91C1C;color:#fff;padding:8px 12px;font-weight:700;border-radius:6px;margin-bottom:14px;text-align:center}
@media (max-width:600px){.kpis{grid-template-columns:repeat(2,1fr)}}
</style></head><body><main class="page">
${opts.sample ? '<div class="sample">SAMPLE DATA — layout preview only. Not real analytics. Do not share.</div>' : ""}
<h1>Child Actor 101 Directory — Traffic Summary</h1>
<p class="sub">${esc(fmtDay(data.start))} – ${esc(fmtDay(data.end))} · ${esc(data.host)}</p>
<p class="src">Source: Google Analytics 4 (GA4 Data API), data filtered to hostname ${esc(data.host)}. Prepared ${esc(gen)}.</p>

<section class="kpis" aria-label="Key figures">
<div class="kpi"><b>${n0(views)}</b><span>Total views</span></div>
<div class="kpi"><b>${n0(activeUsers)}</b><span>Active users</span></div>
<div class="kpi"><b>${dm.viewsPerActiveUser === null ? "—" : dm.viewsPerActiveUser.toFixed(2)}</b><span>Views per active user</span></div>
<div class="kpi"><b>${dm.avgEngagementSeconds === null ? "—" : formatDuration(dm.avgEngagementSeconds)}</b><span>Avg. engagement time per active user</span></div>
</section>

<h2>Daily traffic</h2>
<p class="legend"><i style="background:#1F4E79"></i>Views<i style="background:#D9822B"></i>Active users (per day)</p>
${chartSvg(data)}
${
  data.firstRecordedDay && data.firstRecordedDay > data.start
    ? `<p class="notes">Analytics recorded no traffic for this site before ${esc(fmtDay(data.firstRecordedDay))}; earlier days in the range are blank, not zero.</p>`
    : ""
}

<h2>Top 10 pages by views</h2>
<table><thead><tr><th>#</th><th>Page path</th><th class="num">Views</th><th class="num">Active users</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No page data recorded.</td></tr>'}</tbody></table>

<div class="notice"><h3>Data-quality disclosure</h3>
The directory's website currently loads the Google Analytics tag in two places using the same measurement ID. If both fire, some page views may be recorded twice, so <b>Total views, Views per active user and the page-level view counts should be read as upper bounds</b>. Active users are not materially affected by duplicate page-view events; engagement time may be affected if both tag instances report engagement. Duplicate tracking could affect the entire reporting period. It has not yet been confirmed or corrected.</div>

<ul class="notes">
<li><b>Views</b> are GA4 "views" (page and screen views). <b>Active users</b> are distinct users with engaged sessions or key events in the period; per-page and per-day active users cannot be added together because the same person can visit several pages and days.</li>
<li><b>Views per active user</b> = total views ÷ active users. <b>Average engagement time per active user</b> = total user engagement time ÷ active users.</li>
<li>${
  data.excludedPrefixes.length
    ? "Account, billing, claim and admin pages are left out of the page ranking; all pages are included in the totals."
    : "All pages, including account pages, are included in the ranking and totals."
}</li>
<li>Figures come directly from the GA4 Data API and have not been independently audited. Internal-traffic filtering was not verified.</li>
</ul>
</main></body></html>`;
}

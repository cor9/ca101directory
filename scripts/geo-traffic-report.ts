/**
 * Advertiser-facing geographic traffic comparison (California vs Florida).
 * Standalone, read-only script: it is NOT part of the deployed application.
 *
 * Data source: Google Analytics 4 Data API (region dimension), filtered to
 * United States visitors and hostname directory.childactor101.com.
 *
 * Credentials come from the environment only and are never printed or written
 * to the output. Pull them into an untracked file without displaying them:
 *
 *   vercel env pull .env.report --environment=production
 *   npx tsx --env-file=.env.report scripts/geo-traffic-report.ts \
 *     --start 2026-03-20 --end 2026-11-30 --out ./geo-report
 *   rm .env.report
 *
 * Writes geo-traffic-report.html (and a PDF if Playwright is installed) plus
 * geo-traffic-data.csv. Use --sample to render fake data for a layout check.
 */
import fs from "node:fs";
import path from "node:path";
import { BetaAnalyticsDataClient } from "@google-analytics/data";

const HOST = "directory.childactor101.com";
const HEADSHOT_PATH = "/category/headshot-photographers";
const FOCUS = ["California", "Florida"] as const;

interface RegionRow {
  region: string;
  activeUsers: number;
  sessions: number;
}
interface GeoData {
  start: string;
  end: string;
  generatedAt: string;
  directoryActiveUsers: number; // all countries, whole directory
  usActiveUsers: number;
  usSessions: number;
  regions: RegionRow[]; // US only, includes "(not set)"
  headshotByRegion: Array<{ region: string; activeUsers: number }>;
  headshotUsActiveUsers: number;
  sample: boolean;
}

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const num = (v?: string | null) => {
  const n = Number.parseFloat(v ?? "0");
  return Number.isFinite(n) ? n : 0;
};

/* ------------------------------- data fetch ------------------------------- */

const hostF = {
  filter: {
    fieldName: "hostName",
    stringFilter: { matchType: "EXACT" as const, value: HOST },
  },
};
const usF = {
  filter: {
    fieldName: "countryId",
    stringFilter: { matchType: "EXACT" as const, value: "US" },
  },
};
const headshotF = {
  filter: {
    fieldName: "pagePath",
    stringFilter: { matchType: "BEGINS_WITH" as const, value: HEADSHOT_PATH },
  },
};
const and = (...expressions: any[]) => ({ andGroup: { expressions } });

async function fetchData(start: string, end: string): Promise<GeoData> {
  const { GA4_PROPERTY_ID, GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY } = process.env;
  if (!GA4_PROPERTY_ID || !GOOGLE_CLIENT_EMAIL || !GOOGLE_PRIVATE_KEY) {
    throw new Error(
      "GA4_PROPERTY_ID, GOOGLE_CLIENT_EMAIL and GOOGLE_PRIVATE_KEY must be set in the environment.",
    );
  }
  const client = new BetaAnalyticsDataClient({
    credentials: {
      client_email: GOOGLE_CLIENT_EMAIL,
      private_key: GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    },
  });
  const dateRanges = [{ startDate: start, endDate: end }];
  // Sequential: five small requests, far below GA's concurrency cap.
  const run = async (req: any) => {
    const [res] = await client.runReport({
      property: `properties/${GA4_PROPERTY_ID}`,
      dateRanges,
      ...req,
    });
    return res.rows ?? [];
  };

  const dir = await run({ metrics: [{ name: "activeUsers" }], dimensionFilter: hostF });
  const us = await run({
    metrics: [{ name: "activeUsers" }, { name: "sessions" }],
    dimensionFilter: and(hostF, usF),
  });
  const regions = await run({
    dimensions: [{ name: "region" }],
    metrics: [{ name: "activeUsers" }, { name: "sessions" }],
    dimensionFilter: and(hostF, usF),
    orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
    limit: 100,
  });
  const headshot = await run({
    dimensions: [{ name: "region" }],
    metrics: [{ name: "activeUsers" }],
    dimensionFilter: and(hostF, usF, headshotF),
    orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
    limit: 100,
  });
  const headshotTotal = await run({
    metrics: [{ name: "activeUsers" }],
    dimensionFilter: and(hostF, usF, headshotF),
  });

  return {
    start,
    end,
    generatedAt: new Date().toISOString(),
    directoryActiveUsers: num(dir[0]?.metricValues?.[0]?.value),
    usActiveUsers: num(us[0]?.metricValues?.[0]?.value),
    usSessions: num(us[0]?.metricValues?.[1]?.value),
    regions: regions.map((r: any) => ({
      region: r.dimensionValues?.[0]?.value || "(not set)",
      activeUsers: num(r.metricValues?.[0]?.value),
      sessions: num(r.metricValues?.[1]?.value),
    })),
    headshotByRegion: headshot.map((r: any) => ({
      region: r.dimensionValues?.[0]?.value || "(not set)",
      activeUsers: num(r.metricValues?.[0]?.value),
    })),
    headshotUsActiveUsers: num(headshotTotal[0]?.metricValues?.[0]?.value),
    sample: false,
  };
}

function sampleData(start: string, end: string): GeoData {
  // Synthetic numbers for a layout preview only.
  const states = [
    ["California", 1400, 2300],
    ["Texas", 650, 980],
    ["Florida", 610, 940],
    ["New York", 580, 900],
    ["Georgia", 300, 450],
    ["Illinois", 260, 380],
    ["North Carolina", 240, 350],
    ["Washington", 210, 300],
    ["Arizona", 190, 270],
    ["Ohio", 170, 240],
    ["Colorado", 120, 170],
    ["(not set)", 90, 110],
  ] as const;
  return {
    start,
    end,
    generatedAt: new Date().toISOString(),
    directoryActiveUsers: 5200,
    usActiveUsers: 4600,
    usSessions: 6900,
    regions: states.map(([region, activeUsers, sessions]) => ({ region, activeUsers, sessions })),
    headshotByRegion: [
      { region: "California", activeUsers: 410 },
      { region: "Florida", activeUsers: 150 },
      { region: "Texas", activeUsers: 140 },
      { region: "New York", activeUsers: 120 },
      { region: "Georgia", activeUsers: 60 },
      { region: "Illinois", activeUsers: 40 },
    ],
    headshotUsActiveUsers: 1010,
    sample: true,
  };
}

/* ------------------------------- rendering -------------------------------- */

const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
const n0 = (n: number) => Math.round(n).toLocaleString("en-US");
const pct = (part: number, whole: number) => {
  if (whole <= 0) return "—";
  const p = (part / whole) * 100;
  return p > 0 && p < 0.1 ? "<0.1%" : `${p.toFixed(1)}%`;
};
const day = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });

export function render(d: GeoData): string {
  const states = d.regions.filter((r) => r.region !== "(not set)");
  const notSet = d.regions.find((r) => r.region === "(not set)");
  const hs = new Map(d.headshotByRegion.map((r) => [r.region, r.activeUsers]));
  const byName = new Map(states.map((r) => [r.region, r]));
  const top10 = states.slice(0, 10);
  const maxTop = Math.max(1, ...top10.map((r) => r.activeUsers));

  const focusRows = FOCUS.map((name) => {
    const r = byName.get(name);
    return {
      name,
      activeUsers: r?.activeUsers ?? 0,
      sessions: r?.sessions ?? 0,
      headshot: hs.get(name) ?? 0,
      rank: r ? states.findIndex((s) => s.region === name) + 1 : null,
    };
  });
  const color = (name: string) =>
    name === "California" ? "#1F4E79" : name === "Florida" ? "#D9822B" : "#9CA3AF";

  const kpi = (value: string, label: string) =>
    `<div class="kpi"><b>${value}</b><span>${label}</span></div>`;
  const [ca, fl] = focusRows;

  const compareRows = focusRows
    .map(
      (r) =>
        `<tr><td class="st"><span class="dot" style="background:${color(r.name)}"></span>${esc(r.name)}</td><td class="num">${n0(r.activeUsers)}</td><td class="num">${n0(r.sessions)}</td><td class="num">${pct(r.activeUsers, d.directoryActiveUsers)}</td><td class="num">${n0(r.headshot)}</td><td class="num">${r.rank ? `#${r.rank}` : "—"}</td></tr>`,
    )
    .join("");

  const topRows = top10
    .map(
      (r, i) =>
        `<tr><td class="rank">${i + 1}</td><td><span class="dot" style="background:${color(r.region)}"></span>${esc(r.region)}<div class="bar"><span style="width:${((r.activeUsers / maxTop) * 100).toFixed(1)}%;background:${color(r.region)}"></span></div></td><td class="num">${n0(r.activeUsers)}</td><td class="num">${n0(r.sessions)}</td><td class="num">${pct(r.activeUsers, d.directoryActiveUsers)}</td><td class="num">${n0(hs.get(r.region) ?? 0)}</td></tr>`,
    )
    .join("");

  const outsideTop = FOCUS.filter((n) => !top10.some((r) => r.region === n));

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Child Actor 101 Directory — Geographic Traffic Comparison</title>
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
td.st{white-space:nowrap}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px}
.bar{height:4px;background:#EEF2F7;border-radius:2px;margin-top:5px}
.bar span{display:block;height:4px;border-radius:2px}
tr{break-inside:avoid}
.notice{border:1px solid #F59E0B;background:#FFFBEB;border-radius:8px;padding:12px 14px;margin-top:22px;font-size:12.5px;break-inside:avoid}
.notice h3{margin:0 0 4px;font-size:13px}
.notes{font-size:11.5px;color:#4B5563;margin-top:14px}
.notes li{margin-bottom:3px}
.sample{background:#B91C1C;color:#fff;padding:8px 12px;font-weight:700;border-radius:6px;margin-bottom:14px;text-align:center}
@media (max-width:600px){.kpis{grid-template-columns:repeat(2,1fr)}}
</style></head><body><main class="page">
${d.sample ? '<div class="sample">SAMPLE DATA — layout preview only. Not real analytics. Do not share.</div>' : ""}
<h1>Child Actor 101 Directory — Geographic Traffic Comparison</h1>
<p class="sub">California vs. Florida · ${esc(day(d.start))} – ${esc(day(d.end))} · United States visitors · ${esc(HOST)}</p>
<p class="src">Source: Google Analytics 4 (GA4 Data API), region dimension; data filtered to United States visitors and hostname ${esc(HOST)}. Prepared ${esc(day(d.generatedAt.slice(0, 10)))}.</p>

<section class="kpis" aria-label="Key figures">
${kpi(n0(d.directoryActiveUsers), "Total directory active users (all locations)")}
${kpi(n0(d.usActiveUsers), "Active users in the United States")}
${kpi(`${n0(ca.activeUsers)} <small style="font-size:13px;font-weight:600;color:#4B5563">(${pct(ca.activeUsers, d.directoryActiveUsers)})</small>`, "California active users")}
${kpi(`${n0(fl.activeUsers)} <small style="font-size:13px;font-weight:600;color:#4B5563">(${pct(fl.activeUsers, d.directoryActiveUsers)})</small>`, "Florida active users")}
</section>

<h2>California and Florida</h2>
<table><thead><tr><th>State</th><th class="num">Active users</th><th class="num">Sessions</th><th class="num">% of directory active users</th><th class="num">Headshot category active users</th><th class="num">US rank</th></tr></thead><tbody>${compareRows}</tbody></table>

<h2>Top 10 US states by active users</h2>
<table><thead><tr><th>#</th><th>State</th><th class="num">Active users</th><th class="num">Sessions</th><th class="num">% of directory active users</th><th class="num">Headshot category active users</th></tr></thead><tbody>${topRows || '<tr><td colspan="6">No regional data recorded.</td></tr>'}</tbody></table>
${outsideTop.length ? `<p class="notes">${esc(outsideTop.join(" and "))} ${outsideTop.length > 1 ? "are" : "is"} outside the top 10 and shown in the comparison table above.</p>` : ""}

<div class="notice"><h3>Data-quality disclosure</h3>
The directory's website currently loads the Google Analytics tag in two places using the same measurement ID. If both fire, some page views may be recorded twice, so <b>total views, views per active user and page-level view counts should be read as upper bounds</b>. Active users and sessions, the measures used in this report, are not materially affected by duplicate page-view events; engagement time may be affected if both tag instances report engagement. Duplicate tracking could affect the entire reporting period. It has not yet been confirmed or corrected.</div>

<ul class="notes">
<li><b>Active users</b> are distinct users with engaged sessions or key events in the period. State figures cannot be added together to make a total, because the same person can appear in more than one state, and are shown as a share of all directory active users (every location, including outside the United States).</li>
<li><b>State</b> comes from GA4's region dimension, which is estimated from visitors' IP addresses. It reflects where a visitor appeared to connect from, not necessarily where they live or work. ${notSet ? `${n0(notSet.activeUsers)} US active users had no region and are not assigned to any state.` : ""}</li>
<li><b>Headshot-photographer category active users</b> are users who viewed a page under ${esc(HEADSHOT_PATH)} (total US: ${n0(d.headshotUsActiveUsers)}). Small counts may be affected by Google's data thresholds.</li>
<li>Figures come directly from the GA4 Data API and have not been independently audited. Internal-traffic filtering was not verified.</li>
</ul>
</main></body></html>`;
}

/* ---------------------------------- main ---------------------------------- */

async function main() {
  const start = arg("start", "2026-03-20");
  const end = arg("end", "2026-11-30");
  const outDir = path.resolve(arg("out", "./geo-report"));
  const data = process.argv.includes("--sample")
    ? sampleData(start, end)
    : await fetchData(start, end);

  fs.mkdirSync(outDir, { recursive: true });
  const htmlPath = path.join(outDir, "geo-traffic-report.html");
  fs.writeFileSync(htmlPath, render(data));

  const csv = [
    "state,active_users,sessions,pct_of_directory_active_users,headshot_category_active_users",
    ...data.regions.map((r) =>
      [
        `"${r.region.replace(/"/g, '""')}"`,
        r.activeUsers,
        r.sessions,
        data.directoryActiveUsers > 0 ? ((r.activeUsers / data.directoryActiveUsers) * 100).toFixed(2) : "",
        data.headshotByRegion.find((h) => h.region === r.region)?.activeUsers ?? 0,
      ].join(","),
    ),
  ].join("\n");
  fs.writeFileSync(path.join(outDir, "geo-traffic-data.csv"), `${csv}\n`);

  let pdf = "";
  try {
    const modName = "playwright"; // optional dependency, resolved at runtime only
    const { chromium } = await import(modName);
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`file://${htmlPath}`);
    pdf = path.join(outDir, "geo-traffic-report.pdf");
    await page.pdf({ path: pdf, format: "Letter", printBackground: true });
    await browser.close();
  } catch {
    pdf = "";
  }
  console.log(`Wrote ${htmlPath}`);
  console.log(
    pdf ? `Wrote ${pdf}` : "PDF not created (Playwright unavailable): open the HTML and use Print > Save as PDF.",
  );
}

main().catch((e) => {
  console.error("Report failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});

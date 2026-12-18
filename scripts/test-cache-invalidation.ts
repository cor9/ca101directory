/**
 * Regression: every server-side path that writes the `listings` table must
 * refresh the public listing caches, so purchases, cancellations, edits,
 * uploads (saved via the editor) and admin changes show up without a deploy.
 * Static check + helper behaviour.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const writesListings = (src: string) =>
  /from\(["']listings["']\)\s*\.(update|insert|upsert|delete)\(/.test(src);
const refreshes = (src: string) =>
  /refreshListingCaches|revalidateTag\(|refreshListingCachesAction|performListingUpdate|refreshCaches/.test(
    src,
  );

// Files that legitimately do NOT refresh, with the reason. Keep this short.
const EXEMPT: Record<string, string> = {
  "src/app/(website)/(public)/remove/[token]/page.tsx":
    "server component render cannot call revalidateTag; opt-out relies on the 1h cache expiry",
  "src/app/(website)/(public)/payment-success/page.tsx":
    "render-time ownership fallback only; entitlements come from the webhook, which refreshes",
  "src/app/api/listing/track-contact/route.ts":
    "counter only, not listing content",
  "src/lib/billing/reconcile.ts":
    "library; the CLI script runs out of band (cache expires hourly)",
  "src/lib/billing/backfill.ts": "library; writes only stripe_subscription_id",
  "src/lib/billing/webhook-core.ts":
    "library; src/app/api/webhook/route.ts refreshes",
  "src/lib/listings/update-listing-core.ts":
    "library; src/actions/listings.ts refreshes",
  "src/lib/listings/claim-listing-core.ts":
    "library; src/actions/claim-listing.ts refreshes",
  "src/data/listings.ts": "reads and cache definitions",
  "src/actions/crm.ts": "CRM notes/status do not affect public listing data",
  "src/actions/events.ts": "events table, not listing content",
  "src/app/api/admin/migrate-categories/route.ts":
    "one-off admin migration route",
  "src/app/(website)/(public)/listing/[slug]/page.tsx": "render-time read path",
  "src/components/admin/badge-applications-table.tsx":
    "badge review; no entitlement change",
};

let failures: string[] = [];
for (const file of walk("src")) {
  const src = readFileSync(file, "utf8");
  if (
    !writesListings(src) &&
    !/\.from\("listings"\)[\s\S]{0,200}\.update\(/.test(src)
  )
    continue;
  if (EXEMPT[file]) continue;
  if (!refreshes(src)) failures.push(file);
}
assert.deepEqual(
  failures,
  [],
  `listing writers without cache refresh:\n${failures.join("\n")}`,
);
console.log(
  "ok  every listing writer refreshes caches or is documented exempt",
);

// Helper behaviour (source-level so the test needs no Next runtime).
const helper = readFileSync("src/lib/listings/cache.ts", "utf8");
assert.match(helper, /LISTINGS_CACHE_TAG/);
assert.match(helper, /FEATURED_LISTINGS_CACHE_TAG/);
assert.match(helper, /listingCacheTag\(id\)/);
assert.match(helper, /try \{[\s\S]*revalidate\(tag\)[\s\S]*catch/);
console.log(
  "ok  helper refreshes list, featured and per-listing tags and never throws",
);

// The webhook and data cache must keep an expiry as a safety net.
const data = readFileSync("src/data/listings.ts", "utf8");
assert.match(
  data,
  /\["listings", "public", "v2"\][\s\S]{0,400}revalidate: 3600/,
);
console.log("ok  public listing cache has an expiry safety net");

// Refunds (full or partial) must never revoke membership: only the live
// subscription status (customer.subscription.*) may downgrade a listing.
const hook = readFileSync("src/app/api/webhook/route.ts", "utf8");
const start = hook.indexOf("async function handleChargeRefunded");
const end = hook.indexOf("\nasync function ", start + 10);
const refundBody = hook.slice(start, end === -1 ? undefined : end);
assert.ok(refundBody.length > 100);
assert.doesNotMatch(refundBody, /from\(["']listings["']\)/);
assert.doesNotMatch(
  refundBody,
  /performDowngrade|performSubscription|featured/,
);
console.log(
  "ok  charge.refunded never touches listings (partial refunds cannot revoke membership)",
);

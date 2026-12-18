/**
 * Membership reconciliation CLI (read-only by default).
 *
 * Compares directory listings/owner profiles (and, with --stripe, live Stripe
 * subscriptions) and reports where paid Pro membership and directory
 * entitlements disagree. See src/lib/billing/reconcile.ts for the rules.
 *
 * Credentials come from the environment only and are never printed:
 *   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   (always)
 *   STRIPE_SECRET_KEY                                      (--stripe / --failed)
 *
 *   vercel env pull .env.report --environment=production
 *   npx tsx --env-file=.env.report scripts/reconcile-memberships.ts --stripe
 *   npx tsx --env-file=.env.report scripts/reconcile-memberships.ts --stripe --apply --confirm
 *   npx tsx --env-file=.env.report scripts/reconcile-memberships.ts --rollback ./reconcile-apply-XXXX.json --confirm
 *   rm .env.report
 *
 * Flags
 *   --stripe     read live Stripe subscriptions (read-only) to verify payers
 *   --failed     list failed ~$199 charges (masked customer email, no card data)
 *   --apply      propose AND write corrections; needs --confirm AND --stripe
 *   --confirm    required for any write (apply or rollback)
 *   --rollback F reverse the changes recorded in apply log F
 *   --out DIR    where JSON reports/logs go (default ./reconcile-out)
 *
 * It never charges, refunds, creates subscriptions, changes ownership,
 * downgrades anyone, or touches billing terms.
 */
import fs from "node:fs";
import path from "node:path";
import {
  type AppliedChange,
  type StripeSubscriptionInfo,
  applyProposedUpdates,
  computeReconciliation,
  rollbackApplied,
} from "@/lib/billing/reconcile";
import type { WebhookSupabaseClient } from "@/lib/billing/webhook-core";
import { createServerClient } from "@/lib/supabase";

const has = (flag: string) => process.argv.includes(`--${flag}`);
const arg = (name: string, fallback = "") => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const maskEmail = (e?: string | null) =>
  e ? `${e[0]}***@${e.split("@")[1] ?? "?"}` : "(none)";

async function loadStripe(): Promise<any> {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw new Error("STRIPE_SECRET_KEY is not set in the environment.");
  }
  const { default: Stripe } = await import("stripe");
  return new Stripe(process.env.STRIPE_SECRET_KEY, {
    apiVersion: "2024-04-10",
  });
}

async function fetchSubscriptions(): Promise<StripeSubscriptionInfo[]> {
  const stripe = await loadStripe();
  const out: StripeSubscriptionInfo[] = [];
  for await (const s of stripe.subscriptions.list({
    status: "all",
    limit: 100,
  })) {
    out.push({
      id: s.id,
      customerId: typeof s.customer === "string" ? s.customer : s.customer.id,
      status: s.status,
    });
  }
  return out;
}

async function listFailedCharges() {
  const stripe = await loadStripe();
  const rows: string[] = [];
  for await (const c of stripe.charges.list({ limit: 100 })) {
    if (c.status !== "failed") continue;
    if (c.amount < 19000 || c.amount > 20500) continue; // ~$199 incl. tax variants
    rows.push(
      [
        c.id,
        new Date(c.created * 1000).toISOString().slice(0, 16),
        `$${(c.amount / 100).toFixed(2)}`,
        c.failure_code ?? "?",
        c.customer ?? "(no customer)",
        maskEmail(c.billing_details?.email),
      ].join(" | "),
    );
  }
  console.log(
    "\nFailed ~$199 charges (id | when | amount | failure | customer | billing email masked):",
  );
  console.log(
    rows.length ? rows.join("\n") : "  none found in the last 100 charges",
  );
}

async function main() {
  const outDir = path.resolve(arg("out", "./reconcile-out"));
  fs.mkdirSync(outDir, { recursive: true });
  const confirm = has("confirm");
  const supabase = createServerClient() as unknown as WebhookSupabaseClient &
    ReturnType<typeof createServerClient>;

  if (has("rollback")) {
    const file = arg("rollback");
    const log = JSON.parse(fs.readFileSync(file, "utf8")) as AppliedChange[];
    const result = await rollbackApplied(supabase, log, { confirm });
    console.log(
      confirm ? "ROLLBACK APPLIED" : "DRY RUN (add --confirm to roll back)",
    );
    for (const r of result) {
      console.log(
        `${r.applied ? "reverted" : "skipped "} ${r.listingName}: ${r.skippedReason ?? "ok"}`,
      );
    }
    return;
  }

  const { data: listings, error: lErr } = await supabase
    .from("listings")
    .select(
      "id, listing_name, plan, comped, featured, is_claimed, owner_id, city",
    );
  if (lErr) throw new Error(`listings query failed: ${lErr.message}`);
  const { data: profiles, error: pErr } = await supabase
    .from("profiles")
    .select("id, email, role, subscription_plan, stripe_customer_id");
  if (pErr) throw new Error(`profiles query failed: ${pErr.message}`);

  const stripeSubscriptions = has("stripe")
    ? await fetchSubscriptions()
    : undefined;
  const result = computeReconciliation({
    listings: listings ?? [],
    profiles: profiles ?? [],
    stripeSubscriptions,
  });

  console.log(
    `Checked ${listings?.length ?? 0} listings and ${profiles?.length ?? 0} profiles` +
      (stripeSubscriptions
        ? ` against ${stripeSubscriptions.length} Stripe subscriptions.`
        : " (no live Stripe check: add --stripe)."),
  );
  console.log("Summary:", JSON.stringify(result.summary));
  for (const f of result.findings.filter((x) => x.severity !== "info")) {
    console.log(`[${f.severity}] ${f.kind}: ${f.listingName} - ${f.detail}`);
  }
  console.log(`\nProposed corrections (${result.proposedUpdates.length}):`);
  for (const u of result.proposedUpdates) {
    console.log(
      `  ${u.listingName}: ${u.field} ${u.before} -> ${u.after} [${u.evidence}] ${u.reason}`,
    );
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(
    path.join(outDir, `reconcile-report-${stamp}.json`),
    JSON.stringify(result, null, 2),
  );

  if (has("failed")) await listFailedCharges();

  if (!has("apply")) {
    console.log(
      "\nDRY RUN: nothing was changed. Add --apply --confirm (with --stripe) to write.",
    );
    return;
  }
  if (!confirm) {
    console.log("\n--apply needs --confirm. Nothing was changed.");
    return;
  }
  if (!stripeSubscriptions) {
    console.log(
      "\nRefusing to apply without live Stripe verification (--stripe). Nothing was changed.",
    );
    return;
  }

  const log = await applyProposedUpdates(supabase, result.proposedUpdates, {
    confirm: true,
  });
  const logFile = path.join(outDir, `reconcile-apply-${stamp}.json`);
  fs.writeFileSync(logFile, JSON.stringify(log, null, 2));
  for (const c of log) {
    console.log(
      `${c.applied ? "applied " : "skipped "} ${c.listingName}: ${c.skippedReason ?? `${c.field} ${c.before} -> ${c.after}`}`,
    );
  }
  console.log(`\nBefore/after log: ${logFile}`);
  console.log(
    `Rollback: npx tsx --env-file=.env.report scripts/reconcile-memberships.ts --rollback ${logFile} --confirm`,
  );
}

main().catch((e) => {
  console.error("Reconciliation failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});

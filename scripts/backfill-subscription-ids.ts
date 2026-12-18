/**
 * Backfill listings.stripe_subscription_id for existing paid members
 * (read-only by default). Run ONLY after the tracking migration is applied.
 * See src/lib/billing/backfill.ts for the exact matching rules.
 *
 *   vercel env pull .env.report --environment=production
 *   npx tsx --env-file=.env.report scripts/backfill-subscription-ids.ts                 # dry run
 *   npx tsx --env-file=.env.report scripts/backfill-subscription-ids.ts --apply --confirm
 *   npx tsx --env-file=.env.report scripts/backfill-subscription-ids.ts --rollback <log.json> --confirm
 *   rm .env.report
 *
 * Needs STRIPE_SECRET_KEY, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY in
 * the environment (never printed). Only fills an EMPTY column, never downgrades,
 * never touches billing, comped or ambiguous listings.
 */
import fs from "node:fs";
import path from "node:path";
import {
  type BackfillApplied,
  applyBackfill,
  computeBackfill,
  rollbackBackfill,
} from "@/lib/billing/backfill";
import type { WebhookSupabaseClient } from "@/lib/billing/webhook-core";
import { createServerClient } from "@/lib/supabase";

const has = (f: string) => process.argv.includes(`--${f}`);
const arg = (n: string, d = "") => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};

async function main() {
  const outDir = path.resolve(arg("out", "./backfill-out"));
  fs.mkdirSync(outDir, { recursive: true });
  const confirm = has("confirm");
  const supabase = createServerClient() as unknown as WebhookSupabaseClient &
    ReturnType<typeof createServerClient>;

  if (has("rollback")) {
    const log = JSON.parse(
      fs.readFileSync(arg("rollback"), "utf8"),
    ) as BackfillApplied[];
    const res = await rollbackBackfill(supabase, log, { confirm });
    console.log(confirm ? "ROLLBACK APPLIED" : "DRY RUN (add --confirm)");
    for (const r of res)
      console.log(
        `${r.applied ? "cleared " : "skipped "} ${r.listingName}: ${r.skippedReason ?? "ok"}`,
      );
    return;
  }

  const { data: listings, error } = await supabase
    .from("listings")
    .select("id, listing_name, owner_id, plan, comped, stripe_subscription_id");
  if (error) {
    throw new Error(
      `listings query failed: ${error.message}. If this mentions stripe_subscription_id, apply supabase/migrations/20261017_add_stripe_subscription_tracking.sql first.`,
    );
  }

  if (!process.env.STRIPE_SECRET_KEY)
    throw new Error("STRIPE_SECRET_KEY is not set in the environment.");
  const { default: Stripe } = await import("stripe");
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
    apiVersion: "2024-04-10",
  });

  const sessions = [];
  for await (const s of stripe.checkout.sessions.list({ limit: 100 })) {
    if (s.mode !== "subscription" || s.status !== "complete") continue;
    sessions.push({
      id: s.id,
      subscriptionId:
        typeof s.subscription === "string"
          ? s.subscription
          : (s.subscription?.id ?? null),
      customerId:
        typeof s.customer === "string" ? s.customer : (s.customer?.id ?? null),
      listingId:
        (s.metadata?.listing_id as string | undefined) ||
        s.client_reference_id ||
        null,
      vendorId: (s.metadata?.vendor_id as string | undefined) || null,
      createdAt: s.created,
    });
  }
  const subscriptions = [];
  for await (const sub of stripe.subscriptions.list({
    status: "all",
    limit: 100,
  })) {
    subscriptions.push({ id: sub.id, status: sub.status });
  }

  const result = computeBackfill({
    sessions,
    subscriptions,
    listings: listings ?? [],
  });
  console.log(
    `Checked ${sessions.length} completed Pro checkouts, ${subscriptions.length} subscriptions, ${listings?.length ?? 0} listings.`,
  );
  console.log(`\nProposed (${result.proposals.length}):`);
  for (const p of result.proposals)
    console.log(
      `  ${p.listingName}: set stripe_subscription_id = ${p.subscriptionId} [${p.subscriptionStatus}]`,
    );
  console.log(`\nNeeds a human (${result.issues.length}):`);
  for (const i of result.issues) console.log(`  [${i.kind}] ${i.detail}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(
    path.join(outDir, `backfill-report-${stamp}.json`),
    JSON.stringify(result, null, 2),
  );

  if (!has("apply"))
    return console.log(
      "\nDRY RUN: nothing changed. Add --apply --confirm to write.",
    );
  if (!confirm)
    return console.log("\n--apply needs --confirm. Nothing changed.");

  const log = await applyBackfill(supabase, result.proposals, {
    confirm: true,
  });
  const file = path.join(outDir, `backfill-apply-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(log, null, 2));
  for (const c of log)
    console.log(
      `${c.applied ? "applied " : "skipped "} ${c.listingName}: ${c.skippedReason ?? c.subscriptionId}`,
    );
  console.log(
    `\nLog: ${file}\nRollback: npx tsx --env-file=.env.report scripts/backfill-subscription-ids.ts --rollback ${file} --confirm`,
  );
}

main().catch((e) => {
  console.error("Backfill failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});

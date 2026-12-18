import assert from "node:assert/strict";
import {
  type ReconListing,
  type ReconProfile,
  applyProposedUpdates,
  computeReconciliation,
  rollbackApplied,
} from "@/lib/billing/reconcile";
import { createFakeSupabase } from "./test-helpers/fake-supabase";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

// Synthetic data shaped like production (no real customers).
const profiles: ReconProfile[] = [
  {
    id: "u-paid",
    email: "a@x.test",
    role: "vendor",
    subscription_plan: "Pro",
    stripe_customer_id: "cus_paid",
  },
  {
    id: "u-lapsed",
    email: "b@x.test",
    role: "vendor",
    subscription_plan: "Pro",
    stripe_customer_id: "cus_lapsed",
  },
  {
    id: "u-admin",
    email: "admin@x.test",
    role: "admin",
    subscription_plan: "Pro",
    stripe_customer_id: "cus_admin",
  },
  {
    id: "u-nobill",
    email: "c@x.test",
    role: "vendor",
    subscription_plan: null,
    stripe_customer_id: null,
  },
  {
    id: "u-founding",
    email: "d@x.test",
    role: "vendor",
    subscription_plan: "Founding Pro",
    stripe_customer_id: null,
  },
  {
    id: "u-comp",
    email: "e@x.test",
    role: "vendor",
    subscription_plan: null,
    stripe_customer_id: null,
  },
];
const listings: ReconListing[] = [
  {
    id: "L-paid",
    listing_name: "Paid Photog",
    plan: "Pro",
    featured: false,
    owner_id: "u-paid",
    city: "Boston",
  },
  {
    id: "L-done",
    listing_name: "Already Featured",
    plan: "Pro",
    featured: true,
    owner_id: "u-paid",
  },
  {
    id: "L-lapsed",
    listing_name: "Lapsed",
    plan: "Pro",
    featured: false,
    owner_id: "u-lapsed",
  },
  {
    id: "L-admin",
    listing_name: "Corey Brand",
    plan: "Pro",
    featured: false,
    owner_id: "u-admin",
  },
  {
    id: "L-nobill",
    listing_name: "Manual Pro",
    plan: "Pro",
    featured: false,
    owner_id: "u-nobill",
  },
  {
    id: "L-founding",
    listing_name: "Founding No Feature",
    plan: "Founding Pro",
    featured: false,
    owner_id: "u-founding",
  },
  {
    id: "L-comp",
    listing_name: "Comped",
    plan: "Pro",
    comped: true,
    featured: false,
    owner_id: "u-comp",
  },
  {
    id: "L-unclaimed",
    listing_name: "Unclaimed Pro",
    plan: "Pro",
    featured: false,
    owner_id: null,
  },
  {
    id: "L-label",
    listing_name: "Odd Label",
    plan: "founding-standard",
    featured: false,
    owner_id: "u-founding",
  },
  {
    id: "L-feat-free",
    listing_name: "Featured Free",
    plan: "Free",
    featured: true,
    owner_id: "u-nobill",
  },
  {
    id: "L-city",
    listing_name: "Spacey",
    plan: "Free",
    featured: false,
    city: "Los Angeles ",
  },
];

const kinds = (r: ReturnType<typeof computeReconciliation>, id: string) =>
  r.findings.filter((f) => f.listingId === id).map((f) => f.kind);

async function run() {
  await test("without live Stripe data, proposals are marked weak evidence (a lapsed customer id looks the same as a paying one)", () => {
    const r = computeReconciliation({ listings, profiles });
    assert.deepEqual(r.proposedUpdates.map((u) => u.listingId).sort(), [
      "L-lapsed",
      "L-paid",
    ]);
    for (const u of r.proposedUpdates)
      assert.equal(u.evidence, "stripe_customer_only");
  });

  await test("with live Stripe data, only the genuinely active subscriber gets a proposal, marked as verified", () => {
    const r = computeReconciliation({
      listings,
      profiles,
      stripeSubscriptions: [
        { id: "sub_1", customerId: "cus_paid", status: "active" },
        { id: "sub_2", customerId: "cus_lapsed", status: "canceled" },
      ],
    });
    assert.deepEqual(
      r.proposedUpdates.map((u) => u.listingId),
      ["L-paid"],
    );
    assert.equal(r.proposedUpdates[0].evidence, "active_subscription");
    assert.equal(r.proposedUpdates[0].before, false);
    assert.equal(r.proposedUpdates[0].after, true);
  });

  await test("apply refuses weak-evidence proposals even when confirmed", async () => {
    const db = createFakeSupabase();
    db.seed("listings", [{ id: "L-lapsed", featured: false, plan: "Pro" }]);
    const r = computeReconciliation({ listings, profiles });
    const weak = r.proposedUpdates.filter((u) => u.listingId === "L-lapsed");
    const log = await applyProposedUpdates(db, weak, { confirm: true });
    assert.equal(log[0].applied, false);
    assert.match(String(log[0].skippedReason), /live Stripe/);
    assert.equal(db.rows("listings")[0].featured, false);
  });

  await test("already Featured, comped, internal, founding, manual and unclaimed listings are never auto-changed", () => {
    const r = computeReconciliation({ listings, profiles });
    const touched = new Set(r.proposedUpdates.map((u) => u.listingId));
    for (const id of [
      "L-done",
      "L-admin",
      "L-nobill",
      "L-founding",
      "L-comp",
      "L-unclaimed",
      "L-label",
      "L-feat-free",
      "L-city",
    ]) {
      assert.equal(touched.has(id), false, `${id} must not be auto-changed`);
    }
    assert.ok(
      kinds(r, "L-comp").includes("internal_or_complimentary_preserved"),
    );
    assert.ok(
      kinds(r, "L-admin").includes("internal_or_complimentary_preserved"),
    );
    assert.ok(kinds(r, "L-founding").includes("founding_not_featured"));
    assert.ok(kinds(r, "L-nobill").includes("pro_without_billing_evidence"));
    assert.ok(kinds(r, "L-unclaimed").includes("paid_unclaimed"));
    assert.ok(kinds(r, "L-label").includes("plan_label_inconsistent"));
    assert.ok(kinds(r, "L-feat-free").includes("featured_without_entitlement"));
    assert.ok(kinds(r, "L-city").includes("city_whitespace"));
  });

  await test("with live Stripe data, a lapsed subscription is flagged for review, not featured or downgraded", () => {
    const r = computeReconciliation({
      listings,
      profiles,
      stripeSubscriptions: [
        { id: "sub_1", customerId: "cus_paid", status: "active" },
        { id: "sub_2", customerId: "cus_lapsed", status: "canceled" },
        { id: "sub_3", customerId: "cus_unknown", status: "active" },
      ],
    });
    assert.deepEqual(
      r.proposedUpdates.map((u) => u.listingId),
      ["L-paid"],
    );
    assert.ok(kinds(r, "L-lapsed").includes("pro_without_active_subscription"));
    assert.ok(
      r.findings.some(
        (f) =>
          f.kind === "stripe_subscription_without_profile" &&
          f.detail.includes("sub_3"),
      ),
    );
  });

  await test("a past_due subscription keeps benefits (not flagged as lapsed)", () => {
    const r = computeReconciliation({
      listings,
      profiles,
      stripeSubscriptions: [
        { id: "sub_1", customerId: "cus_paid", status: "past_due" },
      ],
    });
    assert.ok(r.proposedUpdates.some((u) => u.listingId === "L-paid"));
  });

  await test("dry run writes nothing", async () => {
    const db = createFakeSupabase();
    db.seed("listings", [{ id: "L-paid", featured: false, plan: "Pro" }]);
    const r = computeReconciliation({
      listings,
      profiles,
      stripeSubscriptions: [
        { id: "s", customerId: "cus_paid", status: "active" },
      ],
    });
    const log = await applyProposedUpdates(db, r.proposedUpdates, {
      confirm: false,
    });
    assert.equal(log[0].applied, false);
    assert.equal(db.rows("listings")[0].featured, false);
  });

  await test("confirmed apply is idempotent and reversible", async () => {
    const db = createFakeSupabase();
    db.seed("listings", [{ id: "L-paid", featured: false, plan: "Pro" }]);
    const r = computeReconciliation({
      listings,
      profiles,
      stripeSubscriptions: [
        { id: "s", customerId: "cus_paid", status: "active" },
      ],
    });
    const first = await applyProposedUpdates(db, r.proposedUpdates, {
      confirm: true,
    });
    assert.equal(first[0].applied, true);
    assert.equal(db.rows("listings")[0].featured, true);

    const second = await applyProposedUpdates(db, r.proposedUpdates, {
      confirm: true,
    });
    assert.equal(second[0].applied, false, "second run must be a no-op");
    assert.equal(db.rows("listings").length, 1);

    const back = await rollbackApplied(db, first, { confirm: true });
    assert.equal(back[0].applied, true);
    assert.equal(db.rows("listings")[0].featured, false);
  });

  await test("after the correction is applied, reconciliation finds nothing left to fix", () => {
    const fixed = listings.map((l) =>
      l.id === "L-paid" ? { ...l, featured: true } : l,
    );
    const r = computeReconciliation({
      listings: fixed,
      profiles,
      stripeSubscriptions: [
        { id: "sub_1", customerId: "cus_paid", status: "active" },
        { id: "sub_2", customerId: "cus_lapsed", status: "canceled" },
      ],
    });
    assert.equal(r.proposedUpdates.length, 0);
  });

  console.log(`\n${passed} passed`);
}
run();

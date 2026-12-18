import assert from "node:assert/strict";
import {
  applyBackfill,
  computeBackfill,
  rollbackBackfill,
} from "@/lib/billing/backfill";
import { createFakeSupabase } from "./test-helpers/fake-supabase";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

const listings = [
  {
    id: "L1",
    listing_name: "Active Buyer",
    owner_id: "u1",
    plan: "Pro",
    comped: false,
  },
  {
    id: "L2",
    listing_name: "Canceled Buyer",
    owner_id: "u2",
    plan: "Pro",
    comped: false,
  },
  {
    id: "L3",
    listing_name: "Comped",
    owner_id: "u3",
    plan: "Pro",
    comped: true,
  },
  {
    id: "L4",
    listing_name: "Sold Listing",
    owner_id: "u9",
    plan: "Pro",
    comped: false,
  },
  {
    id: "L5",
    listing_name: "Already Tracked",
    owner_id: "u5",
    plan: "Pro",
    comped: false,
    stripe_subscription_id: "sub_5",
  },
  {
    id: "L6",
    listing_name: "Two Active",
    owner_id: "u6",
    plan: "Pro",
    comped: false,
  },
  {
    id: "L7",
    listing_name: "Free Now",
    owner_id: "u7",
    plan: "Free",
    comped: false,
  },
];
const sessions = [
  {
    id: "cs1",
    subscriptionId: "sub_1",
    customerId: "c1",
    listingId: "L1",
    vendorId: "u1",
    createdAt: 10,
  },
  {
    id: "cs2",
    subscriptionId: "sub_2",
    customerId: "c2",
    listingId: "L2",
    vendorId: "u2",
    createdAt: 10,
  },
  {
    id: "cs3",
    subscriptionId: "sub_3",
    customerId: "c3",
    listingId: "L3",
    vendorId: "u3",
    createdAt: 10,
  },
  {
    id: "cs4",
    subscriptionId: "sub_4",
    customerId: "c4",
    listingId: "L4",
    vendorId: "u4",
    createdAt: 10,
  }, // payer is not the owner now
  {
    id: "cs5",
    subscriptionId: "sub_5",
    customerId: "c5",
    listingId: "L5",
    vendorId: "u5",
    createdAt: 10,
  },
  {
    id: "cs6a",
    subscriptionId: "sub_6a",
    customerId: "c6",
    listingId: "L6",
    vendorId: "u6",
    createdAt: 10,
  },
  {
    id: "cs6b",
    subscriptionId: "sub_6b",
    customerId: "c6",
    listingId: "L6",
    vendorId: "u6",
    createdAt: 20,
  },
  {
    id: "cs7",
    subscriptionId: "sub_7",
    customerId: "c7",
    listingId: "L7",
    vendorId: "u7",
    createdAt: 10,
  },
  {
    id: "cs8",
    subscriptionId: "sub_8",
    customerId: "c8",
    listingId: null,
    vendorId: null,
    createdAt: 10,
  }, // house sale
];
const subscriptions = [
  { id: "sub_1", status: "active" },
  { id: "sub_2", status: "canceled" },
  { id: "sub_3", status: "active" },
  { id: "sub_4", status: "active" },
  { id: "sub_5", status: "active" },
  { id: "sub_6a", status: "active" },
  { id: "sub_6b", status: "active" },
  { id: "sub_7", status: "active" },
  { id: "sub_8", status: "active" },
];

async function run() {
  const r = computeBackfill({ sessions, subscriptions, listings });

  await test("only the unambiguous active purchase is proposed", () => {
    assert.deepEqual(
      r.proposals.map((p) => p.listingId),
      ["L1"],
    );
    assert.equal(r.proposals[0].subscriptionId, "sub_1");
  });

  await test("canceled-but-still-Pro, owner mismatch, two actives, non-Pro and house sales are reported, never written", () => {
    const kinds = r.issues.map((i) => `${i.kind}:${i.listingId}`);
    assert.ok(kinds.includes("ended_subscription_listing_still_pro:L2"));
    assert.ok(kinds.includes("owner_mismatch:L4"));
    assert.ok(kinds.includes("ambiguous_multiple_active:L6"));
    assert.ok(kinds.includes("listing_not_pro:L7"));
    assert.ok(kinds.some((k) => k.startsWith("unattributable_session")));
  });

  await test("comped listings are never proposed or reported as problems", () => {
    assert.ok(!r.proposals.some((p) => p.listingId === "L3"));
    assert.ok(!r.issues.some((i) => i.listingId === "L3"));
  });

  await test("a listing that already tracks its active subscription is left alone", () => {
    assert.ok(!r.proposals.some((p) => p.listingId === "L5"));
  });

  await test("dry run writes nothing; confirmed apply fills only an empty column and is idempotent; rollback restores", async () => {
    const db = createFakeSupabase();
    db.seed("listings", [
      { id: "L1", plan: "Pro", stripe_subscription_id: null },
    ]);
    const dry = await applyBackfill(db, r.proposals, { confirm: false });
    assert.equal(dry[0].applied, false);
    assert.equal(db.rows("listings")[0].stripe_subscription_id, null);

    const first = await applyBackfill(db, r.proposals, { confirm: true });
    assert.equal(first[0].applied, true);
    assert.equal(db.rows("listings")[0].stripe_subscription_id, "sub_1");

    const again = await applyBackfill(db, r.proposals, { confirm: true });
    assert.equal(again[0].applied, false, "second run is a no-op");

    // never overwrites a value that appeared in the meantime
    db.rows("listings")[0].stripe_subscription_id = "sub_other";
    const guarded = await applyBackfill(db, r.proposals, { confirm: true });
    assert.equal(guarded[0].applied, false);
    assert.equal(db.rows("listings")[0].stripe_subscription_id, "sub_other");

    db.rows("listings")[0].stripe_subscription_id = "sub_1";
    const back = await rollbackBackfill(db, first, { confirm: true });
    assert.equal(back[0].applied, true);
    assert.equal(db.rows("listings")[0].stripe_subscription_id, null);
  });

  console.log(`\n${passed} passed`);
}
run();

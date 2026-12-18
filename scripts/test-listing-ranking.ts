import assert from "node:assert/strict";
import {
  compareDefaultRank,
  hasValidFeatured,
  hashString,
  makeDefaultRankComparator,
  rotationDay,
  rotationSeed,
} from "@/lib/listing-ranking";

const photo = { profile_image: "https://x/y.jpg" };
const names = (rows: any[], cmp: any = compareDefaultRank) =>
  [...rows].sort(cmp).map((r) => r.listing_name);

// 1. Featured + photo first, then Pro, then Free (existing behavior preserved)
assert.deepEqual(
  names([
    { listing_name: "Free A", plan: "Free", ...photo },
    { listing_name: "Pro B", plan: "Pro", ...photo },
    { listing_name: "Featured Pro C", plan: "Pro", featured: true, ...photo },
  ]),
  ["Featured Pro C", "Pro B", "Free A"],
);

// 2. REGRESSION (the bug): a Featured paid listing with NO photo must not rank
//    below an otherwise equivalent Free listing that has one.
assert.deepEqual(
  names([
    { listing_name: "Free with photo", plan: "Free", ...photo },
    { listing_name: "Featured Pro no photo", plan: "Pro", featured: true },
  ]),
  ["Featured Pro no photo", "Free with photo"],
);

// 3. Within the Featured group, a photo still outranks no photo
assert.deepEqual(
  names([
    { listing_name: "Featured no photo", plan: "Pro", featured: true },
    { listing_name: "Featured photo", plan: "Pro", featured: true, ...photo },
  ]),
  ["Featured photo", "Featured no photo"],
);

// 4. Featured needs a valid entitlement: a stale flag on a Free listing earns nothing
assert.equal(hasValidFeatured({ plan: "Free", featured: true }), false);
assert.equal(hasValidFeatured({ plan: "Free", comped: true, featured: true }), true);
assert.equal(hasValidFeatured({ plan: "Founding Pro", featured: true }), true);
assert.equal(hasValidFeatured({ plan: "Pro", featured: false }), false);
assert.deepEqual(
  names([
    { listing_name: "Stale flag on Free", plan: "Free", featured: true, ...photo },
    { listing_name: "Real Pro", plan: "Pro", ...photo },
  ]),
  ["Real Pro", "Stale flag on Free"],
);

// 5. Non-Featured ordering is unchanged: photo, then tier, then name
assert.deepEqual(
  names([
    { listing_name: "Pro no photo", plan: "Pro" },
    { listing_name: "Free photo", plan: "Free", ...photo },
    { listing_name: "Standard photo", plan: "Standard", ...photo },
  ]),
  ["Standard photo", "Free photo", "Pro no photo"],
);

// 6. Comped counts as Pro; logo counts as a photo
assert.deepEqual(
  names([
    { listing_name: "Logo only", plan: "Free", logo_url: "https://x/l.png" },
    { listing_name: "Comped no img", plan: "Free", comped: true },
  ]),
  ["Logo only", "Comped no img"],
);

// 7. Rotation: stable within a day, consistent across calls (pagination)
const featured = Array.from({ length: 12 }, (_, i) => ({
  id: `id-${i}`,
  listing_name: `Member ${String.fromCharCode(65 + i)}`,
  plan: "Pro",
  featured: true,
  ...photo,
}));
const day1 = new Date("2026-12-18T20:00:00Z");
const day1Later = new Date("2026-12-19T06:00:00Z"); // still Dec 18 in Pacific time
const day2 = new Date("2026-12-19T20:00:00Z");
const scope = { category: "headshot-photographers", state: "CA", city: "Los Angeles" };
const order = (d: Date, sc = scope) =>
  names(featured, makeDefaultRankComparator({ rotationSeed: rotationSeed(sc, d) }));

assert.equal(rotationDay(day1), "2026-12-18");
assert.equal(rotationDay(day1Later), "2026-12-18", "rotation changes at Pacific midnight, not UTC");
assert.deepEqual(order(day1), order(day1), "same day, same order");
assert.deepEqual(order(day1), order(day1Later), "stable throughout the Pacific day");
assert.notDeepEqual(order(day1), order(day2), "order changes the next day");
assert.notDeepEqual(
  order(day1),
  order(day1, { ...scope, city: "Boston" }),
  "different markets rotate independently",
);

// 8. Rotation is a fair permutation: nobody is dropped or duplicated, and over
//    many days each member takes the top slot (no permanent alphabetical favorite)
assert.deepEqual([...order(day1)].sort(), featured.map((f) => f.listing_name).sort());
const firsts = new Set<string>();
for (let d = 0; d < 60; d++) {
  firsts.add(order(new Date(Date.UTC(2026, 11, 1 + d, 20)))[0]);
}
assert.ok(firsts.size >= 8, `top slot should rotate widely, saw ${firsts.size} distinct members`);

// 9. Pagination consistency: slicing the sorted list never repeats or skips
const pageSize = 5;
const sorted = names(featured, makeDefaultRankComparator({ rotationSeed: rotationSeed(scope, day1) }));
const pages = [0, 1, 2].map((p) => sorted.slice(p * pageSize, (p + 1) * pageSize));
assert.deepEqual(pages.flat(), sorted);
assert.equal(new Set(pages.flat()).size, featured.length);

// 10. Rotation never overrides a real ranking difference (photo / tier / filters)
const mixed = [
  { id: "a", listing_name: "A", plan: "Pro", featured: true },
  { id: "b", listing_name: "B", plan: "Pro", featured: true, ...photo },
];
for (let d = 0; d < 30; d++) {
  const cmp = makeDefaultRankComparator({ rotationSeed: rotationSeed(scope, new Date(Date.UTC(2026, 11, 1 + d, 20))) });
  assert.equal([...mixed].sort(cmp)[0].id, "b", "photo still outranks no photo inside Featured on every day");
}

// 11. Hash is deterministic and spread
assert.equal(hashString("x"), hashString("x"));
assert.notEqual(hashString("x"), hashString("y"));

// 12. Missing fields never throw; ordering is total and deterministic
assert.doesNotThrow(() => names([{}, { listing_name: null }, { plan: null }, { id: "z" }]));

console.log("listing-ranking tests passed");

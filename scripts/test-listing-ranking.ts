import assert from "node:assert/strict";
import { compareDefaultRank } from "@/lib/listing-ranking";

const photo = { profile_image: "https://x/y.jpg" };
const sorted = (rows: any[]) =>
  [...rows].sort(compareDefaultRank).map((r) => r.listing_name);

// Featured listing with a photo is first, ahead of Pro and Free with photos
assert.deepEqual(
  sorted([
    { listing_name: "Free A", plan: "Free", ...photo },
    { listing_name: "Pro B", plan: "Pro", ...photo },
    { listing_name: "Featured Pro C", plan: "Pro", featured: true, ...photo },
  ]),
  ["Featured Pro C", "Pro B", "Free A"],
);

// Among equally ranked Featured listings the tie-break is alphabetical
// (documented limitation; fair rotation is a separate decision)
assert.deepEqual(
  sorted([
    { listing_name: "Zed", plan: "Pro", featured: true, ...photo },
    { listing_name: "Abe", plan: "Pro", featured: true, ...photo },
  ]),
  ["Abe", "Zed"],
);

// Comped counts as Pro for tier ordering; Founding Pro counts as Pro
assert.deepEqual(
  sorted([
    { listing_name: "Standard", plan: "Standard", ...photo },
    { listing_name: "Comped", plan: "Free", comped: true, ...photo },
    { listing_name: "Founding", plan: "Founding Pro", ...photo },
  ]),
  ["Comped", "Founding", "Standard"],
);

// Existing, intentional behavior: a Featured listing with NO photo sorts below
// every listing that has one (placeholder cards go last). Paying members
// without a photo are therefore disadvantaged until they upload one.
assert.deepEqual(
  sorted([
    { listing_name: "Featured no photo", plan: "Pro", featured: true },
    { listing_name: "Free with photo", plan: "Free", ...photo },
  ]),
  ["Free with photo", "Featured no photo"],
);

// Logo counts as a photo
assert.deepEqual(
  sorted([
    { listing_name: "No image", plan: "Pro", featured: true },
    { listing_name: "Logo only", plan: "Free", logo_url: "https://x/logo.png" },
  ]),
  ["Logo only", "No image"],
);

// Missing optional fields never throw
assert.doesNotThrow(() => sorted([{}, { listing_name: null }, { plan: null }]));

console.log("listing-ranking tests passed");

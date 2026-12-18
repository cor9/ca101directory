import { listingHasPhoto } from "@/lib/directory-search";

/**
 * Default directory ordering, extracted unchanged from getItems() so it can
 * be tested directly. Order of precedence:
 *   1. listings with a real photo/logo before placeholder cards
 *   2. Featured before non-Featured
 *   3. plan tier (Pro > Standard > Free; comped counts as Pro)
 *   4. listing name (A-Z)
 *
 * Note rule 1 outranks Featured: a paying Featured member with no photo sorts
 * below free listings that have one. That is the existing, intentional
 * behavior (placeholder cards look broken at the top of results); the
 * mitigation is to get paid members to upload a photo (see the vendor
 * dashboard photo prompt), not to change ranking.
 */
export type RankInput = {
  plan?: string | null;
  comped?: boolean | null;
  featured?: boolean | null;
  listing_name?: string | null;
  profile_image?: string | null;
  logo_url?: string | null;
};

export function getPlanPriority(l: RankInput): number {
  if (l.comped) return 3; // Comped listings are treated as Pro
  const planLower = (l.plan || "free").toLowerCase();
  if (planLower === "pro" || planLower === "founding pro") return 3;
  if (planLower === "standard" || planLower === "founding standard") return 2;
  return 1;
}

export function compareDefaultRank(a: RankInput, b: RankInput): number {
  const aPhoto = listingHasPhoto(a);
  const bPhoto = listingHasPhoto(b);
  if (aPhoto !== bPhoto) return aPhoto ? -1 : 1;

  const aFeatured = Boolean(a.featured);
  const bFeatured = Boolean(b.featured);
  if (aFeatured !== bFeatured) return aFeatured ? -1 : 1;

  const aPriority = getPlanPriority(a);
  const bPriority = getPlanPriority(b);
  if (aPriority !== bPriority) return bPriority - aPriority;

  return (a.listing_name || "").localeCompare(b.listing_name || "");
}

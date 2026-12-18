import { listingHasPhoto } from "@/lib/directory-search";

/**
 * Default directory ordering for browse/filter views (getItems). Filters
 * (category, state, city, ...) are applied BEFORE this runs, so relevance to
 * the visitor's filters always wins; this only orders what already matched.
 *
 * Precedence:
 *   1. Valid Featured entitlement first. Featured is a paid benefit, so a
 *      Featured photographer is NOT pushed below free listings just because
 *      their profile has no photo yet. "Valid" = the Featured flag on a paid,
 *      comped or founding listing (a stale flag left on a Free listing earns
 *      nothing).
 *   2. Within a group: listings with a photo/logo before placeholder cards.
 *   3. Within that: plan tier (Pro > Standard > Free; comped counts as Pro).
 *   4. Among EQUALLY ranked Featured listings: a deterministic rotation that
 *      changes once per day (Pacific time) and per market, so alphabetical
 *      order never permanently favors the same paying members. Stable all day,
 *      so every page of a paginated result agrees.
 *   5. Name (A-Z), then id, so the order is always fully deterministic.
 *
 * Non-Featured listings keep the previous order (photo, tier, name): no
 * unrelated ranking change.
 */
export type RankInput = {
  id?: string | null;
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

/** Featured flag backed by a paid/comped/founding plan. */
export function hasValidFeatured(l: RankInput): boolean {
  return Boolean(l.featured) && getPlanPriority(l) > 1;
}

/** FNV-1a 32-bit hash: tiny, dependency-free and identical on every runtime. */
export function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Calendar day in Pacific time (YYYY-MM-DD): the rotation changes at local midnight. */
export function rotationDay(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

/** Rotation seed for one market on one day, e.g. "2026-12-18|headshot-photographers|ca|los angeles". */
export function rotationSeed(
  scope: { category?: string; state?: string; city?: string; region?: string },
  now: Date = new Date(),
): string {
  const part = (v?: string) => (v || "").trim().toLowerCase();
  return [
    rotationDay(now),
    part(scope.category),
    part(scope.state),
    part(scope.city),
    part(scope.region),
  ].join("|");
}

export function makeDefaultRankComparator(opts: { rotationSeed?: string } = {}) {
  const seed = opts.rotationSeed;
  return (a: RankInput, b: RankInput): number => {
    const aFeatured = hasValidFeatured(a);
    const bFeatured = hasValidFeatured(b);
    if (aFeatured !== bFeatured) return aFeatured ? -1 : 1;

    const aPhoto = listingHasPhoto(a);
    const bPhoto = listingHasPhoto(b);
    if (aPhoto !== bPhoto) return aPhoto ? -1 : 1;

    const aPriority = getPlanPriority(a);
    const bPriority = getPlanPriority(b);
    if (aPriority !== bPriority) return bPriority - aPriority;

    if (aFeatured && bFeatured && seed && a.id && b.id) {
      const ra = hashString(`${seed}|${a.id}`);
      const rb = hashString(`${seed}|${b.id}`);
      if (ra !== rb) return ra - rb;
    }

    const byName = (a.listing_name || "").localeCompare(b.listing_name || "");
    if (byName !== 0) return byName;
    return (a.id || "").localeCompare(b.id || "");
  };
}

/** Unrotated comparator (alphabetical tie-break). Kept for callers without a market scope. */
export const compareDefaultRank = makeDefaultRankComparator();

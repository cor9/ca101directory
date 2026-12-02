import type { ListingIndexEntry } from "./ga-history";

/**
 * Loads slug -> listing info so GA page paths (/listing/{slug}) can be mapped
 * to businesses, and headshot photographers identified. Read-only.
 */
export async function loadListingIndex(supabase: any): Promise<ListingIndexEntry[]> {
  const { data, error } = await supabase
    .from("listings")
    .select("slug, listing_name, city, state, categories")
    .not("slug", "is", null);
  if (error) throw new Error(`listing index query failed: ${error.message}`);
  return (data ?? []).map((l: any) => ({
    slug: String(l.slug),
    listing_name: l.listing_name ?? "",
    city: l.city ?? null,
    state: l.state ?? null,
    isHeadshotPhotographer:
      Array.isArray(l.categories) &&
      l.categories.some((c: string) => /headshot photographer/i.test(c)),
  }));
}

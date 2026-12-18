import {
  FEATURED_LISTINGS_CACHE_TAG,
  LISTINGS_CACHE_TAG,
  listingCacheTag,
} from "@/data/listings";
import { revalidateTag } from "next/cache";

/** Cache tags that must be refreshed when listings change. */
export function listingCacheTags(listingIds: readonly string[] = []): string[] {
  return [
    LISTINGS_CACHE_TAG,
    FEATURED_LISTINGS_CACHE_TAG,
    ...listingIds.filter(Boolean).map((id) => listingCacheTag(id)),
  ];
}

/**
 * Refresh every public listing cache after a listing write, so customers see
 * entitlement, photo and visibility changes immediately without a deployment.
 * Call from server actions, route handlers and webhooks (not during render).
 * Never throws: a cache refresh failure must not fail the write itself.
 */
export function refreshListingCaches(
  listingIds: readonly string[] = [],
  revalidate: (tag: string) => void = revalidateTag,
): void {
  for (const tag of listingCacheTags(listingIds)) {
    try {
      revalidate(tag);
    } catch (error) {
      console.error(`listing cache refresh failed for tag ${tag}:`, error);
    }
  }
}

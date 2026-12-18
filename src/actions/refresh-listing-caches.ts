"use server";

import { requireAdmin } from "@/lib/auth/guards";
import { refreshListingCaches } from "@/lib/listings/cache";

/**
 * Lets admin screens that write through the browser client (e.g. claim
 * moderation) refresh the public listing caches afterwards. Admin only.
 */
export async function refreshListingCachesAction(
  listingId: string,
): Promise<{ ok: boolean }> {
  const guard = await requireAdmin();
  if (!guard.authorized) return { ok: false };
  refreshListingCaches([listingId]);
  return { ok: true };
}

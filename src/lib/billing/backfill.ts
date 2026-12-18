import type { WebhookSupabaseClient } from "@/lib/billing/webhook-core";

/**
 * Backfill of listings.stripe_subscription_id for memberships purchased BEFORE
 * the tracking column existed. Without it, a cancellation can never be matched
 * to its listing, so paid benefits would never end.
 *
 * The association is exact, not guessed: each completed Pro checkout session
 * carries metadata.listing_id (the listing that was upgraded) and
 * metadata.vendor_id (the signed-in payer), set server-side at checkout. We
 * match those to the listing, require the payer to still own it, and only fill
 * the column when it is empty. Anything ambiguous or contradictory is reported
 * for a human, never written.
 */

export interface BackfillSession {
  id: string;
  subscriptionId: string | null;
  customerId: string | null;
  listingId: string | null;
  vendorId: string | null;
  createdAt: number; // unix seconds
}

export interface BackfillSubscription {
  id: string;
  status: string;
}

export interface BackfillListing {
  id: string;
  listing_name?: string | null;
  owner_id?: string | null;
  plan?: string | null;
  comped?: boolean | null;
  stripe_subscription_id?: string | null;
}

export interface BackfillProposal {
  listingId: string;
  listingName: string;
  subscriptionId: string;
  subscriptionStatus: string;
  sessionId: string;
}

export interface BackfillIssue {
  kind:
    | "unattributable_session"
    | "listing_not_found"
    | "owner_mismatch"
    | "listing_not_pro"
    | "already_tracking_other_subscription"
    | "ambiguous_multiple_active"
    | "ended_subscription_listing_still_pro";
  listingId: string | null;
  detail: string;
}

export interface BackfillResult {
  proposals: BackfillProposal[];
  issues: BackfillIssue[];
}

const ENTITLED = new Set(["active", "trialing", "past_due"]);
const isPro = (plan?: string | null) =>
  (plan || "").toLowerCase().includes("pro");

export function computeBackfill(input: {
  sessions: BackfillSession[];
  subscriptions: BackfillSubscription[];
  listings: BackfillListing[];
}): BackfillResult {
  const subStatus = new Map(input.subscriptions.map((s) => [s.id, s.status]));
  const listingById = new Map(input.listings.map((l) => [l.id, l]));
  const issues: BackfillIssue[] = [];
  const proposals: BackfillProposal[] = [];

  // Group usable sessions by listing
  const byListing = new Map<string, BackfillSession[]>();
  for (const s of input.sessions) {
    if (!s.subscriptionId || !s.listingId) {
      issues.push({
        kind: "unattributable_session",
        listingId: s.listingId,
        detail: `session ${s.id} has no ${!s.subscriptionId ? "subscription" : "listing"} to map`,
      });
      continue;
    }
    byListing.set(s.listingId, [...(byListing.get(s.listingId) ?? []), s]);
  }

  for (const [listingId, sessions] of Array.from(byListing.entries())) {
    const listing = listingById.get(listingId);
    if (!listing) {
      issues.push({
        kind: "listing_not_found",
        listingId,
        detail: `listing ${listingId} no longer exists`,
      });
      continue;
    }
    if (listing.comped) continue; // complimentary: never tracked or touched

    const withStatus = sessions
      .map((s) => ({
        s,
        status: subStatus.get(s.subscriptionId as string) ?? "unknown",
      }))
      .sort((a, b) => b.s.createdAt - a.s.createdAt);
    const active = withStatus.filter((x) => ENTITLED.has(x.status));

    // A subscription that already ended while the listing is still Pro: report only.
    if (active.length === 0) {
      if (isPro(listing.plan)) {
        issues.push({
          kind: "ended_subscription_listing_still_pro",
          listingId,
          detail: `${listing.listing_name ?? listingId} is ${listing.plan} but its subscription(s) are ${withStatus.map((x) => x.status).join("/")}: review before any downgrade`,
        });
      }
      continue;
    }

    if (active.length > 1) {
      issues.push({
        kind: "ambiguous_multiple_active",
        listingId,
        detail: `${active.length} active subscriptions claim listing ${listingId}: needs a human decision`,
      });
      continue;
    }

    const chosen = active[0];
    if (!isPro(listing.plan)) {
      issues.push({
        kind: "listing_not_pro",
        listingId,
        detail: `active subscription ${chosen.s.subscriptionId} but listing plan is ${listing.plan}`,
      });
      continue;
    }
    if (
      chosen.s.vendorId &&
      listing.owner_id &&
      chosen.s.vendorId !== listing.owner_id
    ) {
      issues.push({
        kind: "owner_mismatch",
        listingId,
        detail: "the payer is not the current owner of the listing",
      });
      continue;
    }
    if (listing.stripe_subscription_id) {
      if (listing.stripe_subscription_id !== chosen.s.subscriptionId) {
        issues.push({
          kind: "already_tracking_other_subscription",
          listingId,
          detail: `listing already tracks ${listing.stripe_subscription_id}; Stripe shows ${chosen.s.subscriptionId} active`,
        });
      }
      continue; // already tracked: nothing to do
    }
    proposals.push({
      listingId,
      listingName: listing.listing_name ?? listingId,
      subscriptionId: chosen.s.subscriptionId as string,
      subscriptionStatus: chosen.status,
      sessionId: chosen.s.id,
    });
  }
  return { proposals, issues };
}

export interface BackfillApplied extends BackfillProposal {
  applied: boolean;
  skippedReason?: string;
}

/** Writes proposals. No-op unless confirm. Only fills an EMPTY column (idempotent). */
export async function applyBackfill(
  supabase: WebhookSupabaseClient,
  proposals: BackfillProposal[],
  opts: { confirm: boolean },
): Promise<BackfillApplied[]> {
  const out: BackfillApplied[] = [];
  for (const p of proposals) {
    if (!opts.confirm) {
      out.push({ ...p, applied: false, skippedReason: "dry run" });
      continue;
    }
    const { data, error } = await supabase
      .from("listings")
      .update({ stripe_subscription_id: p.subscriptionId })
      .eq("id", p.listingId)
      .is("stripe_subscription_id", null)
      .select();
    if (error) out.push({ ...p, applied: false, skippedReason: error.message });
    else if (!data || (Array.isArray(data) && data.length === 0))
      out.push({
        ...p,
        applied: false,
        skippedReason: "column was no longer empty",
      });
    else out.push({ ...p, applied: true });
  }
  return out;
}

/** Clears exactly the values the backfill wrote. */
export async function rollbackBackfill(
  supabase: WebhookSupabaseClient,
  log: BackfillApplied[],
  opts: { confirm: boolean },
): Promise<BackfillApplied[]> {
  const out: BackfillApplied[] = [];
  for (const p of log.filter((l) => l.applied)) {
    if (!opts.confirm) {
      out.push({ ...p, applied: false, skippedReason: "dry run" });
      continue;
    }
    const { error } = await supabase
      .from("listings")
      .update({ stripe_subscription_id: null })
      .eq("id", p.listingId)
      .eq("stripe_subscription_id", p.subscriptionId)
      .select();
    out.push(
      error
        ? { ...p, applied: false, skippedReason: error.message }
        : { ...p, applied: true },
    );
  }
  return out;
}

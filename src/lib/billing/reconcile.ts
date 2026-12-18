import type { WebhookSupabaseClient } from "@/lib/billing/webhook-core";

/**
 * Membership reconciliation (read-only analysis + guarded apply/rollback).
 *
 * Purpose: find listings whose Stripe-backed Pro membership and directory
 * entitlements disagree, and propose the smallest safe correction. It is
 * conservative on purpose:
 *   - It only ever proposes turning Featured ON for a verified paid Pro
 *     purchaser. It never downgrades, never touches billing, never changes
 *     ownership, and never touches complimentary, founding/grandfathered,
 *     manually granted or internally owned listings: those are reported for
 *     human review only.
 *   - Analysis is pure (no I/O). Apply requires an explicit confirm flag and
 *     re-checks the "before" value at write time, so repeated runs are
 *     idempotent and stale proposals cannot clobber newer edits.
 */

export interface ReconListing {
  id: string;
  listing_name?: string | null;
  plan?: string | null;
  comped?: boolean | null;
  featured?: boolean | null;
  is_claimed?: boolean | null;
  owner_id?: string | null;
  city?: string | null;
}

export interface ReconProfile {
  id: string;
  email?: string | null;
  role?: string | null;
  subscription_plan?: string | null;
  stripe_customer_id?: string | null;
}

export interface StripeSubscriptionInfo {
  id: string;
  customerId: string;
  status: string;
}

export type FindingKind =
  | "paid_not_featured"
  | "founding_not_featured"
  | "pro_without_billing_evidence"
  | "pro_without_active_subscription"
  | "featured_without_entitlement"
  | "paid_unclaimed"
  | "plan_label_inconsistent"
  | "city_whitespace"
  | "stripe_subscription_without_profile"
  | "internal_or_complimentary_preserved";

export interface Finding {
  kind: FindingKind;
  /** "fix" has an automatic proposal; "review" needs a human decision. */
  severity: "fix" | "review" | "info";
  listingId: string;
  listingName: string;
  detail: string;
}

export interface ProposedUpdate {
  listingId: string;
  listingName: string;
  field: "featured";
  before: boolean;
  after: boolean;
  reason: string;
  /**
   * "active_subscription": confirmed against live Stripe data.
   * "stripe_customer_only": the owner profile has a Stripe customer id but no
   * live subscription check was done (the customer may have lapsed). Apply
   * refuses these unless explicitly overridden.
   */
  evidence: "active_subscription" | "stripe_customer_only";
}

export interface ReconResult {
  findings: Finding[];
  proposedUpdates: ProposedUpdate[];
  summary: Record<string, number>;
}

const CANONICAL_PLANS = new Set([
  "Free",
  "Standard",
  "Pro",
  "Founding Standard",
  "Founding Pro",
]);

const KEEP_BENEFITS_STATUSES = new Set(["active", "trialing", "past_due"]);

type Tier = "free" | "standard" | "pro";
function tierOf(plan?: string | null): Tier {
  const p = (plan || "free").toLowerCase();
  if (p.includes("pro") || p.includes("premium")) return "pro";
  if (p.includes("standard")) return "standard";
  return "free";
}

function canonicalPlan(plan: string): string | null {
  const key = plan
    .toLowerCase()
    .replace(/[-_\s]+/g, " ")
    .trim();
  return (
    Array.from(CANONICAL_PLANS).find((c) => c.toLowerCase() === key) ?? null
  );
}

export function computeReconciliation(input: {
  listings: ReconListing[];
  profiles: ReconProfile[];
  /** Optional live Stripe data. Without it, a Stripe customer id on the owner
   *  profile is treated as (weaker) evidence of a paid purchase. */
  stripeSubscriptions?: StripeSubscriptionInfo[];
}): ReconResult {
  const { listings, profiles, stripeSubscriptions } = input;
  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const findings: Finding[] = [];
  const proposedUpdates: ProposedUpdate[] = [];

  const activeCustomers = stripeSubscriptions
    ? new Set(
        stripeSubscriptions
          .filter((s) => KEEP_BENEFITS_STATUSES.has(s.status))
          .map((s) => s.customerId),
      )
    : null;

  const add = (f: Finding) => findings.push(f);

  for (const l of listings) {
    const name = l.listing_name || "(unnamed)";
    const plan = l.plan || "";
    const tier = tierOf(plan);
    const owner = l.owner_id ? profileById.get(l.owner_id) : undefined;
    const featured = Boolean(l.featured);
    const comped = Boolean(l.comped);
    const founding = plan.toLowerCase().includes("founding");
    const internal = owner?.role === "admin";

    if (plan && !CANONICAL_PLANS.has(plan)) {
      const suggested = canonicalPlan(plan);
      add({
        kind: "plan_label_inconsistent",
        severity: "review",
        listingId: l.id,
        listingName: name,
        detail: `plan is "${plan}"${suggested ? `; canonical label would be "${suggested}"` : ""}`,
      });
    }

    if (l.city && l.city !== l.city.trim()) {
      add({
        kind: "city_whitespace",
        severity: "review",
        listingId: l.id,
        listingName: name,
        detail: `city has leading/trailing whitespace ("${l.city}")`,
      });
    }

    if (featured && tier === "free" && !comped) {
      add({
        kind: "featured_without_entitlement",
        severity: "review",
        listingId: l.id,
        listingName: name,
        detail: "Featured is on but the plan is Free and not complimentary",
      });
    }

    if (tier === "free") continue;

    if (!l.owner_id) {
      add({
        kind: "paid_unclaimed",
        severity: "review",
        listingId: l.id,
        listingName: name,
        detail: `${plan} plan but no owner account${comped ? " (complimentary)" : ""}`,
      });
      continue;
    }

    if (comped || internal) {
      add({
        kind: "internal_or_complimentary_preserved",
        severity: "info",
        listingId: l.id,
        listingName: name,
        detail: comped
          ? "complimentary membership: preserved, never auto-changed"
          : "owned by an internal admin account: preserved, never auto-changed",
      });
      continue;
    }

    if (founding) {
      if (tier === "pro" && !featured) {
        add({
          kind: "founding_not_featured",
          severity: "review",
          listingId: l.id,
          listingName: name,
          detail:
            "Founding Pro without Featured: grandfathered terms need a human decision",
        });
      }
      continue;
    }

    // Standard purchased/manual Pro or Standard from here on.
    const customerId = owner?.stripe_customer_id || null;
    if (!customerId) {
      add({
        kind: "pro_without_billing_evidence",
        severity: "review",
        listingId: l.id,
        listingName: name,
        detail: `${plan} with no Stripe customer on the owner account: manual grant or missing sync`,
      });
      continue;
    }

    if (activeCustomers && !activeCustomers.has(customerId)) {
      add({
        kind: "pro_without_active_subscription",
        severity: "review",
        listingId: l.id,
        listingName: name,
        detail:
          "owner has a Stripe customer but no active/trialing/past_due subscription: review before any downgrade",
      });
      continue;
    }

    if (tier === "pro" && !featured) {
      const evidence = activeCustomers
        ? "active Stripe subscription"
        : "Stripe customer on owner account (live subscription not checked)";
      add({
        kind: "paid_not_featured",
        severity: "fix",
        listingId: l.id,
        listingName: name,
        detail: `verified paid Pro (${evidence}) without Featured`,
      });
      proposedUpdates.push({
        listingId: l.id,
        listingName: name,
        field: "featured",
        before: false,
        after: true,
        reason: `paid Pro purchase: ${evidence}`,
        evidence: activeCustomers
          ? "active_subscription"
          : "stripe_customer_only",
      });
    }
  }

  if (stripeSubscriptions) {
    const knownCustomers = new Set(
      profiles.map((p) => p.stripe_customer_id).filter(Boolean) as string[],
    );
    for (const s of stripeSubscriptions) {
      if (!KEEP_BENEFITS_STATUSES.has(s.status)) continue;
      if (!knownCustomers.has(s.customerId)) {
        add({
          kind: "stripe_subscription_without_profile",
          severity: "review",
          listingId: "",
          listingName: `(stripe ${s.id})`,
          detail: `active subscription ${s.id} for customer ${s.customerId} matches no directory profile`,
        });
      }
    }
  }

  const summary: Record<string, number> = {};
  for (const f of findings) summary[f.kind] = (summary[f.kind] || 0) + 1;
  return { findings, proposedUpdates, summary };
}

/* ----------------------------- apply / rollback ---------------------------- */

export interface AppliedChange extends ProposedUpdate {
  applied: boolean;
  skippedReason?: string;
}

/**
 * Writes proposed updates. Does nothing unless confirm === true. Each write
 * re-asserts the expected "before" value (featured = false) so concurrent edits
 * win and re-running is a no-op. Returns a before/after log for rollback.
 */
export async function applyProposedUpdates(
  supabase: WebhookSupabaseClient,
  updates: ProposedUpdate[],
  opts: { confirm: boolean; allowWeakEvidence?: boolean },
): Promise<AppliedChange[]> {
  const log: AppliedChange[] = [];
  for (const u of updates) {
    if (!opts.confirm) {
      log.push({ ...u, applied: false, skippedReason: "dry run" });
      continue;
    }
    if (u.evidence === "stripe_customer_only" && !opts.allowWeakEvidence) {
      log.push({
        ...u,
        applied: false,
        skippedReason:
          "evidence is a Stripe customer id only: verify against live Stripe subscriptions (--stripe) before applying",
      });
      continue;
    }
    const { data, error } = await supabase
      .from("listings")
      .update({ [u.field]: u.after })
      .eq("id", u.listingId)
      .eq(u.field, u.before)
      .select();
    if (error) {
      log.push({ ...u, applied: false, skippedReason: error.message });
    } else if (!data || (Array.isArray(data) && data.length === 0)) {
      log.push({
        ...u,
        applied: false,
        skippedReason: "row no longer matched the expected before-value",
      });
    } else {
      log.push({ ...u, applied: true });
    }
  }
  return log;
}

/** Reverses a previously applied log (only rows still holding the applied value). */
export async function rollbackApplied(
  supabase: WebhookSupabaseClient,
  log: AppliedChange[],
  opts: { confirm: boolean },
): Promise<AppliedChange[]> {
  const reversed = log
    .filter((c) => c.applied)
    .map((c) => ({ ...c, before: c.after, after: c.before, applied: false }));
  return applyProposedUpdates(supabase, reversed, {
    ...opts,
    allowWeakEvidence: true, // reversing a change we made needs no new evidence
  });
}

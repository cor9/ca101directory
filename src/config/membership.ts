/**
 * Membership entitlement rules (single source of truth for billing code).
 *
 * Featured placement is an advertised benefit of the Pro plan:
 *   - /pricing:          "Featured placement and stronger visibility"
 *   - claim-upgrade:     "Featured placement"
 *   - plan-selection:    "Featured placement, priority support, ..."
 * but the Stripe webhook only ever flipped `plan` to "Pro" and never set the
 * `featured` flag the public badge and search ranking read. This switch makes
 * a paid Pro purchase grant `featured = true`, and a subscription ending
 * revoke it. It never touches comped listings or listings with no tracked
 * Stripe subscription (founding/grandfathered/manual grants).
 *
 * This is NOT a cap on how many listings may be Featured in a market. Any
 * per-market limit on the promotional offer is a sales-process rule only.
 */
export const PRO_INCLUDES_FEATURED = true;

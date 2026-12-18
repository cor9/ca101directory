# Membership audit and repair - December 2026

Status: code repair on branch `repair/membership-entitlements` (tests pass, not deployed).
No production data was changed. No billing, Stripe, email or deployment action was taken.

## Root cause

Featured placement is advertised as part of Pro (`/pricing`: "Featured placement and
stronger visibility"; claim-upgrade: "Featured placement"; plan-selection: "Featured
placement, priority support..."), but **no code path ever sets `listings.featured`** for a
purchase. `performProFulfillment` (src/lib/billing/webhook-core.ts) set `plan = "Pro"` and
nothing else. `featured` was only ever set by hand in admin edit.

Evidence it is not a webhook, ownership, caching or rendering failure:

| Check | Result |
|---|---|
| Vercel runtime errors, 7 days | none |
| Rena / Dina / Vanie rows | `plan = Pro`, owner profile `subscription_plan = Pro` and a `stripe_customer_id` present: the webhook ran and fulfilled each purchase |
| Same three rows | `featured = false`: the entitlement was never written |
| Badge code (`ListingCardClient`, `ProfileHeader`, `ListingBadges`) | renders correctly from `featured` |
| Search (`compareDefaultRank`) | orders by `featured`; rows just never had it |

Secondary findings (not the cause of the missing badge):

1. `listings.stripe_subscription_id` does not exist in production (migration
   `20261017_add_stripe_subscription_tracking.sql` was never applied). Subscription
   cancellation/expiry therefore cannot map to a listing, so paid Pro never expires
   automatically. The webhook no-ops safely.
2. `customer.subscription.updated/deleted` only work if those event types are subscribed
   on the Stripe webhook endpoint (cannot be verified from code).
3. `invoice.paid` and `invoice.payment_failed` are deliberate no-ops (renewal state is not
   tracked; entitlement end relies on `subscription.deleted`).
4. Photo-first ranking: a Featured listing with no photo sorts below every listing with a
   photo (intentional so placeholder cards are not at the top). This disadvantages paid
   members with empty profiles (Dina). Not changed; mitigated by the dashboard prompt.
5. Storage policies on `listing-images` let any authenticated user update/delete any file,
   and `category_icons` accepts uploads from anyone. The app does not use these policies
   (uploads go through `/api/upload` with the service role). Hardening migration proposed.
6. Pricing copy: $399/yr everywhere except `/help/pricing-plans` ($500/yr, stale). Stripe's
   real price, the TOP3CITY coupon terms and renewal behavior could not be read (no Stripe
   access from the audit environment).

## What the repair changes

| File | Change |
|---|---|
| `src/config/membership.ts` | `PRO_INCLUDES_FEATURED = true`, documented. Not a per-market cap. |
| `src/lib/billing/webhook-core.ts` | Pro fulfillment also sets `featured = true`; subscription end sets `featured = false` for the listings it funded. Comped listings and listings with no tracked subscription (founding, manual) are untouched. |
| `src/app/api/webhook/route.ts` | One structured `membership.fulfilled` log line per fulfillment. |
| `src/lib/listing-ranking.ts`, `src/data/item-service.ts` | Default comparator extracted unchanged so it can be tested. |
| `src/lib/billing/reconcile.ts`, `scripts/reconcile-memberships.ts` | Read-only reconciliation, guarded apply, rollback. |
| `src/components/vendor/portfolio-photos-prompt.tsx`, vendor dashboard, `vendor-edit-form.tsx` | "Add your portfolio photos" card for paid members with no gallery, linking to a `#portfolio-photos` anchor in the editor. |
| `supabase/migrations/20261218_harden_listing_images_storage.sql` | PROPOSED, not applied. |

## Customer status

| | Rena Durham | Dina K | Vanie Poyey |
|---|---|---|---|
| Listing id | 0f2dc48f... | 42383a77... | 2981d0bd... |
| Payment | Stripe customer on owner account; amount/coupon not verified against Stripe | same | same |
| Plan / profile plan | Pro / Pro | Pro / Pro | Pro / Pro |
| Ownership | owner = her account (info@renadurham.com); transferred from the admin placeholder on request | owner = info@dinakphotography.com | owner = info@poyeyphotos.com |
| Featured | false (proposed: true) | false (proposed: true) | false (proposed: true) |
| Photos | image + gallery present | none | image only |
| Search priority | would rank first once Featured | below all photo listings until a photo is added | would rank first once Featured |
| Portfolio upload | works; owner-authorised | works; low discoverability (prompt added) | works |
| Other | no description text | generic/empty description | city stored as "Los Angeles " (trailing space, harmless to search); website `https://poyeyphotos.com/kids/` valid HTTPS and clickable on Pro; "Vanie Poy" appears nowhere in the database or repository, so that error is in external content |

## Reconciliation (dry run from production data, rules in reconcile.ts)

Proposed automatic correction (requires approval and live Stripe confirmation):

| Listing | Change | Before | After |
|---|---|---|---|
| Rena Durham Photography | `featured` | false | true |
| Vanie Poyey Photography | `featured` | false | true |
| Dina K Photography | `featured` | false | true |

Review items (no automatic change; need a decision):

- Gloria Garayua Coaching: Founding Pro, not Featured.
- Tinpo Lee - On-Camera Coaching: Pro, no Stripe customer (manual grant?).
- Reader 101: Pro, unclaimed (listing email matches the admin account).
- Hollywood Winners Circle Academy: Standard, comped, unclaimed.
- The Christiansen Acting Academy: Founding Standard, no owner account.
- TEST: `founding-standard` label.
- 291 non-canonical plan labels (290 lowercase `free`, 1 `founding-standard`).
- 7 cities and 5 states with stray whitespace.
- Admin placeholder account owns 7 unclaimed Free listings (blocks checkout for those until claimed).

Preserved, never auto-changed: complimentary Pro (Coaching with Corey, Jeremy Bustin,
Wholehearted Actor, Child Actor 101), internal admin-owned Pro (Prep101, Youth Training
Program), and Founding Pro Featured members (Actorsite, Marliese Marie, Real Actor's Lab,
The Hollywood Prep).

Named Stripe payers mapped to the directory: Amber Bohac = Actorsite, Jenn Boyce = The
Hollywood Prep, Sarah Gaboury = Real Actor's Lab, Marliese = Marliese Marie Photography
(all Founding Pro, Featured, correct). Gloria and Christiansen: see review items. "Andrew
Lee" could not be matched to a profile or listing; check Stripe. These names are payment
history, not proof of active subscriptions.

## Run / apply / rollback

```
vercel env pull .env.report --environment=production
npx tsx --env-file=.env.report scripts/reconcile-memberships.ts --stripe --failed      # dry run
npx tsx --env-file=.env.report scripts/reconcile-memberships.ts --stripe --apply --confirm
npx tsx --env-file=.env.report scripts/reconcile-memberships.ts --rollback <log.json> --confirm
rm .env.report
```

`--apply` refuses without `--confirm` and without live Stripe data. Each write re-checks the
before-value, so reruns change nothing. Manual alternative (same effect):

```sql
update listings set featured = true
where id in ('0f2dc48f-5ce8-48d7-94de-c24a33bfdf46','2981d0bd-6b9c-46db-a05d-c0c126e1c01e','42383a77-acce-4e63-a61e-194c40b6b55a')
  and featured = false and comped = false and plan = 'Pro';
-- rollback:
update listings set featured = false where id in (...same ids...);
```

## Release steps (all require approval)

1. Review and merge `repair/membership-entitlements`; let Vercel build it (the sandbox build
   cannot prerender data pages without production env; the Vercel build is authoritative).
2. Run the reconciliation dry run with `--stripe --failed`; review the output.
3. Approve and apply the Featured corrections; verify badges and Boston/LA/Burbank searches.
4. Apply `20261017_add_stripe_subscription_tracking.sql`; in Stripe confirm the webhook
   endpoint receives `checkout.session.completed`, `customer.subscription.updated` and
   `customer.subscription.deleted`. Note: subscriptions created before the column existed
   have no stored subscription id, so their expiry will not be detected until backfilled.
5. Optionally apply the storage hardening migration.

## Known limitations

- A replayed old `checkout.session.completed` event could re-grant Pro/Featured after a
  cancellation; the handler does not re-check subscription status.
- Per-market fair rotation among equal Featured listings is not implemented (ties are
  alphabetical).
- Stripe-side items (webhook endpoint config, coupon duration/renewal, the unidentified
  failed $199 charge) must be checked in Stripe or via `--stripe --failed`.

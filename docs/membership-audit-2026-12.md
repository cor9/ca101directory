# Membership audit and repair - December 2026

Branch: `repair/membership-entitlements` (pushed to `claude/magical-maxwell-u5il3w`).
Status: code complete, tests pass, **not deployed to production, not merged to main**.

Production data changed so far: exactly three `listings.featured` values (section 3), at
the owner's explicit approval. No billing, Stripe, customer-email, schema or deployment
action was taken.

## 1. Root cause

Featured placement is advertised as part of Pro (`/pricing`, claim-upgrade, plan-selection)
but **no code path ever set `listings.featured` on purchase**. `performProFulfillment` set
`plan = "Pro"` and nothing else. `featured` was only ever set by hand in admin edit.

| Check | Result |
|---|---|
| Vercel runtime errors, 7 days | none |
| Rena / Dina / Vanie rows | `plan = Pro`, owner profile `subscription_plan = Pro` and `stripe_customer_id` present, so the webhook ran |
| Same rows | `featured = false`: entitlement never written |
| Badge components | render correctly from `featured` |

Secondary findings:

1. `listings.stripe_subscription_id` does not exist in production (migration
   `20261017_add_stripe_subscription_tracking.sql` unapplied). Cancellations cannot map to a
   listing, so paid Pro never expires automatically. Handlers no-op safely.
2. `customer.subscription.updated/deleted` only arrive if subscribed on the Stripe endpoint
   (not verifiable from code).
3. `invoice.*` events are deliberate no-ops.
4. **Public listing cache never expired.** `getPublicListings` uses `unstable_cache` with tag
   `listings` and no expiry; only `revalidateTag` inside the app cleared it. Admin edits,
   admin create and the Stripe webhook never revalidated it, so a database change stayed
   invisible on production until a vendor action happened to refresh it. Observed: production
   still showed Dina `featured:false` after the DB update, while a fresh preview showed
   `featured:true` and ranked her first in Boston.
5. Photo-first ranking pushed Featured listings with no photo below every Free listing with a
   photo (Dina).
6. Storage policies let any authenticated user modify any `listing-images` object and let the
   public insert into `category_icons`.
7. Pricing copy: `/help/pricing-plans` showed a stale $500/yr.
8. A replayed old `checkout.session.completed` could re-grant Pro/Featured after cancellation.

## 2. What the branch changes

| Area | Change |
|---|---|
| Entitlement | `PRO_INCLUDES_FEATURED = true` (`src/config/membership.ts`). Fulfillment sets `featured = true`; ending a tracked subscription sets it false. No per-market cap (the 3-per-market limit applies only to the promo offer). Comped, founding and manual listings are never touched by lifecycle events. |
| Webhook safety | Entitlement is decided from the Stripe subscription's **current** status (retrieved live; entitled = active / trialing / past_due), never from event payload or arrival order. Stale/historical checkout events cannot restore a canceled subscription; duplicates are idempotent; out-of-order events converge; lookup errors return 500 so Stripe retries. Cancellation keeps `stripe_subscription_id` so later replays are recognized. Structured logs: `membership.fulfilled`, `membership.stale_checkout_ignored`, `membership.subscription_sync`. |
| Checkout | Subscription metadata `{listing_id, vendor_id, plan}` added so future subscriptions map without a backfill. Prices, coupons and terms unchanged. |
| Cache | Webhook, admin edit and admin create now `revalidateTag` (`listings`, `featured-listings`, `listing:<id>`). The public listing cache also gets a 1-hour expiry as a safety net for out-of-band database changes. |
| Ranking | `src/lib/listing-ranking.ts`: valid Featured (paid tier above Free) > photo > tier > **deterministic daily rotation among equal Featured** > name > id. Rotation seed = market + Pacific-time date: stable all day, identical across pagination, changes at Pacific midnight, never overrides a photo/tier difference. Keyword relevance ranking is unchanged. A Featured listing without a photo now outranks a Free listing with one. |
| Tooling | `scripts/reconcile-memberships.ts` and `scripts/backfill-subscription-ids.ts`: dry-run by default, confirm-gated apply, rollback. |
| Portfolio | Dashboard "Add your portfolio photos" prompt for paid members with an empty gallery; editor helper text explaining gallery vs Profile Image and that there is no reorder (remove and re-add). |
| Pricing | `src/config/pricing.ts` is the single source for the $399/yr Pro price; pricing page, plan selection, claim-upgrade, vendor editor, FAQ and `/help/pricing-plans` use it. Stripe untouched. Legacy Standard and Pro-monthly cards on the help page left as-is (business decision). |
| Migrations (NOT applied) | `20261218_harden_listing_images_storage.sql`, `20261218_normalize_listing_labels.sql`. Existing `20261017_add_stripe_subscription_tracking.sql` still unapplied. |

## 3. Production customer corrections (applied)

One guarded UPDATE (required `plan='Pro'`, `comped=false`, `is_claimed=true`, `featured=false`).

| Listing | Id | Before | After |
|---|---|---|---|
| Dina K Photography | 42383a77-acce-4e63-a61e-194c40b6b55a | Pro, comped false, featured **false**, updated 2026-12-11 20:07:10 | featured **true** |
| Vanie Poyey Photography | 2981d0bd-6b9c-46db-a05d-c0c126e1c01e | same, updated 2026-12-07 21:52:09 | featured **true** |
| Rena Durham Photography | 0f2dc48f-5ce8-48d7-94de-c24a33bfdf46 | same, updated 2026-12-15 22:40:30 | featured **true** |

Rollback:

```sql
update listings set featured = false
where id in ('42383a77-acce-4e63-a61e-194c40b6b55a','2981d0bd-6b9c-46db-a05d-c0c126e1c01e','0f2dc48f-5ce8-48d7-94de-c24a33bfdf46');
```

Rena evidence: only the webhook writes the profile's `stripe_customer_id`/`subscription_plan`;
her listing and profile rows were updated 340 ms apart (22:40:30-31 UTC), the webhook
signature. Amount paid and active status could not be confirmed in Stripe (no Stripe access
from this environment); confirm with `--stripe --failed`.

Public verification: a preview deployment (fresh cache, same database) returns Dina
`featured:true`, ranked first for headshot photographers / Boston, MA. Production serves the
stale cached value until the `listings` tag is revalidated (any vendor save, or after this
branch deploys). LA/Burbank were covered by unit tests, not live fetches.

## 4. Subscription-tracking migration review (not applied)

`20261017_add_stripe_subscription_tracking.sql` adds a nullable `listings.stripe_subscription_id`
and a partial index. Impact: additive, no rewrite of existing rows, no behavior change until
populated. The app is column-tolerant both ways (pre-migration writes skip the column;
handlers no-op if it is missing).

Backfill (`scripts/backfill-subscription-ids.ts`):

1. Dry run (default): reads Stripe checkout sessions (listing id in metadata) and
   subscriptions, proposes `listing -> subscription id`. Reports instead of proposing:
   comped listings, ended-but-still-Pro, owner mismatch, ambiguous matches, non-Pro, house sales.
2. Apply needs `--apply --confirm`, only fills empty columns (`stripe_subscription_id is
   null`), writes a rollback log.
3. Rollback: `--rollback <log>` clears only values the run wrote.

Required Stripe webhook events: `checkout.session.completed`, `customer.subscription.updated`,
`customer.subscription.deleted`, `charge.refunded`. Enabling them before the backfill is safe:
unmatched subscriptions no-op in the benefit-retaining direction.

## 5. Storage hardening (not applied)

`20261218_harden_listing_images_storage.sql` drops the three permissive authenticated
`listing-images` policies and the public `category_icons` insert policy, and creates
admin-only manage policies. Uploads are unaffected because the app writes through
`/api/upload` with the service role; public read is unchanged, so existing images keep
rendering. `badge_docs` has its own owner policies and is untouched. One transaction;
rollback SQL is in the file. Static policy lint: `npm run test:storage-migration`.
Post-apply checks: owner upload, admin upload, public image view, category icon display.

Reported, not changed: `/api/upload` is generic (login only); the "Attachments" bucket
permits authenticated insert; `updateListing` does not enforce gallery count by tier
server-side.

## 6. Data hygiene (not applied)

`20261218_normalize_listing_labels.sql` first copies affected rows to
`backup_listings_normalization_20261218` (RLS enabled), then exact updates:
`free -> Free` (290), `founding-standard -> Founding Standard` (1), `btrim(city)` (7),
`btrim(state)` (5). It does not touch comped, featured, owner, Stripe fields or `updated_at`
(no triggers on `listings`), and does not collapse Founding Pro or comped values. Rollback
SQL restores from the backup table.

Visible effect: 290 listings stop being treated as paid "best matches" in search and appear
in the admin CRM Free filter (these comparisons are case-sensitive today). Only Vanie's city
is plain whitespace. Six listings (Clarity Therapy NYC, Lauren Maher, Nashville Therapy
Group, NYCastings, See Management, The Keely Group) have corrupted import data (description
fragments in city/state) needing manual repair, not trimming. `profiles.subscription_plan`
has variants (`founding_pro`, `founding pro`, `founding-pro`, `founding-standard`): separate
follow-up.

## 7. Membership decisions

| Listing | Finding | Proposal |
|---|---|---|
| Gloria Garayua Coaching | Founding Pro, not Featured; owner reports she canceled | Leave as is (owner decision, 2026-12-18); no Featured grant, no downgrade |
| Tinpo Lee | Pro, not comped, no Stripe customer/session; claimed 2026-06-29; Pro in the Dec 2 backup | Preserve; likely manual grant. Do not downgrade |
| Reader 101 | Pro, unclaimed, no owner, email matches admin | Preserve |
| Prep101, Youth Training Program | Admin-owned Pro, not Featured | Preserve |
| Comped / grandfathered (Coaching with Corey, Jeremy Bustin, Wholehearted Actor, Child Actor 101) | Complimentary | Preserve; lifecycle code never touches them |
| The Christiansen Acting Academy | Founding Standard, `is_claimed` true but no owner account, Live | Investigate ownership |
| Hollywood Winners Circle Academy | Standard, comped, unclaimed, city "los angeles" | Investigate |
| TEST | Live and publicly visible, plan `founding-standard`, claimed by a parent test account, no category/city | Recommend hiding (not deleting); **needs approval** |

## 8. Reconciliation dry run (database only, after corrections)

Proposed Featured corrections remaining: **0**. Findings: 6 internal/complimentary
preserved; 3 paid-unclaimed (Reader 101, Christiansen, Hollywood Winners Circle);
7 city whitespace; 1 Pro without billing evidence (Tinpo Lee); 1 Founding not Featured
(Gloria); 1 inconsistent plan label (TEST). The Stripe-verified run needs the production
Stripe key and must be run by the owner:

```
vercel env pull .env.report --environment=production
npx tsx --env-file=.env.report scripts/reconcile-memberships.ts --stripe --failed
rm .env.report
```

## 9. Verification

Type-check clean. Passing test scripts: listing-ranking, webhook-and-ownership (39),
checkout-session (4), subscription-backfill (5), membership-reconcile (9), storage-migration,
normalization-migration, directory-filters, vendor-authorization (28), commission, auth-config.
New files are Biome-formatted; remaining lint output is pre-existing repo-wide. Local
`next build` compiles, lints and type-checks but cannot prerender five data pages without
Supabase env; the Vercel preview build (real env) is authoritative.

## 10. Release checklist (every step needs approval)

1. Review and merge the branch; production deploy. Webhook fix and cache refresh only take
   effect after deploy. The app tolerates the missing column, so this may precede step 2.
2. Apply `20261017_add_stripe_subscription_tracking.sql` (additive).
3. Confirm Stripe sends the four events above.
4. Backfill: dry run, review, apply.
5. Reconciliation `--stripe --failed`; then approved Featured corrections (Gloria).
6. Storage hardening migration (independent); verify uploads.
7. Normalization migration (independent); repair the six corrupted listings by hand.
8. Post-deploy verification: badges, Boston/LA/Burbank searches, rotation, `membership.*`
   logs, cache refresh.

Wrong-order risks: subscriptions canceled before the backfill keep Pro/Featured until
backfilled (run it promptly; the reconcile report flags lapsed ones); the replay fix only
exists after deploy; normalizing labels before reviewing search/CRM effects changes which
listings count as "best matches"; after storage hardening, test uploads once.

## 11. Known limitations

- Amount paid, coupon duration/renewal and webhook endpoint config are not verifiable without
  Stripe access. If TOP3CITY is "once", renewal bills $399.
- The unidentified failed $199 charge must be checked in Stripe.
- Legacy plan cards on `/help/pricing-plans` remain.

## 12. Stripe payment evidence (owner-verified in the Stripe dashboard, 2026-12-17)

The owner personally verified these in Stripe. Screenshots prove successful payments only,
not current expiry, renewal terms or cancellation status.

| Customer | Amount | Directory record | Finding |
|---|---|---|---|
| Rena Durham | $199 | Rena Durham Photography | Pro, owner and billing profile match; **Featured set (section 3)** |
| Dina Konovalov | $199 | Dina K Photography | same; **Featured set** |
| Vanie (Poyey Photography) | $199 | Vanie Poyey Photography | same; **Featured set** |
| Gloria Garayua | $199 | Gloria Garayua Coaching (Founding Pro, owner gloriagarayua@gmail.com) | Paid $199, but the owner reports she **canceled her membership** (2026-12-18). Decision: leave the record unchanged (Founding Pro, not Featured); no Featured grant, no downgrade. Revisit once the Stripe period-end date and whether the founding deal was recurring are known. Her profile has no Stripe customer id (paid under the earlier founding flow), so no automatic link exists |
| Sarah Gaboury, Amber J Bohac, Marliese Allen, Jenn Boyce | $199 each | Real Actor's Lab, Actorsite, Marliese Marie, The Hollywood Prep | Already Founding Pro and Featured: consistent |
| Christiansen Acting Academy | $101 | The Christiansen Acting Academy (Diane Christiansen), a20166b7... | Founding Standard, `is_claimed` true but `owner_id` null; listing email actupdi@gmail.com matches no profile. Payment supports the paid plan. Proposed: keep Founding Standard (price point differs from Pro); fix ownership by linking it when she signs in or via an approved admin transfer; do not change plan or Featured |
| Andrew Lee | $101 | **Not identified** | No profile or listing has "Andrew" in name or email. Not associated by name. Candidate only: Tinpo Lee (Pro, claimed 2026-06-29, no Stripe customer on his profile); that link rests on the surname alone and is NOT accepted. Needs the Stripe customer email or customer id: match it against `profiles.email`, `listings.email` and `profiles.stripe_customer_id` |

The 18 Stripe results include one unidentified failed $199 subscription creation; identify
its customer email in Stripe before deciding anything.

The three photographer corrections satisfied the stated conditions at re-check on
2026-12-18: plan Pro, owner matches the paying profile, `comped` false, no cancellation or
refund evidence in the database. Public badges render from `featured`; the preview shows the
Featured badge and ranking, and production shows it after the cache refresh described in section 1.

## 13. Storage hardening pre-apply check (2026-12-18) - HELD

Current policies captured (storage.objects, production, before any change): listing-images
has authenticated INSERT/UPDATE/DELETE with `bucket_id` only; category_icons has public
INSERT; public SELECT on both; badge_docs owner-scoped policies; `attachments fd0xow_0`
authenticated INSERT on Attachments. Buckets: listing-images 632 objects, category_icons 57
(unchanged by the migration; no objects move).

| Required check | Result |
|---|---|
| Owner and admin upload workflows keep working | PASS: every upload goes through `/api/upload` (service role); no browser code writes to these buckets; the app never calls storage remove/update |
| `/api/upload` independently validates listing ownership | **FAIL**: it requires a signed-in user but accepts no listing id and performs no ownership or role check |
| Unauthorized users cannot upload, overwrite or delete another vendor's images via the API | PARTIAL: signed-out users get 401; signed-in users cannot overwrite (`upsert:false`, timestamped names) or delete (no endpoint), but any signed-in user can add unreferenced files |
| Public viewing unchanged | PASS (SELECT policies kept, buckets public) |
| Existing images not deleted or relocated | PASS (policy-only migration) |
| Rollback ready | PASS (SQL in the migration header) |

The migration was not applied because of the FAIL. Proposed route-level hardening
(not implemented): restrict `/api/upload` to vendor/admin roles, require a `listingId`
the caller owns (or admin), and add a per-user rate limit; the editor sends the listing id
already.

## 14. Cache invalidation (2026-12-18)

All server-side listing writers now refresh the public caches via
`src/lib/listings/cache.ts` (`listings`, `featured-listings`, `listing:<id>`): webhook,
admin edit/create/approve/reject, publish/unpublish/submit-to-review, `edit`, vendor save
(`updateListing`), claim, comped toggle, bulk status fix, and claim moderation (via
`refreshListingCachesAction`, admin-only). Documented exceptions: the opt-out page and the
payment-success ownership fallback run at render time where `revalidateTag` is not allowed
(opt-outs appear within the 1 hour cache expiry; entitlements come from the webhook).
Direct database edits and the reconciliation CLI run out of band and appear within one hour.
Regression: `npm run test:cache-invalidation`.

## 15. TEST listing hidden (applied 2026-12-18)

Verified internal: owner is the parent test account, email is the +testing alias, website
testing.com, no description or location. Set `is_active = false` on
603ad118-c1a8-486f-a1d1-253a157b4758 only (status stays Live, all data preserved).
Rollback: `update listings set is_active = true where id = '603ad118-c1a8-486f-a1d1-253a157b4758';`
Disappears from public search when the listing cache refreshes (at most 1 hour).

## 16. Corrupted location records (proposed, not applied)

City/state hold description fragments split on commas; each is an online-only (region
"Global (Online Only)") listing with no description.

| Listing | city now | state now | Proposed |
|---|---|---|---|
| Clarity Therapy NYC | " creatives" | " and entertainers in NYC." | city NULL, state NULL |
| Nashville Therapy Group | " including support for creative blocks" | " performance anxiety" | NULL, NULL |
| The Keely Group | " filmmakers" | " and other artists serving NY" | NULL, NULL |
| See Management | " styling" | " hair" | NULL, NULL |
| NYCastings | " open calls" | null | NULL |
| Lauren Maher - Therapy for Artists and Creatives | " including talk therapy" | " EMDR" | NULL, NULL |

Real locations (e.g. NYC for Clarity, NY for Keely, Nashville for Nashville Therapy Group)
are suggested by names only and need each owner's confirmation before being set.

## 17. Release of 2026-12-18 (production, commit 835d0e5d)

Deployed: upload hardening + cache invalidation (commits 8402dd78, 835d0e5d), deployment
`dpl_HK67pXFoeX5c9qCbgcffefUDifZP`, READY, no runtime errors. Preview for the same commit was READY first.

`/api/upload` (src/lib/uploads/upload-core.ts, 18 regression tests in
`npm run test:upload-authorization`): 401 signed-out; purpose `listing` needs a valid listing id
and the caller to be owner, admin (role read from `profiles`, never from the request) or, while
unclaimed, a user filling it in to claim it (403/404/400 otherwise); `new-listing` stages photos
before a listing exists (submit form, admin create) at 20/hour; `event` for vendors/admins;
files checked by size and magic bytes (type/extension follow real content); unique path
`uploads/<hmac(user)>/<target>-<slug>-<ts>-<rand>.<ext>`, `upsert:false`; rate limit counted from the
per-user storage prefix (shared across serverless instances, fails closed with 503).
Existing images keep their old URLs; no object was moved or deleted.

Storage migration applied (policy changes only): dropped the three permissive authenticated
`listing-images` policies and the public `category_icons` insert; added admin-only manage
policies. Policy simulation in production (rolled back): non-admin insert rejected, non-admin
update 0 rows, authenticated and anon category_icons insert rejected, anon/non-admin reads
unchanged (689 rows visible), admin insert allowed. Object counts unchanged
(listing-images 632, category_icons 57, category_pngs 64). Rollback SQL is in the migration header.

Corrupted locations: the six listings had their exact corrupted values verified, were backed up
to `backup_listing_locations_20261218` (ids, original city/state/region) and city/state set to NULL.
Region stays "Global (Online Only)"; 22 other live online-only listings already have NULL
city/state, so they stay visible. Rollback:
`update listings l set city = b.city, state = b.state from backup_listing_locations_20261218 b where b.id = l.id;`

Subscription tracking migration applied (additive): `listings.stripe_subscription_id` (text,
nullable) and partial index `idx_listings_stripe_subscription_id`. Before: no such column or
index (listings had only stripe_plan_id, stripe_session_id). After: 1044 rows, 0 populated.
Rollback in the migration file. Backfill, webhook verification and reconciliation not run.

## 18. Stripe identifications and follow-up (2026-12-18)

Owner-supplied Stripe facts; this environment has no Stripe access, so none were independently re-verified.

**Andrew Lee = Tinpo Lee.** Stripe customer "Andrew Lee", hello@tinpolee.com (exact match to the
directory listing and owner profile), $101, "Founding Standard Vendor Listing", subscription
sub_1TnoAiBqTvwy9ZuSkmQLeks8, price price_1SFVS5BqTvwy9ZuSJvn0dykd, ZIP 90266.
Directory: listing b617dd72... is **Pro** (not comped, not Featured); owner profile has no
`stripe_customer_id`/`subscription_plan`; listing has no Stripe ids.
- Listing was created 2026-06-25 19:00 UTC (24 min after his account) already at plan Pro; `updated_at`
  never changed; claimed through the normal claim flow on 2026-06-29. Only the Stripe webhook writes the
  profile's Stripe fields, and they are empty, so the purchase did not go through the app's Pro checkout
  (consistent with a Founding Standard payment link). The Pro value was therefore set directly
  (admin or import) at creation, not by fulfillment.
- Verdict: the data cannot say whether Pro was an intentional complimentary upgrade or a discrepancy.
  Entitlement actually purchased: Founding Standard ($101). Pro is above it, Featured is not set.
  **No change made; owner decision needed** (keep as an intentional upgrade, record it as comped, or
  move to Founding Standard). Backfill note: no subscription id can be auto-linked; he is a candidate for
  a manual link of sub_1TnoAi... once the owner decides.

**Failed $199 payment = Marliese Marie.** pi_3Ss2GOBqTvwy9ZuS0mVL37Tu, Klarna, failed (automatic
cancellation), Jan 21 06:20, email marliesecarmona@gmail.com. Directory: Marliese Marie Photography is
Founding Pro, Featured, owned by that email, profile `stripe_customer_id` cus_TphlKawzjImRWE and
`subscription_plan` founding_pro. The owner profile was created 2026-01-21 14:23 UTC, three minutes after the
failure (06:20 Pacific = 14:20 UTC), and the Stripe fields exist only because a successful checkout was
fulfilled. Conclusion: an unsuccessful first checkout followed by the successful $199 purchase. No change.
To fully close it, confirm the successful $199 payment belongs to cus_TphlKawzjImRWE.

**The Christiansen Acting Academy.** Stripe customer cus_TEJLECVPWJGKFI, actupdi@gmail.com (matches the
listing email exactly), customer since 2025-10-13, 3 transactions / $303 net, MRR $16.83. Listing
a20166b7... had `is_claimed = true` with no owner. With owner approval and after verifying `owner_id` was
still null, set `is_claimed = false` (guarded update). Before: Founding Standard, comped false, Featured
false, claimed true, owner null. After: identical except claimed false. Plan and all entitlements are
unchanged. No account was created and no email was sent. Rollback:
`update listings set is_claimed = true where id = 'a20166b7-a56b-463f-b38e-690b9e586502';`
Claim link: signed with the production secret, so it is generated from the admin CRM ("claim links"
action, `adminGetClaimLinks`) and sent by the owner directly; the claim flow then verifies the signed
token and the signed-in user. MRR $16.83 is ~$202/year, i.e. possibly two $101 subscriptions: check Stripe
for a duplicate or second listing.

## 19. Read-only reconciliation (database only, 2026-12-18 after changes)

- Paid-tier listings not Featured (Live): Child Actor 101 (comped), Youth Training Program, Prep101
  (internal admin-owned), Gloria Garayua (canceled, preserved), Reader 101, Tinpo Lee (see above): all
  intentionally preserved; no proposed corrections.
- Featured but not Pro/Founding Pro: none.
- Owners with a Stripe customer on a non-paid plan: none.
- `stripe_subscription_id` populated: 0 (migration applied, backfill pending).
- Non-canonical plan labels: 291 (290 `free`, 1 `founding-standard`), unapplied normalization.
- Claimed without owner: none (was Christiansen). Owned but unclaimed: 9 Free listings, the admin
  placeholder account (Actor's Cartel, David Genik, Demo Reels For Actors, Helen Gordon, Loren Chadima,
  SpinLA, Stone Acting Studio, Super Awesome Creators, Virtuous Voices).
- Stripe-verified reconciliation (`--stripe --failed`) still needs the production Stripe key.

-- PROPOSED, NOT APPLIED. Reversible data normalization. Requires approval.
--
-- CANONICAL PLAN LABELS (determined from the application, not guessed):
--   src/lib/schemas.ts           enum: Free | Standard | Pro | Founding Standard | Founding Pro
--   src/lib/billing/webhook-core "Pro" / "Free" (what Stripe fulfillment writes)
--   admin + submit forms         the same five spellings
--   Free listings are written "Free" by admin-create, the CSV uploader, the
--   CRM query (.eq("plan","Free")) and the search "best matches" filter.
--
-- WHAT THIS CHANGES (exact label matches only; nothing is collapsed):
--   plan 'free'              -> 'Free'               (290 rows, all unclaimed Free)
--   plan 'founding-standard' -> 'Founding Standard'  (1 row: the TEST listing)
--   city / state             -> btrim()              (7 rows, see note below)
--
-- WHAT IT DELIBERATELY DOES NOT TOUCH:
--   * 'Founding Pro', 'Founding Standard', 'Standard', 'Pro': distinct tiers stay distinct
--   * the `comped` flag (complimentary memberships are a separate column)
--   * `featured`, `owner_id`, `is_claimed`, any Stripe field, `updated_at`
--     (the listings table has no triggers, so updated_at is not bumped and
--     search recency ordering is unaffected)
--   * profiles.subscription_plan (separate labels, handled separately)
--
-- NOTE ON CITY/STATE: 6 of the 7 listings do not have a whitespace problem,
-- they have corrupted import data (city/state hold description fragments such
-- as "creatives" or "EMDR"). Trimming is harmless but does NOT repair them;
-- they need manual correction. Only Vanie Poyey Photography's "Los Angeles "
-- is a genuine trailing-space case.
--
-- VISIBLE EFFECTS (intended): the 290 listings stop being treated as "paid
-- best matches" on the search page, and they start appearing in the admin CRM
-- list (which filters plan = 'Free').
--
-- ROLLBACK (restores every changed value from the backup table):
--   update public.listings l
--      set plan = b.plan, city = b.city, state = b.state
--     from public.backup_listings_normalization_20261218 b
--    where b.id = l.id;

begin;

create table if not exists public.backup_listings_normalization_20261218 as
select id, listing_name, plan, city, state, now() as backed_up_at
from public.listings
where plan in ('free', 'founding-standard')
   or city <> btrim(city)
   or state <> btrim(state);

alter table public.backup_listings_normalization_20261218 enable row level security;

update public.listings set plan = 'Free' where plan = 'free';
update public.listings set plan = 'Founding Standard' where plan = 'founding-standard';
update public.listings set city = btrim(city) where city is not null and city <> btrim(city);
update public.listings set state = btrim(state) where state is not null and state <> btrim(state);

commit;

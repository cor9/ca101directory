-- PROPOSED, NOT APPLIED. Requires explicit approval before running.
--
-- SECURITY FINDING (membership audit, 2026-12)
--   * bucket `listing-images`: policies let ANY authenticated user UPDATE and
--     DELETE ANY object in the bucket (and upload anywhere). One vendor could
--     delete or replace another vendor's photos.
--   * bucket `category_icons`: a policy lets ANY visitor (role public, i.e.
--     including signed-out users) upload files.
--
-- WHY THIS IS SAFE
--   Listing photos are uploaded only through POST /api/upload, which requires a
--   signed-in user and writes with the SERVICE-ROLE key (bypasses RLS).
--   Ownership of the photos is enforced when the listing is saved
--   (performListingUpdate), so owners manage their own images only through the
--   app. No browser code writes to these two buckets. The only browser-side
--   storage writes are badge application documents (bucket `badge_docs`), which
--   keep their own folder-scoped policies and are NOT touched here.
--
-- WHAT STAYS THE SAME
--   * Public viewing of listing images and category icons (the existing
--     "Public can view ..." SELECT policies are not dropped; both buckets are
--     public).
--   * Every existing image URL keeps working (no objects are moved or changed).
--   * Uploads through the listing editor keep working (server-side).
--
-- WHAT CHANGES
--   * The permissive authenticated INSERT/UPDATE/DELETE policies on
--     listing-images and the public INSERT policy on category_icons are dropped.
--   * Administrators get explicit management policies on both buckets, so
--     legitimate admin access via a signed-in browser session still works.
--     (Admin pages that use the service role are unaffected either way.)
--
-- VERIFY AFTER APPLYING
--   1. Listing editor: upload a photo, save, view it on the public listing.
--   2. As a non-admin signed-in user, a direct storage DELETE/UPDATE on another
--      vendor's object is rejected.
--   3. As a signed-out user, a direct upload to category_icons is rejected.
--   4. select policyname, cmd, roles from pg_policies
--        where schemaname='storage' and tablename='objects' order by 1;
--
-- ROLLBACK (restores the previous, permissive state exactly):
--   create policy "Authenticated users can delete listing images" on storage.objects for delete to authenticated using (bucket_id = 'listing-images');
--   create policy "Authenticated users can update listing images" on storage.objects for update to authenticated using (bucket_id = 'listing-images');
--   create policy "Authenticated users can upload listing images" on storage.objects for insert to authenticated with check (bucket_id = 'listing-images');
--   create policy "Public can upload category icons" on storage.objects for insert to public with check (bucket_id = 'category_icons');
--   drop policy if exists "Admins manage listing images" on storage.objects;
--   drop policy if exists "Admins manage category icons" on storage.objects;

begin;

drop policy if exists "Authenticated users can delete listing images" on storage.objects;
drop policy if exists "Authenticated users can update listing images" on storage.objects;
drop policy if exists "Authenticated users can upload listing images" on storage.objects;
drop policy if exists "Public can upload category icons" on storage.objects;

create policy "Admins manage listing images" on storage.objects
  for all to authenticated
  using (
    bucket_id = 'listing-images'
    and exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'admin'
    )
  )
  with check (
    bucket_id = 'listing-images'
    and exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'admin'
    )
  );

create policy "Admins manage category icons" on storage.objects
  for all to authenticated
  using (
    bucket_id = 'category_icons'
    and exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'admin'
    )
  )
  with check (
    bucket_id = 'category_icons'
    and exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'admin'
    )
  );

commit;

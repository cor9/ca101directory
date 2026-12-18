-- PROPOSED, NOT APPLIED. Requires explicit approval before running.
--
-- Finding (membership audit, 2026-12): the `listing-images` bucket has storage
-- policies that let ANY authenticated user update or delete ANY object in the
-- bucket, and the `category_icons` bucket lets ANY visitor (role public) upload.
--
-- The application never needs these. Listing photos are uploaded only through
-- /api/upload, which runs server-side with the service-role key (bypasses RLS)
-- after checking the user is signed in; ownership is enforced when the listing
-- is saved. The only browser-side storage writes are badge application
-- documents, which have their own folder-scoped `badge_docs` policies and are
-- not touched here. Reads of public listing images stay public.
--
-- Safe to apply: removing these policies cannot break uploads, because uploads
-- do not use them. Verify after applying:
--   1. upload a photo through the listing editor (should still work)
--   2. select policyname from pg_policies where tablename='objects' and schemaname='storage';
--
-- ROLLBACK (recreates the previous, permissive policies exactly):
--   create policy "Authenticated users can delete listing images" on storage.objects for delete to authenticated using (bucket_id = 'listing-images');
--   create policy "Authenticated users can update listing images" on storage.objects for update to authenticated using (bucket_id = 'listing-images');
--   create policy "Authenticated users can upload listing images" on storage.objects for insert to authenticated with check (bucket_id = 'listing-images');
--   create policy "Public can upload category icons" on storage.objects for insert to public with check (bucket_id = 'category_icons');

drop policy if exists "Authenticated users can delete listing images" on storage.objects;
drop policy if exists "Authenticated users can update listing images" on storage.objects;
drop policy if exists "Authenticated users can upload listing images" on storage.objects;
drop policy if exists "Public can upload category icons" on storage.objects;

import assert from "node:assert/strict";
import fs from "node:fs";

/**
 * Static authorization regression test for the storage-hardening migration.
 * (A live RLS test needs a running Postgres; this guards the migration's
 * content so a future edit cannot quietly re-open the hole.)
 */
const sql = fs.readFileSync(
  "supabase/migrations/20261218_harden_listing_images_storage.sql",
  "utf8",
);
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");
const lower = code.toLowerCase();

// 1. The four unsafe policies are dropped
for (const name of [
  "Authenticated users can delete listing images",
  "Authenticated users can update listing images",
  "Authenticated users can upload listing images",
  "Public can upload category icons",
]) {
  assert.ok(
    code.includes(`drop policy if exists "${name}"`),
    `must drop: ${name}`,
  );
}

// 2. Public viewing and other buckets are untouched
assert.ok(
  !/drop policy[^;]*public can view/i.test(code),
  "public read policies must remain",
);
assert.ok(!/badge_docs/i.test(code), "badge_docs policies must not be touched");
assert.ok(!/attachments/i.test(code), "Attachments bucket is out of scope");

// 3. Every policy this migration CREATES is admin-only and bucket-scoped
const creates =
  code.match(/create policy[\s\S]*?;\s*(?=create policy|commit|$)/gi) ?? [];
assert.equal(creates.length, 2, "exactly two admin policies are created");
for (const c of creates) {
  const l = c.toLowerCase();
  assert.ok(l.includes("to authenticated"), "never granted to public/anon");
  assert.ok(!/to\s+(public|anon)/.test(l), "no public/anon grants");
  assert.ok(l.includes("p.role = 'admin'"), "must require the admin role");
  assert.ok(
    /bucket_id = '(listing-images|category_icons)'/.test(l),
    "must be bucket-scoped",
  );
  assert.ok(
    l.includes("using") && l.includes("with check"),
    "both read and write checks",
  );
}

// 4. Runs atomically
assert.ok(lower.includes("begin;") && lower.includes("commit;"));

// 5. Rollback instructions exist for every dropped policy
for (const name of [
  "Authenticated users can delete listing images",
  "Authenticated users can update listing images",
  "Authenticated users can upload listing images",
  "Public can upload category icons",
]) {
  assert.ok(
    sql.includes(`--   create policy "${name}"`),
    `rollback documented: ${name}`,
  );
}

// 6. The application only uploads listing photos server-side (service role),
//    which is what makes dropping the browser-facing policies safe.
const upload = fs.readFileSync("src/app/api/upload/route.ts", "utf8");
assert.ok(upload.includes("auth()") && upload.includes("createServerClient"));

console.log("storage-migration tests passed");

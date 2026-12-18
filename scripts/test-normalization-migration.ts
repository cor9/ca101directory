import assert from "node:assert/strict";
import fs from "node:fs";

/** Static guard: the normalization migration must stay narrow and reversible. */
const sql = fs.readFileSync(
  "supabase/migrations/20261218_normalize_listing_labels.sql",
  "utf8",
);
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

// Backup is created before any update, inside one transaction
const iBackup = code.indexOf(
  "create table if not exists public.backup_listings_normalization_20261218",
);
const iFirstUpdate = code.indexOf("update public.listings");
assert.ok(
  iBackup > -1 && iFirstUpdate > iBackup,
  "backup must precede the first update",
);
assert.ok(/begin;/i.test(code) && /commit;/i.test(code));
assert.ok(
  /enable row level security/i.test(code),
  "backup table must not be publicly readable",
);

// Only exact-match label rewrites; never a tier collapse
const updates = code.match(/update public\.listings set [^;]+;/gi) ?? [];
assert.equal(updates.length, 4);
assert.ok(updates.some((u) => /plan = 'Free' where plan = 'free'/.test(u)));
assert.ok(
  updates.some((u) =>
    /plan = 'Founding Standard' where plan = 'founding-standard'/.test(u),
  ),
);
for (const u of updates) {
  assert.ok(/where/i.test(u), "every update is conditional");
  assert.ok(
    !/like|ilike|~\*?/i.test(u),
    "exact matches only, no pattern rewrites",
  );
  assert.ok(
    !/comped|featured|owner_id|is_claimed|stripe|updated_at/i.test(u),
    `must not touch protected columns: ${u}`,
  );
}
assert.ok(
  !/'Founding Pro'/.test(updates.join(" ")),
  "Founding Pro is never rewritten",
);
assert.ok(!/plan = 'Pro'|plan = 'Standard'/.test(updates.join(" ")));

// Rollback documented and driven by the backup table
assert.ok(/set plan = b\.plan, city = b\.city, state = b\.state/.test(sql));

// Pure mapping used to document before/after; must collapse nothing
const map = (p: string | null) =>
  p === "free" ? "Free" : p === "founding-standard" ? "Founding Standard" : p;
const canonical = new Set([
  "Free",
  "Standard",
  "Pro",
  "Founding Standard",
  "Founding Pro",
]);
for (const p of [
  "Free",
  "Standard",
  "Pro",
  "Founding Standard",
  "Founding Pro",
])
  assert.equal(map(p), p);
assert.equal(map("free"), "Free");
assert.equal(map("founding-standard"), "Founding Standard");
assert.ok(
  canonical.has(map("free") as string) &&
    canonical.has(map("founding-standard") as string),
);

console.log("normalization-migration tests passed");

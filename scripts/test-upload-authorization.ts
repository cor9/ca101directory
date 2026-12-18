/** Regression tests for /api/upload's authorization, validation and rate limit. */
import assert from "node:assert/strict";
import {
  RATE_LIMITS,
  detectImageType,
  processUpload,
  type ListingAccessRow,
  type UploadDeps,
  type UploadRequest,
} from "../src/lib/uploads/upload-core";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const VENDOR_LISTING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLAIMED_LISTING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UNCLAIMED_LISTING = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1,
]);
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
]);
const HTML = new TextEncoder().encode("<script>alert(1)</script>");

const roles: Record<string, string> = {
  [OWNER]: "vendor",
  [OTHER]: "vendor",
  [ADMIN]: "admin",
};
const listings: Record<string, ListingAccessRow> = {
  [VENDOR_LISTING]: { owner_id: OWNER, is_claimed: true },
  [CLAIMED_LISTING]: { owner_id: OTHER, is_claimed: true },
  [UNCLAIMED_LISTING]: { owner_id: null, is_claimed: false },
};

function makeDeps(
  opts: { recent?: number; countFails?: boolean; storeFails?: boolean } = {},
) {
  const stored: string[] = [];
  const deps: UploadDeps = {
    getUserRole: async (id) => roles[id] ?? null,
    getListing: async (id) => listings[id] ?? null,
    userKey: (id) => id.slice(0, 8),
    countRecentUploads: async () => {
      if (opts.countFails) throw new Error("storage down");
      return opts.recent ?? 0;
    },
    store: async (path) => {
      if (opts.storeFails) return { ok: false };
      stored.push(path);
      return { ok: true, url: `https://x/${path}` };
    },
    now: () => 1_800_000_000_000,
    randomId: () => "abc123",
  };
  return { deps, stored };
}

function req(over: Partial<UploadRequest> = {}): UploadRequest {
  return {
    userId: OWNER,
    file: { size: JPEG.length, type: "image/jpeg", name: "a.jpg" },
    bytes: JPEG,
    purpose: "listing",
    listingId: VENDOR_LISTING,
    businessSlug: "gallery",
    ...over,
  };
}

let n = 0;
async function t(name: string, fn: () => Promise<void>) {
  await fn();
  n++;
  console.log(`ok  ${name}`);
}

(async () => {
  await t("signed-out request is rejected 401 and stores nothing", async () => {
    const { deps, stored } = makeDeps();
    const r = await processUpload(deps, req({ userId: null }));
    assert.equal(r.status, 401);
    assert.equal(stored.length, 0);
  });

  await t("owner can upload to their own listing", async () => {
    const { deps, stored } = makeDeps();
    const r = await processUpload(deps, req());
    assert.equal(r.status, 200);
    assert.equal(stored.length, 1);
    assert.match(
      stored[0],
      /^uploads\/11111111\/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-gallery-\d+-abc123\.jpg$/,
    );
  });

  await t(
    "vendor cannot upload to another vendor's listing (403)",
    async () => {
      const { deps, stored } = makeDeps();
      const r = await processUpload(deps, req({ listingId: CLAIMED_LISTING }));
      assert.equal(r.status, 403);
      assert.equal(stored.length, 0);
    },
  );

  await t(
    "admin can upload to any listing (role read from the database)",
    async () => {
      const { deps } = makeDeps();
      const r = await processUpload(
        deps,
        req({ userId: ADMIN, listingId: CLAIMED_LISTING }),
      );
      assert.equal(r.status, 200);
    },
  );

  await t(
    "client cannot claim admin rights (no role in the request is consulted)",
    async () => {
      const { deps } = makeDeps();
      const sneaky = {
        ...req({ listingId: CLAIMED_LISTING }),
        role: "admin",
      } as UploadRequest;
      assert.equal((await processUpload(deps, sneaky)).status, 403);
    },
  );

  await t(
    "signed-in user may fill in an unclaimed listing while claiming it",
    async () => {
      const { deps } = makeDeps();
      assert.equal(
        (
          await processUpload(
            deps,
            req({ listingId: UNCLAIMED_LISTING, userId: OTHER }),
          )
        ).status,
        200,
      );
    },
  );

  await t(
    "listing purpose requires a valid listing id (400) that exists (404)",
    async () => {
      const { deps } = makeDeps();
      assert.equal(
        (await processUpload(deps, req({ listingId: null }))).status,
        400,
      );
      assert.equal(
        (await processUpload(deps, req({ listingId: "../../etc" }))).status,
        400,
      );
      assert.equal(
        (
          await processUpload(
            deps,
            req({ listingId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }),
          )
        ).status,
        404,
      );
    },
  );

  await t("unknown or missing purpose is rejected", async () => {
    const { deps } = makeDeps();
    assert.equal(
      (await processUpload(deps, req({ purpose: "category_icons" }))).status,
      400,
    );
    assert.equal(
      (await processUpload(deps, req({ purpose: null }))).status,
      400,
    );
  });

  await t("new-listing staging works without a listing id", async () => {
    const { deps, stored } = makeDeps();
    const r = await processUpload(
      deps,
      req({ purpose: "new-listing", listingId: null, userId: OTHER }),
    );
    assert.equal(r.status, 200);
    assert.match(stored[0], /^uploads\/22222222\/new-listing-/);
  });

  await t("event uploads are limited to vendors and admins", async () => {
    const { deps } = makeDeps();
    assert.equal(
      (await processUpload(deps, req({ purpose: "event", listingId: null })))
        .status,
      200,
    );
    assert.equal(
      (
        await processUpload(
          deps,
          req({
            purpose: "event",
            listingId: null,
            userId: "99999999-9999-4999-8999-999999999999",
          }),
        )
      ).status,
      403,
    );
  });

  await t(
    "content must really be an image: HTML disguised as jpeg is rejected",
    async () => {
      const { deps, stored } = makeDeps();
      const r = await processUpload(
        deps,
        req({
          bytes: HTML,
          file: { size: HTML.length, type: "image/jpeg", name: "x.jpg" },
        }),
      );
      assert.equal(r.status, 415);
      assert.equal(stored.length, 0);
    },
  );

  await t(
    "extension and stored type follow the real bytes, not the declared type",
    async () => {
      const { deps, stored } = makeDeps();
      const r = await processUpload(
        deps,
        req({
          bytes: PNG,
          file: { size: PNG.length, type: "image/jpeg", name: "x.jpg" },
        }),
      );
      assert.equal(r.status, 200);
      assert.match(stored[0], /\.png$/);
      assert.equal(detectImageType(WEBP)?.ext, "webp");
    },
  );

  await t(
    "oversize (413), empty (400) and non-image types (415) are rejected",
    async () => {
      const { deps } = makeDeps();
      assert.equal(
        (
          await processUpload(
            deps,
            req({
              file: {
                size: 11 * 1024 * 1024,
                type: "image/jpeg",
                name: "a.jpg",
              },
            }),
          )
        ).status,
        413,
      );
      assert.equal(
        (
          await processUpload(
            deps,
            req({
              bytes: new Uint8Array(),
              file: { size: 0, type: "image/jpeg", name: "a.jpg" },
            }),
          )
        ).status,
        400,
      );
      assert.equal(
        (
          await processUpload(
            deps,
            req({ file: { size: 10, type: "application/pdf", name: "a.pdf" } }),
          )
        ).status,
        415,
      );
    },
  );

  await t(
    "filenames cannot inject path segments and never repeat",
    async () => {
      const { deps, stored } = makeDeps();
      await processUpload(
        deps,
        req({ businessSlug: "../../../category_icons/evil" }),
      );
      assert.ok(!stored[0].includes(".."));
      assert.equal(stored[0].split("/").length, 3);
    },
  );

  await t(
    "rate limit: over the per-user limit is 429 with Retry-After",
    async () => {
      const { deps, stored } = makeDeps({ recent: RATE_LIMITS.listing });
      const r = await processUpload(deps, req());
      assert.equal(r.status, 429);
      assert.ok(r.status === 429 && (r.retryAfterSeconds ?? 0) > 0);
      assert.equal(stored.length, 0);
    },
  );

  await t(
    "rate limit: new-listing limit is tighter; admins get a higher one",
    async () => {
      assert.ok(RATE_LIMITS["new-listing"] < RATE_LIMITS.listing);
      const staged = makeDeps({ recent: RATE_LIMITS["new-listing"] });
      assert.equal(
        (
          await processUpload(
            staged.deps,
            req({ purpose: "new-listing", listingId: null }),
          )
        ).status,
        429,
      );
      const admin = makeDeps({ recent: RATE_LIMITS.listing });
      assert.equal(
        (await processUpload(admin.deps, req({ userId: ADMIN }))).status,
        200,
      );
    },
  );

  await t(
    "rate limit store failure fails closed (503), nothing stored",
    async () => {
      const { deps, stored } = makeDeps({ countFails: true });
      assert.equal((await processUpload(deps, req())).status, 503);
      assert.equal(stored.length, 0);
    },
  );

  await t("storage failure is a 500 without leaking details", async () => {
    const { deps } = makeDeps({ storeFails: true });
    const r = await processUpload(deps, req());
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { error: "Upload failed" });
  });

  console.log(`\n${n} passed`);
})();

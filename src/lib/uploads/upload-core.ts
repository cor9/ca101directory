/**
 * Authorization, validation and rate-limit policy for POST /api/upload.
 *
 * All I/O is injected so the policy is unit tested directly (see
 * scripts/test-upload-authorization.ts); the route wires in Supabase.
 *
 * Purposes:
 *  - "listing":     a listing photo. Needs a listing id; allowed for the
 *                   listing's owner, an admin, or (while it is still
 *                   unclaimed) a signed-in user filling it in to claim it -
 *                   the same rule submitToSupabase applies to edits.
 *  - "new-listing": staging a photo for a listing that does not exist yet
 *                   (submit form, admin create). Any signed-in user, with a
 *                   tighter rate limit. The file only becomes part of a
 *                   listing when that listing is saved, which is authorized
 *                   separately.
 *  - "event":       event image; vendors and admins.
 */
import { validateImageUpload } from "@/lib/uploads/image-validation";

export type UploadPurpose = "listing" | "new-listing" | "event";

export const UPLOAD_BUCKET = "listing-images";
export const UPLOAD_PATH_PREFIX = "uploads";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Uploads allowed per user per rolling hour. */
export const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
export const RATE_LIMITS: Record<"admin" | UploadPurpose, number> = {
  admin: 300,
  listing: 60,
  "new-listing": 20,
  event: 20,
};

export type DetectedImage = {
  type: "image/jpeg" | "image/png" | "image/webp" | "image/heic";
  ext: "jpg" | "png" | "webp" | "heic";
};

/** Identify an image from its actual bytes (never trust the declared type). */
export function detectImageType(bytes: Uint8Array): DetectedImage | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return { type: "image/jpeg", ext: "jpg" };
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return { type: "image/png", ext: "png" };
  const ascii = (a: number, n: number) =>
    String.fromCharCode(...Array.from(bytes.slice(a, a + n)));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP")
    return { type: "image/webp", ext: "webp" };
  if (bytes.length >= 12 && ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    if (
      [
        "heic",
        "heix",
        "hevc",
        "hevx",
        "heim",
        "heis",
        "mif1",
        "msf1",
        "heif",
      ].includes(brand)
    )
      return { type: "image/heic", ext: "heic" };
  }
  return null;
}

export type ListingAccessRow = {
  owner_id: string | null;
  is_claimed: boolean | null;
} | null;

export interface UploadDeps {
  /** Role for this user from the database (trusted), not from the request. */
  getUserRole(userId: string): Promise<string | null>;
  getListing(listingId: string): Promise<ListingAccessRow>;
  /** Uploads by this user key since `sinceMs`, capped at `limit + 1`. */
  countRecentUploads(
    userKey: string,
    sinceMs: number,
    limit: number,
  ): Promise<number>;
  userKey(userId: string): string;
  store(
    path: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<{ ok: true; url: string } | { ok: false }>;
  now(): number;
  randomId(): string;
}

export type UploadRequest = {
  userId: string | null;
  file: { size: number; type: string; name: string } | null;
  bytes: Uint8Array | null;
  purpose: string | null;
  listingId: string | null;
  businessSlug: string | null;
};

export type UploadResponse =
  | { status: 200; body: { success: true; url: string; fileName: string } }
  | {
      status: 400 | 401 | 403 | 404 | 413 | 415 | 429 | 500 | 503;
      body: { error: string };
      retryAfterSeconds?: number;
    };

const fail = (
  status: Exclude<UploadResponse["status"], 200>,
  error: string,
  retryAfterSeconds?: number,
): UploadResponse => ({ status, body: { error }, retryAfterSeconds });

export function safeSlug(value: string | null, fallback: string): string {
  return (
    String(value || fallback)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || fallback
  );
}

export async function processUpload(
  deps: UploadDeps,
  req: UploadRequest,
): Promise<UploadResponse> {
  if (!req.userId) return fail(401, "Unauthorized");

  if (!req.file || !req.bytes) return fail(400, "No file provided");
  if (
    req.purpose !== "listing" &&
    req.purpose !== "new-listing" &&
    req.purpose !== "event"
  ) {
    return fail(400, "Invalid upload purpose");
  }
  const purpose: UploadPurpose = req.purpose;

  const role = await deps.getUserRole(req.userId);
  const isAdmin = role === "admin";

  // Authorization before any file work or storage access.
  let target = purpose === "listing" ? "" : purpose;
  if (purpose === "listing") {
    if (!req.listingId || !UUID.test(req.listingId)) {
      return fail(400, "A valid listing id is required");
    }
    const listing = await deps.getListing(req.listingId);
    if (!listing) return fail(404, "Listing not found");
    const owns = listing.owner_id === req.userId;
    const claimable = listing.owner_id === null && !listing.is_claimed;
    if (!isAdmin && !owns && !claimable) {
      return fail(403, "You do not have permission to upload to this listing");
    }
    target = req.listingId;
  } else if (purpose === "event") {
    if (!isAdmin && role !== "vendor") {
      return fail(403, "You do not have permission to upload event images");
    }
  }

  // File validation: declared metadata, then the real bytes.
  if (req.file.size === 0 || req.bytes.length === 0) {
    return fail(400, "The file is empty");
  }
  const meta = validateImageUpload(req.file);
  if (meta.valid === false) {
    return meta.reason === "too_large"
      ? fail(
          413,
          "File too large. Max 10MB. Consider resizing to under 2000px.",
        )
      : fail(415, "Only JPEG, PNG, WebP, and HEIC images are allowed");
  }
  if (req.bytes.length > 10 * 1024 * 1024) {
    return fail(413, "File too large. Max 10MB.");
  }
  const detected = detectImageType(req.bytes);
  if (!detected) {
    return fail(415, "The file is not a valid JPEG, PNG, WebP, or HEIC image");
  }

  // Rate limit (state lives in storage, so it holds across serverless instances).
  const key = deps.userKey(req.userId);
  const limit = isAdmin ? RATE_LIMITS.admin : RATE_LIMITS[purpose];
  const since = deps.now() - RATE_LIMIT_WINDOW_MS;
  let recent: number;
  try {
    recent = await deps.countRecentUploads(key, since, limit);
  } catch {
    return fail(503, "Upload temporarily unavailable. Please try again.");
  }
  if (recent >= limit) {
    return fail(
      429,
      "Too many uploads. Please wait a while and try again.",
      600,
    );
  }

  // Unique, unguessable, never-overwriting path under the approved prefix.
  const slug = safeSlug(req.businessSlug, "image");
  const path = `${UPLOAD_PATH_PREFIX}/${key}/${target}-${slug}-${deps.now()}-${deps.randomId()}.${detected.ext}`;
  const stored = await deps.store(path, req.bytes, detected.type);
  if (!stored.ok) return fail(500, "Upload failed");
  return {
    status: 200,
    body: { success: true, url: stored.url, fileName: path },
  };
}

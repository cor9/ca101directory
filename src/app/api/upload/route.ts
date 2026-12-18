import { auth } from "@/auth";
import { createServerClient } from "@/lib/supabase";
import {
  UPLOAD_BUCKET,
  UPLOAD_PATH_PREFIX,
  processUpload,
  type UploadDeps,
} from "@/lib/uploads/upload-core";
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";

// Use Node.js runtime for broader compatibility with Storage upload
export const runtime = "nodejs";

function buildDeps(): UploadDeps {
  const supabase = createServerClient();
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || "";
  return {
    async getUserRole(userId) {
      // Trusted lookup: never rely on a role value supplied by the client.
      const { data } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", userId)
        .maybeSingle();
      return (data?.role as string | undefined) ?? null;
    },
    async getListing(listingId) {
      const { data } = await supabase
        .from("listings")
        .select("owner_id, is_claimed")
        .eq("id", listingId)
        .maybeSingle();
      return data ?? null;
    },
    userKey(userId) {
      // Stable pseudonym so storage paths do not expose account ids.
      return secret
        ? createHmac("sha256", secret).update(userId).digest("hex").slice(0, 16)
        : createHash("sha256").update(userId).digest("hex").slice(0, 16);
    },
    async countRecentUploads(userKey, sinceMs, limit) {
      // The rate-limit state is the uploads themselves (stored under a
      // per-user prefix), so it is shared by every serverless instance and
      // needs no extra table.
      const { data, error } = await supabase.storage
        .from(UPLOAD_BUCKET)
        .list(`${UPLOAD_PATH_PREFIX}/${userKey}`, {
          limit: limit + 1,
          sortBy: { column: "created_at", order: "desc" },
        });
      if (error) throw error;
      return (data ?? []).filter((o) => {
        const created = o.created_at ? Date.parse(o.created_at) : Number.NaN;
        return Number.isFinite(created) ? created >= sinceMs : true;
      }).length;
    },
    async store(path, bytes, contentType) {
      const { data, error } = await supabase.storage
        .from(UPLOAD_BUCKET)
        .upload(path, bytes, {
          cacheControl: "3600",
          upsert: false, // never overwrite an existing object
          contentType,
        });
      if (error || !data) {
        console.error("Supabase upload error:", error);
        return { ok: false as const };
      }
      const { data: urlData } = supabase.storage
        .from(UPLOAD_BUCKET)
        .getPublicUrl(data.path);
      return { ok: true as const, url: urlData.publicUrl };
    },
    now: () => Date.now(),
    randomId: () => randomBytes(6).toString("hex"),
  };
}

export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    const userId = session?.user?.id ?? null;
    if (!userId) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const formData = await req.formData();
    const file = formData.get("file");
    const text = (k: string) => {
      const v = formData.get(k);
      return typeof v === "string" ? v : null;
    };

    const isFile = file instanceof File;
    const bytes = isFile ? new Uint8Array(await file.arrayBuffer()) : null;

    const result = await processUpload(buildDeps(), {
      userId,
      file: isFile
        ? { size: file.size, type: file.type, name: file.name }
        : null,
      bytes,
      purpose: text("purpose"),
      listingId: text("listingId"),
      businessSlug: text("businessSlug"),
    });

    if (result.status !== 200) {
      return Response.json(result.body, {
        status: result.status,
        headers: result.retryAfterSeconds
          ? { "Retry-After": String(result.retryAfterSeconds) }
          : undefined,
      });
    }
    return Response.json(result.body);
  } catch (error) {
    console.error("Upload error:", error);
    return Response.json({ error: "Upload failed" }, { status: 500 });
  }
}

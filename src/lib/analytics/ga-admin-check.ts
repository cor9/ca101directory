import crypto from "node:crypto";

/**
 * Confirms which GA4 measurement ID(s) belong to a property by listing the
 * property's web data streams via the Analytics Admin API. Read-only.
 * Uses the existing service account; credentials are never logged or returned.
 */

export interface MeasurementCheck {
  status: "confirmed" | "mismatch" | "forbidden" | "error";
  propertyId: string;
  expectedMeasurementId: string;
  streams: Array<{ measurementId: string; defaultUri: string; displayName: string }>;
  detail: string;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

async function accessToken(email: string, privateKey: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(
    JSON.stringify({
      iss: email,
      scope: "https://www.googleapis.com/auth/analytics.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 600,
    }),
  )}`;
  const sig = crypto
    .createSign("RSA-SHA256")
    .update(unsigned)
    .sign(privateKey.replace(/\\n/g, "\n"));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${b64url(sig)}`,
    }),
  });
  if (!res.ok) throw new Error(`token exchange failed (${res.status})`);
  return ((await res.json()) as { access_token: string }).access_token;
}

export async function checkMeasurementId(opts: {
  propertyId: string;
  measurementId: string;
  clientEmail: string;
  privateKey: string;
}): Promise<MeasurementCheck> {
  const base = {
    propertyId: opts.propertyId,
    expectedMeasurementId: opts.measurementId,
    streams: [] as MeasurementCheck["streams"],
  };
  try {
    const token = await accessToken(opts.clientEmail, opts.privateKey);
    const res = await fetch(
      `https://analyticsadmin.googleapis.com/v1beta/properties/${encodeURIComponent(opts.propertyId)}/dataStreams`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    if (res.status === 403 || res.status === 401) {
      return {
        ...base,
        status: "forbidden",
        detail:
          "The service account cannot read this property's configuration (Admin API returned " +
          `${res.status}). Confirm in GA Admin > Data streams instead.`,
      };
    }
    if (!res.ok) {
      return { ...base, status: "error", detail: `Admin API returned ${res.status}.` };
    }
    const json = (await res.json()) as {
      dataStreams?: Array<{
        displayName?: string;
        webStreamData?: { measurementId?: string; defaultUri?: string };
      }>;
    };
    const streams = (json.dataStreams ?? [])
      .filter((s) => s.webStreamData?.measurementId)
      .map((s) => ({
        measurementId: s.webStreamData?.measurementId as string,
        defaultUri: s.webStreamData?.defaultUri ?? "",
        displayName: s.displayName ?? "",
      }));
    const match = streams.some((s) => s.measurementId === opts.measurementId);
    return {
      ...base,
      streams,
      status: match ? "confirmed" : "mismatch",
      detail: match
        ? `Measurement ID ${opts.measurementId} belongs to property ${opts.propertyId}.`
        : `Property ${opts.propertyId} has ${streams.length} web stream(s); none use ${opts.measurementId}.`,
    };
  } catch (e) {
    return {
      ...base,
      status: "error",
      detail: `Check failed: ${e instanceof Error ? e.message.slice(0, 160) : "unknown error"}`,
    };
  }
}

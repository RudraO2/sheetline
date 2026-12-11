// Supabase Storage signed URLs carry a fresh token in every API answer. Pages that poll (the job page every 8 s, the desk)
// would change every image URL on each poll, so the browser starts the download again; a 2400 px render on a slow
// connection then never finishes, and on a fast one it flickers. This keeps the first URL issued for each stored object
// and reuses it until it is close to expiry.
const SIGNED = /\/storage\/v1\/object\/sign\//;
/** Swap to the newer URL when the kept one has less than this left. */
const MARGIN_MS = 5 * 60 * 1000;
/** Used when the token's expiry cannot be read (the server signs for one hour). */
const FALLBACK_KEEP_MS = 40 * 60 * 1000;

const kept = new Map<string, { url: string; expiresAt: number }>();

function expiryOf(url: string, now: number): number {
  try {
    const token = new URL(url, "http://x").searchParams.get("token");
    const payload = token?.split(".")[1];
    if (payload) {
      const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown };
      if (typeof json.exp === "number") return json.exp * 1000;
    }
  } catch {
    // not a JWT we can read: use the fallback below
  }
  return now + FALLBACK_KEEP_MS;
}

function stable(url: string): string {
  const key = url.split("?")[0];
  const now = Date.now();
  const hit = kept.get(key);
  if (hit && hit.expiresAt - now > MARGIN_MS) return hit.url;
  kept.set(key, { url, expiresAt: expiryOf(url, now) });
  return url;
}

/** Returns the value with every signed Storage URL replaced by the one first seen for the same object (deep copy). */
export function stabilizeSignedUrls<T>(value: T): T {
  if (typeof value === "string") return (SIGNED.test(value) ? stable(value) : value) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => stabilizeSignedUrls(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = stabilizeSignedUrls(v);
    return out as T;
  }
  return value;
}

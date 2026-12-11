// Small pure helpers shared by the core API modules. Owner: Data.

/** An error with an HTTP status. Route handlers turn it into { ok: false, error, ...extra }. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const notFound = (what = "That item") => new HttpError(404, `${what} was not found.`, { code: "not_found" });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (s: string) => UUID_RE.test(s);

/** Message of an unknown error, trimmed, for storing next to a failed Stripe or AI call. Never includes keys. */
export function errorText(err: unknown) {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";
  return msg.replace(/(sk|rk|pk|whsec)_(test|live)_[A-Za-z0-9]+/g, "[redacted]").slice(0, 500);
}

/** Resolves with the promise, or rejects after ms with a timeout error. */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} took longer than ${Math.round(ms / 1000)} s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** Safe file name for storage paths: letters, digits, dot, dash, underscore. */
export function safeFileName(name: string, fallback = "file") {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^[-.]+/, "").slice(-120);
  return cleaned || fallback;
}

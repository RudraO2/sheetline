// Route handler helpers: JSON responses, body validation, error handling. Owner: Data. Server only.
// Every route returns { ok: true, ...data } or { ok: false, error, code? } with a proper status.
import "server-only";
import { connection, type NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { HttpError, isUuid, notFound } from "./util";
import { currentWorkspaceId } from "../session";
import { requireWorkspace } from "../db/workspaces";

export const ok = (data: Record<string, unknown> = {}, status = 200) =>
  Response.json({ ok: true, ...data }, { status, headers: { "Cache-Control": "no-store" } });

export const fail = (status: number, error: string, extra: Record<string, unknown> = {}) =>
  Response.json({ ok: false, error, ...extra }, { status, headers: { "Cache-Control": "no-store" } });

/** Read and validate a JSON body. 400 with a readable message on bad input, 413 when too large. */
export async function readJson<T extends z.ZodType>(req: Request, schema: T, maxBytes = 1_000_000): Promise<z.infer<T>> {
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new HttpError(413, `Request body is too large (limit ${Math.round(maxBytes / 1_000_000)} MB).`, { code: "too_large" });
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, `Request body is too large (limit ${Math.round(maxBytes / 1_000_000)} MB).`, { code: "too_large" });
  let raw: unknown = {};
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new HttpError(400, "Request body is not valid JSON.", { code: "bad_json" });
    }
  }
  return parseWith(schema, raw);
}

export function parseWith<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
    throw new HttpError(400, `Invalid request. ${issues.join("; ")}`, { code: "invalid", issues: parsed.error.issues.slice(0, 20) });
  }
  return parsed.data;
}

export type IdContext = { params: Promise<{ id: string }> };

/** Route param id, checked to be a uuid (so a bad id is a 404, not a database error). */
export async function idParam(ctx: IdContext, what = "That item") {
  const { id } = await ctx.params;
  if (!isUuid(id)) throw notFound(what);
  return id;
}

/**
 * Wraps a route handler: waits for the real request (never prerendered with Cache Components on),
 * turns HttpError into JSON, rethrows Next.js control-flow errors, and hides unexpected errors.
 */
export function route<C>(fn: (req: NextRequest, ctx: C) => Promise<Response>) {
  return async (req: NextRequest, ctx: C): Promise<Response> => {
    await connection();
    try {
      return await fn(req, ctx);
    } catch (err) {
      unstable_rethrow(err);
      if (err instanceof HttpError) return fail(err.status, err.message, err.extra);
      console.error(`[api] ${req.method} ${req.nextUrl.pathname} failed:`, err instanceof Error ? err.message : err);
      return fail(500, "Something went wrong on our side. Try again in a moment.", { code: "server_error" });
    }
  };
}

export { HttpError, notFound, errorText, withTimeout, isUuid } from "./util";

/** The current visitor's workspace row, or 401 { code: "no_session" }. */
export async function sessionWorkspace() {
  return requireWorkspace(await currentWorkspaceId());
}

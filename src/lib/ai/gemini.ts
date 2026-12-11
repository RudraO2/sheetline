// Gemini helper: one structured-JSON call with a time box, model fallback and a short pause after quota errors.
// Owner: Engine. Server only (reads GEMINI_API_KEY).
//
// Rules this file enforces for every AI call in the app:
// - At most 3 attempts per call (the first try plus 2 retries): first model, then the other model, then the first
//   again only after a short outage (503 or a timeout) and only when there is time left.
// - Hedging (opt-in per call): when the first model has not answered after `hedgeAfterMs`, the other model is asked
//   too and the first good answer wins (the slower request is aborted). Used where latency matters (Data waits
//   40-60 s); it costs one extra request only when the first model is slow.
// - Each attempt is time-boxed (default 25 s) and the whole call has a deadline, so a route never hangs.
// - After a 429 (quota) a model is paused for a while (until the retry delay Google sends, or 15 min for a daily
//   quota), so a burst of requests does not burn the free-tier quota on calls that will fail anyway.
// - The answer must be JSON that matches the zod parser, or the attempt counts as failed.
// - Errors never include the API key.
//
// Scripts can set AI_CACHE_DIR to keep answers on disk while developing (same request -> no new model call).
// The server never sets it (Vercel's file system is read-only outside /tmp).
import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GoogleGenAI, ThinkingLevel, type Part } from "@google/genai";

export const PRIMARY_MODEL = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash";
export const FALLBACK_MODEL = process.env.GEMINI_MODEL_FALLBACK?.trim() || "gemini-3.5-flash-lite";

export type AiErrorKind = "no_key" | "quota" | "unavailable" | "timeout" | "bad_output" | "rejected" | "no_time";

/** Thrown when the model gave nothing usable. Callers catch it and use the Engine heuristics instead. */
export class AiError extends Error {
  constructor(
    public kind: AiErrorKind,
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = "AiError";
  }
}

export type JsonRequest<T> = {
  /** Short name for logs and the disk cache, e.g. "sheet-index". */
  label: string;
  system: string;
  parts: Part[];
  /** JSON Schema for the answer (Gemini responseJsonSchema). Keep it simple: objects, arrays, strings, numbers, enums. */
  schema: Record<string, unknown>;
  /** Validates and converts the parsed JSON. Throw to reject the answer. */
  parse: (raw: unknown) => T;
  /** Per attempt. Default 25 s. */
  timeoutMs?: number;
  /** Absolute time (ms since epoch) after which no new attempt starts. Default: now + 2 x timeout. */
  deadline?: number;
  maxOutputTokens?: number;
  thinking?: "minimal" | "low" | "medium";
  /** Which model goes first. Default "primary" (gemini-3.5-flash); "fallback" puts the faster lite model first. */
  prefer?: "primary" | "fallback";
  /** Ask the other model in parallel when the first has not answered after this many ms. */
  hedgeAfterMs?: number;
};

export type JsonResult<T> = { data: T; model: string; ms: number; attempts: number; cached: boolean };

let client: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new AiError("no_key", "GEMINI_API_KEY is not set, so the AI step was skipped.");
  if (!client) client = new GoogleGenAI({ apiKey: key });
  return client;
}

/** True when a key is configured (does not check that it works). */
export function aiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

// ---------- pauses after errors (per server instance) ----------

const pausedUntil = new Map<string, number>();

function pause(model: string, ms: number) {
  const until = Date.now() + ms;
  if ((pausedUntil.get(model) ?? 0) < until) pausedUntil.set(model, until);
}

function pausedFor(model: string): number {
  return Math.max(0, (pausedUntil.get(model) ?? 0) - Date.now());
}

// ---------- error handling ----------

/** Removes anything that looks like a Google API key or a key query parameter. */
export function redact(s: string): string {
  return s.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key]").replace(/([?&]key=)[^&\s"]+/gi, "$1[key]");
}

function retryDelayMs(message: string): number | null {
  const m = message.match(/retry(?:Delay| in)["':\s]*([\d.]+)\s*s/i);
  return m ? Math.min(120_000, Math.round(parseFloat(m[1]) * 1000)) : null;
}

function classify(err: unknown, model: string): AiError {
  if (err instanceof AiError) return err;
  const e = err as { status?: number; code?: number; name?: string; message?: string };
  const status = typeof e?.status === "number" ? e.status : typeof e?.code === "number" ? e.code : undefined;
  const raw = redact(String(e?.message ?? err ?? "unknown error"));
  const short = raw.replace(/\s+/g, " ").slice(0, 240);
  if (e?.name === "AbortError" || /aborted|timed? ?out/i.test(raw)) return new AiError("timeout", "no answer in time", status);
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    const daily = /per ?day|PerDay|daily/i.test(raw);
    pause(model, daily ? 15 * 60_000 : retryDelayMs(raw) ?? 30_000);
    return new AiError("quota", daily ? "daily free-tier quota reached" : "rate limit reached (429)", 429);
  }
  if (status === 404) {
    pause(model, 60 * 60_000);
    return new AiError("rejected", `model ${model} is not available (404)`, 404);
  }
  if (status === 401 || status === 403) return new AiError("no_key", `the API key was refused (${status})`, status);
  if (status && status >= 500) {
    pause(model, 5_000);
    return new AiError("unavailable", `the model is busy or down (${status})`, status);
  }
  if (status === 400) return new AiError("rejected", `request rejected (400): ${short}`, 400);
  return new AiError("unavailable", short || "unknown error", status);
}

// ---------- disk cache (scripts only) ----------

function cacheKey(req: JsonRequest<unknown>): string {
  const h = createHash("sha256");
  h.update(req.label).update("\0").update(req.system).update("\0").update(JSON.stringify(req.schema));
  for (const p of req.parts) {
    if (p.text) h.update("\0t").update(p.text);
    else if (p.inlineData?.data) h.update("\0i").update(createHash("sha256").update(p.inlineData.data).digest("hex"));
  }
  return `${req.label}-${h.digest("hex").slice(0, 24)}`;
}

async function cacheRead(key: string): Promise<{ model: string; data: unknown } | null> {
  const dir = process.env.AI_CACHE_DIR;
  if (!dir) return null;
  try {
    return JSON.parse(await readFile(path.join(dir, `${key}.json`), "utf8"));
  } catch {
    return null;
  }
}

async function cacheWrite(key: string, model: string, data: unknown) {
  const dir = process.env.AI_CACHE_DIR;
  if (!dir) return;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${key}.json`), JSON.stringify({ model, at: new Date().toISOString(), data }, null, 1));
  } catch {
    // A cache write failure never fails the call.
  }
}

// ---------- the call ----------

async function attempt<T>(model: string, req: JsonRequest<T>, timeoutMs: number, outer?: AbortSignal): Promise<{ raw: unknown; data: T }> {
  const ctrl = new AbortController();
  if (outer?.aborted) throw new AiError("timeout", "cancelled");
  outer?.addEventListener("abort", () => ctrl.abort(), { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new AiError("timeout", `no answer within ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
  });
  try {
    const res = await Promise.race([
      getClient().models.generateContent({
        model,
        contents: [{ role: "user", parts: req.parts }],
        config: {
          systemInstruction: req.system,
          responseMimeType: "application/json",
          responseJsonSchema: req.schema,
          maxOutputTokens: req.maxOutputTokens ?? 8192,
          // Same input, same answer where the API allows it (best effort). Temperature stays at the default:
          // Google advises against lowering it for Gemini 3 models (it can cause looping).
          seed: 3843,
          thinkingConfig: {
            thinkingLevel: req.thinking === "minimal" ? ThinkingLevel.MINIMAL : req.thinking === "medium" ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
          },
          abortSignal: ctrl.signal,
          httpOptions: { timeout: timeoutMs },
        },
      }),
      timeout,
    ]);
    const text = res.text ?? "";
    if (!text.trim()) {
      const reason = res.candidates?.[0]?.finishReason ?? res.promptFeedback?.blockReason ?? "no reason given";
      throw new AiError("bad_output", `empty answer (${reason})`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new AiError("bad_output", "the answer was not valid JSON");
    }
    try {
      return { raw, data: req.parse(raw) };
    } catch (e) {
      throw new AiError("bad_output", `the answer did not match the expected shape (${String((e as Error)?.message ?? e).slice(0, 160)})`);
    }
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Runs one structured-JSON request. Returns the parsed answer, or throws AiError after at most 3 attempts.
 */
export async function generateJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
  const started = Date.now();
  const perAttempt = req.timeoutMs ?? 25_000;
  const deadline = req.deadline ?? started + 2 * perAttempt + 2_000;
  const key = cacheKey(req as JsonRequest<unknown>);
  const hit = await cacheRead(key);
  if (hit) {
    try {
      return { data: req.parse(hit.data), model: hit.model, ms: 0, attempts: 0, cached: true };
    } catch {
      // stale cache entry with an old shape: ask again
    }
  }
  getClient(); // throws no_key before any attempt
  const first = req.prefer === "fallback" ? FALLBACK_MODEL : PRIMARY_MODEL;
  const other = first === PRIMARY_MODEL ? FALLBACK_MODEL : PRIMARY_MODEL;
  const notes: string[] = [];
  let last: AiError | null = null;
  let attempts = 0;
  const cancel = new AbortController();

  const run = async (model: string): Promise<{ raw: unknown; data: T; model: string }> => {
    const wait = pausedFor(model);
    if (wait > 0) {
      // A short pause (after a 503) is worth waiting out; a long one (quota) is not.
      if (wait <= 6_000 && deadline - Date.now() - wait > 8_000) await sleep(wait);
      else throw new AiError("unavailable", `paused for ${Math.ceil(wait / 1000)} s after an earlier error`);
    }
    const left = deadline - Date.now();
    if (left < 5_000) throw new AiError("no_time", "out of time");
    attempts++;
    const t0 = Date.now();
    try {
      const r = await attempt(model, req, Math.min(perAttempt, left), cancel.signal);
      console.info(`[ai] ${req.label} ok on ${model} in ${Date.now() - t0} ms (attempt ${attempts})`);
      return { ...r, model };
    } catch (err) {
      const e = classify(err, model);
      if (!cancel.signal.aborted) console.warn(`[ai] ${req.label} failed on ${model} after ${Date.now() - t0} ms: ${e.message}`);
      throw e;
    }
  };
  const tryModel = (model: string) =>
    run(model).catch((e: unknown) => {
      last = e instanceof AiError ? e : classify(e, model);
      notes.push(`${model}: ${last.message}`);
      throw last;
    });
  const done = async (r: { raw: unknown; data: T; model: string }): Promise<JsonResult<T>> => {
    cancel.abort(); // stop a slower hedged request
    await cacheWrite(key, r.model, r.raw);
    return { data: r.data, model: r.model, ms: Date.now() - started, attempts, cached: false };
  };

  if (req.hedgeAfterMs && first !== other) {
    const a = tryModel(first);
    const aDone = a.then(
      () => "a" as const,
      () => "a" as const,
    );
    const which = await Promise.race([aDone, sleep(req.hedgeAfterMs).then(() => "t" as const)]);
    if (which === "a") {
      try {
        return await done(await a);
      } catch {
        // first model failed fast: fall through to the other one
      }
      if ((last as AiError | null)?.kind !== "no_key") {
        try {
          return await done(await tryModel(other));
        } catch {
          // both failed
        }
      }
    } else {
      try {
        return await done(await Promise.any([a, tryModel(other)]));
      } catch {
        // both failed
      }
    }
  } else {
    for (const model of first === other ? [first] : [first, other]) {
      try {
        return await done(await tryModel(model));
      } catch {
        if ((last as AiError | null)?.kind === "no_key") break;
      }
    }
  }
  // Third try on the first model, only after a short outage and with time left.
  const lastErr = last as AiError | null;
  if (attempts < 3 && lastErr && (lastErr.kind === "unavailable" || lastErr.kind === "timeout") && deadline - Date.now() > 10_000) {
    try {
      return await done(await tryModel(first));
    } catch {
      // give up below
    }
  }
  const kind = (last as AiError | null)?.kind ?? "unavailable";
  throw new AiError(kind, `AI ${req.label} unavailable: ${[...new Set(notes)].join("; ") || "no model could be tried"}`, (last as AiError | null)?.status);
}

/** Text part. */
export const text = (s: string): Part => ({ text: s });

/** Inline PNG part from base64 (no data: prefix). */
export const png = (base64: string): Part => ({ inlineData: { mimeType: "image/png", data: base64 } });

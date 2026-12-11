// Storage helpers: batch signed URLs, downloads, and path ownership checks. Owner: Data. Server only.
import "server-only";
import { db } from "./client";
import { HttpError } from "../domain/util";
import { SAMPLE_PATH_RE } from "../domain/schemas";

export type Bucket = "plans" | "renders";
const URL_TTL = 60 * 60; // 1 hour

/** Signed URLs for many paths in one call. Missing or failed paths map to nothing. */
export async function signPaths(bucket: Bucket, paths: (string | null | undefined)[], expiresIn = URL_TTL): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter((p): p is string => !!p && !p.startsWith("sample:")))];
  const out = new Map<string, string>();
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const { data, error } = await db().storage.from(bucket).createSignedUrls(chunk, expiresIn);
    if (error || !data) continue;
    for (const d of data) if (d.path && d.signedUrl && !d.error) out.set(d.path, d.signedUrl);
  }
  return out;
}

/** URL a browser can load a plan set PDF from: the public sample file or a signed URL. */
export async function planFileUrl(path: string | null): Promise<string | null> {
  if (!path) return null;
  if (path.startsWith("sample:")) return SAMPLE_PATH_RE.test(path) ? `/samples/${path.slice("sample:".length)}` : null;
  return (await signPaths("plans", [path])).get(path) ?? null;
}

export async function downloadText(bucket: Bucket, path: string): Promise<string> {
  const { data, error } = await db().storage.from(bucket).download(path);
  if (error || !data) throw new HttpError(400, `Could not read the uploaded file (${path.split("/").pop()}). Upload it again.`, { code: "upload_missing" });
  return data.text();
}

export async function downloadBase64(bucket: Bucket, path: string | null | undefined): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await db().storage.from(bucket).download(path);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer()).toString("base64");
}

/** Paths a workspace may register: everything it uploaded lives under {workspaceId}/{jobId}/. */
export function assertOwnPath(path: string, workspaceId: string, jobId: string, what = "file") {
  if (!path.startsWith(`${workspaceId}/${jobId}/`) || path.includes("..")) {
    throw new HttpError(403, `That ${what} does not belong to this job. Upload it again from this job.`, { code: "foreign_path" });
  }
}

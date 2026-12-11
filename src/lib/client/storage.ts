"use client";
// Browser uploads go straight to Supabase Storage with a signed upload URL from POST /api/uploads/sign.
// File bytes never pass through our API (Vercel caps request bodies at 4.5 MB).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { signUpload, type UploadKind } from "./api";

let client: SupabaseClient | null = null;

function supabase(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Storage is not configured (NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY).");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  return client;
}

/** ".../storage/v1/object/upload/sign/<bucket>/<path>?token=..." → "<bucket>" */
export function bucketFromSignedUrl(signedUrl: string): string | null {
  const m = signedUrl.match(/\/object\/upload\/sign\/([^/?]+)\//);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Names safe for storage paths: "AE101 rev 1.png" → "AE101-rev-1.png". */
export const safeName = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 120) || "file";

/** Gets a signed URL for this job and uploads the bytes. Returns the storage path to register with the API. */
export async function uploadToStorage(input: {
  jobId: string;
  kind: UploadKind;
  fileName: string;
  body: Blob;
  contentType: string;
  sheetId?: string;
}): Promise<string> {
  const sign = await signUpload({ jobId: input.jobId, fileName: safeName(input.fileName), kind: input.kind, sheetId: input.sheetId });
  const bucket = sign.bucket ?? bucketFromSignedUrl(sign.signedUrl);
  if (!bucket) throw new Error("The upload URL did not name a storage bucket.");
  const { error } = await supabase()
    .storage.from(bucket)
    .uploadToSignedUrl(sign.path, sign.token, input.body, { contentType: input.contentType, upsert: true });
  if (error) throw new Error(`Upload of ${input.fileName} failed: ${error.message}`);
  return sign.path;
}

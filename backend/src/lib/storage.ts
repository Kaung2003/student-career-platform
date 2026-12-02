import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { randomUUID } from "crypto";
import type { Readable } from "stream";

/**
 * Files live in a PRIVATE bucket (Cloudflare R2, or any S3-compatible store). Nobody reads the bucket
 * directly: every download goes through GET /api/files/..., which checks who is asking first.
 *
 * Object keys are `<kind>/<userId>/<uuid>`, so the owner and the kind of file are known from the key alone.
 */
export const FILE_KINDS = ["resume", "transcript", "project-image"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

const KEY_PATTERN = /^(resume|transcript|project-image)\/([a-z0-9]{8,40})\/([0-9a-f-]{36})$/;

export function parseFileKey(key: string): { kind: FileKind; userId: string } | null {
  const match = KEY_PATTERN.exec(key);
  return match ? { kind: match[1] as FileKind, userId: match[2]! } : null;
}

/** R2_PUBLIC_URL is no longer needed: the bucket should not be public at all. */
export function isStorageConfigured(): boolean {
  return Boolean(
    (process.env["R2_ACCOUNT_ID"] || process.env["R2_ENDPOINT"]) &&
      process.env["R2_ACCESS_KEY_ID"] &&
      process.env["R2_SECRET_ACCESS_KEY"] &&
      process.env["R2_BUCKET_NAME"],
  );
}

let client: S3Client | null = null;

function getClient(): S3Client {
  if (!client) {
    client = new S3Client({
      region: "auto",
      // R2_ENDPOINT points at another S3-compatible store (e.g. MinIO in CI); otherwise Cloudflare R2.
      endpoint: process.env["R2_ENDPOINT"] || `https://${process.env["R2_ACCOUNT_ID"]}.r2.cloudflarestorage.com`,
      forcePathStyle: Boolean(process.env["R2_ENDPOINT"]),
      credentials: {
        accessKeyId: process.env["R2_ACCESS_KEY_ID"]!,
        secretAccessKey: process.env["R2_SECRET_ACCESS_KEY"]!,
      },
      // Only send checksums S3 strictly requires: S3-compatible stores don't all accept the newer defaults.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }
  return client;
}

const bucket = () => process.env["R2_BUCKET_NAME"]!;

/** Stores a file and returns its key. */
export async function putFile(kind: FileKind, userId: string, buffer: Buffer, contentType: string): Promise<string> {
  const key = `${kind}/${userId}/${randomUUID()}`;
  await getClient().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: buffer, ContentType: contentType }));
  return key;
}

/** The file's bytes as a stream, or null if it doesn't exist. */
export async function getFile(key: string): Promise<{ body: Readable; contentType: string; size?: number } | null> {
  try {
    const res = await getClient().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
    if (!res.Body) return null;
    return {
      body: res.Body as Readable,
      contentType: res.ContentType ?? "application/octet-stream",
      ...(res.ContentLength !== undefined ? { size: res.ContentLength } : {}),
    };
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === "NoSuchKey" || name === "NotFound") return null;
    throw err;
  }
}

/** Deletes every file a user uploaded. Returns how many were removed. */
export async function deleteUserFiles(userId: string): Promise<number> {
  let removed = 0;
  for (const kind of FILE_KINDS) {
    let token: string | undefined;
    do {
      const page = await getClient().send(
        new ListObjectsV2Command({ Bucket: bucket(), Prefix: `${kind}/${userId}/`, ContinuationToken: token }),
      );
      // One request per file: DeleteObjects needs a checksum some S3-compatible stores reject.
      for (const object of page.Contents ?? []) {
        if (!object.Key) continue;
        await getClient().send(new DeleteObjectCommand({ Bucket: bucket(), Key: object.Key }));
        removed += 1;
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
  return removed;
}

/** For tests: forget the cached client so a changed environment is picked up. */
export function resetStorageClient() {
  client = null;
}

/**
 * Called after an account is deleted. Never throws: the account is already gone, so a storage
 * outage must not turn into an error for the user. Failures are reported with the user id for a retry.
 */
export async function removeFilesOfDeletedUser(userId: string, report: (err: unknown, context: Record<string, unknown>) => void) {
  if (!isStorageConfigured()) return;
  try {
    await deleteUserFiles(userId);
  } catch (err) {
    report(err, { event: "storage.delete_user_files_failed", userId });
  }
}

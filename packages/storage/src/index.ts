import { createHash } from "node:crypto";
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { env } from "@cw/config";

let client: S3Client | undefined;
let bucketReady: Promise<void> | undefined;

function s3(): S3Client {
  if (!client) {
    client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      forcePathStyle: true,
      credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
    });
  }
  return client;
}

export function bucketName(): string {
  return env.S3_BUCKET;
}

/** Creates the bucket if it does not exist. Safe to call many times. */
export function ensureBucket(): Promise<void> {
  if (!bucketReady) {
    bucketReady = (async () => {
      try {
        await s3().send(new HeadBucketCommand({ Bucket: bucketName() }));
      } catch {
        try {
          await s3().send(new CreateBucketCommand({ Bucket: bucketName() }));
        } catch (err) {
          const name = (err as { name?: string }).name;
          if (name !== "BucketAlreadyOwnedByYou" && name !== "BucketAlreadyExists") throw err;
        }
      }
    })().catch((err) => {
      bucketReady = undefined;
      throw err;
    });
  }
  return bucketReady;
}

export function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function putObject(key: string, body: Uint8Array, contentType = "application/octet-stream"): Promise<void> {
  await ensureBucket();
  await s3().send(new PutObjectCommand({ Bucket: bucketName(), Key: key, Body: body, ContentType: contentType }));
}

export async function objectExists(key: string): Promise<boolean> {
  await ensureBucket();
  try {
    await s3().send(new HeadObjectCommand({ Bucket: bucketName(), Key: key }));
    return true;
  } catch {
    return false;
  }
}

export async function getObject(key: string): Promise<Buffer> {
  await ensureBucket();
  const res = await s3().send(new GetObjectCommand({ Bucket: bucketName(), Key: key }));
  if (!res.Body) throw new Error(`Object ${key} has no body`);
  const bytes = await res.Body.transformToByteArray();
  return Buffer.from(bytes);
}

/** Content-addressed put: skips the upload when the key already exists. */
export async function putIfAbsent(key: string, body: Uint8Array, contentType?: string): Promise<void> {
  if (await objectExists(key)) return;
  await putObject(key, body, contentType);
}

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import type { StorageConfig } from './config';

export interface PutOptions {
  readonly contentType: string;
  /** Freshness window in seconds, stored as `ttl` object metadata for the API's cache check. */
  readonly ttlSeconds: number;
  /** Aborts the upload (the job's remaining time plus a little grace). */
  readonly signal?: AbortSignal;
}

export interface ObjectStore {
  put(key: string, body: Buffer, options: PutOptions): Promise<void>;
}

/** S3-compatible store: MinIO locally, Cloudflare R2 in production. The bucket stays private. */
export function createS3Store(cfg: StorageConfig): ObjectStore {
  const client = new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    forcePathStyle: true,
    // The SDK's default handler has no timeouts: a stalled connection would pin a worker slot.
    requestHandler: new NodeHttpHandler({ connectionTimeout: 3_000, requestTimeout: 15_000 }),
    maxAttempts: 3,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  return {
    async put(key, body, { contentType, ttlSeconds, signal }) {
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          Metadata: { ttl: String(ttlSeconds) },
        }),
        signal ? { abortSignal: signal } : undefined,
      );
    },
  };
}

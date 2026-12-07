import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { StorageConfig } from './config';

export interface PutOptions {
  readonly contentType: string;
  /** Freshness window in seconds, stored as `ttl` object metadata for the API's cache check. */
  readonly ttlSeconds: number;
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
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  return {
    async put(key, body, { contentType, ttlSeconds }) {
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          Metadata: { ttl: String(ttlSeconds) },
        }),
      );
    },
  };
}

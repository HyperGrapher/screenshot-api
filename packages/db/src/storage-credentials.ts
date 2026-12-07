import { decrypt, encrypt } from './crypto';

/** Plain credentials for a user's S3/R2 target. Stored encrypted in `storage_targets.credentials_enc`. */
export interface StorageCredentials {
  access_key_id: string;
  secret_access_key: string;
}

/** The Go API decrypts this exact JSON shape (`internal/userstore`). */
export const encryptCredentials = (c: StorageCredentials, key: string): string =>
  encrypt(JSON.stringify(c), key);

export const decryptCredentials = (payload: string, key: string): StorageCredentials =>
  JSON.parse(decrypt(payload, key)) as StorageCredentials;

import { getEnv } from '../../config/env.js';
import { LocalStorageService } from './local-storage.service.js';
import { S3StorageService } from './s3-storage.service.js';
import type { StorageService } from './storage.interface.js';

export function createStorageService(): StorageService {
  const env = getEnv();
  if (env.STORAGE_PROVIDER === 's3') {
    return new S3StorageService({
      bucket: env.S3_BUCKET,
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT || undefined,
      accessKeyId: env.S3_ACCESS_KEY_ID || undefined,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY || undefined,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
  }
  return new LocalStorageService(env.LOCAL_STORAGE_PATH);
}

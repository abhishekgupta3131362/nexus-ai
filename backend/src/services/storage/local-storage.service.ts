import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../../middleware/errors.js';
import type { PutObjectInput, StorageObjectMetadata, StorageService } from './storage.interface.js';

export class LocalStorageService implements StorageService {
  readonly provider = 'LOCAL' as const;
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(key: string): string {
    if (!key || key.includes('\0') || key.includes('..') || path.isAbsolute(key)) {
      throw new AppError(400, 'INVALID_STORAGE_KEY', 'Invalid storage key');
    }
    const target = path.resolve(this.baseDir, key);
    const prefix = this.baseDir.endsWith(path.sep) ? this.baseDir : `${this.baseDir}${path.sep}`;
    if (!target.startsWith(prefix)) {
      throw new AppError(403, 'PATH_TRAVERSAL_BLOCKED', 'Access outside storage root is forbidden');
    }
    return target;
  }

  async putObject(input: PutObjectInput): Promise<StorageObjectMetadata> {
    const filePath = this.resolveSafePath(input.key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, input.body);
    return {
      key: input.key,
      provider: this.provider,
      size: input.body.byteLength,
    };
  }

  async getObject(key: string): Promise<Buffer> {
    const filePath = this.resolveSafePath(key);
    try {
      return await fs.readFile(filePath);
    } catch {
      throw new AppError(404, 'STORAGE_OBJECT_NOT_FOUND', 'Stored file not found');
    }
  }

  async deleteObject(key: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    try {
      await fs.unlink(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }

  async getDownloadUrl(_key: string, _filename: string): Promise<string | null> {
    // Local storage streams downloads directly through the authenticated backend endpoint.
    return null;
  }
}

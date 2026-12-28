export type StorageProviderType = 'LOCAL' | 'S3';

export interface PutObjectInput {
  key: string;
  body: Buffer;
  contentType: string;
}

export interface StorageObjectMetadata {
  key: string;
  provider: StorageProviderType;
  size: number;
}

export interface StorageService {
  readonly provider: StorageProviderType;
  putObject(input: PutObjectInput): Promise<StorageObjectMetadata>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  getDownloadUrl(key: string, filename: string, expiresInSeconds?: number): Promise<string | null>;
}

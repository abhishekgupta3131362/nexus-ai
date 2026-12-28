import crypto from 'node:crypto';
import path from 'node:path';
import { AppError } from '../middleware/errors.js';

export type AllowedExtension = 'pdf' | 'docx' | 'txt' | 'csv' | 'md' | 'json' | 'png' | 'jpg' | 'jpeg' | 'webp';

export interface ValidatedFileMeta {
  safeOriginalFilename: string;
  extension: AllowedExtension;
  canonicalMimeType: string;
  contentHash: string;
  fileSize: number;
}

const ALLOWED_EXTENSIONS = new Set<string>([
  'pdf',
  'docx',
  'txt',
  'csv',
  'md',
  'json',
  'png',
  'jpg',
  'jpeg',
  'webp',
]);

const EXTENSION_MIME_MAP: Record<AllowedExtension, { canonical: string; accepted: Set<string> }> = {
  pdf: {
    canonical: 'application/pdf',
    accepted: new Set(['application/pdf', 'application/octet-stream']),
  },
  docx: {
    canonical: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    accepted: new Set([
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/zip',
      'application/octet-stream',
    ]),
  },
  txt: {
    canonical: 'text/plain',
    accepted: new Set(['text/plain', 'application/octet-stream']),
  },
  md: {
    canonical: 'text/markdown',
    accepted: new Set(['text/markdown', 'text/plain', 'text/x-markdown', 'application/octet-stream']),
  },
  json: {
    canonical: 'application/json',
    accepted: new Set(['application/json', 'text/json', 'text/plain', 'application/octet-stream']),
  },
  csv: {
    canonical: 'text/csv',
    accepted: new Set(['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel', 'application/octet-stream']),
  },
  png: {
    canonical: 'image/png',
    accepted: new Set(['image/png', 'application/octet-stream']),
  },
  jpg: {
    canonical: 'image/jpeg',
    accepted: new Set(['image/jpeg', 'image/jpg', 'application/octet-stream']),
  },
  jpeg: {
    canonical: 'image/jpeg',
    accepted: new Set(['image/jpeg', 'image/jpg', 'application/octet-stream']),
  },
  webp: {
    canonical: 'image/webp',
    accepted: new Set(['image/webp', 'application/octet-stream']),
  },
};

export function sanitizeFilename(rawName: string): string {
  // Strip any path segments (Unix & Windows) to eliminate path traversal names.
  const base = path.posix.basename(rawName.replace(/\\/g, '/'));
  // Remove control characters, null bytes, and quotes.
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').replace(/\s+/g, ' ').trim();
  const safe = cleaned || 'document';
  return safe.length > 200 ? safe.slice(safe.length - 200) : safe;
}

function isExecutableSignature(buf: Buffer): boolean {
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true; // PE / EXE (MZ)
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true; // ELF
  if (buf.length >= 4) {
    const magic = buf.readUInt32BE(0);
    if (magic === 0xcafebabe || magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcffaedfe) {
      return true; // Mach-O / Java class
    }
  }
  if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) return true; // Shebang script (#!)
  return false;
}

function validateMagicBytes(extension: AllowedExtension, buffer: Buffer): void {
  if (buffer.byteLength === 0) {
    throw new AppError(400, 'EMPTY_FILE', 'Uploaded file is empty');
  }
  if (isExecutableSignature(buffer)) {
    throw new AppError(400, 'EXECUTABLE_BLOCKED', 'Executable files or scripts are not permitted');
  }

  if (extension === 'pdf') {
    const header = buffer.subarray(0, 1024).toString('latin1');
    if (!header.includes('%PDF-')) {
      throw new AppError(400, 'INVALID_FILE_CONTENT', 'File content does not match PDF signature');
    }
    return;
  }

  if (extension === 'docx') {
    const isZip =
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07) &&
      (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08);
    if (!isZip) {
      throw new AppError(400, 'INVALID_FILE_CONTENT', 'File content does not match DOCX archive signature');
    }
    return;
  }

  if (extension === 'png') {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(sig)) {
      throw new AppError(400, 'INVALID_FILE_CONTENT', 'File content does not match PNG signature');
    }
    return;
  }

  if (extension === 'jpg' || extension === 'jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw new AppError(400, 'INVALID_FILE_CONTENT', 'File content does not match JPEG signature');
    }
    return;
  }

  if (extension === 'webp') {
    const isRiff = buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF';
    const isWebp = buffer.length >= 12 && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    if (!isRiff || !isWebp) {
      throw new AppError(400, 'INVALID_FILE_CONTENT', 'File content does not match WEBP signature');
    }
    return;
  }

  // TXT / CSV / MD / JSON must not contain binary null bytes
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  if (sample.includes(0x00)) {
    throw new AppError(400, 'INVALID_FILE_CONTENT', 'Binary content is not allowed for text files');
  }
}

export function validateUploadedFile(
  originalFilename: string,
  clientMimeType: string,
  buffer: Buffer,
  maxBytes: number,
): ValidatedFileMeta {
  if (buffer.byteLength > maxBytes) {
    throw new AppError(413, 'FILE_TOO_LARGE', `File exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB`);
  }

  const safeOriginalFilename = sanitizeFilename(originalFilename);
  const ext = path.extname(safeOriginalFilename).replace(/^\./, '').toLowerCase();

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new AppError(
      400,
      'UNSUPPORTED_FILE_TYPE',
      `Unsupported file extension ".${ext}". Allowed: pdf, docx, txt, csv, md, json, png, jpg, jpeg, webp`,
    );
  }

  const extension = ext as AllowedExtension;
  const mimeRule = EXTENSION_MIME_MAP[extension];
  const normalizedMime = (clientMimeType || '').split(';')[0].trim().toLowerCase();

  if (normalizedMime && !mimeRule.accepted.has(normalizedMime)) {
    throw new AppError(
      400,
      'INVALID_MIME_TYPE',
      `MIME type "${normalizedMime}" is not valid for .${extension} files`,
    );
  }

  validateMagicBytes(extension, buffer);

  const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    safeOriginalFilename,
    extension,
    canonicalMimeType: mimeRule.canonical,
    contentHash,
    fileSize: buffer.byteLength,
  };
}

export function buildDocumentStorageKey(
  organizationId: string,
  documentId: string,
  versionNumber: number,
  extension: string,
): string {
  const uniqueId = crypto.randomUUID();
  return `orgs/${organizationId}/documents/${documentId}/v${versionNumber}/${uniqueId}.${extension}`;
}

export function buildExtractedContentKey(
  organizationId: string,
  documentId: string,
  processingVersion: number,
): string {
  return `orgs/${organizationId}/extracted/${documentId}/v${processingVersion}.json`;
}

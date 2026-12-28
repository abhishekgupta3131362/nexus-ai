import crypto from 'node:crypto';
import type { DocumentProcessingStatus, PrismaClient } from '@prisma/client';
import { getEnv } from '../config/env.js';
import type { Logger } from '../config/logger.js';
import { AppError } from '../middleware/errors.js';
import type { RequestMeta } from '../types/auth.js';
import {
  buildDocumentStorageKey,
  validateUploadedFile,
} from '../utils/fileValidation.js';
import type { AuditService } from './audit.service.js';
import type { DocumentQueueClient } from './documentQueue.service.js';
import type { StorageService } from './storage/storage.interface.js';

export const ALLOWED_DOCUMENT_TRANSITIONS: Record<DocumentProcessingStatus, DocumentProcessingStatus[]> = {
  UPLOADED: ['QUEUED', 'DELETING'],
  QUEUED: ['PROCESSING', 'FAILED', 'DELETING'],
  PROCESSING: ['COMPLETED', 'FAILED', 'DELETING'],
  COMPLETED: ['QUEUED', 'DELETING'],
  FAILED: ['QUEUED', 'DELETING'],
  DELETING: ['DELETED'],
  DELETED: [],
};

export interface DocumentDto {
  id: string;
  organizationId: string;
  uploadedBy: string | null;
  name: string;
  originalFilename: string;
  description: string | null;
  mimeType: string;
  fileExtension: string;
  fileSize: number;
  storageProvider: string;
  contentHash: string;
  processingStatus: DocumentProcessingStatus;
  processingError: string | null;
  processingStartedAt: Date | null;
  processingCompletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  latestJob?: {
    id: string;
    status: string;
    progress: number;
    attemptCount: number;
    errorMessage: string | null;
  } | null;
}

function toSafeDocumentDto(doc: {
  id: string;
  organizationId: string;
  uploadedBy: string | null;
  name: string;
  originalFilename: string;
  description: string | null;
  mimeType: string;
  fileExtension: string;
  fileSize: number;
  storageProvider: string;
  contentHash: string;
  processingStatus: DocumentProcessingStatus;
  processingError: string | null;
  processingStartedAt: Date | null;
  processingCompletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  jobs?: Array<{
    id: string;
    status: string;
    progress: number;
    attemptCount: number;
    errorMessage: string | null;
  }>;
}): DocumentDto {
  return {
    id: doc.id,
    organizationId: doc.organizationId,
    uploadedBy: doc.uploadedBy,
    name: doc.name,
    originalFilename: doc.originalFilename,
    description: doc.description,
    mimeType: doc.mimeType,
    fileExtension: doc.fileExtension,
    fileSize: doc.fileSize,
    storageProvider: doc.storageProvider,
    contentHash: doc.contentHash,
    processingStatus: doc.processingStatus,
    processingError: doc.processingError,
    processingStartedAt: doc.processingStartedAt,
    processingCompletedAt: doc.processingCompletedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    latestJob: doc.jobs?.[0] ?? null,
  };
}

export class DocumentService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly storage: StorageService,
    private readonly queue: DocumentQueueClient,
    private readonly auditService: AuditService,
    private readonly logger: Logger,
  ) {}

  async uploadDocument(input: {
    organizationId: string;
    userId: string;
    originalFilename: string;
    clientMimeType: string;
    buffer: Buffer;
    name?: string;
    description?: string;
    requestId: string;
    meta: RequestMeta;
  }): Promise<{ document: DocumentDto; jobId: string; dispatched: boolean }> {
    const env = getEnv();
    const maxBytes = env.MAX_UPLOAD_SIZE_MB * 1024 * 1024;
    const validated = validateUploadedFile(
      input.originalFilename,
      input.clientMimeType,
      input.buffer,
      maxBytes,
    );

    // Duplicate detection strictly within caller's organization (ignoring deleted docs)
    const duplicate = await this.prisma.document.findFirst({
      where: {
        organizationId: input.organizationId,
        contentHash: validated.contentHash,
        deletedAt: null,
      },
    });
    if (duplicate) {
      throw new AppError(
        409,
        'DUPLICATE_DOCUMENT',
        'An identical document already exists in this organization',
        { existingDocumentId: duplicate.id },
      );
    }

    const documentId = crypto.randomUUID();
    const storageKey = buildDocumentStorageKey(input.organizationId, documentId, 1, validated.extension);
    const displayName = input.name?.trim() || validated.safeOriginalFilename;
    const idempotencyKey = `extract:${documentId}:v1`;

    // 1. Persist binary object first
    await this.storage.putObject({
      key: storageKey,
      body: input.buffer,
      contentType: validated.canonicalMimeType,
    });
    this.logger.info(
      { requestId: input.requestId, documentId, organizationId: input.organizationId, provider: this.storage.provider },
      'Document stored in object storage',
    );

    // 2. Atomically create document, version 1, initial processing job, and audit entry.
    //    If DB transaction fails, clean up the orphaned stored object.
    let created: { doc: Parameters<typeof toSafeDocumentDto>[0]; jobId: string };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const doc = await tx.document.create({
          data: {
            id: documentId,
            organizationId: input.organizationId,
            uploadedBy: input.userId,
            name: displayName,
            originalFilename: validated.safeOriginalFilename,
            description: input.description ?? null,
            mimeType: validated.canonicalMimeType,
            fileExtension: validated.extension,
            fileSize: validated.fileSize,
            storageProvider: this.storage.provider,
            storageKey,
            contentHash: validated.contentHash,
            processingStatus: 'QUEUED',
          },
        });

        await tx.documentVersion.create({
          data: {
            documentId: doc.id,
            versionNumber: 1,
            storageKey,
            contentHash: validated.contentHash,
            fileSize: validated.fileSize,
          },
        });

        const job = await tx.documentProcessingJob.create({
          data: {
            documentId: doc.id,
            organizationId: input.organizationId,
            status: 'QUEUED',
            jobType: 'EXTRACT',
            idempotencyKey,
            progress: 0,
          },
        });

        await this.auditService.log(
          {
            userId: input.userId,
            organizationId: input.organizationId,
            action: 'document.uploaded',
            resource: `document:${doc.id}`,
            meta: input.meta,
          },
          tx,
        );

        return { doc: { ...doc, jobs: [job] }, jobId: job.id };
      });
    } catch (err) {
      await this.storage.deleteObject(storageKey).catch(() => undefined);
      throw err;
    }

    // 3. Enqueue onto existing Celery + Redis broker
    const { dispatched } = await this.queue.enqueueProcessing({
      jobId: created.jobId,
      documentId,
      organizationId: input.organizationId,
      documentTitle: displayName,
      storageKey,
      storageProvider: this.storage.provider,
      fileExtension: validated.extension,
      mimeType: validated.canonicalMimeType,
      idempotencyKey,
      requestId: input.requestId,
    });

    this.logger.info(
      { requestId: input.requestId, documentId, organizationId: input.organizationId, jobId: created.jobId, dispatched },
      'Document processing job queued',
    );

    return {
      document: toSafeDocumentDto(created.doc),
      jobId: created.jobId,
      dispatched,
    };
  }

  async listDocuments(
    organizationId: string,
    query: { page: number; limit: number; status?: DocumentProcessingStatus; search?: string },
  ) {
    const where = {
      organizationId,
      deletedAt: null,
      ...(query.status ? { processingStatus: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' as const } },
              { originalFilename: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.document.count({ where }),
      this.prisma.document.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          jobs: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      }),
    ]);

    return {
      data: items.map(toSafeDocumentDto),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit)),
      },
    };
  }

  async getDocument(organizationId: string, documentId: string): Promise<DocumentDto> {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId, deletedAt: null },
      include: {
        jobs: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }
    return toSafeDocumentDto(doc);
  }

  async getDocumentStatus(organizationId: string, documentId: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId, deletedAt: null },
      include: {
        jobs: {
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
      },
    });
    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }
    const latestJob = doc.jobs[0] ?? null;
    return {
      documentId: doc.id,
      processingStatus: doc.processingStatus,
      processingError: doc.processingError,
      processingStartedAt: doc.processingStartedAt,
      processingCompletedAt: doc.processingCompletedAt,
      canRetry: doc.processingStatus === 'FAILED' || doc.processingStatus === 'COMPLETED',
      latestJob: latestJob
        ? {
            id: latestJob.id,
            status: latestJob.status,
            progress: latestJob.progress,
            attemptCount: latestJob.attemptCount,
            errorMessage: latestJob.errorMessage,
            startedAt: latestJob.startedAt,
            completedAt: latestJob.completedAt,
          }
        : null,
      jobHistory: doc.jobs.map((j) => ({
        id: j.id,
        status: j.status,
        attemptCount: j.attemptCount,
        progress: j.progress,
        errorMessage: j.errorMessage,
        createdAt: j.createdAt,
      })),
    };
  }

  async getDocumentContentSummary(organizationId: string, documentId: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId, deletedAt: null },
    });
    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }
    const content = await this.prisma.documentContent.findFirst({
      where: { documentId, organizationId },
      orderBy: { processingVersion: 'desc' },
    });
    if (!content) {
      return { documentId, available: false, content: null };
    }
    return {
      documentId,
      available: true,
      content: {
        processingVersion: content.processingVersion,
        pageCount: content.pageCount,
        wordCount: content.wordCount,
        charCount: content.charCount,
        sectionCount: content.sectionCount,
        inlineTextPreview: content.inlineTextPreview,
        metadata: content.metadataJson,
        createdAt: content.createdAt,
      },
    };
  }

  async reprocessDocument(
    organizationId: string,
    documentId: string,
    userId: string,
    requestId: string,
    meta: RequestMeta,
  ) {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId, deletedAt: null },
    });
    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }

    if (!ALLOWED_DOCUMENT_TRANSITIONS[doc.processingStatus].includes('QUEUED')) {
      throw new AppError(
        409,
        'INVALID_STATE_TRANSITION',
        `Document cannot be reprocessed while in "${doc.processingStatus}" state`,
      );
    }

    const idempotencyKey = `reprocess:${documentId}:${Date.now()}`;
    const job = await this.prisma.$transaction(async (tx) => {
      await tx.document.update({
        where: { id: doc.id },
        data: {
          processingStatus: 'QUEUED',
          processingError: null,
        },
      });
      const createdJob = await tx.documentProcessingJob.create({
        data: {
          documentId: doc.id,
          organizationId,
          status: 'QUEUED',
          jobType: 'EXTRACT',
          idempotencyKey,
          progress: 0,
        },
      });
      await this.auditService.log(
        {
          userId,
          organizationId,
          action: 'document.reprocess_requested',
          resource: `document:${doc.id}`,
          meta,
        },
        tx,
      );
      return createdJob;
    });

    const { dispatched } = await this.queue.enqueueProcessing({
      jobId: job.id,
      documentId: doc.id,
      organizationId,
      documentTitle: doc.name,
      storageKey: doc.storageKey,
      storageProvider: doc.storageProvider,
      fileExtension: doc.fileExtension,
      mimeType: doc.mimeType,
      idempotencyKey,
      requestId,
    });

    this.logger.info(
      { requestId, documentId: doc.id, organizationId, jobId: job.id, dispatched },
      'Document retry/reprocess initiated',
    );

    return { documentId: doc.id, jobId: job.id, status: 'QUEUED', dispatched };
  }

  async deleteDocument(
    organizationId: string,
    documentId: string,
    userId: string,
    requestId: string,
    meta: RequestMeta,
  ) {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId, deletedAt: null },
      include: { contents: true },
    });
    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }

    await this.prisma.document.update({
      where: { id: doc.id },
      data: { processingStatus: 'DELETING' },
    });

    // Clean up original and extracted storage artifacts
    await this.storage.deleteObject(doc.storageKey).catch((err) => {
      this.logger.warn(
        { requestId, documentId: doc.id, err: err instanceof Error ? err.message : 'unknown' },
        'Failed to delete original storage object during cleanup',
      );
    });
    for (const content of doc.contents) {
      await this.storage.deleteObject(content.contentStorageKey).catch(() => undefined);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.document.update({
        where: { id: doc.id },
        data: {
          processingStatus: 'DELETED',
          deletedAt: new Date(),
        },
      });
      await this.auditService.log(
        {
          userId,
          organizationId,
          action: 'document.deleted',
          resource: `document:${doc.id}`,
          meta,
        },
        tx,
      );
    });

    this.logger.info({ requestId, documentId: doc.id, organizationId }, 'Document deleted');
    return { deleted: true, documentId: doc.id };
  }

  async downloadDocument(organizationId: string, documentId: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId, deletedAt: null },
    });
    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }
    const signedUrl = await this.storage.getDownloadUrl(doc.storageKey, doc.originalFilename, 300);
    if (signedUrl) {
      return { mode: 'redirect' as const, url: signedUrl, filename: doc.originalFilename };
    }
    const buffer = await this.storage.getObject(doc.storageKey);
    return {
      mode: 'stream' as const,
      buffer,
      filename: doc.originalFilename,
      mimeType: doc.mimeType,
    };
  }
}

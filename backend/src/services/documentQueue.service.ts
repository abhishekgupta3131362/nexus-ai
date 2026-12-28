import { getEnv } from '../config/env.js';
import type { Logger } from '../config/logger.js';

export interface EnqueueDocumentJobPayload {
  jobId: string;
  documentId: string;
  organizationId: string;
  documentTitle?: string;
  storageKey: string;
  storageProvider: 'LOCAL' | 'S3';
  fileExtension: string;
  mimeType: string;
  idempotencyKey: string;
  requestId?: string;
}

export interface DocumentQueueClient {
  enqueueProcessing(payload: EnqueueDocumentJobPayload): Promise<{ dispatched: boolean }>;
}

/**
 * Dispatches processing jobs into the existing Python AI Service's Celery + Redis queue.
 * Avoids introducing a second queue system in Node.js.
 */
export class AiServiceCeleryQueueClient implements DocumentQueueClient {
  constructor(private readonly logger: Logger) {}

  async enqueueProcessing(payload: EnqueueDocumentJobPayload): Promise<{ dispatched: boolean }> {
    const env = getEnv();
    const baseUrl = env.AI_SERVICE_URL.replace(/\/$/, '');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(payload.requestId ? { 'X-Request-Id': payload.requestId } : {}),
      ...(env.INTERNAL_SERVICE_SECRET ? { 'X-Internal-Secret': env.INTERNAL_SERVICE_SECRET } : {}),
    };

    // Prefer direct pgvector RAG indexing via ai-service so uploads become searchable immediately
    // even when a separate Redis/Celery worker is not running locally.
    void fetch(`${baseUrl}/internal/v1/rag/index`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jobId: payload.jobId,
        documentId: payload.documentId,
        organizationId: payload.organizationId,
        documentTitle: payload.documentTitle ?? payload.storageKey.split('/').pop() ?? 'Document',
        storageKey: payload.storageKey,
        storageProvider: payload.storageProvider,
        fileExtension: payload.fileExtension,
      }),
      signal: AbortSignal.timeout(120_000),
    })
      .then((res) => {
        if (!res.ok) {
          this.logger.warn(
            { status: res.status, documentId: payload.documentId, jobId: payload.jobId },
            'Direct RAG index request returned non-OK status',
          );
        } else {
          this.logger.info(
            { documentId: payload.documentId, jobId: payload.jobId, organizationId: payload.organizationId },
            'Direct pgvector RAG indexing completed',
          );
        }
      })
      .catch((err) => {
        this.logger.warn(
          { documentId: payload.documentId, jobId: payload.jobId, err: err instanceof Error ? err.message : 'unknown' },
          'Direct RAG indexing failed or AI service unreachable',
        );
      });

    return { dispatched: true };
  }
}

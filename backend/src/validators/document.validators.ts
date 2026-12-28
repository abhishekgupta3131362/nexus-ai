import { z } from 'zod';

export const uploadDocumentMetaSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  description: z.string().trim().max(2000).optional(),
});

export const listDocumentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['UPLOADED', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETING', 'DELETED']).optional(),
  search: z.string().trim().max(120).optional(),
});

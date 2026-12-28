import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../../middleware/errors.js';
import type { DocumentService } from '../../services/document.service.js';
import {
  listDocumentsQuerySchema,
  uploadDocumentMetaSchema,
} from '../../validators/document.validators.js';

function paramId(value: string | string[] | undefined): string {
  const id = Array.isArray(value) ? value[0] : value;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Invalid document ID format');
  }
  return id;
}

function getMeta(req: Request) {
  return {
    ipAddress: req.ip ?? null,
    userAgent: req.header('user-agent') ?? null,
  };
}

export class DocumentController {
  constructor(private readonly documentService: DocumentService) {}

  upload = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.file) {
        throw new AppError(400, 'FILE_REQUIRED', 'Please attach a file under the "file" field');
      }
      const parsed = uploadDocumentMetaSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid document metadata', parsed.error.flatten());
      }

      const result = await this.documentService.uploadDocument({
        organizationId: req.auth!.organizationId!,
        userId: req.auth!.userId,
        originalFilename: req.file.originalname,
        clientMimeType: req.file.mimetype,
        buffer: req.file.buffer,
        name: parsed.data.name,
        description: parsed.data.description,
        requestId: String(req.id ?? ''),
        meta: getMeta(req),
      });

      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = listDocumentsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid query parameters', parsed.error.flatten());
      }
      const result = await this.documentService.listDocuments(req.auth!.organizationId!, parsed.data);
      res.json(result);
    } catch (err) {
      next(err);
    }
  };

  getOne = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const doc = await this.documentService.getDocument(
        req.auth!.organizationId!,
        paramId(req.params.documentId),
      );
      res.json({ document: doc });
    } catch (err) {
      next(err);
    }
  };

  getStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const status = await this.documentService.getDocumentStatus(
        req.auth!.organizationId!,
        paramId(req.params.documentId),
      );
      res.json(status);
    } catch (err) {
      next(err);
    }
  };

  getContent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const content = await this.documentService.getDocumentContentSummary(
        req.auth!.organizationId!,
        paramId(req.params.documentId),
      );
      res.json(content);
    } catch (err) {
      next(err);
    }
  };

  reprocess = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.documentService.reprocessDocument(
        req.auth!.organizationId!,
        paramId(req.params.documentId),
        req.auth!.userId,
        String(req.id ?? ''),
        getMeta(req),
      );
      res.status(202).json(result);
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.documentService.deleteDocument(
        req.auth!.organizationId!,
        paramId(req.params.documentId),
        req.auth!.userId,
        String(req.id ?? ''),
        getMeta(req),
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  };

  download = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.documentService.downloadDocument(
        req.auth!.organizationId!,
        paramId(req.params.documentId),
      );
      if (result.mode === 'redirect') {
        res.json({ downloadUrl: result.url, filename: result.filename });
        return;
      }
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename.replace(/["\r\n]/g, '')}"`);
      res.send(result.buffer);
    } catch (err) {
      next(err);
    }
  };
}

import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface ErrorPayload {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: Record<string, unknown>;
  };
}

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const headerId = req.header('x-request-id');
  const requestId = headerId && headerId.trim().length > 0 ? headerId.trim() : `req_${crypto.randomUUID()}`;
  req.id = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'NOT_FOUND', `Route not found: ${req.method} ${req.path}`));
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = String(req.id ?? 'unknown');

  if (err instanceof AppError) {
    const body: ErrorPayload = {
      error: {
        code: err.code,
        message: err.message,
        requestId,
        ...(err.details ? { details: err.details } : {}),
      },
    };
    res.status(err.statusCode).json(body);
    return;
  }

  req.log?.error({ err }, 'Unhandled backend error');
  const errMessage = err instanceof Error ? err.message : '';
  const isDbUnreachable =
    errMessage.includes("Can't reach database server") ||
    errMessage.includes('P1001') ||
    errMessage.includes('ECONNREFUSED');

  if (isDbUnreachable) {
    res.status(503).json({
      error: {
        code: 'DATABASE_UNAVAILABLE',
        message:
          'Cannot reach the PostgreSQL database right now. Check your internet/DNS connection and verify the database is active.',
        requestId,
      },
    });
    return;
  }

  const isProd = process.env.NODE_ENV === 'production';
  const body: ErrorPayload = {
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: isProd
        ? 'An unexpected internal error occurred'
        : err instanceof Error
          ? err.message
          : 'Unknown error',
      requestId,
    },
  };
  res.status(500).json(body);
}

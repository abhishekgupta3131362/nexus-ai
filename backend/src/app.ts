import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import type { PrismaClient } from '@prisma/client';
import type { RedisClientType } from 'redis';
import { getEnv } from './config/env.js';
import type { Logger } from './config/logger.js';
import { openApiSpec } from './config/openapi.js';
import { createAuthMiddleware } from './middleware/auth.middleware.js';
import { createAuthorizationMiddleware } from './middleware/authorization.middleware.js';
import { CSRF_HEADER_NAME } from './middleware/csrf.middleware.js';
import { errorHandler, notFoundHandler, requestIdMiddleware } from './middleware/errors.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { DocumentController } from './modules/documents/document.controller.js';
import { createAgentApprovalsRouter } from './routes/agentApprovals.routes.js';
import { createAgentExecutionsRouter } from './routes/agentExecutions.routes.js';
import { createAgentsRouter } from './routes/agents.routes.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createChatRouter } from './routes/chat.routes.js';
import {
  createConversationsRouter,
  createMessagesRouter,
  createSharedConversationsPublicRouter,
} from './routes/conversations.routes.js';
import { createDocumentsRouter } from './routes/documents.routes.js';
import { createHealthRouter, type HealthDependencies } from './routes/health.js';
import { createImagesRouter } from './routes/images.routes.js';
import { createOrganizationsRouter } from './routes/organizations.routes.js';
import { createPdfPublicRouter, createPdfRouter } from './routes/pdf.routes.js';
import { createPluginsRouter } from './routes/plugins.routes.js';
import { createRagRouter } from './routes/rag.routes.js';
import { createUsersRouter } from './routes/users.routes.js';
import { createWorkflowsRouter } from './routes/workflows.routes.js';
import { AuditService } from './services/audit.service.js';
import { AuthService } from './services/auth.service.js';
import { CacheService, type CacheClientLike } from './services/cache.service.js';
import { DocumentService } from './services/document.service.js';
import { AiServiceCeleryQueueClient, type DocumentQueueClient } from './services/documentQueue.service.js';
import { ConsoleEmailProvider, EmailService, type EmailProvider } from './services/email.service.js';
import { OrganizationService } from './services/organization.service.js';
import { SessionService } from './services/session.service.js';
import { createStorageService } from './services/storage/storage.factory.js';
import type { StorageService } from './services/storage/storage.interface.js';
import { TokenService } from './services/token.service.js';
import { UserService } from './services/user.service.js';

export interface CreateAppOptions {
  logger: Logger;
  healthDeps: HealthDependencies;
  prisma?: PrismaClient;
  redisClient?: RedisClientType | CacheClientLike | null;
  emailProvider?: EmailProvider;
  storageService?: StorageService;
  documentQueueClient?: DocumentQueueClient;
}

export function createApp({
  logger,
  healthDeps,
  prisma,
  redisClient,
  emailProvider,
  storageService,
  documentQueueClient,
}: CreateAppOptions): Express {
  const env = getEnv();
  const app = express();

  app.disable('x-powered-by');
  app.use(requestIdMiddleware);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => String(req.id),
      autoLogging: {
        ignore: (req) => req.url === '/api/v1/health',
      },
    }),
  );

  app.use(helmet());

  const allowedOrigins = env.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Organization-Id', 'X-Request-Id', CSRF_HEADER_NAME],
    }),
  );

  app.use(cookieParser());
  // Allow larger payloads strictly on chat (for pasted screenshots) & image gallery save routes
  app.use('/api/v1/chat', express.json({ limit: '8mb' }));
  app.use('/api/v1/images', express.json({ limit: '14mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // OpenAPI / Swagger Documentation
  app.get('/api/v1/openapi.json', (_req, res) => {
    res.json(openApiSpec);
  });
  app.use('/api/v1/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  // Health endpoint (always mounted)
  app.use('/api/v1', createHealthRouter(healthDeps));

  // Public opaque-token PDF download links (1h TTL, 144-bit token)
  app.use('/api/v1/pdf', createPdfPublicRouter());
  // Public read-only shared conversation snapshots (7-day TTL, 144-bit token)
  app.use('/api/v1/shared-chats', createSharedConversationsPublicRouter());

  // Phase 3 Auth, Users & Multi-Tenant Organizations
  if (prisma) {
    const auditService = new AuditService(prisma, logger);
    const cacheService = new CacheService(redisClient, logger);
    const tokenService = new TokenService();
    const sessionService = new SessionService(prisma, tokenService);
    const userService = new UserService(prisma);
    const orgService = new OrganizationService(prisma, auditService);
    const emailService = new EmailService(emailProvider ?? new ConsoleEmailProvider(logger));
    const authService = new AuthService(
      prisma,
      tokenService,
      sessionService,
      userService,
      emailService,
      auditService,
    );

    const authController = new AuthController(authService);
    const { authenticate, optionalAuthenticate } = createAuthMiddleware(prisma, tokenService, sessionService);
    const { requireOrganizationMembership, requirePermission } = createAuthorizationMiddleware(orgService);

    app.use('/api/v1/auth', createAuthRouter(authController, authenticate, optionalAuthenticate));
    app.use('/api/v1/users', createUsersRouter(userService, sessionService, authenticate));
    app.use(
      '/api/v1/organizations',
      createOrganizationsRouter(
        orgService,
        userService,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
      ),
    );

    const documentService = new DocumentService(
      prisma,
      storageService ?? createStorageService(),
      documentQueueClient ?? new AiServiceCeleryQueueClient(logger),
      auditService,
      logger,
    );
    const documentController = new DocumentController(documentService);
    app.use(
      '/api/v1/documents',
      createDocumentsRouter(
        documentController,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
      ),
    );
    app.use(
      '/api/v1/agents',
      createAgentsRouter(
        prisma,
        auditService,
        logger,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
      ),
    );
    app.use(
      '/api/v1/agent-executions',
      createAgentExecutionsRouter(
        prisma,
        auditService,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
      ),
    );
    app.use(
      '/api/v1/agent-approvals',
      createAgentApprovalsRouter(
        prisma,
        auditService,
        logger,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
      ),
    );
    app.use(
      '/api/v1/rag',
      createRagRouter(prisma, authenticate, requireOrganizationMembership, requirePermission),
    );
    app.use(
      '/api/v1/conversations',
      createConversationsRouter(
        prisma,
        auditService,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
        cacheService,
      ),
    );
    app.use(
      '/api/v1/messages',
      createMessagesRouter(prisma, authenticate, requireOrganizationMembership, requirePermission, cacheService),
    );
    app.use(
      '/api/v1/chat',
      createChatRouter(
        prisma,
        logger,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
        cacheService,
      ),
    );
    app.use(
      '/api/v1/images',
      createImagesRouter(
        prisma,
        auditService,
        logger,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
        cacheService,
      ),
    );
    app.use('/api/v1/pdf', createPdfRouter(authenticate, requireOrganizationMembership));
    app.use(
      '/api/v1/workflows',
      createWorkflowsRouter(
        prisma,
        auditService,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
      ),
    );
    app.use(
      '/api/v1/plugins',
      createPluginsRouter(
        prisma,
        auditService,
        authenticate,
        requireOrganizationMembership,
        requirePermission,
        cacheService,
      ),
    );
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

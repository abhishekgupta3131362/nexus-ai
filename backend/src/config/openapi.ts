export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'NEXUS AI Backend API',
    version: '0.3.0',
    description:
      'Phase 3: Authentication, JWT Access Tokens, Refresh Token Rotation with Reuse Detection, RBAC, Multi-Tenant Organizations, Session Management, and Audit Logging.',
  },
  servers: [{ url: '/api/v1', description: 'API v1' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
      csrfHeader: {
        type: 'apiKey',
        in: 'header',
        name: 'X-CSRF-Token',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              requestId: { type: 'string' },
            },
          },
        },
      },
      SafeUser: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          email: { type: 'string', format: 'email' },
          isEmailVerified: { type: 'boolean' },
          isActive: { type: 'boolean' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['Infrastructure'],
        summary: 'Backend & dependency health check',
        responses: {
          '200': { description: 'Core dependencies healthy' },
          '503': { description: 'PostgreSQL or Redis unavailable' },
        },
      },
    },
    '/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a user, create default organization (ORGANIZATION_OWNER), dispatch verification email',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string' },
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8 },
                  organizationName: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Registered (passwordHash and verification token are never returned)' },
          '400': { description: 'Validation error' },
          '409': { description: 'Email already exists' },
          '429': { description: 'Rate limited' },
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate and issue JWT access token + HttpOnly rotating refresh cookie + CSRF cookie',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Authenticated' },
          '401': { description: 'Invalid credentials (generic error)' },
          '403': { description: 'Unverified email or disabled account' },
          '429': { description: 'Rate limited' },
        },
      },
    },
    '/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate refresh token with token-family reuse detection',
        security: [{ csrfHeader: [] }],
        responses: {
          '200': { description: 'New access & refresh tokens issued' },
          '401': { description: 'Invalid, expired, or reused refresh token (family revoked)' },
          '403': { description: 'Invalid CSRF token' },
        },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke current session and clear authentication cookies',
        responses: { '200': { description: 'Logged out' } },
      },
    },
    '/auth/logout-all': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke all active sessions for the authenticated user',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'All sessions revoked' },
          '401': { description: 'Unauthenticated' },
        },
      },
    },
    '/auth/verify-email': {
      post: {
        tags: ['Auth'],
        summary: 'Verify email using single-use expiring token',
        responses: {
          '200': { description: 'Email verified' },
          '400': { description: 'Invalid or expired token' },
        },
      },
    },
    '/auth/resend-verification': {
      post: {
        tags: ['Auth'],
        summary: 'Resend verification email (generic response prevents account enumeration)',
        responses: {
          '200': { description: 'Generic confirmation returned' },
          '429': { description: 'Rate limited' },
        },
      },
    },
    '/auth/forgot-password': {
      post: {
        tags: ['Auth'],
        summary: 'Request password reset email (generic response prevents account enumeration)',
        responses: {
          '200': { description: 'Generic confirmation returned' },
          '429': { description: 'Rate limited' },
        },
      },
    },
    '/auth/reset-password': {
      post: {
        tags: ['Auth'],
        summary: 'Reset password with single-use token and invalidate all active sessions',
        responses: {
          '200': { description: 'Password reset and sessions invalidated' },
          '400': { description: 'Invalid or expired token' },
        },
      },
    },
    '/users/me': {
      get: {
        tags: ['Users'],
        summary: 'Get authenticated user profile and organizations',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Current user & orgs' }, '401': { description: 'Unauthenticated' } },
      },
    },
    '/users/me/sessions': {
      get: {
        tags: ['Users'],
        summary: 'List active sessions for the authenticated user',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Active sessions' } },
      },
    },
    '/organizations/{orgId}': {
      get: {
        tags: ['Organizations'],
        summary: 'Get organization details (membership + organization:read required)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'orgId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { description: 'Organization metadata & caller role/permissions' },
          '403': { description: 'Not a member or missing permission' },
        },
      },
    },
    '/documents/upload': {
      post: {
        tags: ['Documents'],
        summary: 'Securely upload a document (PDF, DOCX, TXT, CSV) and enqueue background extraction',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'X-Organization-Id', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: { type: 'string', format: 'binary' },
                  name: { type: 'string' },
                  description: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Document stored and processing job queued' },
          '400': { description: 'Unsupported type, invalid MIME/signature, or empty file' },
          '403': { description: 'Missing document:create or cross-tenant access denied' },
          '409': { description: 'Duplicate content hash within organization' },
          '413': { description: 'File exceeds MAX_UPLOAD_SIZE_MB' },
        },
      },
    },
    '/documents': {
      get: {
        tags: ['Documents'],
        summary: 'List paginated documents in active organization (document:read)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'X-Organization-Id', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Paginated document list' } },
      },
    },
    '/documents/{documentId}': {
      get: {
        tags: ['Documents'],
        summary: 'Get document metadata & latest job status (document:read)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'documentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'Document details' }, '404': { description: 'Not found' } },
      },
      delete: {
        tags: ['Documents'],
        summary: 'Safely delete document and purge storage artifacts (document:delete)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'documentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'Document deleted' } },
      },
    },
    '/documents/{documentId}/status': {
      get: {
        tags: ['Documents'],
        summary: 'Get processing status and job history (document:read)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'documentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'Processing status & history' } },
      },
    },
    '/documents/{documentId}/content': {
      get: {
        tags: ['Documents'],
        summary: 'Get extracted content summary & metadata prepared for Phase 5 RAG (document:read)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'documentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'Extracted content summary' } },
      },
    },
    '/documents/{documentId}/download': {
      get: {
        tags: ['Documents'],
        summary: 'Download original file (signed URL for S3 or stream for local) (document:read)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'documentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'File stream or signed URL JSON' } },
      },
    },
    '/documents/{documentId}/reprocess': {
      post: {
        tags: ['Documents'],
        summary: 'Retry failed or reprocess completed document extraction (document:process)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'documentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '202': { description: 'Reprocessing job queued' }, '409': { description: 'Invalid state transition' } },
      },
    },
    '/conversations': {
      post: { tags: ['Chat & Conversations'], summary: 'Create conversation', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Created' } } },
      get: { tags: ['Chat & Conversations'], summary: 'List caller conversations (paginated)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'List' } } },
    },
    '/conversations/{conversationId}': {
      get: { tags: ['Chat & Conversations'], summary: 'Get conversation metadata', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Found' }, '404': { description: 'Not found' } } },
      patch: { tags: ['Chat & Conversations'], summary: 'Rename or archive conversation', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Updated' } } },
      delete: { tags: ['Chat & Conversations'], summary: 'Soft-delete conversation', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Deleted' } } },
    },
    '/conversations/{conversationId}/messages': {
      get: { tags: ['Chat & Conversations'], summary: 'Ordered messages with validated citations', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Messages list' } } },
    },
    '/chat/stream': {
      post: {
        tags: ['Chat & Conversations'],
        summary: 'Real-time SSE streaming conversational RAG (follow-up rewrite + hybrid pgvector/FTS + validated citations)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'text/event-stream (conversation_ready, retrieval_started, retrieval_completed, token, citation, message_completed, error)' } },
      },
    },
    '/chat/usage': {
      get: { tags: ['Chat & Conversations'], summary: 'Organization token & message usage summary', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Usage aggregate' } } },
    },
    '/messages/{messageId}/feedback': {
      post: { tags: ['Chat & Conversations'], summary: 'Submit thumbs up/down feedback (+1 / -1)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Saved' } } },
    },
  },
};

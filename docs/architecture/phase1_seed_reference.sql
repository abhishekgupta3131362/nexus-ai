-- =============================================================================
-- NEXUS AI - Seed Data (System Roles, Permissions, Embedding Models)
-- =============================================================================

INSERT INTO permissions (key, module, description) VALUES
    ('org:manage', 'organization', 'Update organization settings and quotas'),
    ('members:read', 'organization', 'View organization members'),
    ('members:invite', 'organization', 'Invite members to organization'),
    ('members:manage', 'organization', 'Change member roles or remove members'),
    ('roles:read', 'organization', 'View roles and permissions'),
    ('audit:read', 'audit', 'View compliance audit logs'),
    ('documents:read', 'documents', 'View and download accessible documents'),
    ('documents:write', 'documents', 'Upload, tag, and reindex documents'),
    ('documents:delete', 'documents', 'Archive or delete documents'),
    ('rag:query', 'rag', 'Execute hybrid search and RAG queries'),
    ('conversations:read', 'conversations', 'View own conversations'),
    ('conversations:write', 'conversations', 'Create and send messages in conversations'),
    ('agents:read', 'agents', 'View available agents'),
    ('agents:manage', 'agents', 'Create and configure custom agents'),
    ('agents:execute', 'agents', 'Trigger autonomous agent executions'),
    ('agents:audit', 'agents', 'Inspect agent execution traces across org'),
    ('tools:read', 'tools', 'View registered tools and schemas'),
    ('tools:manage', 'tools', 'Enable/disable tools and HITL policies'),
    ('tools:audit', 'tools', 'View redacted tool execution logs'),
    ('workflows:read', 'workflows', 'View workflows and run history'),
    ('workflows:manage', 'workflows', 'Create and edit workflow DAGs'),
    ('workflows:execute', 'workflows', 'Trigger or cancel workflows'),
    ('analytics:read', 'analytics', 'View usage, cost, and RAG quality analytics')
ON CONFLICT (key) DO NOTHING;

-- System roles (organization_id IS NULL indicates global template)
INSERT INTO roles (organization_id, name, description, is_system) VALUES
    (NULL, 'owner', 'Full administrative control over organization', TRUE),
    (NULL, 'admin', 'Manage members, documents, agents, workflows, and analytics', TRUE),
    (NULL, 'member', 'Upload documents, query RAG, run agents and workflows', TRUE),
    (NULL, 'viewer', 'Read-only access to documents, RAG Q&A, and analytics', TRUE)
ON CONFLICT DO NOTHING;

-- Grant permissions to owner & admin
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name IN ('owner', 'admin') AND r.organization_id IS NULL
ON CONFLICT DO NOTHING;

-- Grant permissions to member
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
    'members:read', 'documents:read', 'documents:write', 'rag:query',
    'conversations:read', 'conversations:write', 'agents:read', 'agents:execute',
    'tools:read', 'workflows:read', 'workflows:execute'
)
WHERE r.name = 'member' AND r.organization_id IS NULL
ON CONFLICT DO NOTHING;

-- Grant permissions to viewer
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
    'documents:read', 'rag:query', 'conversations:read', 'agents:read', 'workflows:read'
)
WHERE r.name = 'viewer' AND r.organization_id IS NULL
ON CONFLICT DO NOTHING;

-- Active embedding model registry
INSERT INTO embedding_models (provider, model_name, dimensions, is_active) VALUES
    ('openai', 'text-embedding-3-small', 1536, TRUE),
    ('openai', 'text-embedding-3-large', 1536, FALSE),
    ('gemini', 'text-embedding-004', 768, FALSE)
ON CONFLICT (provider, model_name) DO NOTHING;

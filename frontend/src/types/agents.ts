export interface AgentItem {
  id: string;
  name: string;
  description: string;
  agentType: string;
  systemPrompt: string;
  modelTier: string;
  allowedTools: string[];
  requireApprovalFor: string[];
  status: string;
  maxSteps: number;
  maxTasks: number;
  timeoutSeconds: number;
  createdAt: string;
  _count?: { executions: number };
}

export interface AgentTaskItem {
  id: string;
  taskKey: string;
  taskDescription: string;
  taskType: string;
  dependencies: string[];
  completionCriteria?: string | null;
  status: string;
  attemptCount: number;
  result?: { summary?: string } | null;
  errorMessage?: string | null;
  durationMs?: number | null;
}

export interface AgentExecutionEventItem {
  id: string;
  sequenceNumber: number;
  eventType: string;
  nodeName?: string | null;
  message: string;
  eventData?: Record<string, unknown>;
  createdAt: string;
}

export interface AgentApprovalItem {
  id: string;
  executionId: string;
  operationName: string;
  riskTier: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
  approvalReason: string;
  rejectionReason?: string | null;
  argsPreview?: Record<string, unknown>;
  expiresAt?: string | null;
  createdAt: string;
  resolvedAt?: string | null;
  execution?: {
    id: string;
    goal: string;
    status: string;
    agent?: { name: string; agentType: string };
  };
  task?: { taskKey: string; taskDescription: string; taskType: string } | null;
}

export interface AgentCitationItem {
  citationIndex: number;
  documentId: string;
  documentName: string;
  chunkId: string;
  pageNumber: number;
  sectionTitle?: string | null;
  quotedText: string;
  relevanceScore: number;
}

export interface AgentExecutionItem {
  id: string;
  agentId: string;
  goal: string;
  interpretedObjective?: string | null;
  status: string;
  currentStep?: string | null;
  planJson: Array<{
    id?: string;
    step?: number;
    type?: string;
    owner?: string;
    description: string;
    dependencies?: string[];
    status: string;
    result_summary?: string;
    summary?: string;
    duration_ms?: number | null;
  }>;
  citationsJson?: AgentCitationItem[];
  pendingApprovalJson?: {
    approval_id?: string | null;
    operation_name?: string;
    tool_name?: string;
    risk_tier?: string;
    reason?: string;
  } | null;
  finalOutput?: string | null;
  stepsUsed: number;
  retryCount: number;
  totalTokens: number;
  durationMs?: number | null;
  modelProvider?: string | null;
  modelName?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  completedAt?: string | null;
  agent?: { name: string; agentType: string };
  tasks?: AgentTaskItem[];
  events?: AgentExecutionEventItem[];
  approvals?: AgentApprovalItem[];
}

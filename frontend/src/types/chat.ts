export interface ConversationItem {
  id: string;
  organizationId: string;
  userId: string;
  title: string;
  status: 'ACTIVE' | 'ARCHIVED';
  summary?: string | null;
  lastMessageAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageCitationItem {
  id?: string;
  citationIndex: number;
  documentId: string;
  documentName: string;
  chunkId?: string;
  pageNumber: number;
  sectionTitle?: string | null;
  quotedText: string;
  relevanceScore: number;
}

export interface GeneratedImagePayload {
  id?: string;
  imageDataUrl: string;
  mimeType: string;
  provider: string;
  model: string;
  prompt: string;
  aspectRatio?: string;
  width: number;
  height: number;
  latencyMs: number;
  isFavorite?: boolean;
  createdAt?: string;
  fallbackNotice?: string;
}

export interface GeneratedPdfPayload {
  title: string;
  filename: string;
  markdown: string;
  pageCount: number;
  sizeBytes: number;
  blobUrl?: string;
  downloadUrl?: string;
  previewUrl?: string;
  expiresAt?: string;
  engine: 'jspdf' | 'pdfkit';
}

export interface CouncilModelResult {
  id: string;
  roleLabel: string;
  provider: string;
  model: string;
  content: string;
  latencyMs: number;
  totalTokens: number;
  error?: string;
}

export interface CouncilEvaluationScore {
  index: number;
  clarity: number;
  accuracy: number;
  completeness: number;
  total: number;
  note: string;
}

export interface MultiModelCouncilPayload {
  conversationId: string;
  messageId: string;
  taskRoute: {
    taskType: string;
    label: string;
    reason: string;
  };
  results: CouncilModelResult[];
  evaluation: {
    winnerIndex: number;
    evaluatorModel: string;
    summary: string;
    scores: CouncilEvaluationScore[];
    unifiedAnswer: string;
  };
  totalLatencyMs: number;
}

export interface ChatMessageItem {
  id: string;
  conversationId: string;
  role: 'USER' | 'ASSISTANT' | 'SYSTEM' | 'TOOL';
  content: string;
  status: 'STREAMING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  sequenceNumber?: number;
  rewrittenQuery?: string | null;
  modelProvider?: string | null;
  modelName?: string | null;
  totalTokens?: number | null;
  latencyMs?: number | null;
  firstTokenMs?: number | null;
  evidenceStatus?: string | null;
  feedbackScore?: number | null;
  citations: MessageCitationItem[];
  generatedImage?: GeneratedImagePayload;
  generatedPdf?: GeneratedPdfPayload;
  council?: MultiModelCouncilPayload;
  attachedImageUrl?: string;
}

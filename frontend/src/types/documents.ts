export type DocumentProcessingStatus =
  | 'UPLOADED'
  | 'QUEUED'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED'
  | 'DELETING'
  | 'DELETED';

export interface DocumentJobSummary {
  id: string;
  status: string;
  progress: number;
  attemptCount: number;
  errorMessage: string | null;
}

export interface DocumentItem {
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
  processingStartedAt: string | null;
  processingCompletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  latestJob?: DocumentJobSummary | null;
}

export interface DocumentListResponse {
  data: DocumentItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface DocumentContentResponse {
  documentId: string;
  available: boolean;
  content: {
    processingVersion: number;
    pageCount: number;
    wordCount: number;
    charCount: number;
    sectionCount: number;
    inlineTextPreview: string;
    metadata: Record<string, unknown>;
    createdAt: string;
  } | null;
}

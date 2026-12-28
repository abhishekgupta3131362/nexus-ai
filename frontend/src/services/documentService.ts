import { apiClient } from '@/services/apiClient';
import type {
  DocumentContentResponse,
  DocumentItem,
  DocumentListResponse,
  DocumentProcessingStatus,
} from '@/types/documents';

export async function listDocuments(params: {
  page: number;
  limit: number;
  status?: DocumentProcessingStatus | '';
  search?: string;
}): Promise<DocumentListResponse> {
  const { data } = await apiClient.get<DocumentListResponse>('/documents', {
    params: {
      page: params.page,
      limit: params.limit,
      ...(params.status ? { status: params.status } : {}),
      ...(params.search ? { search: params.search } : {}),
    },
  });
  return data;
}

export async function uploadDocument(
  file: File,
  meta: { name?: string; description?: string },
  onProgress?: (percent: number) => void,
): Promise<{ document: DocumentItem; jobId: string; dispatched: boolean }> {
  const formData = new FormData();
  formData.append('file', file);
  if (meta.name?.trim()) formData.append('name', meta.name.trim());
  if (meta.description?.trim()) formData.append('description', meta.description.trim());

  const { data } = await apiClient.post('/documents/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: (event) => {
      if (event.total && onProgress) {
        onProgress(Math.round((event.loaded * 100) / event.total));
      }
    },
  });
  return data;
}

export async function fetchDocumentContent(documentId: string): Promise<DocumentContentResponse> {
  const { data } = await apiClient.get<DocumentContentResponse>(`/documents/${documentId}/content`);
  return data;
}

export async function reprocessDocument(documentId: string): Promise<{ jobId: string; status: string }> {
  const { data } = await apiClient.post(`/documents/${documentId}/reprocess`);
  return data;
}

export async function deleteDocument(documentId: string): Promise<{ deleted: boolean }> {
  const { data } = await apiClient.delete(`/documents/${documentId}`);
  return data;
}

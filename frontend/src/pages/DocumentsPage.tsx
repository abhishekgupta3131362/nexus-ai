import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { DocumentStatusBadge } from '@/components/DocumentStatusBadge';
import { DocumentUploadDropzone } from '@/components/DocumentUploadDropzone';
import { extractApiError } from '@/services/authService';
import {
  deleteDocument,
  fetchDocumentContent,
  listDocuments,
  reprocessDocument,
} from '@/services/documentService';
import type { DocumentItem, DocumentProcessingStatus } from '@/types/documents';
import { formatFileSize } from '@/utils/formatters';

export function DocumentsPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<DocumentProcessingStatus | ''>('');
  const [selectedDoc, setSelectedDoc] = useState<DocumentItem | null>(null);
  const [actionError, setActionError] = useState('');

  const docsQuery = useQuery({
    queryKey: ['documents', page, search, statusFilter],
    queryFn: () => listDocuments({ page, limit: 10, search, status: statusFilter }),
    refetchInterval: (query) => {
      const hasActive = query.state.data?.data.some(
        (d) => d.processingStatus === 'QUEUED' || d.processingStatus === 'PROCESSING',
      );
      return hasActive ? 4000 : false;
    },
  });

  const contentQuery = useQuery({
    queryKey: ['document-content', selectedDoc?.id],
    queryFn: () => fetchDocumentContent(selectedDoc!.id),
    enabled: Boolean(selectedDoc && selectedDoc.processingStatus === 'COMPLETED'),
  });

  const retryMutation = useMutation({
    mutationFn: (id: string) => reprocessDocument(id),
    onSuccess: () => {
      setActionError('');
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
    },
    onError: (err) => setActionError(extractApiError(err, 'Retry failed')),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteDocument(id),
    onSuccess: (_res, id) => {
      setActionError('');
      if (selectedDoc?.id === id) setSelectedDoc(null);
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
    },
    onError: (err) => setActionError(extractApiError(err, 'Delete failed')),
  });

  function confirmDelete(doc: DocumentItem) {
    if (window.confirm(`Delete "${doc.name}"? This removes the document and its extracted artifacts.`)) {
      deleteMutation.mutate(doc.id);
    }
  }

  return (
    <div className="space-y-6 max-w-6xl">
      <div>
        <h1 className="text-2xl font-bold text-white">Knowledge Base</h1>
        <p className="text-sm text-slate-400">
          Securely upload, track extraction status, inspect metadata, retry failed jobs, and manage organization documents.
        </p>
      </div>

      <DocumentUploadDropzone
        onUploaded={() => {
          setPage(1);
          void queryClient.invalidateQueries({ queryKey: ['documents'] });
        }}
      />

      {actionError && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {actionError}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search documents…"
            className="w-full rounded-lg border border-slate-700 bg-slate-900 pl-9 pr-3 py-2 text-sm text-white focus:border-brand-500 focus:outline-none"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as DocumentProcessingStatus | '');
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
        >
          <option value="">All statuses</option>
          <option value="QUEUED">Queued</option>
          <option value="PROCESSING">Processing</option>
          <option value="COMPLETED">Completed</option>
          <option value="FAILED">Failed</option>
        </select>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60">
        {docsQuery.isLoading ? (
          <p className="p-6 text-sm text-slate-400">Loading documents…</p>
        ) : docsQuery.isError ? (
          <p className="p-6 text-sm text-rose-300">
            {extractApiError(docsQuery.error, 'Failed to load documents')}
          </p>
        ) : docsQuery.data && docsQuery.data.data.length === 0 ? (
          <div className="p-10 text-center">
            <FileText className="mx-auto h-8 w-8 text-slate-600 mb-2" />
            <p className="text-sm font-medium text-slate-300">No documents found</p>
            <p className="text-xs text-slate-500">Upload a PDF, DOCX, TXT, or CSV file to begin ingestion.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-800 bg-slate-900 text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Size</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {docsQuery.data?.data.map((doc) => (
                  <tr
                    key={doc.id}
                    className="hover:bg-slate-800/40 cursor-pointer"
                    onClick={() => setSelectedDoc(doc)}
                  >
                    <td className="px-4 py-3">
                      <p className="font-medium text-white">{doc.name}</p>
                      <p className="text-xs text-slate-400">{doc.originalFilename}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs uppercase text-slate-300">
                      {doc.fileExtension}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">{formatFileSize(doc.fileSize)}</td>
                    <td className="px-4 py-3">
                      <DocumentStatusBadge status={doc.processingStatus} />
                    </td>
                    <td
                      className="px-4 py-3 text-right space-x-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {(doc.processingStatus === 'FAILED' || doc.processingStatus === 'COMPLETED') && (
                        <button
                          type="button"
                          onClick={() => retryMutation.mutate(doc.id)}
                          disabled={retryMutation.isPending}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                          title="Retry processing"
                        >
                          <RefreshCw className="h-3 w-3" /> Retry
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => confirmDelete(doc)}
                        disabled={deleteMutation.isPending}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10"
                        title="Delete document"
                      >
                        <Trash2 className="h-3 w-3" /> Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pagination */}
      {docsQuery.data && docsQuery.data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>
            Page {docsQuery.data.pagination.page} of {docsQuery.data.pagination.totalPages} (
            {docsQuery.data.pagination.total} documents)
          </span>
          <div className="space-x-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="rounded border border-slate-700 px-3 py-1 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= docsQuery.data.pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded border border-slate-700 px-3 py-1 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Details Panel */}
      {selectedDoc && (
        <div className="rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-3">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-base font-semibold text-white">{selectedDoc.name}</h2>
              <p className="text-xs text-slate-400">
                {selectedDoc.mimeType} • {formatFileSize(selectedDoc.fileSize)} • Provider:{' '}
                {selectedDoc.storageProvider}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDoc(null)}
              className="text-slate-400 hover:text-white"
              aria-label="Close details"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {selectedDoc.processingError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              <strong>Extraction Error:</strong> {selectedDoc.processingError}
            </div>
          )}

          {selectedDoc.processingStatus === 'COMPLETED' && (
            <div className="space-y-2">
              {contentQuery.isLoading && <p className="text-xs text-slate-400">Loading extracted preview…</p>}
              {contentQuery.data?.available && contentQuery.data.content && (
                <>
                  <p className="text-xs text-slate-400">
                    Pages: {contentQuery.data.content.pageCount} • Words:{' '}
                    {contentQuery.data.content.wordCount} • Sections:{' '}
                    {contentQuery.data.content.sectionCount}
                  </p>
                  <pre className="max-h-60 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300 whitespace-pre-wrap">
                    {contentQuery.data.content.inlineTextPreview}
                  </pre>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

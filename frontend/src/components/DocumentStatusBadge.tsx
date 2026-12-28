import type { DocumentProcessingStatus } from '@/types/documents';

const STYLES: Record<DocumentProcessingStatus, string> = {
  UPLOADED: 'bg-slate-700/40 text-slate-200 border-slate-600/40',
  QUEUED: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  PROCESSING: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  COMPLETED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  FAILED: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  DELETING: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
  DELETED: 'bg-slate-800 text-slate-500 border-slate-700',
};

export function DocumentStatusBadge({ status }: { status: DocumentProcessingStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${STYLES[status]}`}
    >
      {status}
    </span>
  );
}

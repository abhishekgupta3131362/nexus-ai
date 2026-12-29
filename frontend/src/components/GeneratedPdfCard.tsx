import { useState } from 'react';
import { Check, Copy, Download, ExternalLink, FileDown, Link2, Pencil } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { GeneratedPdfPayload } from '@/types/chat';

interface GeneratedPdfCardProps {
  pdf: GeneratedPdfPayload;
  dark?: boolean;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function GeneratedPdfCard({ pdf, dark = false }: GeneratedPdfCardProps) {
  const navigate = useNavigate();
  const [copiedLink, setCopiedLink] = useState(false);

  const downloadHref = pdf.downloadUrl || pdf.blobUrl || '#';
  const previewHref = pdf.previewUrl || pdf.blobUrl || pdf.downloadUrl || '#';

  function handleCopyLink() {
    if (!pdf.downloadUrl) return;
    void navigator.clipboard?.writeText(pdf.downloadUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1600);
  }

  function handleOpenStudio() {
    navigate('/pdf', { state: { title: pdf.title, content: pdf.markdown } });
  }

  const cardClass = dark
    ? 'rounded-xl border border-amber-500/35 bg-slate-950/80 p-3.5 space-y-3'
    : 'rounded-xl border border-amber-300 bg-amber-50/70 p-3.5 space-y-3';

  const titleClass = dark ? 'text-slate-100' : 'text-zinc-900';
  const metaClass = dark ? 'text-slate-400' : 'text-zinc-600';
  const linkBoxClass = dark
    ? 'flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900/90 px-2.5 py-1.5 text-[11px] text-amber-300'
    : 'flex items-center gap-2 rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-[11px] text-amber-800';
  const secondaryBtn = dark
    ? 'inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800 transition'
    : 'inline-flex items-center gap-1 rounded-lg border border-[#e7e5e4] bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-stone-100 transition';

  return (
    <div className={cardClass}>
      <div className="flex items-start gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#c96d1b] text-white shadow-sm">
          <FileDown className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className={`truncate text-sm font-semibold ${titleClass}`}>{pdf.filename}</p>
          <p className={`text-[11px] mt-0.5 ${metaClass}`}>
            {pdf.pageCount} {pdf.pageCount === 1 ? 'page' : 'pages'} • {formatSize(pdf.sizeBytes)} •{' '}
            {pdf.downloadUrl ? 'Direct download link (valid 1 hr)' : 'Ready to download'}
          </p>
        </div>
      </div>

      {pdf.downloadUrl && (
        <div className={linkBoxClass}>
          <Link2 className="h-3.5 w-3.5 shrink-0 opacity-80" />
          <a
            href={pdf.downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            download={pdf.filename}
            className="min-w-0 flex-1 truncate underline decoration-amber-500/50 hover:decoration-amber-500"
            title={pdf.downloadUrl}
          >
            {pdf.downloadUrl}
          </a>
          <button
            type="button"
            onClick={handleCopyLink}
            className="shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium hover:bg-amber-500/15"
            title="Copy download link"
          >
            {copiedLink ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
            {copiedLink ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <a
          href={downloadHref}
          download={pdf.filename}
          target={pdf.downloadUrl ? '_blank' : undefined}
          rel={pdf.downloadUrl ? 'noopener noreferrer' : undefined}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#c96d1b] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#b55e14] transition"
        >
          <Download className="h-3.5 w-3.5" /> Download PDF
        </a>
        <a
          href={previewHref}
          target="_blank"
          rel="noopener noreferrer"
          className={secondaryBtn}
        >
          <ExternalLink className="h-3.5 w-3.5" /> Open PDF
        </a>
        <button type="button" onClick={handleOpenStudio} className={secondaryBtn}>
          <Pencil className="h-3.5 w-3.5" /> Edit in PDF Studio →
        </button>
      </div>
    </div>
  );
}

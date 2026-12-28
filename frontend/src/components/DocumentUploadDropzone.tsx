import { useRef, useState, type DragEvent, type InputHTMLAttributes } from 'react';
import { FileUp, FolderUp, ImagePlus, UploadCloud } from 'lucide-react';
import { extractApiError } from '@/services/authService';
import { uploadDocument } from '@/services/documentService';
import { validateClientFile } from '@/utils/formatters';

interface DocumentUploadDropzoneProps {
  onUploaded: () => void;
  compact?: boolean;
}

interface UploadItemResult {
  name: string;
  status: 'uploading' | 'ok' | 'skipped' | 'error';
  detail?: string;
}

export function DocumentUploadDropzone({ onUploaded, compact = false }: DocumentUploadDropzoneProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [results, setResults] = useState<UploadItemResult[]>([]);

  async function handleFiles(fileList: FileList | File[] | null | undefined) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setUploading(true);
    const nextResults: UploadItemResult[] = [];
    let anyUploaded = false;

    for (const file of files) {
      const validationError = validateClientFile(file);
      if (validationError) {
        nextResults.push({ name: file.name, status: 'skipped', detail: validationError });
        setResults([...nextResults]);
        continue;
      }

      nextResults.push({ name: file.name, status: 'uploading' });
      const idx = nextResults.length - 1;
      setResults([...nextResults]);

      try {
        const res = await uploadDocument(file, {
          name: file.name,
        });
        nextResults[idx] = {
          name: file.name,
          status: 'ok',
          detail: res.dispatched ? 'Indexed into pgvector' : 'Queued',
        };
        anyUploaded = true;
      } catch (err) {
        const msg = extractApiError(err, 'Upload failed');
        nextResults[idx] = {
          name: file.name,
          status: msg.toLowerCase().includes('already exists') ? 'skipped' : 'error',
          detail: msg,
        };
      }
      setResults([...nextResults]);
    }

    setUploading(false);
    if (anyUploaded) onUploaded();
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (folderInputRef.current) folderInputRef.current.value = '';
    if (imageInputRef.current) imageInputRef.current.value = '';
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    void handleFiles(e.dataTransfer.files);
  }

  const folderAttrs = { webkitdirectory: '', directory: '' } as InputHTMLAttributes<HTMLInputElement>;

  return (
    <div className="space-y-3">
      {/* Hidden pickers */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.docx,.txt,.csv,.md,.json"
        className="hidden"
        onChange={(e) => void handleFiles(e.target.files)}
        aria-label="Upload files"
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...folderAttrs}
        className="hidden"
        onChange={(e) => void handleFiles(e.target.files)}
        aria-label="Upload folder"
      />
      <input
        ref={imageInputRef}
        type="file"
        multiple
        accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => void handleFiles(e.target.files)}
        aria-label="Upload images"
      />

      {compact ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex flex-wrap items-center gap-2 rounded-xl border p-2.5 transition ${
            dragging
              ? 'border-indigo-400 bg-indigo-500/10'
              : 'border-slate-800 bg-slate-900/60'
          }`}
        >
          <span className="text-xs text-slate-400 mr-1">Attach to RAG:</span>
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-indigo-500 hover:text-white disabled:opacity-50"
          >
            <FileUp className="h-3.5 w-3.5 text-indigo-400" /> File
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-indigo-500 hover:text-white disabled:opacity-50"
          >
            <FolderUp className="h-3.5 w-3.5 text-amber-400" /> Folder
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => imageInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-indigo-500 hover:text-white disabled:opacity-50"
          >
            <ImagePlus className="h-3.5 w-3.5 text-emerald-400" /> Image (Vision OCR)
          </button>
          <span className="ml-auto text-[11px] text-slate-500 hidden sm:inline">
            PDF, DOCX, TXT, CSV, MD, JSON, PNG, JPG, WEBP
          </span>
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-7 text-center transition ${
            dragging
              ? 'border-indigo-400 bg-indigo-500/10'
              : 'border-slate-700 bg-slate-900/50 hover:border-slate-500'
          }`}
        >
          <UploadCloud className="h-8 w-8 text-indigo-400 mb-2" />
          <p className="text-sm font-medium text-white">Drop files, folders, or images here</p>
          <p className="mt-1 text-xs text-slate-400 mb-4">
            PDF, DOCX, TXT, CSV, MD, JSON &amp; Images (PNG, JPG, WEBP via Gemini Vision OCR) — max 25 MB each
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-500 disabled:opacity-50"
            >
              <FileUp className="h-3.5 w-3.5" /> Upload File(s)
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => folderInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
            >
              <FolderUp className="h-3.5 w-3.5 text-amber-300" /> Upload Folder
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => imageInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
            >
              <ImagePlus className="h-3.5 w-3.5 text-emerald-300" /> Upload Image
            </button>
          </div>
        </div>
      )}

      {results.length > 0 && (
        <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 space-y-1 max-h-40 overflow-y-auto">
          {results.map((r, i) => (
            <div key={`${r.name}-${i}`} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate text-slate-200">{r.name}</span>
              <span
                className={
                  r.status === 'ok'
                    ? 'text-emerald-300 shrink-0'
                    : r.status === 'error'
                      ? 'text-rose-300 shrink-0'
                      : r.status === 'skipped'
                        ? 'text-amber-300 shrink-0'
                        : 'text-sky-300 shrink-0'
                }
              >
                {r.status === 'uploading' ? 'Uploading…' : r.detail ?? r.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

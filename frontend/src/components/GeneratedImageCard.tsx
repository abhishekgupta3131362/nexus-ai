import { useState } from 'react';
import { Check, Copy, Download, Expand, Image as ImageIcon, Sparkles, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { GeneratedImagePayload } from '@/types/chat';
import { copyImageDataUrlToClipboard } from '@/utils/clipboardImage';

interface GeneratedImageCardProps {
  image: GeneratedImagePayload;
  dark?: boolean;
}

export function GeneratedImageCard({ image, dark = false }: GeneratedImageCardProps) {
  const [copied, setCopied] = useState(false);
  const [imgCopyState, setImgCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [expanded, setExpanded] = useState(false);

  const ext = image.mimeType.includes('png') ? 'png' : image.mimeType.includes('webp') ? 'webp' : 'jpg';
  const safeName =
    image.prompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 42) || 'rockai-image';

  function handleDownload() {
    const a = document.createElement('a');
    a.href = image.imageDataUrl;
    a.download = `${safeName}.${ext}`;
    a.click();
  }

  function handleCopyPrompt() {
    void navigator.clipboard?.writeText(image.prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function handleCopyImage() {
    try {
      const ok = await copyImageDataUrlToClipboard(image.imageDataUrl);
      setImgCopyState(ok ? 'copied' : 'failed');
    } catch {
      setImgCopyState('failed');
    }
    setTimeout(() => setImgCopyState('idle'), 1800);
  }

  const cardClass = dark
    ? 'rounded-xl border border-slate-700/80 bg-slate-950/70 p-3 space-y-2.5'
    : 'rounded-xl border border-[#eceae6] bg-[#fafaf9] p-3 space-y-2.5';

  const metaClass = dark ? 'text-slate-400' : 'text-zinc-500';
  const btnClass = dark
    ? 'inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 transition'
    : 'inline-flex items-center gap-1 rounded-lg border border-[#e7e5e4] bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-stone-100 transition';

  return (
    <>
      <div className={cardClass}>
        <div className="relative group overflow-hidden rounded-lg bg-black/5">
          <img
            src={image.imageDataUrl}
            alt={image.prompt}
            className="w-full max-h-[460px] object-contain rounded-lg cursor-zoom-in"
            onClick={() => setExpanded(true)}
          />
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="absolute top-2.5 right-2.5 rounded-lg bg-black/60 p-1.5 text-white opacity-0 group-hover:opacity-100 transition"
            title="View full size"
          >
            <Expand className="h-3.5 w-3.5" />
          </button>
        </div>

        <p className={`text-xs leading-relaxed ${dark ? 'text-slate-300' : 'text-zinc-700'}`}>
          <span className="font-semibold">Prompt:</span> {image.prompt}
        </p>

        {image.fallbackNotice && (
          <p className="rounded-lg border border-amber-300/70 bg-amber-50 px-2.5 py-1 text-[11px] text-amber-800">
            ⚠️ {image.fallbackNotice}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className={`inline-flex flex-wrap items-center gap-1.5 text-[10px] ${metaClass}`}>
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700">
              <Sparkles className="h-2.5 w-2.5" /> {image.provider} • {image.model}
            </span>
            <span>{image.width}×{image.height}</span>
            <span>• {(image.latencyMs / 1000).toFixed(1)}s</span>
            {image.id && (
              <Link
                to="/gallery"
                className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 hover:underline"
              >
                Saved to Gallery →
              </Link>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => void handleCopyImage()} className={btnClass}>
              {imgCopyState === 'copied' ? (
                <Check className="h-3 w-3 text-emerald-500" />
              ) : (
                <ImageIcon className="h-3 w-3" />
              )}
              {imgCopyState === 'copied'
                ? 'Image copied'
                : imgCopyState === 'failed'
                  ? 'Copy failed'
                  : 'Copy image'}
            </button>
            <button type="button" onClick={handleCopyPrompt} className={btnClass}>
              {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
              {copied ? 'Copied' : 'Copy prompt'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1 rounded-lg bg-[#c96d1b] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#b55e14] transition"
            >
              <Download className="h-3 w-3" /> Download
            </button>
          </div>
        </div>
      </div>

      {expanded && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          onClick={() => setExpanded(false)}
        >
          <div className="relative max-w-4xl w-full space-y-3" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="absolute -top-10 right-0 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
              aria-label="Close preview"
            >
              <X className="h-4 w-4" />
            </button>
            <img
              src={image.imageDataUrl}
              alt={image.prompt}
              className="w-full max-h-[82vh] object-contain rounded-xl shadow-2xl"
            />
          </div>
        </div>
      )}
    </>
  );
}

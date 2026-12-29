import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  Expand,
  Eye,
  Loader2,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export const KROKI_ENGINES = [
  { id: 'd2', label: 'D2 (Modern Architecture)' },
  { id: 'plantuml', label: 'PlantUML (UML / Sequence)' },
  { id: 'graphviz', label: 'Graphviz (DOT)' },
  { id: 'c4plantuml', label: 'C4 PlantUML' },
  { id: 'bpmn', label: 'BPMN (Process)' },
  { id: 'blockdiag', label: 'BlockDiag' },
  { id: 'seqdiag', label: 'SeqDiag' },
  { id: 'actdiag', label: 'ActDiag' },
  { id: 'nwdiag', label: 'NwDiag (Network)' },
  { id: 'erd', label: 'ERD (Database)' },
  { id: 'nomnoml', label: 'Nomnoml' },
  { id: 'svgbob', label: 'Svgbob (ASCII Art)' },
  { id: 'pikchr', label: 'Pikchr' },
  { id: 'wavedrom', label: 'WaveDrom (Timing)' },
  { id: 'dbml', label: 'DBML (Schema)' },
  { id: 'vegalite', label: 'Vega-Lite (Data Chart)' },
] as const;

export type KrokiEngineId = (typeof KROKI_ENGINES)[number]['id'];

const ALLOWED_KROKI_HOSTS = new Set<string>(KROKI_ENGINES.map((e) => e.id));

interface KrokiDiagramProps {
  engine: string;
  code: string;
  compact?: boolean;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function exportSvgUrlToPng(svgUrl: string, filename: string) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('PNG export failed'));
    img.src = svgUrl;
  });
  const w = img.naturalWidth || 960;
  const h = img.naturalHeight || 600;
  const scale = 2;
  const pad = 24;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((w + pad * 2) * scale);
  canvas.height = Math.round((h + pad * 2) * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#f6f7f9';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, pad * scale, pad * scale, w * scale, h * scale);
  await new Promise<void>((resolve) => {
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, filename);
      resolve();
    }, 'image/png');
  });
}

export function KrokiDiagram({ engine, code, compact = false }: KrokiDiagramProps) {
  const normalizedEngine = engine.toLowerCase() === 'dot' ? 'graphviz' : engine.toLowerCase();
  const [svgText, setSvgText] = useState('');
  const [svgUrl, setSvgUrl] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [showCode, setShowCode] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const prevUrlRef = useRef<string>('');

  useEffect(() => {
    let active = true;
    const trimmed = code.trim();
    if (!trimmed || !ALLOWED_KROKI_HOSTS.has(normalizedEngine)) {
      setLoading(false);
      if (!ALLOWED_KROKI_HOSTS.has(normalizedEngine)) {
        setError(`Unsupported Kroki engine: ${normalizedEngine}`);
      }
      return;
    }

    setLoading(true);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const resp = await fetch(`https://kroki.io/${encodeURIComponent(normalizedEngine)}/svg`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          body: trimmed,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]),
        });
        if (!resp.ok) {
          const msg = await resp.text().catch(() => '');
          throw new Error(msg.replace(/\s+/g, ' ').slice(0, 180) || `HTTP ${resp.status}`);
        }
        const text = await resp.text();
        if (!active) return;
        // Render external SVG strictly via Blob URL inside <img> for complete zero-XSS sandboxing.
        const blobUrl = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }));
        if (prevUrlRef.current) URL.revokeObjectURL(prevUrlRef.current);
        prevUrlRef.current = blobUrl;
        setSvgText(text);
        setSvgUrl(blobUrl);
        setError('');
      } catch (err) {
        if (!active || (err as Error)?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Kroki render failed');
        setSvgUrl('');
        setSvgText('');
      } finally {
        if (active) setLoading(false);
      }
    }, 350);

    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [normalizedEngine, code]);

  useEffect(() => {
    return () => {
      if (prevUrlRef.current) URL.revokeObjectURL(prevUrlRef.current);
    };
  }, []);

  function handleCopy() {
    void navigator.clipboard?.writeText(code.trim());
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  function handleDownloadSvg() {
    if (!svgText) return;
    downloadBlob(
      new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }),
      `rockai-${normalizedEngine}.svg`,
    );
  }

  async function handleDownloadPng() {
    if (!svgUrl) return;
    try {
      await exportSvgUrlToPng(svgUrl, `rockai-${normalizedEngine}.png`);
    } catch {
      handleDownloadSvg();
    }
  }

  return (
    <>
      <div className="my-3 rounded-2xl border border-[#eceae6] bg-white shadow-[0_6px_24px_-16px_rgba(24,24,27,0.18)] overflow-hidden text-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 bg-[#fafaf9] px-3 py-2">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-teal-800">
            <Sparkles className="h-3.5 w-3.5 text-teal-600" />
            Kroki • {normalizedEngine.toUpperCase()}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {!showCode && svgUrl && (
              <>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
                  className="rounded-md border border-stone-200 bg-white p-1 text-zinc-600 hover:bg-stone-100"
                  title="Zoom out"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="rounded-md px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 hover:bg-stone-100"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
                  className="rounded-md border border-stone-200 bg-white p-1 text-zinc-600 hover:bg-stone-100"
                  title="Zoom in"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  className="rounded-md border border-stone-200 bg-white p-1 text-zinc-600 hover:bg-stone-100"
                  title="Full screen"
                >
                  <Expand className="h-3.5 w-3.5" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setShowCode((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[10px] font-medium text-zinc-700 hover:bg-stone-100"
            >
              {showCode ? <Eye className="h-3 w-3" /> : <Code2 className="h-3 w-3" />}
              {showCode ? 'Preview' : 'Code'}
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[10px] font-medium text-zinc-700 hover:bg-stone-100"
            >
              {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            {svgUrl && (
              <>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[10px] font-medium text-zinc-700 hover:bg-stone-100"
                >
                  <Download className="h-3 w-3" /> SVG
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadPng()}
                  className="inline-flex items-center gap-1 rounded-md bg-teal-700 px-2 py-1 text-[10px] font-semibold text-white hover:bg-teal-600"
                >
                  <Download className="h-3 w-3" /> PNG
                </button>
              </>
            )}
          </div>
        </div>

        {showCode ? (
          <pre className="overflow-x-auto bg-zinc-950 p-4 text-xs text-zinc-100 leading-relaxed">
            <code>{code.trim()}</code>
          </pre>
        ) : loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin text-teal-600" /> Rendering via Kroki ({normalizedEngine})…
          </div>
        ) : error ? (
          <div className="space-y-2 p-4">
            <p className="text-xs font-medium text-amber-800">Kroki render error: {error}</p>
            <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-3 text-[11px] text-zinc-200">
              <code>{code.trim()}</code>
            </pre>
          </div>
        ) : (
          <div className={`overflow-auto bg-[#f6f7f9] p-5 ${compact ? 'max-h-[460px]' : 'max-h-[640px]'}`}>
            <img
              src={svgUrl}
              alt={`${normalizedEngine} diagram`}
              className="mx-auto max-w-full origin-top transition-transform duration-150"
              style={{ transform: `scale(${zoom})` }}
            />
          </div>
        )}
      </div>

      {expanded && svgUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          onClick={() => setExpanded(false)}
        >
          <div
            className="relative max-w-6xl w-full max-h-[90vh] overflow-auto rounded-2xl bg-[#f6f7f9] p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="sticky top-0 float-right rounded-lg bg-white p-2 text-zinc-600 shadow-xs hover:bg-stone-100"
              aria-label="Close diagram preview"
            >
              <X className="h-4 w-4" />
            </button>
            <img src={svgUrl} alt={`${normalizedEngine} diagram`} className="mx-auto max-w-full pt-4" />
          </div>
        </div>
      )}
    </>
  );
}

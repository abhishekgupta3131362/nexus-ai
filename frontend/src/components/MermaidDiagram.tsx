import { useEffect, useId, useState } from 'react';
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
import { useNavigate } from 'react-router-dom';

interface MermaidDiagramProps {
  code: string;
  compact?: boolean;
  hideStudioLink?: boolean;
}

let mermaidInitPromise: Promise<typeof import('mermaid')['default']> | null = null;

function getMermaid() {
  if (!mermaidInitPromise) {
    mermaidInitPromise = import('mermaid').then((mod) => {
      const m = mod.default;
      m.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
        themeVariables: {
          background: '#f6f7f9',
          primaryColor: '#dbeafe',
          primaryTextColor: '#1e3a8a',
          primaryBorderColor: '#1d4ed8',
          secondaryColor: '#bbf7d0',
          secondaryTextColor: '#14532d',
          secondaryBorderColor: '#15803d',
          tertiaryColor: '#fed7aa',
          tertiaryTextColor: '#7c2d12',
          tertiaryBorderColor: '#ea580c',
          lineColor: '#475569',
          textColor: '#1e293b',
          fontSize: '14px',
          nodeBorder: '#1d4ed8',
          clusterBkg: '#ffffff',
          clusterBorder: '#cbd5e1',
          edgeLabelBackground: '#f6f7f9',
          actorBkg: '#dbeafe',
          actorBorder: '#1d4ed8',
          actorTextColor: '#1e3a8a',
          signalColor: '#475569',
          signalTextColor: '#1e293b',
          noteBkgColor: '#fef3c7',
          noteBorderColor: '#ea580c',
          noteTextColor: '#7c2d12',
          attributeBackgroundColorOdd: '#f8fafc',
          attributeBackgroundColorEven: '#ffffff',
        },
        flowchart: {
          curve: 'basis',
          padding: 18,
          nodeSpacing: 54,
          rankSpacing: 56,
        },
        sequence: {
          useMaxWidth: true,
          mirrorActors: false,
        },
      });
      return m;
    });
  }
  return mermaidInitPromise;
}

/**
 * Automatically applies the vibrant color-coded flowchart theme (Teal Start/End,
 * Blue Process, Orange Decision, Green Action) when a flowchart has no custom classDef rules.
 */
function enhanceFlowchartCode(raw: string): string {
  const trimmed = raw.trim();
  if (!/^(flowchart|graph)\s+(TD|TB|BT|RL|LR)\b/i.test(trimmed)) return trimmed;
  if (/\bclassDef\b/i.test(trimmed)) return trimmed;

  const lines = trimmed.split('\n');
  const startEndIds = new Set<string>();
  const decisionIds = new Set<string>();
  const processIds = new Set<string>();
  const actionIds = new Set<string>();

  for (const line of lines) {
    // Match NodeID{"..."} or NodeID{...} (decisions)
    for (const m of line.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\s*\{[^}]+\}/g)) {
      decisionIds.add(m[1]);
    }
    // Match NodeID["..."], NodeID([...]), NodeID([...]) labels
    for (const m of line.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\s*(?:\[\("?([^"\])]+)"?\)\]|\(\("?([^"\])]+)"?\)\)|\(\["?([^"\])]+)"?\]\)|\["?([^"\]]+)"?\]|\("?([^")]+)"?\))/g)) {
      const id = m[1];
      const label = (m[2] || m[3] || m[4] || m[5] || m[6] || '').toLowerCase();
      if (decisionIds.has(id)) continue;
      if (/\b(start|begin|end|finish|done|complete|stop|return)\b/.test(label)) {
        startEndIds.add(id);
      } else if (/\b(ship|send|save|approve|restock|success|notify|email|deploy|publish|yes|confirm|create|render|result|output|allow)\b/.test(label)) {
        actionIds.add(id);
      } else {
        processIds.add(id);
      }
    }
  }

  const additions = [
    '',
    '    classDef startEnd fill:#b2f5ea,stroke:#047857,stroke-width:3px,color:#064e3b',
    '    classDef process fill:#dbeafe,stroke:#1d4ed8,stroke-width:3px,color:#1e3a8a',
    '    classDef decision fill:#fed7aa,stroke:#ea580c,stroke-width:3px,color:#7c2d12',
    '    classDef action fill:#bbf7d0,stroke:#15803d,stroke-width:3px,color:#14532d',
    '    linkStyle default stroke:#475569,stroke-width:2.5px',
  ];
  if (startEndIds.size) additions.push(`    class ${[...startEndIds].join(',')} startEnd`);
  if (processIds.size) additions.push(`    class ${[...processIds].join(',')} process`);
  if (decisionIds.size) additions.push(`    class ${[...decisionIds].join(',')} decision`);
  if (actionIds.size) additions.push(`    class ${[...actionIds].join(',')} action`);

  return `${trimmed}\n${additions.join('\n')}`;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function exportSvgToPng(svgMarkup: string, filename: string) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml');
  const svgEl = doc.documentElement;
  const vb = svgEl.getAttribute('viewBox')?.split(/\s+/).map(Number);
  const width = vb && vb.length === 4 ? vb[2] : Number.parseFloat(svgEl.getAttribute('width') || '960') || 960;
  const height = vb && vb.length === 4 ? vb[3] : Number.parseFloat(svgEl.getAttribute('height') || '600') || 600;

  const scale = 2;
  const pad = 28;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((width + pad * 2) * scale);
  canvas.height = Math.round((height + pad * 2) * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#f6f7f9';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('PNG export failed'));
      img.src = url;
    });
    ctx.drawImage(img, pad * scale, pad * scale, width * scale, height * scale);
    await new Promise<void>((resolve) => {
      canvas.toBlob((pngBlob) => {
        if (pngBlob) downloadBlob(pngBlob, filename);
        resolve();
      }, 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function MermaidDiagram({ code, compact = false, hideStudioLink = false }: MermaidDiagramProps) {
  const navigate = useNavigate();
  const reactId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [rendering, setRendering] = useState<boolean>(true);
  const [showCode, setShowCode] = useState<boolean>(false);
  const [zoom, setZoom] = useState<number>(1);
  const [copied, setCopied] = useState<boolean>(false);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [pngBusy, setPngBusy] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg('');
      setError('');
      setRendering(false);
      return;
    }

    setRendering(true);
    const timer = window.setTimeout(async () => {
      try {
        const mermaid = await getMermaid();
        const renderId = `mmd_${reactId}_${Date.now()}`;
        const styledCode = enhanceFlowchartCode(trimmed);
        const { svg: rendered } = await mermaid.render(renderId, styledCode);
        if (!active) return;
        setSvg(rendered);
        setError('');
      } catch (err) {
        if (!active) return;
        setSvg('');
        setError(err instanceof Error ? err.message.split('\n')[0] : 'Invalid Mermaid syntax');
      } finally {
        if (active) setRendering(false);
      }
    }, 220);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [code, reactId]);

  function handleCopy() {
    void navigator.clipboard?.writeText(code.trim());
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  function handleDownloadSvg() {
    if (!svg) return;
    downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), 'rockai-diagram.svg');
  }

  async function handleDownloadPng() {
    if (!svg || pngBusy) return;
    setPngBusy(true);
    try {
      await exportSvgToPng(svg, 'rockai-diagram.png');
    } catch {
      // Fallback gracefully to SVG if browser blocks canvas tainting
      handleDownloadSvg();
    } finally {
      setPngBusy(false);
    }
  }

  return (
    <>
      <div className="my-3 rounded-2xl border border-[#eceae6] bg-white shadow-[0_6px_24px_-16px_rgba(24,24,27,0.18)] overflow-hidden text-zinc-900">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 bg-[#fafaf9] px-3 py-2">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800">
            <Sparkles className="h-3.5 w-3.5 text-amber-600" />
            Mermaid Diagram
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {!showCode && svg && (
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
                  title="Reset zoom"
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

            {svg && (
              <>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[10px] font-medium text-zinc-700 hover:bg-stone-100"
                  title="Download vector SVG"
                >
                  <Download className="h-3 w-3" /> SVG
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadPng()}
                  className="inline-flex items-center gap-1 rounded-md bg-[#c96d1b] px-2 py-1 text-[10px] font-semibold text-white hover:bg-[#b55e14]"
                  title="Download 2× Retina PNG"
                >
                  <Download className="h-3 w-3" /> {pngBusy ? '…' : 'PNG'}
                </button>
              </>
            )}

            {!hideStudioLink && (
              <button
                type="button"
                onClick={() => navigate('/diagrams', { state: { code: code.trim() } })}
                className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800 hover:bg-amber-100"
              >
                Edit →
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        {showCode ? (
          <pre className="overflow-x-auto bg-zinc-950 p-4 text-xs text-zinc-100 leading-relaxed">
            <code>{code.trim()}</code>
          </pre>
        ) : rendering ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin text-amber-600" /> Rendering diagram…
          </div>
        ) : error ? (
          <div className="space-y-2 p-4">
            <p className="text-xs font-medium text-amber-800">
              Diagram syntax couldn&apos;t render yet ({error}). You can edit it in Diagram Studio or toggle Code.
            </p>
            <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-3 text-[11px] text-zinc-200">
              <code>{code.trim()}</code>
            </pre>
          </div>
        ) : (
          <div className={`overflow-auto bg-[#f6f7f9] p-5 ${compact ? 'max-h-[460px]' : 'max-h-[640px]'}`}>
            <div
              className="mx-auto flex justify-center origin-top transition-transform duration-150"
              style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
              // Mermaid runs with securityLevel: 'strict'
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        )}
      </div>

      {/* Fullscreen Lightbox */}
      {expanded && svg && (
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
              className="sticky top-0 float-right rounded-lg bg-stone-100 p-2 text-zinc-600 hover:bg-stone-200"
              aria-label="Close diagram preview"
            >
              <X className="h-4 w-4" />
            </button>
            <div
              className="flex justify-center pt-4"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        </div>
      )}
    </>
  );
}

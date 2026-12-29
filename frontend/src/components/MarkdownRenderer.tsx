import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { KrokiDiagram } from '@/components/KrokiDiagram';
import { MermaidDiagram } from '@/components/MermaidDiagram';
import { stripFakeBase64Pdf } from '@/utils/pdfExport';

const KROKI_LANGS = new Set([
  'd2',
  'plantuml',
  'graphviz',
  'dot',
  'c4plantuml',
  'bpmn',
  'blockdiag',
  'seqdiag',
  'actdiag',
  'nwdiag',
  'erd',
  'nomnoml',
  'svgbob',
  'pikchr',
  'wavedrom',
  'dbml',
]);

interface MarkdownRendererProps {
  content: string;
}

/**
 * Normalizes common LaTeX delimiters (\( ... \) and \[ ... \]) to $...$ / $$...$$
 * so remark-math renders both styles cleanly without leaking raw LaTeX backslashes.
 */
function normalizeMathDelimiters(text: string): string {
  return text
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);
}

function CodeBlock({ language, value }: { language: string; value: string }) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    void navigator.clipboard?.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-100">
      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/90 px-3 py-1.5 text-[10px] font-medium text-zinc-400">
        <span className="uppercase tracking-wider">{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 text-xs leading-relaxed">
        <code>{value}</code>
      </pre>
    </div>
  );
}

export function MarkdownRenderer({ content }: MarkdownRendererProps) {
  return (
    <div className="markdown-body text-sm leading-relaxed text-slate-100 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          code({ className, children, ...props }) {
            const match = /language-([\w-]+)/.exec(className || '');
            const lang = (match?.[1] || '').toLowerCase();
            const raw = String(children).replace(/\n$/, '');
            const isBlock = Boolean(match) || raw.includes('\n');

            if (lang === 'mermaid') {
              return <MermaidDiagram code={raw} compact />;
            }
            if (KROKI_LANGS.has(lang)) {
              return <KrokiDiagram engine={lang} code={raw} compact />;
            }
            if (isBlock) {
              return <CodeBlock language={lang} value={raw} />;
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          },
        }}
      >
        {normalizeMathDelimiters(stripFakeBase64Pdf(content))}
      </ReactMarkdown>
    </div>
  );
}

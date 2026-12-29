import { useState, type ReactNode } from 'react';
import { Check, Code2, Copy } from 'lucide-react';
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

const LANG_LABELS: Record<string, string> = {
  py: 'Python',
  python: 'Python',
  js: 'JavaScript',
  javascript: 'JavaScript',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  jsx: 'JSX',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
  cs: 'C#',
  go: 'Go',
  rust: 'Rust',
  sql: 'SQL',
  html: 'HTML',
  css: 'CSS',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  bash: 'Bash',
  sh: 'Shell',
  powershell: 'PowerShell',
};

const KEYWORDS = new Set([
  'def', 'return', 'if', 'elif', 'else', 'for', 'while', 'in', 'or', 'and', 'not',
  'is', 'None', 'True', 'False', 'class', 'import', 'from', 'as', 'pass', 'break',
  'continue', 'try', 'except', 'finally', 'with', 'lambda', 'yield', 'async', 'await',
  'const', 'let', 'var', 'function', 'new', 'typeof', 'instanceof', 'export', 'default',
  'switch', 'case', 'throw', 'catch', 'null', 'undefined', 'true', 'false', 'public',
  'private', 'protected', 'static', 'void', 'int', 'float', 'double', 'boolean', 'string',
  'struct', 'enum', 'interface', 'type', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE',
  'DELETE', 'JOIN', 'GROUP', 'BY', 'ORDER', 'LIMIT', 'CREATE', 'TABLE', 'VALUES',
]);

const TOKEN_RE =
  /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|#.*|\/\/.*|==|!=|<=|>=|=>|->|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b|[+\-*/%=<>])/g;

/**
 * Lightweight, XSS-safe light-theme syntax highlighter matching the clean
 * off-white code card aesthetic (zero dangerouslySetInnerHTML, zero extra deps).
 */
function highlightCodeLine(line: string, lineIdx: number, lang: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;
  const allowHashComment = !['js', 'javascript', 'ts', 'typescript', 'tsx', 'jsx', 'java', 'cpp', 'c', 'cs', 'go', 'rust'].includes(lang);

  while ((match = TOKEN_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    const nextChar = line[match.index + token.length];
    let color = '#1f2937';
    let fontStyle: 'normal' | 'italic' = 'normal';
    let fontWeight: number | undefined;

    if ((token.startsWith('#') && allowHashComment) || token.startsWith('//')) {
      color = '#6b7280';
      fontStyle = 'italic';
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      color = '#2f855a';
    } else if (/^\d/.test(token)) {
      color = '#b45309';
    } else if (/^(?:==|!=|<=|>=|=>|->|[+\-*/%=<>])$/.test(token)) {
      color = '#0f766e';
    } else if (KEYWORDS.has(token)) {
      color = '#a64b2a';
      fontWeight = 600;
    } else if (nextChar === '(') {
      color = '#6b46c1';
    }

    nodes.push(
      <span key={`${lineIdx}-${match.index}`} style={{ color, fontStyle, fontWeight }}>
        {token}
      </span>,
    );
    lastIndex = match.index + token.length;
  }
  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes;
}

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
  const label = LANG_LABELS[language] ?? (language ? language.charAt(0).toUpperCase() + language.slice(1) : 'Code');
  const lines = value.split('\n');

  function handleCopy() {
    void navigator.clipboard?.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="rockai-code-block my-3.5 overflow-hidden rounded-2xl border border-[#e7e7ea] bg-[#f6f6f7] text-[#1f2937]">
      <div className="flex items-center justify-between px-4 pt-3 pb-2 text-xs font-semibold text-[#18181b]">
        <span className="inline-flex items-center gap-2">
          <Code2 className="h-4 w-4 text-[#3f3f46]" />
          {label}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-lg border border-transparent px-2 py-1 text-[11px] font-medium text-[#52525b] hover:border-[#e4e4e7] hover:bg-white hover:text-[#18181b] transition"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto font-mono text-[13px] leading-[1.7]">
        <code>
          {lines.map((line, idx) => (
            <div key={idx} className="min-h-[1.35em]">
              {highlightCodeLine(line, idx, language)}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
}

export function MarkdownRenderer({ content }: MarkdownRendererProps) {
  return (
    <div className="markdown-body text-sm leading-relaxed text-[#27272a] break-words">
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

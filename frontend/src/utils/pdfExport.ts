import { apiClient } from '@/services/apiClient';
import type { GeneratedPdfPayload } from '@/types/chat';

export interface PdfIntent {
  mode: 'export_previous' | 'answer_and_pdf';
  prompt?: string;
}

/**
 * Extracts a clean human title from the first Markdown heading in a response,
 * falling back to the prompt snippet.
 */
export function inferPdfTitle(markdown: string, fallback = 'RockAI Document'): string {
  const headingMatch = /^\s*#{1,3}\s+(.+)$/m.exec(markdown);
  const raw = headingMatch?.[1] ? stripMarkdownInline(headingMatch[1]) : fallback;
  return raw.replace(/[^\w\s().,:-]/g, '').trim().slice(0, 72) || 'RockAI Document';
}

/**
 * Detects English/Hinglish requests asking for a downloadable PDF file or link
 * so RockAI attaches a REAL clickable HTTPS download link (via PDFKit API, with
 * jsPDF fallback) instead of dumping base64 text or confusing instructions.
 */
export function detectPdfRequest(input: string, hasPriorAssistant = false): PdfIntent | null {
  const text = input.trim();
  if (!text || text.length > 400) return null;

  const mentionsPdf = /\bpdf\b/i.test(text);
  const mentionsDownloadLink = /\b(download(?:able)?\s+link|link\s+to\s+download|give\s+(?:me\s+)?(?:the\s+)?link)\b/i.test(
    text,
  );
  if (!mentionsPdf && !(mentionsDownloadLink && hasPriorAssistant)) return null;

  // Ignore conceptual questions about PDF libraries/formats
  if (/^(?:what|why|how\s+does|compare|difference|explain\s+pdf|which\s+pdf|is\s+pdf)\b/i.test(text)) {
    return null;
  }

  const hasAction =
    /\b(give|download|downloadable|export|generate|create|make|convert|save|turn|send|provide|link|banao|bana\s+do|banade|de\s+do|do|chahiye|nikaalo|nikal)\b/i.test(
      text,
    );
  if (!hasAction) return null;

  // Short self-referencing commands export the previous AI response immediately
  const cleanedSelfRef = text
    .toLowerCase()
    .replace(
      /\b(please|just|can|could|you|me|a|an|the|for|of|as|into|to|this|that|it|above|previous|last|response|answer|chat|give|send|provide|make|create|generate|export|convert|save|turn|download|downloadable|pdf|file|document|link|now|only|banao|bana|do|de|chahiye|iska|iski|iske|ye|yeh)\b/g,
      ' ',
    )
    .replace(/[^a-z0-9]/g, ' ')
    .trim();

  if (!cleanedSelfRef) {
    return { mode: 'export_previous' };
  }

  // Anything substantive (e.g. "explain Dandi March and give pdf", "newton laws ka pdf banao")
  // streams the complete answer first AND attaches a real downloadable PDF link underneath.
  return { mode: 'answer_and_pdf', prompt: text };
}

/**
 * Strips hallucinated data:application/pdf;base64,... walls if an older model
 * response ever attempted to print raw PDF bytes in Markdown.
 */
export function stripFakeBase64Pdf(text: string): string {
  if (!/data:application\/pdf;base64,/i.test(text)) return text;
  return text.replace(
    /\[[^\]]*\]\(\s*data:application\/pdf;base64,[A-Za-z0-9+/=\s]+\)?/gi,
    '*(Use the **PDF** button on this response or **PDF Studio** to download a real PDF file.)*',
  ).replace(
    /data:application\/pdf;base64,[A-Za-z0-9+/=\s]{80,}/gi,
    '*(Raw base64 removed — use the **PDF** button or **PDF Studio** for a real downloadable PDF.)*',
  );
}

export interface PdfTableData {
  headers: string[];
  rows: string[][];
}

export interface PdfExportOptions {
  title: string;
  subtitle?: string;
  author?: string;
  content: string;
  accentHex?: string;
  footerText?: string;
  table?: PdfTableData;
}

export function slugifyPdfName(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50) || 'rockai-document'
  );
}

/**
 * Converts LaTeX expressions & emojis into crisp readable ASCII/WinAnsi text so
 * jsPDF's built-in Helvetica font never outputs mojibake or raw \frac syntax.
 */
export function stripMarkdownInline(text: string): string {
  let s = text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/_(.*?)_/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/\\begin\{(?:aligned|align\*?|equation\*?|gather\*?|cases)\}/g, '')
    .replace(/\\end\{(?:aligned|align\*?|equation\*?|gather\*?|cases)\}/g, '')
    .replace(/\\\[|\\\]|\\\(|\\\)/g, ' ')
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$]+)\$/g, '$1')
    .replace(/\\(?:displaystyle|textstyle|left|right|quad|qquad)\b/g, ' ')
    .replace(/\\\\(?:\[\d+(?:pt|em|px|mm)\])?/g, '; ')
    .replace(/&=/g, '=');

  for (let i = 0; i < 3; i += 1) {
    s = s.replace(/\\(?:text|textrm|textbf|mathrm|mathbf|operatorname)\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\sqrt\{([^{}]*)\}/g, 'sqrt($1)');
  }
  for (let i = 0; i < 4; i += 1) {
    s = s.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_m, n: string, d: string) => `${n.trim()} / ${d.trim()}`);
  }
  s = s
    .replace(/\\(sin|cos|tan|csc|sec|cot|log|ln|lim|pi|theta|alpha|beta|gamma|delta|phi|lambda|mu|sigma|omega)\b/g, '$1')
    .replace(/\\cdot/g, ' * ')
    .replace(/\\times/g, ' x ')
    .replace(/\\pm/g, '+/-')
    .replace(/\\leq?/g, '<=')
    .replace(/\\geq?/g, '>=')
    .replace(/\\neq?/g, '!=')
    .replace(/\\approx/g, '~=')
    .replace(/\\rightarrow|\\to/g, '->')
    .replace(/\\infty/g, 'infinity')
    .replace(/\^\{([^{}]*)\}/g, '^$1')
    .replace(/_\{([^{}]*)\}/g, '_$1')
    .replace(/[{}]/g, '')
    .replace(/0\uFE0F?\u20E3/g, '0. ')
    .replace(/1\uFE0F?\u20E3/g, '1. ')
    .replace(/2\uFE0F?\u20E3/g, '2. ')
    .replace(/3\uFE0F?\u20E3/g, '3. ')
    .replace(/4\uFE0F?\u20E3/g, '4. ')
    .replace(/5\uFE0F?\u20E3/g, '5. ')
    .replace(/6\uFE0F?\u20E3/g, '6. ')
    .replace(/7\uFE0F?\u20E3/g, '7. ')
    .replace(/8\uFE0F?\u20E3/g, '8. ')
    .replace(/9\uFE0F?\u20E3/g, '9. ');
  s = s
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"');
  let out = '';
  for (let idx = 0; idx < s.length; idx += 1) {
    const ch = s[idx]!;
    const code = s.charCodeAt(idx);
    if (code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
      out += ch;
    } else if ((code >= 0xfe00 && code <= 0xfe0f) || code === 0x200d || code === 0x20e3) {
      // skip emoji variation selectors / keycap combining marks
    } else {
      out += ' ';
    }
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function hexToRgb(hex: string | undefined): [number, number, number] {
  const clean = (hex || '#c96d1b').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [201, 109, 27];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function parseCsvTable(rawCsv: string): PdfTableData | undefined {
  const lines = rawCsv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return undefined;
  const splitRow = (line: string) => line.split(',').map((cell) => cell.trim()).slice(0, 10);
  const headers = splitRow(lines[0] ?? '');
  const rows = lines.slice(1, 101).map(splitRow);
  if (headers.length === 0) return undefined;
  return { headers, rows };
}

/**
 * Pure client-side vector PDF builder powered by jsPDF (MIT, free).
 * Lazy-imported so initial app bundle stays fast.
 */
export async function buildGeneratedPdfPayload(opts: PdfExportOptions): Promise<GeneratedPdfPayload> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 48;
  const contentW = pageW - marginX * 2;
  const bottomLimit = pageH - 52;
  const [ar, ag, ab] = hexToRgb(opts.accentHex);

  // Top accent bar
  doc.setFillColor(ar, ag, ab);
  doc.rect(0, 0, pageW, 10, 'F');

  let y = 50;

  // Brand pill
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(ar, ag, ab);
  doc.text('ROCKAI • PDF STUDIO', marginX, y);
  y += 20;

  // Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(24, 24, 27);
  const titleLines = doc.splitTextToSize(opts.title.trim() || 'RockAI Document', contentW) as string[];
  doc.text(titleLines, marginX, y);
  y += titleLines.length * 24 + 4;

  // Subtitle + metadata
  const metaParts: string[] = [];
  if (opts.subtitle?.trim()) metaParts.push(opts.subtitle.trim());
  if (opts.author?.trim()) metaParts.push(`By ${opts.author.trim()}`);
  metaParts.push(new Date().toLocaleDateString());

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(113, 113, 122);
  doc.text(metaParts.join('  •  '), marginX, y);
  y += 14;

  // Divider line
  doc.setDrawColor(231, 229, 228);
  doc.setLineWidth(1);
  doc.line(marginX, y, pageW - marginX, y);
  y += 22;

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit) {
      doc.addPage();
      doc.setFillColor(ar, ag, ab);
      doc.rect(0, 0, pageW, 6, 'F');
      y = 46;
    }
  };

  const lines = opts.content.replace(/\r\n/g, '\n').split('\n');
  let inCode = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCode = !inCode;
      y += inCode ? 4 : 8;
      continue;
    }

    if (inCode) {
      doc.setFont('courier', 'normal');
      doc.setFontSize(8.8);
      const wrapped = doc.splitTextToSize(rawLine || ' ', contentW - 18) as string[];
      const blockH = wrapped.length * 12 + 8;
      ensureSpace(blockH);
      doc.setFillColor(245, 245, 244);
      doc.rect(marginX, y - 9, contentW, blockH, 'F');
      doc.setTextColor(39, 39, 42);
      doc.text(wrapped, marginX + 9, y + 1);
      y += blockH + 2;
      continue;
    }

    if (!trimmed) {
      y += 8;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      ensureSpace(16);
      doc.setDrawColor(228, 228, 231);
      doc.line(marginX, y, pageW - marginX, y);
      y += 14;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 2;
      const text = stripMarkdownInline(headingMatch[2] ?? '');
      const fontSize = level === 1 ? 15 : level === 2 ? 13 : 11.2;
      ensureSpace(fontSize + 18);
      y += 6;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(fontSize);
      doc.setTextColor(level === 1 ? 24 : ar, level === 1 ? 24 : Math.max(0, ag - 18), level === 1 ? 27 : Math.max(0, ab - 12));
      const wrapped = doc.splitTextToSize(text, contentW) as string[];
      doc.text(wrapped, marginX, y);
      y += wrapped.length * (fontSize + 4) + 4;
      continue;
    }

    const bulletMatch = /^[-*•]\s+(.*)$/.exec(trimmed);
    if (bulletMatch) {
      const text = stripMarkdownInline(bulletMatch[1] ?? '');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10.2);
      doc.setTextColor(39, 39, 42);
      const wrapped = doc.splitTextToSize(text, contentW - 16) as string[];
      ensureSpace(wrapped.length * 14 + 4);
      doc.setFillColor(ar, ag, ab);
      doc.circle(marginX + 5, y - 3, 2, 'F');
      doc.text(wrapped, marginX + 14, y);
      y += wrapped.length * 14 + 3;
      continue;
    }

    const plain = stripMarkdownInline(trimmed);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.2);
    doc.setTextColor(39, 39, 42);
    const wrapped = doc.splitTextToSize(plain, contentW) as string[];
    ensureSpace(wrapped.length * 14.5 + 4);
    doc.text(wrapped, marginX, y);
    y += wrapped.length * 14.5 + 4;
  }

  // Optional simple vector table
  if (opts.table && opts.table.headers.length > 0) {
    const cols = opts.table.headers.length;
    const colW = contentW / cols;
    ensureSpace(50);
    y += 10;

    doc.setFillColor(ar, ag, ab);
    doc.rect(marginX, y - 12, contentW, 22, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.2);
    doc.setTextColor(255, 255, 255);
    opts.table.headers.forEach((h, i) => {
      doc.text(h.slice(0, 26), marginX + i * colW + 6, y + 2);
    });
    y += 22;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    opts.table.rows.forEach((row, rIdx) => {
      ensureSpace(22);
      if (rIdx % 2 === 1) {
        doc.setFillColor(250, 250, 249);
        doc.rect(marginX, y - 11, contentW, 20, 'F');
      }
      doc.setTextColor(39, 39, 42);
      for (let i = 0; i < cols; i += 1) {
        doc.text((row[i] ?? '').slice(0, 28), marginX + i * colW + 6, y + 2);
      }
      doc.setDrawColor(231, 229, 228);
      doc.line(marginX, y + 9, pageW - marginX, y + 9);
      y += 20;
    });
  }

  // Page numbers & footer across every page
  const totalPages = doc.getNumberOfPages();
  const footer = opts.footerText?.trim() || 'Generated by RockAI • Free jsPDF Engine';
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(231, 229, 228);
    doc.line(marginX, pageH - 36, pageW - marginX, pageH - 36);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(161, 161, 170);
    doc.text(footer, marginX, pageH - 22);
    doc.text(`Page ${p} of ${totalPages}`, pageW - marginX, pageH - 22, { align: 'right' });
  }

  const filename = `${slugifyPdfName(opts.title)}.pdf`;
  const blob = doc.output('blob');
  const blobUrl = URL.createObjectURL(blob);

  return {
    title: opts.title.trim() || 'RockAI Document',
    filename,
    markdown: opts.content,
    pageCount: totalPages,
    sizeBytes: blob.size,
    blobUrl,
    engine: 'jspdf',
  };
}

export async function exportMarkdownWithJsPdf(opts: PdfExportOptions): Promise<void> {
  const built = await buildGeneratedPdfPayload(opts);
  const href = built.blobUrl || built.downloadUrl;
  if (!href) return;
  const a = document.createElement('a');
  a.href = href;
  a.download = built.filename;
  a.click();
  if (built.blobUrl) {
    const urlToRevoke = built.blobUrl;
    window.setTimeout(() => URL.revokeObjectURL(urlToRevoke), 1500);
  }
}

/**
 * Generates a REAL shareable HTTPS PDF download link via the Node.js PDFKit API
 * (1-hour TTL opaque token, works in any browser tab), gracefully falling back
 * to a client-side jsPDF blob URL if the backend link call fails.
 */
export async function createServerPdfLink(opts: PdfExportOptions): Promise<GeneratedPdfPayload> {
  try {
    const { data } = await apiClient.post<{
      filename: string;
      downloadUrl: string;
      previewUrl: string;
      pageCount: number;
      sizeBytes: number;
      expiresAt: string;
    }>('/pdf/create-link', {
      title: opts.title.trim() || 'RockAI Document',
      subtitle: opts.subtitle,
      author: opts.author,
      accentColor: opts.accentHex || '#c96d1b',
      markdown: opts.content,
      footerText: opts.footerText,
      table: opts.table,
    });
    return {
      title: opts.title.trim() || 'RockAI Document',
      filename: data.filename,
      markdown: opts.content,
      pageCount: data.pageCount,
      sizeBytes: data.sizeBytes,
      downloadUrl: data.downloadUrl,
      previewUrl: data.previewUrl,
      expiresAt: data.expiresAt,
      engine: 'pdfkit',
    };
  } catch {
    return buildGeneratedPdfPayload(opts);
  }
}

/**
 * Strips script execution vectors so pasted HTML renders safely inside
 * a sandboxed preview / print iframe with zero JavaScript execution.
 */
export function sanitizeHtmlForPrint(rawHtml: string): string {
  return rawHtml
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object\b[\s\S]*?<\/object>/gi, '')
    .replace(/<embed\b[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*["']\s*(?:javascript|vbscript):[^"']*["']/gi, '$1="#"');
}

/**
 * Triggers native browser vector Print-to-PDF on sanitized HTML/CSS without
 * needing a heavy ~300 MB Puppeteer/Chromium runtime on Render free tier.
 */
export function exportHtmlWithPrintEngine(rawHtml: string, title = 'RockAI Document'): void {
  const safeBody = sanitizeHtmlForPrint(rawHtml);
  const fullDoc = safeBody.toLowerCase().includes('<html')
    ? safeBody
    : `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${title.replace(/[<>&"]/g, '')}</title><style>@page{size:A4;margin:16mm;}body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#18181b;margin:0;}</style></head><body>${safeBody}</body></html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('sandbox', 'allow-same-origin allow-modals');
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  if (!doc) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(fullDoc);
  doc.close();

  window.setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    window.setTimeout(() => iframe.remove(), 1200);
  }, 250);
}

/**
 * Calls the Node.js backend PDFKit API (POST /api/v1/pdf/generate) and downloads
 * the genuine server-generated vector PDF.
 */
export async function requestServerPdfKit(opts: PdfExportOptions): Promise<void> {
  const resp = await apiClient.post(
    '/pdf/generate',
    {
      title: opts.title,
      subtitle: opts.subtitle,
      author: opts.author,
      accentColor: opts.accentHex || '#c96d1b',
      markdown: opts.content,
      footerText: opts.footerText,
      table: opts.table,
    },
    { responseType: 'blob' },
  );

  const blob = new Blob([resp.data as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slugifyPdfName(opts.title)}.pdf`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

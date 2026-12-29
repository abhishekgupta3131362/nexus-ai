import crypto from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { AppError } from '../middleware/errors.js';

export const pdfGenerateSchema = z.object({
  title: z.string().trim().min(1).max(180),
  subtitle: z.string().trim().max(240).optional(),
  author: z.string().trim().max(120).optional(),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  markdown: z.string().max(80_000).optional(),
  footerText: z.string().trim().max(160).optional(),
  table: z
    .object({
      headers: z.array(z.string().max(80)).min(1).max(10),
      rows: z.array(z.array(z.string().max(160)).max(10)).max(100),
    })
    .optional(),
});

export type PdfGenerateInput = z.infer<typeof pdfGenerateSchema>;

interface StoredPdfEntry {
  buffer: Buffer;
  filename: string;
  pageCount: number;
  expiresAt: number;
}

const PDF_LINK_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_STORED_PDFS = 40;
const pdfLinkStore = new Map<string, StoredPdfEntry>();

function prunePdfStore(): void {
  const now = Date.now();
  for (const [token, entry] of pdfLinkStore.entries()) {
    if (now >= entry.expiresAt) {
      pdfLinkStore.delete(token);
    }
  }
  while (pdfLinkStore.size >= MAX_STORED_PDFS) {
    const oldestKey = pdfLinkStore.keys().next().value;
    if (!oldestKey) break;
    pdfLinkStore.delete(oldestKey);
  }
}

export function storePdfDownloadLink(buffer: Buffer, filename: string, pageCount: number): {
  token: string;
  filename: string;
  expiresAt: number;
} {
  prunePdfStore();
  const safeName = `${slugifyFilename(filename.replace(/\.pdf$/i, ''))}.pdf`;
  const token = crypto.randomBytes(18).toString('base64url');
  const expiresAt = Date.now() + PDF_LINK_TTL_MS;
  pdfLinkStore.set(token, { buffer, filename: safeName, pageCount, expiresAt });
  return { token, filename: safeName, expiresAt };
}

export function getStoredPdfByToken(token: string): StoredPdfEntry | null {
  const entry = pdfLinkStore.get(token);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    pdfLinkStore.delete(token);
    return null;
  }
  return entry;
}

const LATEX_TOKEN_MAP: Record<string, string> = {
  sin: 'sin',
  cos: 'cos',
  tan: 'tan',
  csc: 'csc',
  sec: 'sec',
  cot: 'cot',
  arcsin: 'arcsin',
  arccos: 'arccos',
  arctan: 'arctan',
  sinh: 'sinh',
  cosh: 'cosh',
  tanh: 'tanh',
  log: 'log',
  ln: 'ln',
  lim: 'lim',
  min: 'min',
  max: 'max',
  det: 'det',
  exp: 'exp',
  sum: 'sum',
  prod: 'prod',
  int: 'integral',
  cdot: ' * ',
  times: ' x ',
  div: ' / ',
  pm: ' +/- ',
  mp: ' -/+ ',
  le: ' <= ',
  leq: ' <= ',
  ge: ' >= ',
  geq: ' >= ',
  ne: ' != ',
  neq: ' != ',
  approx: ' ~= ',
  equiv: ' === ',
  propto: ' ~ ',
  to: ' -> ',
  rightarrow: ' -> ',
  leftarrow: ' <- ',
  leftrightarrow: ' <-> ',
  Rightarrow: ' => ',
  Leftarrow: ' <= ',
  Leftrightarrow: ' <=> ',
  infty: 'infinity',
  degree: ' deg',
  circ: ' deg',
  pi: 'pi',
  theta: 'theta',
  alpha: 'alpha',
  beta: 'beta',
  gamma: 'gamma',
  delta: 'delta',
  epsilon: 'epsilon',
  varepsilon: 'epsilon',
  phi: 'phi',
  varphi: 'phi',
  lambda: 'lambda',
  mu: 'mu',
  sigma: 'sigma',
  omega: 'omega',
  Delta: 'Delta',
  Theta: 'Theta',
  Sigma: 'Sigma',
  Omega: 'Omega',
  Pi: 'Pi',
};

const UNICODE_ASCII_MAP: Array<[RegExp, string]> = [
  [/0\uFE0F?\u20E3/g, '0. '],
  [/1\uFE0F?\u20E3/g, '1. '],
  [/2\uFE0F?\u20E3/g, '2. '],
  [/3\uFE0F?\u20E3/g, '3. '],
  [/4\uFE0F?\u20E3/g, '4. '],
  [/5\uFE0F?\u20E3/g, '5. '],
  [/6\uFE0F?\u20E3/g, '6. '],
  [/7\uFE0F?\u20E3/g, '7. '],
  [/8\uFE0F?\u20E3/g, '8. '],
  [/9\uFE0F?\u20E3/g, '9. '],
  [/\u{1F51F}/gu, '10. '],
  [/[\u2013\u2014\u2212]/g, '-'],
  [/[\u2018\u2019]/g, "'"],
  [/[\u201C\u201D]/g, '"'],
  [/\u2026/g, '...'],
  [/\u00A0/g, ' '],
  [/\u00D7/g, 'x'],
  [/\u00F7/g, '/'],
  [/\u00B1/g, '+/-'],
  [/\u00B0/g, ' deg'],
  [/\u00B2/g, '^2'],
  [/\u00B3/g, '^3'],
  [/\u2264/g, '<='],
  [/\u2265/g, '>='],
  [/\u2260/g, '!='],
  [/\u2248/g, '~='],
  [/\u2261/g, '==='],
  [/\u2192/g, '->'],
  [/\u2190/g, '<-'],
  [/\u21D2/g, '=>'],
  [/\u221A/g, 'sqrt'],
  [/\u221E/g, 'infinity'],
  [/\u22C5|\u00B7|\u2022/g, '-'],
  [/\u03C0/g, 'pi'],
  [/\u03B8/g, 'theta'],
  [/\u03B1/g, 'alpha'],
  [/\u03B2/g, 'beta'],
  [/\u03B3/g, 'gamma'],
  [/\u03B4/g, 'delta'],
  [/\u03C6|\u03D5/g, 'phi'],
  [/\u03BB/g, 'lambda'],
  [/\u03BC/g, 'mu'],
  [/\u03C3/g, 'sigma'],
  [/\u03C9/g, 'omega'],
  [/\u0394/g, 'Delta'],
  [/\u03A3/g, 'Sigma'],
  [/\u03A9/g, 'Omega'],
];

/**
 * Converts LaTeX expressions into clean, readable math text so PDFKit's built-in
 * Helvetica font renders formulas cleanly instead of raw backslashes.
 */
export function latexToReadableText(raw: string, stripAlignAmp = false): string {
  let s = raw;

  // Unwrap display/environment wrappers
  const hadAlignEnv = /\\begin\{(?:aligned|align\*?|eqnarray\*?|gather\*?|equation\*?|cases)\}/.test(s);
  s = s
    .replace(/\\begin\{(?:aligned|align\*?|eqnarray\*?|gather\*?|equation\*?|cases)\}/g, '')
    .replace(/\\end\{(?:aligned|align\*?|eqnarray\*?|gather\*?|equation\*?|cases)\}/g, '')
    .replace(/\\\[|\\\]|\\\(|\\\)/g, ' ')
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$]+)\$/g, '$1');

  // Remove layout commands
  s = s
    .replace(/\\(?:displaystyle|textstyle|scriptstyle|left|right|big|Big|bigg|Bigg|quad|qquad|limits|nolimits)\b/g, ' ')
    .replace(/\\[,;:!]/g, ' ')
    .replace(/\\\\(?:\[\d+(?:pt|em|px|mm)\])?/g, '\n')
    .replace(/&=/g, '=');
  if (stripAlignAmp || hadAlignEnv) {
    s = s.replace(/\s*&\s*/g, ' ');
  }

  // Unwrap text/font commands (repeatable for nesting)
  for (let i = 0; i < 3; i += 1) {
    s = s.replace(/\\(?:text|textrm|textbf|textit|mathrm|mathbf|mathit|operatorname|boxed)\{([^{}]*)\}/g, '$1');
  }

  // Convert \sqrt[n]{x} and \sqrt{x}
  s = s.replace(/\\sqrt\[([^\]]+)\]\{([^{}]*)\}/g, '$1th-root($2)');
  for (let i = 0; i < 3; i += 1) {
    s = s.replace(/\\sqrt\{([^{}]*)\}/g, 'sqrt($1)');
  }

  // Convert \frac{a}{b} / \dfrac{a}{b} (innermost first, up to 4 nesting levels)
  for (let i = 0; i < 4; i += 1) {
    s = s.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_m, num: string, den: string) => {
      const n = num.trim();
      const d = den.trim();
      const fmtN = /[\s+-]/.test(n) ? `(${n})` : n;
      const fmtD = /[\s+-]/.test(d) ? `(${d})` : d;
      return `${fmtN} / ${fmtD}`;
    });
  }

  // Convert known LaTeX symbols & trig names
  s = s.replace(/\\([a-zA-Z]+)/g, (_m, cmd: string) => LATEX_TOKEN_MAP[cmd] ?? cmd);

  // Clean powers/subscripts braces and stray braces
  s = s
    .replace(/\^\{([^{}]*)\}/g, '^$1')
    .replace(/_\{([^{}]*)\}/g, '_$1')
    .replace(/[{}]/g, '')
    .replace(/([a-z])\s*\^?\s*([a-z0-9]+)\s*(theta|alpha|beta|gamma|phi|omega|x|y|t)\b/gi, (m, a: string, b: string, v: string) => {
      if (['sin', 'cos', 'tan', 'csc', 'sec', 'cot'].includes(`${a}${b}`.toLowerCase())) return `${a}${b}(${v})`;
      return m;
    })
    .replace(/\b(sin|cos|tan|csc|sec|cot)\s+(theta|alpha|beta|gamma|phi|omega|pi)\b/gi, '$1($2)')
    .replace(/\b(sin|cos|tan|csc|sec|cot)\^(\d+)\s*(theta|alpha|beta|gamma|phi|omega)\b/gi, '$1^$2($3)')
    .replace(/\s+\/\s+/g, ' / ')
    .replace(/[ \t]+/g, ' ');

  return s.trim();
}

/**
 * Ensures every character is strictly safe in PDFKit's WinAnsiEncoding (no emoji mojibake!).
 */
export function sanitizeForWinAnsi(raw: string): string {
  let s = raw;
  for (const [pattern, replacement] of UNICODE_ASCII_MAP) {
    s = s.replace(pattern, replacement);
  }
  // Keep strictly printable WinAnsi/Latin-1 chars, tabs & newlines (strips emojis & combining marks cleanly)
  let out = '';
  for (let idx = 0; idx < s.length; idx += 1) {
    const ch = s[idx]!;
    const code = s.charCodeAt(idx);
    if (code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
      out += ch;
    } else if (code >= 0xfe00 && code <= 0xfe0f) {
      // skip variation selector silently
    } else if (code === 0x200d || code === 0x20e3) {
      // skip joiner / keycap enclosing mark silently
    } else {
      out += ' ';
    }
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

export function normalizePdfText(text: string): string {
  const inline = text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
  return sanitizeForWinAnsi(latexToReadableText(inline));
}

function isMetaChatterLine(line: string): boolean {
  const low = line.toLowerCase();
  return (
    low.includes('copy-paste this into any markdown-to-pdf') ||
    low.includes('below is the complete pdf content you asked for') ||
    low.includes('highlight the entire markdown block') ||
    low.includes('click the pdf button in the toolbar') ||
    low.includes('type /pdf')
  );
}

function isPipeTableRow(line: string): boolean {
  const t = line.trim();
  return t.startsWith('|') && t.includes('|', 1);
}

function isPipeSeparatorRow(line: string): boolean {
  const t = line.trim().replace(/\|/g, '').replace(/:/g, '').replace(/-/g, '').trim();
  return t.length === 0 && line.includes('-');
}

function splitPipeRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => normalizePdfText(cell.trim()));
}

function slugifyFilename(title: string): string {
  return (
    sanitizeForWinAnsi(title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50) || 'rockai-document'
  );
}

function drawVectorTable(
  doc: PDFKit.PDFDocument,
  headers: string[],
  rows: string[][],
  marginX: number,
  contentW: number,
  bottomLimit: number,
  accent: string,
): void {
  const cols = Math.max(1, headers.length);
  const colW = contentW / cols;
  const pageW = doc.page.width;
  const padX = 6;
  const padY = 6;

  const ensureSpace = (needed: number) => {
    if (doc.y + needed > bottomLimit) {
      doc.addPage();
      doc.rect(0, 0, pageW, 6).fill(accent);
      doc.y = 44;
    }
  };

  const renderHeader = () => {
    doc.font('Helvetica-Bold').fontSize(8.5);
    const maxH = headers.reduce(
      (mx, h) => Math.max(mx, doc.heightOfString(h || ' ', { width: colW - padX * 2 })),
      12,
    );
    const rowH = Math.max(22, maxH + padY * 2);
    ensureSpace(rowH + 20);
    const y = doc.y;
    doc.rect(marginX, y, contentW, rowH).fill(accent);
    doc.fillColor('#ffffff');
    headers.forEach((h, i) => {
      doc.text(h || ' ', marginX + i * colW + padX, y + padY, {
        width: colW - padX * 2,
        align: 'left',
      });
    });
    doc.y = y + rowH;
  };

  doc.moveDown(0.5);
  renderHeader();

  rows.forEach((row, rIdx) => {
    doc.font('Helvetica').fontSize(8.4);
    let maxH = 11;
    for (let i = 0; i < cols; i += 1) {
      const cell = row[i] ?? '';
      const h = doc.heightOfString(cell || ' ', { width: colW - padX * 2 });
      if (h > maxH) maxH = h;
    }
    const rowH = Math.max(21, maxH + padY * 2);

    if (doc.y + rowH > bottomLimit) {
      doc.addPage();
      doc.rect(0, 0, pageW, 6).fill(accent);
      doc.y = 44;
      renderHeader();
    }

    const y = doc.y;
    doc.rect(marginX, y, contentW, rowH).fill(rIdx % 2 === 1 ? '#fafaf9' : '#ffffff');
    doc.rect(marginX, y, contentW, rowH).lineWidth(0.5).strokeColor('#e7e5e4').stroke();

    doc.font('Helvetica').fontSize(8.4).fillColor('#27272a');
    for (let i = 0; i < cols; i += 1) {
      if (i > 0) {
        doc
          .moveTo(marginX + i * colW, y)
          .lineTo(marginX + i * colW, y + rowH)
          .lineWidth(0.4)
          .strokeColor('#f0eee9')
          .stroke();
      }
      doc.text(row[i] ?? '', marginX + i * colW + padX, y + padY, {
        width: colW - padX * 2,
        align: 'left',
      });
    }
    doc.y = y + rowH;
  });

  doc.moveDown(0.7);
}

/**
 * Pure-JS server-side PDF generator backed by PDFKit (MIT, ~20 MB RAM).
 * Converts Markdown, pipe tables, LaTeX math, and emojis into crisp WinAnsi vector PDFs.
 */
export function buildPdfKitWithMeta(input: PdfGenerateInput): Promise<{ buffer: Buffer; pageCount: number }> {
  return new Promise((resolve, reject) => {
    const accent = input.accentColor ?? '#c96d1b';
    const safeTitle = normalizePdfText(input.title) || 'RockAI Document';
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 48, bottom: 52, left: 48, right: 48 },
      bufferPages: true,
      info: {
        Title: safeTitle,
        Author: normalizePdfText(input.author || 'RockAI'),
        Creator: 'RockAI PDFKit Engine',
      },
    });

    const chunks: Buffer[] = [];
    let pageCount = 1;
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve({ buffer: Buffer.concat(chunks), pageCount }));
    doc.on('error', reject);

    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const marginX = 48;
    const contentW = pageW - marginX * 2;
    const bottomLimit = pageH - 58;

    // Top accent bar
    doc.rect(0, 0, pageW, 10).fill(accent);
    doc.y = 48;

    doc
      .fillColor(accent)
      .font('Helvetica-Bold')
      .fontSize(8.8)
      .text('ROCKAI - PDF DOCUMENT', marginX, doc.y, { characterSpacing: 1.1 });
    doc.moveDown(0.45);

    doc.fillColor('#18181b').font('Helvetica-Bold').fontSize(20).text(safeTitle, marginX, doc.y, {
      width: contentW,
    });
    doc.moveDown(0.28);

    const metaParts: string[] = [];
    if (input.subtitle) metaParts.push(normalizePdfText(input.subtitle));
    if (input.author) metaParts.push(`By ${normalizePdfText(input.author)}`);
    metaParts.push(new Date().toLocaleDateString());

    doc.fillColor('#71717a').font('Helvetica').fontSize(9.5).text(metaParts.join('  |  '), {
      width: contentW,
    });
    doc.moveDown(0.6);

    doc.moveTo(marginX, doc.y).lineTo(pageW - marginX, doc.y).lineWidth(1).strokeColor('#e7e5e4').stroke();
    doc.moveDown(0.85);

    const ensureSpace = (needed: number) => {
      if (doc.y + needed > bottomLimit) {
        doc.addPage();
        doc.rect(0, 0, pageW, 6).fill(accent);
        doc.y = 44;
      }
    };

    if (input.markdown) {
      const rawLines = input.markdown.replace(/\r\n/g, '\n').split('\n');
      let i = 0;
      let inCode = false;
      let inMathBlock = false;
      let mathLines: string[] = [];

      const flushMathBlock = () => {
        if (mathLines.length === 0) return;
        const cleanedLines = latexToReadableText(mathLines.join('\n'), true)
          .split('\n')
          .map((l) => sanitizeForWinAnsi(l))
          .filter(Boolean);
        mathLines = [];
        if (cleanedLines.length === 0) return;

        doc.font('Courier').fontSize(9.2);
        const textBlock = cleanedLines.join('\n');
        const boxH = doc.heightOfString(textBlock, { width: contentW - 24, lineGap: 4 }) + 16;
        ensureSpace(boxH + 8);
        const y = doc.y;
        doc.rect(marginX, y, contentW, boxH).fill('#fafaf9');
        doc.rect(marginX, y, 3.5, boxH).fill(accent);
        doc.fillColor('#18181b').text(textBlock, marginX + 12, y + 8, {
          width: contentW - 24,
          lineGap: 4,
        });
        doc.y = y + boxH + 8;
      };

      while (i < rawLines.length) {
        const rawLine = rawLines[i] ?? '';
        const trimmed = rawLine.trim();

        // Fenced code blocks
        if (trimmed.startsWith('```')) {
          flushMathBlock();
          inCode = !inCode;
          doc.moveDown(0.3);
          i += 1;
          continue;
        }
        if (inCode) {
          ensureSpace(16);
          doc
            .font('Courier')
            .fontSize(8.2)
            .fillColor('#27272a')
            .text(sanitizeForWinAnsi(rawLine) || ' ', marginX + 8, doc.y, {
              width: contentW - 16,
            });
          i += 1;
          continue;
        }

        // Display LaTeX blocks (\[ ... \] or $$ ... $$ or \begin{aligned} ... \end{aligned})
        if (
          !inMathBlock &&
          (trimmed === '\\[' || trimmed === '$$' || /^\\begin\{(?:aligned|align\*?|gather\*?|equation\*?)\}/.test(trimmed))
        ) {
          inMathBlock = true;
          if (!['\\[', '$$'].includes(trimmed)) mathLines.push(trimmed);
          i += 1;
          continue;
        }
        if (inMathBlock) {
          if (trimmed === '\\]' || trimmed === '$$') {
            inMathBlock = false;
            flushMathBlock();
          } else if (/^\\end\{(?:aligned|align\*?|gather\*?|equation\*?)\}/.test(trimmed)) {
            mathLines.push(trimmed);
            inMathBlock = false;
            flushMathBlock();
          } else {
            mathLines.push(trimmed);
          }
          i += 1;
          continue;
        }

        // Markdown pipe tables -> REAL vector tables!
        if (isPipeTableRow(trimmed) && i + 1 < rawLines.length && isPipeSeparatorRow(rawLines[i + 1] ?? '')) {
          const headers = splitPipeRow(trimmed);
          const rows: string[][] = [];
          i += 2;
          while (i < rawLines.length && isPipeTableRow(rawLines[i] ?? '')) {
            if (!isPipeSeparatorRow(rawLines[i] ?? '')) {
              rows.push(splitPipeRow(rawLines[i] ?? ''));
            }
            i += 1;
          }
          if (headers.length > 0) {
            drawVectorTable(doc, headers, rows, marginX, contentW, bottomLimit, accent);
          }
          continue;
        }

        if (!trimmed) {
          doc.moveDown(0.4);
          i += 1;
          continue;
        }

        if (isMetaChatterLine(trimmed)) {
          i += 1;
          continue;
        }

        if (/^---+$/.test(trimmed)) {
          ensureSpace(14);
          doc
            .moveTo(marginX, doc.y + 4)
            .lineTo(pageW - marginX, doc.y + 4)
            .lineWidth(0.75)
            .strokeColor('#e4e4e7')
            .stroke();
          doc.moveDown(0.75);
          i += 1;
          continue;
        }

        const hMatch = /^(#{1,3})\s+(.*)$/.exec(trimmed);
        if (hMatch) {
          const level = hMatch[1]?.length ?? 2;
          const fontSize = level === 1 ? 14.5 : level === 2 ? 12.2 : 10.8;
          const headingText = normalizePdfText(hMatch[2] ?? '');
          if (headingText) {
            ensureSpace(fontSize + 18);
            doc.moveDown(0.35);
            doc
              .font('Helvetica-Bold')
              .fontSize(fontSize)
              .fillColor(level === 1 ? '#18181b' : accent)
              .text(headingText, marginX, doc.y, { width: contentW });
            doc.moveDown(0.22);
          }
          i += 1;
          continue;
        }

        const bMatch = /^[-*•]\s+(.*)$/.exec(trimmed);
        if (bMatch) {
          const bulletText = normalizePdfText(bMatch[1] ?? '');
          if (bulletText) {
            ensureSpace(18);
            const yNow = doc.y;
            doc.circle(marginX + 5, yNow + 5, 2).fill(accent);
            doc
              .font('Helvetica')
              .fontSize(9.8)
              .fillColor('#27272a')
              .text(bulletText, marginX + 14, yNow, {
                width: contentW - 14,
                lineGap: 2,
              });
            doc.moveDown(0.18);
          }
          i += 1;
          continue;
        }

        const cleanPara = normalizePdfText(trimmed);
        if (cleanPara) {
          ensureSpace(18);
          doc
            .font('Helvetica')
            .fontSize(9.8)
            .fillColor('#27272a')
            .text(cleanPara, marginX, doc.y, {
              width: contentW,
              lineGap: 2.5,
            });
          doc.moveDown(0.25);
        }
        i += 1;
      }

      if (mathLines.length > 0) flushMathBlock();
    }

    if (input.table && input.table.headers.length > 0) {
      drawVectorTable(
        doc,
        input.table.headers.map((h) => normalizePdfText(h)),
        input.table.rows.map((r) => r.map((c) => normalizePdfText(c))),
        marginX,
        contentW,
        bottomLimit,
        accent,
      );
    }

    // Footer + page numbers across buffered pages
    const range = doc.bufferedPageRange();
    pageCount = range.count;
    const footerLabel = sanitizeForWinAnsi(input.footerText || 'Generated by RockAI - PDFKit Server API');
    for (let p = 0; p < range.count; p += 1) {
      doc.switchToPage(range.start + p);
      const footY = doc.page.height - 34;
      doc.moveTo(marginX, footY - 8).lineTo(pageW - marginX, footY - 8).lineWidth(0.5).strokeColor('#e7e5e4').stroke();
      doc.font('Helvetica').fontSize(8).fillColor('#a1a1aa');
      doc.text(footerLabel, marginX, footY, { width: contentW * 0.7, lineBreak: false });
      doc.text(`Page ${p + 1} of ${range.count}`, marginX, footY, {
        width: contentW,
        align: 'right',
        lineBreak: false,
      });
    }

    doc.end();
  });
}

export async function buildPdfKitBuffer(input: PdfGenerateInput): Promise<Buffer> {
  const { buffer } = await buildPdfKitWithMeta(input);
  return buffer;
}

/**
 * Public opaque-token download endpoint so clickable PDF links work directly
 * in any browser tab, right-click "Save link as", or shared link (1h TTL).
 */
export function createPdfPublicRouter(): Router {
  const router = Router();
  const downloadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
  });

  router.get('/download/:token/:filename', downloadLimiter, (req, res) => {
    const token = String(req.params.token ?? '');
    const entry = getStoredPdfByToken(token);
    if (!entry) {
      res
        .status(404)
        .type('html')
        .send(
          '<!DOCTYPE html><html><body style="font-family:system-ui;padding:48px;text-align:center;"><h2>PDF link expired or not found</h2><p>Go back to RockAI and ask for a new PDF link.</p></body></html>',
        );
      return;
    }

    const inline = req.query.inline === '1';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${entry.filename}"`,
    );
    res.setHeader('X-PDF-Engine', 'pdfkit');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.status(200).send(entry.buffer);
  });

  return router;
}

export function createPdfRouter(
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.post('/generate', async (req, res, next) => {
    try {
      const parsed = pdfGenerateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid PDF request payload', parsed.error.flatten());
      }

      const buffer = await buildPdfKitBuffer(parsed.data);
      const filename = `${slugifyFilename(parsed.data.title)}.pdf`;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-PDF-Engine', 'pdfkit');
      res.status(200).send(buffer);
    } catch (err) {
      next(err);
    }
  });

  router.post('/create-link', async (req, res, next) => {
    try {
      const parsed = pdfGenerateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid PDF request payload', parsed.error.flatten());
      }

      const { buffer, pageCount } = await buildPdfKitWithMeta(parsed.data);
      const stored = storePdfDownloadLink(buffer, parsed.data.title, pageCount);

      const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
      const proto = forwardedProto || req.protocol || 'https';
      const host = req.get('host') || 'localhost:4000';
      const base = `${proto}://${host}/api/v1/pdf/download/${encodeURIComponent(stored.token)}/${encodeURIComponent(stored.filename)}`;

      res.status(201).json({
        token: stored.token,
        filename: stored.filename,
        downloadUrl: base,
        previewUrl: `${base}?inline=1`,
        pageCount,
        sizeBytes: buffer.length,
        expiresAt: new Date(stored.expiresAt).toISOString(),
        engine: 'pdfkit',
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

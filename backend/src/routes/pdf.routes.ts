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

function stripInline(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$]+)\$/g, '$1')
    .trim();
}

function slugifyFilename(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50) || 'rockai-document'
  );
}

/**
 * Pure-JS server-side PDF generator backed by PDFKit (MIT, ~20 MB RAM).
 * Safe for Render 512 MB free tier with zero Chromium dependency.
 */
export function buildPdfKitWithMeta(input: PdfGenerateInput): Promise<{ buffer: Buffer; pageCount: number }> {
  return new Promise((resolve, reject) => {
    const accent = input.accentColor ?? '#c96d1b';
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 48, bottom: 52, left: 48, right: 48 },
      bufferPages: true,
      info: {
        Title: input.title,
        Author: input.author || 'RockAI',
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
      .fontSize(9)
      .text('ROCKAI • PDFKIT SERVER ENGINE', marginX, doc.y, { characterSpacing: 1 });
    doc.moveDown(0.5);

    doc.fillColor('#18181b').font('Helvetica-Bold').fontSize(20).text(input.title, marginX, doc.y, {
      width: contentW,
    });
    doc.moveDown(0.3);

    const metaParts: string[] = [];
    if (input.subtitle) metaParts.push(input.subtitle);
    if (input.author) metaParts.push(`By ${input.author}`);
    metaParts.push(new Date().toLocaleDateString());

    doc.fillColor('#71717a').font('Helvetica').fontSize(9.8).text(metaParts.join('  •  '), {
      width: contentW,
    });
    doc.moveDown(0.6);

    doc.moveTo(marginX, doc.y).lineTo(pageW - marginX, doc.y).lineWidth(1).strokeColor('#e7e5e4').stroke();
    doc.moveDown(0.9);

    const ensureSpace = (needed: number) => {
      if (doc.y + needed > bottomLimit) {
        doc.addPage();
        doc.rect(0, 0, pageW, 6).fill(accent);
        doc.y = 44;
      }
    };

    if (input.markdown) {
      const lines = input.markdown.replace(/\r\n/g, '\n').split('\n');
      let inCode = false;

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (trimmed.startsWith('```')) {
          inCode = !inCode;
          doc.moveDown(0.3);
          continue;
        }

        if (inCode) {
          ensureSpace(16);
          doc.font('Courier').fontSize(8.5).fillColor('#27272a').text(rawLine || ' ', marginX + 8, doc.y, {
            width: contentW - 16,
          });
          continue;
        }

        if (!trimmed) {
          doc.moveDown(0.45);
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
          doc.moveDown(0.8);
          continue;
        }

        const hMatch = /^(#{1,3})\s+(.*)$/.exec(trimmed);
        if (hMatch) {
          const level = hMatch[1]?.length ?? 2;
          const fontSize = level === 1 ? 14.5 : level === 2 ? 12.5 : 11;
          ensureSpace(fontSize + 18);
          doc.moveDown(0.35);
          doc
            .font('Helvetica-Bold')
            .fontSize(fontSize)
            .fillColor(level === 1 ? '#18181b' : accent)
            .text(stripInline(hMatch[2] ?? ''), marginX, doc.y, { width: contentW });
          doc.moveDown(0.25);
          continue;
        }

        const bMatch = /^[-*•]\s+(.*)$/.exec(trimmed);
        if (bMatch) {
          ensureSpace(18);
          const yNow = doc.y;
          doc.circle(marginX + 5, yNow + 5, 2).fill(accent);
          doc
            .font('Helvetica')
            .fontSize(10)
            .fillColor('#27272a')
            .text(stripInline(bMatch[1] ?? ''), marginX + 14, yNow, {
              width: contentW - 14,
              lineGap: 2,
            });
          doc.moveDown(0.18);
          continue;
        }

        ensureSpace(18);
        doc
          .font('Helvetica')
          .fontSize(10)
          .fillColor('#27272a')
          .text(stripInline(trimmed), marginX, doc.y, {
            width: contentW,
            lineGap: 2.5,
          });
        doc.moveDown(0.25);
      }
    }

    if (input.table && input.table.headers.length > 0) {
      const cols = input.table.headers.length;
      const colW = contentW / cols;
      ensureSpace(48);
      doc.moveDown(0.7);

      const headerY = doc.y;
      doc.rect(marginX, headerY, contentW, 22).fill(accent);
      doc.font('Helvetica-Bold').fontSize(8.8).fillColor('#ffffff');
      input.table.headers.forEach((h, i) => {
        doc.text(h.slice(0, 26), marginX + i * colW + 6, headerY + 7, { width: colW - 12, lineBreak: false });
      });
      doc.y = headerY + 22;

      doc.font('Helvetica').fontSize(8.5);
      input.table.rows.forEach((row, rIdx) => {
        ensureSpace(22);
        const rowY = doc.y;
        if (rIdx % 2 === 1) {
          doc.rect(marginX, rowY, contentW, 20).fill('#fafaf9');
        }
        doc.fillColor('#27272a');
        for (let i = 0; i < cols; i += 1) {
          doc.text((row[i] ?? '').slice(0, 30), marginX + i * colW + 6, rowY + 6, {
            width: colW - 12,
            lineBreak: false,
          });
        }
        doc.moveTo(marginX, rowY + 20).lineTo(pageW - marginX, rowY + 20).lineWidth(0.5).strokeColor('#e7e5e4').stroke();
        doc.y = rowY + 20;
      });
    }

    // Footer + page numbers across buffered pages
    const range = doc.bufferedPageRange();
    pageCount = range.count;
    const footerLabel = input.footerText || 'Generated by RockAI • PDFKit Server API';
    for (let i = 0; i < range.count; i += 1) {
      doc.switchToPage(range.start + i);
      const footY = doc.page.height - 34;
      doc.moveTo(marginX, footY - 8).lineTo(pageW - marginX, footY - 8).lineWidth(0.5).strokeColor('#e7e5e4').stroke();
      doc.font('Helvetica').fontSize(8).fillColor('#a1a1aa');
      doc.text(footerLabel, marginX, footY, { width: contentW * 0.7, lineBreak: false });
      doc.text(`Page ${i + 1} of ${range.count}`, marginX, footY, {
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

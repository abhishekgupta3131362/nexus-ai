import { describe, expect, it } from 'vitest';
import {
  buildPdfKitBuffer,
  buildPdfKitWithMeta,
  getStoredPdfByToken,
  normalizePdfText,
  pdfGenerateSchema,
  storePdfDownloadLink,
} from '../routes/pdf.routes.js';

describe('PDFKit Server Generator', () => {
  it('converts LaTeX formulas and emojis into clean WinAnsi-readable text (no mojibake)', () => {
    const cleanedHeading = normalizePdfText('1️⃣ 📐 Basic Definitions (θ & π)');
    expect(cleanedHeading).toBe('1. Basic Definitions (theta & pi)');

    const cleanedMath = normalizePdfText('\\displaystyle \\frac{\\text{opp}}{\\text{hyp}} = \\sin\\theta');
    expect(cleanedMath).toContain('opp / hyp');
    expect(cleanedMath).toContain('sin(theta)');
    expect(cleanedMath).not.toContain('\\frac');
    expect(cleanedMath).not.toContain('\\displaystyle');

    const cleanedIdentity = normalizePdfText('\\sin^{2}\\theta + \\cos^{2}\\theta &= 1 \\\\[4pt]');
    expect(cleanedIdentity).toContain('sin^2(theta) + cos^2(theta) = 1');
    expect(cleanedIdentity).not.toContain('&=');
  });

  it('generates a valid binary PDF with real Markdown pipe tables and display math blocks', async () => {
    const parsed = pdfGenerateSchema.parse({
      title: '📐 Trigonometric Formula Cheat-Sheet',
      subtitle: 'Automated Vector PDF Verification',
      author: 'Abhishek Gupta',
      accentColor: '#c96d1b',
      markdown: [
        'Below is the complete PDF content you asked for.',
        'When you copy-paste this into any Markdown-to-PDF tool it will render.',
        '# 📐 Trigonometric Formula Cheat-Sheet',
        '## 1️⃣ Basic Definitions (Right-Triangle)',
        '| Symbol | Definition | Meaning |',
        '|--------|------------|---------|',
        '| \\sin\\theta | \\displaystyle \\frac{\\text{opp}}{\\text{hyp}} | Opposite / Hypotenuse |',
        '| \\cos\\theta | \\displaystyle \\frac{\\text{adj}}{\\text{hyp}} | Adjacent / Hypotenuse |',
        '## 2️⃣ Pythagorean Identities',
        '\\[',
        '\\begin{aligned}',
        '\\sin^{2}\\theta + \\cos^{2}\\theta &= 1 \\\\[4pt]',
        '1 + \\tan^{2}\\theta &= \\sec^{2}\\theta \\\\[4pt]',
        '\\end{aligned}',
        '\\]',
      ].join('\n'),
    });

    const buffer = await buildPdfKitBuffer(parsed);
    expect(buffer.length).toBeGreaterThan(1000);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('stores and retrieves an opaque-token downloadable PDF link', async () => {
    const parsed = pdfGenerateSchema.parse({
      title: 'Dandi March Notes',
      markdown: '# Dandi March\n- 12 March 1930\n- 6 April 1930',
    });
    const { buffer, pageCount } = await buildPdfKitWithMeta(parsed);
    const stored = storePdfDownloadLink(buffer, parsed.title, pageCount);
    expect(stored.filename).toBe('dandi-march-notes.pdf');
    expect(pageCount).toBeGreaterThanOrEqual(1);
    const loaded = getStoredPdfByToken(stored.token);
    expect(loaded?.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('rejects invalid accent colors', () => {
    const res = pdfGenerateSchema.safeParse({
      title: 'Bad Color',
      accentColor: 'not-a-hex',
    });
    expect(res.success).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { buildPdfKitBuffer, pdfGenerateSchema } from '../routes/pdf.routes.js';

describe('PDFKit Server Generator', () => {
  it('generates a valid binary PDF buffer with headings, bullets, and a table', async () => {
    const parsed = pdfGenerateSchema.parse({
      title: 'RockAI Test Report',
      subtitle: 'Automated Vector PDF Verification',
      author: 'Abhishek Gupta',
      accentColor: '#c96d1b',
      markdown: '# Overview\n- Fast pure-JS PDFKit engine\n- Safe on 512 MB RAM\n\nParagraph text here.',
      table: {
        headers: ['Engine', 'License'],
        rows: [
          ['PDFKit', 'MIT'],
          ['jsPDF', 'MIT'],
        ],
      },
    });

    const buffer = await buildPdfKitBuffer(parsed);
    expect(buffer.length).toBeGreaterThan(800);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('rejects invalid accent colors', () => {
    const res = pdfGenerateSchema.safeParse({
      title: 'Bad Color',
      accentColor: 'not-a-hex',
    });
    expect(res.success).toBe(false);
  });
});

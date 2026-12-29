import { describe, expect, it } from 'vitest';
import { detectPdfRequest, inferPdfTitle, stripFakeBase64Pdf } from '@/utils/pdfExport';

describe('PDF intent detection & base64 safety guard', () => {
  it('treats "give downloadable pdf" and link phrasing as export_previous', () => {
    expect(detectPdfRequest('give downloadable pdf')).toEqual({ mode: 'export_previous' });
    expect(detectPdfRequest('just give downloadable link for pdf')).toEqual({ mode: 'export_previous' });
    expect(detectPdfRequest('pdf bana do')).toEqual({ mode: 'export_previous' });
    expect(detectPdfRequest('convert this answer into a pdf')).toEqual({ mode: 'export_previous' });
  });

  it('extracts topic for English and Hinglish generate_topic requests', () => {
    expect(detectPdfRequest("give me a downloadable pdf on Newton's laws")).toEqual({
      mode: 'generate_topic',
      topic: "Newton's laws",
    });
    expect(detectPdfRequest('machine learning ka pdf banao')).toEqual({
      mode: 'generate_topic',
      topic: 'machine learning',
    });
  });

  it('ignores conceptual questions about PDFs', () => {
    expect(detectPdfRequest('what is a pdf file?')).toBeNull();
    expect(detectPdfRequest('compare pdfkit vs jspdf')).toBeNull();
  });

  it('strips hallucinated data:application/pdf;base64 walls and infers titles', () => {
    const dirty = 'Here:\n[Download x.pdf](data:application/pdf;base64,JVBERi0xLjQK' + 'A'.repeat(120) + ')';
    const cleaned = stripFakeBase64Pdf(dirty);
    expect(cleaned).not.toContain('JVBERi0xLjQK');
    expect(inferPdfTitle('# Newton Laws of Motion\nContent')).toBe('Newton Laws of Motion');
  });
});

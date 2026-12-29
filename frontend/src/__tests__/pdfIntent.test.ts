import { describe, expect, it } from 'vitest';
import { detectPdfRequest, inferPdfTitle, stripFakeBase64Pdf } from '@/utils/pdfExport';

describe('PDF intent detection & base64 safety guard', () => {
  it('treats self-referencing PDF and download-link prompts as export_previous', () => {
    expect(detectPdfRequest('give downloadable pdf', true)).toEqual({ mode: 'export_previous' });
    expect(detectPdfRequest('just give downloadable link for pdf', true)).toEqual({ mode: 'export_previous' });
    expect(detectPdfRequest('just give link to download', true)).toEqual({ mode: 'export_previous' });
    expect(detectPdfRequest('pdf bana do', true)).toEqual({ mode: 'export_previous' });
    expect(detectPdfRequest('convert this answer into a pdf', true)).toEqual({ mode: 'export_previous' });
  });

  it('routes topic + PDF prompts to answer_and_pdf', () => {
    expect(detectPdfRequest('explain Dandi March and give pdf', true)).toEqual({
      mode: 'answer_and_pdf',
      prompt: 'explain Dandi March and give pdf',
    });
    expect(detectPdfRequest("give me a downloadable pdf on Newton's laws")).toEqual({
      mode: 'answer_and_pdf',
      prompt: "give me a downloadable pdf on Newton's laws",
    });
    expect(detectPdfRequest('machine learning ka pdf banao')).toEqual({
      mode: 'answer_and_pdf',
      prompt: 'machine learning ka pdf banao',
    });
  });

  it('ignores conceptual questions and link asks with no prior answer', () => {
    expect(detectPdfRequest('what is a pdf file?')).toBeNull();
    expect(detectPdfRequest('compare pdfkit vs jspdf')).toBeNull();
    expect(detectPdfRequest('just give link to download', false)).toBeNull();
  });

  it('strips hallucinated data:application/pdf;base64 walls and infers titles', () => {
    const dirty = 'Here:\n[Download x.pdf](data:application/pdf;base64,JVBERi0xLjQK' + 'A'.repeat(120) + ')';
    const cleaned = stripFakeBase64Pdf(dirty);
    expect(cleaned).not.toContain('JVBERi0xLjQK');
    expect(inferPdfTitle('# Newton Laws of Motion\nContent')).toBe('Newton Laws of Motion');
  });
});

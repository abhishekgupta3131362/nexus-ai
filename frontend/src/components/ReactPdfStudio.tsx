import { useEffect, useMemo, useState } from 'react';
import { Document, Page, pdf, StyleSheet, Text, View } from '@react-pdf/renderer';
import { Download, Loader2, RefreshCw } from 'lucide-react';
import { slugifyPdfName, stripMarkdownInline } from '@/utils/pdfExport';

type TemplateId = 'report' | 'invoice' | 'brief';

interface ReactPdfStudioProps {
  title: string;
  subtitle: string;
  author: string;
  content: string;
  accentHex: string;
  footerText: string;
}

const styles = StyleSheet.create({
  page: {
    paddingTop: 42,
    paddingBottom: 56,
    paddingHorizontal: 44,
    fontFamily: 'Helvetica',
    color: '#18181b',
    fontSize: 10,
  },
  accentStrip: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 8,
  },
  badge: {
    fontSize: 8.5,
    fontWeight: 700,
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  title: {
    fontSize: 22,
    fontWeight: 700,
    color: '#18181b',
    marginBottom: 6,
  },
  subtitle: {
    fontSize: 10,
    color: '#71717a',
    marginBottom: 14,
  },
  divider: {
    borderBottomWidth: 1,
    borderBottomColor: '#e7e5e4',
    marginBottom: 16,
  },
  kpiRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 18,
  },
  kpiCard: {
    flex: 1,
    backgroundColor: '#fafaf9',
    borderWidth: 1,
    borderColor: '#e7e5e4',
    borderRadius: 6,
    padding: 10,
  },
  kpiLabel: {
    fontSize: 8,
    color: '#71717a',
    marginBottom: 3,
  },
  kpiValue: {
    fontSize: 15,
    fontWeight: 700,
    color: '#18181b',
  },
  heading: {
    fontSize: 12.5,
    fontWeight: 700,
    marginTop: 10,
    marginBottom: 5,
  },
  paragraph: {
    fontSize: 9.8,
    lineHeight: 1.5,
    color: '#27272a',
    marginBottom: 6,
  },
  bulletRow: {
    flexDirection: 'row',
    marginBottom: 4,
    paddingLeft: 4,
  },
  bulletDot: {
    width: 12,
    fontSize: 10,
    fontWeight: 700,
  },
  bulletText: {
    flex: 1,
    fontSize: 9.8,
    lineHeight: 1.45,
    color: '#27272a',
  },
  table: {
    borderWidth: 1,
    borderColor: '#e7e5e4',
    borderRadius: 4,
    overflow: 'hidden',
    marginTop: 10,
    marginBottom: 14,
  },
  tableHeader: {
    flexDirection: 'row',
    paddingVertical: 7,
    paddingHorizontal: 10,
  },
  tableHeaderText: {
    color: '#ffffff',
    fontSize: 9,
    fontWeight: 700,
  },
  tableRow: {
    flexDirection: 'row',
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderTopWidth: 1,
    borderTopColor: '#f4f4f5',
  },
  totalBox: {
    marginLeft: 'auto',
    width: 210,
    backgroundColor: '#fafaf9',
    borderWidth: 1,
    borderColor: '#e7e5e4',
    borderRadius: 6,
    padding: 10,
  },
  totalLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
    fontSize: 9.5,
  },
  footer: {
    position: 'absolute',
    bottom: 24,
    left: 44,
    right: 44,
    borderTopWidth: 1,
    borderTopColor: '#e7e5e4',
    paddingTop: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    fontSize: 8,
    color: '#a1a1aa',
  },
});

function parseBlocks(raw: string): Array<{ kind: 'h' | 'b' | 'p'; text: string }> {
  const out: Array<{ kind: 'h' | 'b' | 'p'; text: string }> = [];
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('```') || /^---+$/.test(t)) continue;
    if (/^#{1,3}\s+/.test(t)) {
      out.push({ kind: 'h', text: stripMarkdownInline(t.replace(/^#{1,3}\s+/, '')) });
    } else if (/^[-*•]\s+/.test(t)) {
      out.push({ kind: 'b', text: stripMarkdownInline(t.replace(/^[-*•]\s+/, '')) });
    } else {
      out.push({ kind: 'p', text: stripMarkdownInline(t) });
    }
  }
  return out;
}

function buildReactPdfDoc(
  template: TemplateId,
  props: ReactPdfStudioProps,
) {
  const accent = /^#[0-9a-fA-F]{6}$/.test(props.accentHex) ? props.accentHex : '#c96d1b';
  const blocks = parseBlocks(props.content);
  const dateStr = new Date().toLocaleDateString();

  if (template === 'invoice') {
    const items = [
      { desc: 'AI Strategy & RAG Architecture Setup', qty: 1, rate: 1200 },
      { desc: 'LangGraph Autonomous Agent Integration', qty: 2, rate: 450 },
      { desc: 'UI Polish, Diagrams & PDF Studio', qty: 1, rate: 350 },
    ];
    const subtotal = items.reduce((s, item) => s + item.qty * item.rate, 0);
    const tax = Math.round(subtotal * 0.18);
    const total = subtotal + tax;

    return (
      <Document title={props.title} author={props.author}>
        <Page size="A4" style={styles.page}>
          <View style={[styles.accentStrip, { backgroundColor: accent }]} />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 16 }}>
            <View>
              <Text style={[styles.badge, { color: accent }]}>ROCKAI • INVOICE</Text>
              <Text style={styles.title}>{props.title || 'Invoice'}</Text>
              <Text style={styles.subtitle}>{props.subtitle || `Issued ${dateStr}`}</Text>
            </View>
            <View style={{ textAlign: 'right' }}>
              <Text style={{ fontSize: 11, fontWeight: 700 }}>{props.author || 'Abhishek Gupta'}</Text>
              <Text style={{ fontSize: 9, color: '#71717a', marginTop: 2 }}>Invoice #RK-2026-001</Text>
              <Text style={{ fontSize: 9, color: '#71717a', marginTop: 2 }}>Date: {dateStr}</Text>
            </View>
          </View>
          <View style={styles.divider} />

          <View style={styles.table}>
            <View style={[styles.tableHeader, { backgroundColor: accent }]}>
              <Text style={[styles.tableHeaderText, { flex: 3 }]}>Description</Text>
              <Text style={[styles.tableHeaderText, { flex: 1, textAlign: 'right' }]}>Qty</Text>
              <Text style={[styles.tableHeaderText, { flex: 1, textAlign: 'right' }]}>Rate</Text>
              <Text style={[styles.tableHeaderText, { flex: 1, textAlign: 'right' }]}>Amount</Text>
            </View>
            {items.map((item, idx) => (
              <View key={item.desc} style={[styles.tableRow, idx % 2 === 1 ? { backgroundColor: '#fafaf9' } : {}]}>
                <Text style={{ flex: 3 }}>{item.desc}</Text>
                <Text style={{ flex: 1, textAlign: 'right' }}>{item.qty}</Text>
                <Text style={{ flex: 1, textAlign: 'right' }}>${item.rate.toLocaleString()}</Text>
                <Text style={{ flex: 1, textAlign: 'right', fontWeight: 700 }}>
                  ${(item.qty * item.rate).toLocaleString()}
                </Text>
              </View>
            ))}
          </View>

          <View style={styles.totalBox}>
            <View style={styles.totalLine}>
              <Text style={{ color: '#52525b' }}>Subtotal</Text>
              <Text>${subtotal.toLocaleString()}</Text>
            </View>
            <View style={styles.totalLine}>
              <Text style={{ color: '#52525b' }}>GST (18%)</Text>
              <Text>${tax.toLocaleString()}</Text>
            </View>
            <View style={[styles.divider, { marginVertical: 6 }]} />
            <View style={[styles.totalLine, { fontWeight: 700, fontSize: 11.5 }]}>
              <Text>Total Due</Text>
              <Text style={{ color: accent }}>${total.toLocaleString()}</Text>
            </View>
          </View>

          {blocks.length > 0 && (
            <View style={{ marginTop: 18 }}>
              <Text style={[styles.heading, { color: accent }]}>Notes</Text>
              {blocks.slice(0, 8).map((b, i) => (
                <Text key={i} style={styles.paragraph}>
                  {b.text}
                </Text>
              ))}
            </View>
          )}

          <View style={styles.footer} fixed>
            <Text>{props.footerText || 'Generated with React-PDF • RockAI'}</Text>
            <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
          </View>
        </Page>
      </Document>
    );
  }

  return (
    <Document title={props.title} author={props.author}>
      <Page size="A4" style={styles.page}>
        <View style={[styles.accentStrip, { backgroundColor: accent }]} />
        <Text style={[styles.badge, { color: accent }]}>
          {template === 'brief' ? 'ROCKAI • KNOWLEDGE BRIEF' : 'ROCKAI • EXECUTIVE REPORT'}
        </Text>
        <Text style={styles.title}>{props.title || 'Executive Summary'}</Text>
        <Text style={styles.subtitle}>
          {[props.subtitle, props.author ? `Author: ${props.author}` : '', dateStr].filter(Boolean).join('  •  ')}
        </Text>
        <View style={styles.divider} />

        {template === 'report' && (
          <View style={styles.kpiRow}>
            <View style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Sections</Text>
              <Text style={styles.kpiValue}>{blocks.filter((b) => b.kind === 'h').length || 1}</Text>
            </View>
            <View style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Key Highlights</Text>
              <Text style={styles.kpiValue}>{blocks.filter((b) => b.kind === 'b').length}</Text>
            </View>
            <View style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Words</Text>
              <Text style={styles.kpiValue}>{props.content.trim().split(/\s+/).filter(Boolean).length}</Text>
            </View>
          </View>
        )}

        {blocks.map((b, idx) =>
          b.kind === 'h' ? (
            <Text key={idx} style={[styles.heading, { color: accent }]}>
              {b.text}
            </Text>
          ) : b.kind === 'b' ? (
            <View key={idx} style={styles.bulletRow}>
              <Text style={[styles.bulletDot, { color: accent }]}>•</Text>
              <Text style={styles.bulletText}>{b.text}</Text>
            </View>
          ) : (
            <Text key={idx} style={styles.paragraph}>
              {b.text}
            </Text>
          ),
        )}

        <View style={styles.footer} fixed>
          <Text>{props.footerText || 'Generated with React-PDF • RockAI'}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

export default function ReactPdfStudio(props: ReactPdfStudioProps) {
  const [template, setTemplate] = useState<TemplateId>('report');
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  const docElement = useMemo(
    () => buildReactPdfDoc(template, props),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [template, props.title, props.subtitle, props.author, props.content, props.accentHex, props.footerText, refreshTick],
  );

  useEffect(() => {
    let active = true;
    let createdUrl = '';
    setRendering(true);
    setError('');

    const timer = window.setTimeout(() => {
      pdf(docElement)
        .toBlob()
        .then((blob) => {
          if (!active) return;
          createdUrl = URL.createObjectURL(blob);
          setPreviewUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return createdUrl;
          });
        })
        .catch((err: unknown) => {
          if (!active) return;
          setError(err instanceof Error ? err.message : 'Failed to render React-PDF preview.');
        })
        .finally(() => {
          if (active) setRendering(false);
        });
    }, 350);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [docElement]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  function handleDownload() {
    if (!previewUrl) return;
    const a = document.createElement('a');
    a.href = previewUrl;
    a.download = `${slugifyPdfName(props.title)}-${template}.pdf`;
    a.click();
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'report', label: 'Executive Report' },
              { id: 'invoice', label: 'Invoice' },
              { id: 'brief', label: 'Knowledge Brief' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTemplate(t.id)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                template === t.id
                  ? 'border-[#c96d1b] bg-[#c96d1b] text-white'
                  : 'border-[#eceae6] bg-[#fafaf9] text-zinc-700 hover:bg-stone-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rendering ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={!previewUrl || rendering}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#c96d1b] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#b55e14] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" /> Download PDF
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      <div className="relative h-[560px] w-full overflow-hidden rounded-xl border border-[#eceae6] bg-stone-100">
        {rendering && !previewUrl && (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin text-amber-600" /> Building vector PDF preview…
          </div>
        )}
        {previewUrl && (
          <iframe
            src={previewUrl}
            title="React-PDF live preview"
            className="h-full w-full border-0"
          />
        )}
      </div>
    </div>
  );
}

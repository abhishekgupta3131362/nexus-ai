import { useState } from 'react';
import { Award, CheckCircle2, Columns3, Sparkles } from 'lucide-react';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import type { MultiModelCouncilPayload } from '@/types/chat';

interface CouncilCompareCardProps {
  council: MultiModelCouncilPayload;
  onSelectAnswer?: (content: string) => void;
}

export function CouncilCompareCard({ council, onSelectAnswer }: CouncilCompareCardProps) {
  const [activeTab, setActiveTab] = useState<'unified' | 'grid' | number>('unified');

  const winner = council.results[council.evaluation.winnerIndex];

  return (
    <div className="rounded-xl border border-indigo-500/35 bg-slate-950/85 p-3.5 space-y-3 text-slate-100">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200">
            <Sparkles className="h-3 w-3" /> Multi-Model Council
          </span>
          <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300">
            {council.taskRoute.label}
          </span>
          <span className="text-[10px] text-slate-400">
            {(council.totalLatencyMs / 1000).toFixed(1)}s total
          </span>
        </div>

        {winner && (
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
            <Award className="h-3 w-3" /> Winner: {winner.provider} • {winner.model}
          </span>
        )}
      </div>

      {/* Evaluator Summary & Scores */}
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 space-y-2">
        <p className="text-[11px] text-slate-300">
          <span className="font-semibold text-amber-300">Evaluator ({council.evaluation.evaluatorModel}):</span>{' '}
          {council.evaluation.summary}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {council.results.map((r, idx) => {
            const score = council.evaluation.scores.find((s) => s.index === idx);
            const isWin = idx === council.evaluation.winnerIndex;
            return (
              <div
                key={r.id}
                className={`rounded-lg border px-2 py-1 text-[10px] ${
                  isWin
                    ? 'border-amber-500/50 bg-amber-500/10 text-amber-200'
                    : 'border-slate-700 bg-slate-950 text-slate-400'
                }`}
              >
                <span className="font-semibold">{r.roleLabel}</span> ({r.provider}/{r.model}):{' '}
                {r.error ? (
                  <span className="text-rose-400">failed</span>
                ) : (
                  <span className="text-emerald-300 font-semibold">{score?.total ?? 0}/30</span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setActiveTab('unified')}
          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
            activeTab === 'unified'
              ? 'border-amber-500 bg-amber-600 text-white'
              : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
          }`}
        >
          ★ Unified Best Answer
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('grid')}
          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
            activeTab === 'grid'
              ? 'border-indigo-500 bg-indigo-600 text-white'
              : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Columns3 className="h-3 w-3" /> Compare Side-by-Side
        </button>
        {council.results.map((r, idx) => (
          <button
            key={r.id}
            type="button"
            onClick={() => setActiveTab(idx)}
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              activeTab === idx
                ? 'border-indigo-500 bg-indigo-600 text-white'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
          >
            {r.roleLabel}
          </button>
        ))}
      </div>

      {/* Tab Body */}
      {activeTab === 'unified' ? (
        <div className="space-y-2">
          <MarkdownRenderer content={council.evaluation.unifiedAnswer} />
        </div>
      ) : activeTab === 'grid' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
          {council.results.map((r, idx) => {
            const isWin = idx === council.evaluation.winnerIndex;
            const score = council.evaluation.scores.find((s) => s.index === idx);
            return (
              <div
                key={r.id}
                className={`rounded-lg border p-2.5 space-y-2 max-h-[340px] overflow-y-auto ${
                  isWin ? 'border-amber-500/50 bg-slate-900/90' : 'border-slate-800 bg-slate-900/60'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[10px] border-b border-slate-800 pb-1.5">
                  <div>
                    <p className="font-semibold text-white">{r.roleLabel}</p>
                    <p className="text-slate-400">
                      {r.provider} • {r.model}
                    </p>
                  </div>
                  {score && !r.error && (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300 font-semibold">
                      {score.total}/30
                    </span>
                  )}
                </div>
                {r.error ? (
                  <p className="text-[11px] text-rose-300">Error: {r.error}</p>
                ) : (
                  <>
                    <div className="text-xs">
                      <MarkdownRenderer content={r.content} />
                    </div>
                    {onSelectAnswer && (
                      <button
                        type="button"
                        onClick={() => onSelectAnswer(r.content)}
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[10px] text-slate-200 hover:border-amber-500"
                      >
                        <CheckCircle2 className="h-3 w-3 text-emerald-400" /> Use this answer
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        (() => {
          const picked = council.results[activeTab];
          if (!picked) return null;
          return (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  {picked.provider} • {picked.model} • {picked.latencyMs}ms
                </span>
                {onSelectAnswer && picked.content && (
                  <button
                    type="button"
                    onClick={() => onSelectAnswer(picked.content)}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:border-amber-500"
                  >
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" /> Use this answer
                  </button>
                )}
              </div>
              {picked.error ? (
                <p className="text-xs text-rose-300">Error: {picked.error}</p>
              ) : (
                <MarkdownRenderer content={picked.content} />
              )}
            </div>
          );
        })()
      )}
    </div>
  );
}

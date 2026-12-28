interface ModulePlaceholderPageProps {
  title: string;
  phase: string;
  description: string;
}

export function ModulePlaceholderPage({ title, phase, description }: ModulePlaceholderPageProps) {
  return (
    <div className="max-w-2xl rounded-xl border border-slate-800 bg-slate-900/60 p-6 space-y-2">
      <span className="inline-block rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-medium text-indigo-300">
        Scheduled for {phase}
      </span>
      <h1 className="text-xl font-bold text-white">{title}</h1>
      <p className="text-sm text-slate-400">{description}</p>
    </div>
  );
}

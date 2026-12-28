import type { ReactNode } from 'react';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: ReactNode;
}

export function AuthLayout({ title, subtitle, children }: AuthLayoutProps) {
  return (
    <div className="min-h-screen bg-[#f7f5f2] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-2xl omni-card p-8 omni-subpage">
        <div className="flex items-center gap-3.5 mb-6">
          <div className="h-12 w-12 rounded-2xl overflow-hidden border border-amber-500/30 bg-black shadow-sm shrink-0 p-0.5">
            <img
              src="/abhi-logo.jpg?v=3"
              alt="Abhi AI"
              className="h-full w-full object-contain scale-[1.45]"
            />
          </div>
          <div>
            <p className="text-lg font-bold tracking-tight text-zinc-900 leading-tight">
              Abhi AI
            </p>
            <p className="text-xs text-zinc-500">Your AI Copilot • Grounded RAG &amp; Agents</p>
          </div>
        </div>
        <h1 className="text-xl font-semibold text-zinc-900">{title}</h1>
        <p className="mt-1 text-sm text-zinc-500 mb-6">{subtitle}</p>
        {children}
      </div>
    </div>
  );
}

import { Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: ReactNode;
}

export function AuthLayout({ title, subtitle, children }: AuthLayoutProps) {
  return (
    <div className="min-h-screen cosmic-bg flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-2xl glass-card p-8 shadow-2xl shadow-indigo-950/50">
        <div className="flex items-center gap-3.5 mb-6">
          <div className="relative h-12 w-12 rounded-2xl overflow-hidden border border-cyan-400/40 shadow-lg shadow-cyan-500/20 bg-[#070b18] shrink-0">
            <img
              src="/abhi-logo.jpg?v=2"
              alt="Abhi the Rockstar"
              className="h-full w-full object-cover object-top"
            />
            <Sparkles className="h-5 w-5 text-cyan-300 absolute inset-0 m-auto -z-10" />
          </div>
          <div>
            <p className="text-lg font-extrabold tracking-tight bg-gradient-to-r from-amber-300 via-yellow-200 to-amber-400 bg-clip-text text-transparent leading-tight">
              Abhi the Rockstar
            </p>
            <p className="text-xs text-slate-400">Your AI Companion ⚡ • Dream • Search • Achieve</p>
          </div>
        </div>
        <h1 className="text-xl font-semibold text-white">{title}</h1>
        <p className="mt-1 text-sm text-slate-400 mb-6">{subtitle}</p>
        {children}
      </div>
    </div>
  );
}

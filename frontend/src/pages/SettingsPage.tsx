import { Cpu, Database, RefreshCw, Server } from 'lucide-react';
import { StatusBadge } from '@/components/StatusBadge';
import { useAuthStore } from '@/contexts/authStore';
import { useSystemHealth } from '@/hooks/useSystemHealth';

export function SettingsPage() {
  const { user, organizations, activeOrgId } = useAuthStore();
  const { data, refetch, isFetching } = useSystemHealth();
  const activeOrg = organizations.find((o) => o.id === activeOrgId);

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Settings &amp; System Health</h1>
          <p className="text-sm text-slate-400">Account profile, organization role, and live infrastructure telemetry.</p>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="glass-card rounded-2xl p-5 space-y-2 text-sm">
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-400">Profile &amp; Organization</p>
        <p className="text-white font-semibold">{user?.name}</p>
        <p className="text-slate-400 text-xs">{user?.email}</p>
        {activeOrg && (
          <p className="text-xs text-slate-300 pt-1">
            Organization: <strong>{activeOrg.name}</strong> • Role: <code className="text-cyan-300">{activeOrg.role}</code>
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {[
          { name: 'Node.js API Backend', status: data ? (data.status === 'ok' ? 'up' : 'degraded') : 'unknown', detail: data ? `Uptime: ${Math.round(data.uptimeSeconds)}s` : 'Checking…', icon: Server },
          { name: 'Neon PostgreSQL + pgvector', status: data?.dependencies.database.status ?? 'unknown', detail: data?.dependencies.database.latencyMs !== undefined ? `Latency: ${data.dependencies.database.latencyMs} ms` : 'Checking…', icon: Database },
          { name: 'Redis', status: data?.dependencies.redis.status ?? 'unknown', detail: data?.dependencies.redis.latencyMs !== undefined ? `Latency: ${data.dependencies.redis.latencyMs} ms` : 'Optional locally', icon: RefreshCw },
          { name: 'Python AI Service (Gemini)', status: data?.dependencies.aiService.status ?? 'unknown', detail: data?.dependencies.aiService.latencyMs !== undefined ? `Latency: ${data.dependencies.aiService.latencyMs} ms` : 'Checking…', icon: Cpu },
        ].map(({ name, status, detail, icon: Icon }) => (
          <div key={name} className="glass-card rounded-xl p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-white">
                <Icon className="h-4 w-4 text-cyan-400" /> {name}
              </span>
              <StatusBadge status={status as 'up' | 'down' | 'degraded' | 'unknown'} />
            </div>
            <p className="text-xs text-slate-400">{detail}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

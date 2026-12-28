import type { ServiceStatus } from '@/types/health';

interface StatusBadgeProps {
  status: ServiceStatus;
  label?: string;
}

const STYLE_MAP: Record<ServiceStatus, string> = {
  up: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  degraded: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  down: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  unknown: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
};

export function StatusBadge({ status, label }: StatusBadgeProps) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${STYLE_MAP[status]}`}
    >
      {label ?? status}
    </span>
  );
}

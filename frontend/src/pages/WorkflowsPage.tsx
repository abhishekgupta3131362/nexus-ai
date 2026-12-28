import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, Play, Plus, Trash2 } from 'lucide-react';
import { apiClient } from '@/services/apiClient';
import { extractApiError } from '@/services/authService';

interface WorkflowItem {
  id: string;
  name: string;
  description: string;
  triggerType: string;
  stepsJson: Array<{ name: string; action: string }>;
  lastRunStatus: string | null;
  lastRunAt: string | null;
}

export function WorkflowsPage() {
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [triggerType, setTriggerType] = useState('manual');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const wfQuery = useQuery({
    queryKey: ['workflows'],
    queryFn: async () => {
      const { data } = await apiClient.get<{ data: WorkflowItem[] }>('/workflows');
      return data.data;
    },
  });

  const triggerMutation = useMutation({
    mutationFn: async (id: string) => {
      const { data } = await apiClient.post(`/workflows/${id}/trigger`, {});
      return data;
    },
    onSuccess: (res) => {
      setError('');
      setMessage(
        `Workflow completed: ${res.outputJson?.documentsTotal ?? 0} doc(s) scanned, ${res.outputJson?.activeAgents ?? 0} active agent(s).`,
      );
      void qc.invalidateQueries({ queryKey: ['workflows'] });
    },
    onError: (err) => setError(extractApiError(err, 'Failed to trigger workflow')),
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const { data } = await apiClient.post('/workflows', {
        name,
        description,
        triggerType,
        steps: [
          { name: 'Scan Organization Documents', action: 'count_documents' },
          { name: 'Generate Summary', action: 'generate_summary' },
        ],
      });
      return data;
    },
    onSuccess: () => {
      setShowCreate(false);
      setName('');
      setDescription('');
      setError('');
      void qc.invalidateQueries({ queryKey: ['workflows'] });
    },
    onError: (err) => setError(extractApiError(err, 'Failed to create workflow')),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => apiClient.delete(`/workflows/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['workflows'] }),
  });

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Workflows</h1>
          <p className="text-sm text-slate-400">
            Automate repeatable multi-step operations against your organization data in Neon PostgreSQL.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-500"
        >
          <Plus className="h-4 w-4" /> New Workflow
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}
      {message && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          {message}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Workflow name"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <select
              value={triggerType}
              onChange={(e) => setTriggerType(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            >
              <option value="manual">Manual</option>
              <option value="schedule">Schedule</option>
              <option value="event">Event</option>
              <option value="webhook">Webhook</option>
            </select>
          </div>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Description"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <button type="submit" className="rounded-lg bg-brand-600 px-4 py-1.5 text-xs font-semibold text-white">
            Save Workflow
          </button>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {wfQuery.data?.map((wf) => (
          <div key={wf.id} className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitBranch className="h-4 w-4 text-indigo-400" />
                <h2 className="text-sm font-semibold text-white">{wf.name}</h2>
              </div>
              <button
                type="button"
                onClick={() => deleteMutation.mutate(wf.id)}
                className="text-slate-500 hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">{wf.description}</p>
            <div className="flex items-center justify-between pt-2 text-xs">
              <span className="text-slate-400">
                Trigger: <span className="text-slate-200">{wf.triggerType}</span> • Last:{' '}
                <span className="text-emerald-300">{wf.lastRunStatus ?? 'never'}</span>
              </span>
              <button
                type="button"
                disabled={triggerMutation.isPending}
                onClick={() => triggerMutation.mutate(wf.id)}
                className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 font-medium text-white hover:bg-brand-500"
              >
                <Play className="h-3 w-3" /> Run Now
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

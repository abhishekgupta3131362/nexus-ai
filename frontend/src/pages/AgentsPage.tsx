import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Activity,
  Bot,
  CheckCircle2,
  Clock,
  Edit3,
  FileText,
  History,
  Loader2,
  Play,
  Plus,
  ShieldAlert,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  cancelExecution,
  createAgent,
  decideApproval,
  deleteAgent,
  executeAgent,
  getExecutionDetail,
  listAgents,
  listApprovals,
  listExecutions,
  streamExecutionEvents,
  updateAgent,
} from '@/services/agentService';
import { extractApiError } from '@/services/authService';
import type { AgentExecutionEventItem, AgentItem } from '@/types/agents';

type ActiveTab = 'execute' | 'approvals' | 'history';

const STATUS_STYLE: Record<string, string> = {
  completed: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25',
  running: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/25',
  planning: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/25',
  queued: 'bg-slate-700/60 text-slate-300 border-slate-600/40',
  awaiting_approval: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  rejected: 'bg-rose-500/15 text-rose-300 border-rose-500/25',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/25',
  cancelled: 'bg-slate-700/60 text-slate-400 border-slate-600/40',
  pending: 'bg-slate-800 text-slate-400 border-slate-700',
  PENDING: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  APPROVED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25',
  REJECTED: 'bg-rose-500/15 text-rose-300 border-rose-500/25',
  EXPIRED: 'bg-slate-700/60 text-slate-400 border-slate-600/40',
};

const QUICK_OBJECTIVES = [
  'Analyze our uploaded documents about security policies, identify missing information, and summarize major risks.',
  'Calculate (1250 * 1.18) - 200 and verify the final total.',
  'Calculate (500 * 1.10) and send email summary to finance team.',
];

export function AgentsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<ActiveTab>('execute');
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [activeExecId, setActiveExecId] = useState<string | null>(null);
  const [liveEvents, setLiveEvents] = useState<AgentExecutionEventItem[]>([]);
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const [goal, setGoal] = useState('');
  const [approvalComment, setApprovalComment] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentItem | null>(null);

  // Agent form fields
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formType, setFormType] = useState('custom');
  const [formTier, setFormTier] = useState('balanced');
  const [formPrompt, setFormPrompt] = useState('You are an autonomous enterprise AI agent.');
  const [formMaxSteps, setFormMaxSteps] = useState(10);
  const [formMaxTasks, setFormMaxTasks] = useState(8);
  const [formTimeout, setFormTimeout] = useState(120);
  const [requireAlwaysApproval, setRequireAlwaysApproval] = useState(false);

  const streamAbortRef = useRef<AbortController | null>(null);

  const agentsQuery = useQuery({ queryKey: ['agents'], queryFn: listAgents });
  const executionsQuery = useQuery({
    queryKey: ['agent-executions'],
    queryFn: () => listExecutions(),
    refetchInterval: streamingStatus && ['queued', 'planning', 'running'].includes(streamingStatus) ? 2500 : false,
  });
  const approvalsQuery = useQuery({ queryKey: ['agent-approvals'], queryFn: () => listApprovals() });

  const activeAgentId = selectedAgentId || agentsQuery.data?.[0]?.id || '';
  const selectedExecutionId = activeExecId || executionsQuery.data?.[0]?.id || null;

  const execDetailQuery = useQuery({
    queryKey: ['agent-execution', selectedExecutionId],
    queryFn: () => getExecutionDetail(selectedExecutionId!),
    enabled: Boolean(selectedExecutionId),
  });

  useEffect(() => {
    return () => streamAbortRef.current?.abort();
  }, []);

  function attachStream(execId: string) {
    streamAbortRef.current?.abort();
    const controller = new AbortController();
    streamAbortRef.current = controller;
    setLiveEvents([]);
    setStreamingStatus('queued');

    void streamExecutionEvents(execId, controller.signal, {
      onEvent: (ev) => {
        setLiveEvents((prev) => (prev.some((x) => x.sequenceNumber === ev.sequenceNumber) ? prev : [...prev, ev]));
      },
      onStatus: (st) => setStreamingStatus(st.status),
      onDone: (info) => {
        setStreamingStatus(info.status ?? null);
        void qc.invalidateQueries({ queryKey: ['agent-execution', execId] });
        void qc.invalidateQueries({ queryKey: ['agent-executions'] });
        void qc.invalidateQueries({ queryKey: ['agent-approvals'] });
      },
      onError: () => {
        setStreamingStatus(null);
      },
    });
  }

  const runMutation = useMutation({
    mutationFn: () => executeAgent(activeAgentId, goal.trim(), true),
    onSuccess: (created) => {
      setError('');
      setGoal('');
      setActiveExecId(created.id);
      setTab('execute');
      void qc.invalidateQueries({ queryKey: ['agent-executions'] });
      void qc.invalidateQueries({ queryKey: ['agents'] });
      attachStream(created.id);
    },
    onError: (err) => setError(extractApiError(err, 'Failed to start agent execution')),
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) => cancelExecution(id),
    onSuccess: (_d, id) => {
      streamAbortRef.current?.abort();
      setStreamingStatus('cancelled');
      void qc.invalidateQueries({ queryKey: ['agent-execution', id] });
      void qc.invalidateQueries({ queryKey: ['agent-executions'] });
    },
    onError: (err) => setError(extractApiError(err, 'Failed to cancel execution')),
  });

  const approvalMutation = useMutation({
    mutationFn: ({ id, decision, comment }: { id: string; decision: 'approve' | 'reject'; comment?: string }) =>
      decideApproval(id, decision, comment),
    onSuccess: (resolved) => {
      setError('');
      void qc.invalidateQueries({ queryKey: ['agent-approvals'] });
      void qc.invalidateQueries({ queryKey: ['agent-executions'] });
      if (resolved.executionId) {
        setActiveExecId(resolved.executionId);
        void qc.invalidateQueries({ queryKey: ['agent-execution', resolved.executionId] });
      }
    },
    onError: (err) => setError(extractApiError(err, 'Failed to submit approval decision')),
  });

  const saveAgentMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: formName.trim(),
        description: formDesc.trim(),
        agentType: formType,
        modelTier: formTier,
        systemPrompt: formPrompt.trim(),
        allowedTools: ['document_search', 'internal_analysis', 'safe_calculator'],
        requireApprovalFor: requireAlwaysApproval
          ? ['always', 'external_action', 'delete_resource', 'high_impact']
          : ['external_action', 'delete_resource', 'high_impact'],
        maxSteps: formMaxSteps,
        maxTasks: formMaxTasks,
        timeoutSeconds: formTimeout,
      };
      return editingAgent ? updateAgent(editingAgent.id, payload) : createAgent(payload);
    },
    onSuccess: (saved) => {
      setError('');
      setShowForm(false);
      setEditingAgent(null);
      setSelectedAgentId(saved.id);
      void qc.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (err) => setError(extractApiError(err, 'Failed to save agent')),
  });

  const deleteMutation = useMutation({
    mutationFn: deleteAgent,
    onSuccess: () => {
      setSelectedAgentId('');
      void qc.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (err) => setError(extractApiError(err, 'Failed to delete agent')),
  });

  function openCreate() {
    setEditingAgent(null);
    setFormName('');
    setFormDesc('');
    setFormType('custom');
    setFormTier('balanced');
    setFormPrompt('You are a specialized enterprise AI agent focused on grounded analysis.');
    setFormMaxSteps(10);
    setFormMaxTasks(8);
    setFormTimeout(120);
    setRequireAlwaysApproval(false);
    setShowForm(true);
  }

  function openEdit(agent: AgentItem) {
    setEditingAgent(agent);
    setFormName(agent.name);
    setFormDesc(agent.description);
    setFormType(agent.agentType);
    setFormTier(agent.modelTier);
    setFormPrompt(agent.systemPrompt);
    setFormMaxSteps(agent.maxSteps);
    setFormMaxTasks(agent.maxTasks);
    setFormTimeout(agent.timeoutSeconds);
    setRequireAlwaysApproval(agent.requireApprovalFor?.includes('always') ?? false);
    setShowForm(true);
  }

  function handleRun(e: FormEvent) {
    e.preventDefault();
    if (!activeAgentId || !goal.trim()) return;
    runMutation.mutate();
  }

  const pendingApprovals = useMemo(
    () => (approvalsQuery.data ?? []).filter((a) => a.status === 'PENDING'),
    [approvalsQuery.data],
  );
  const completedCount = useMemo(
    () => (executionsQuery.data ?? []).filter((e) => e.status === 'completed').length,
    [executionsQuery.data],
  );
  const totalRuns = executionsQuery.data?.length ?? 0;
  const completionRate = totalRuns ? Math.round((completedCount / totalRuns) * 100) : 0;

  const activeExec = execDetailQuery.data;
  const displayedEvents = liveEvents.length > 0 && activeExec?.id === activeExecId ? liveEvents : activeExec?.events ?? [];
  const pendingApprovalForActive = activeExec?.approvals?.find((a) => a.status === 'PENDING');
  const isActiveRunning =
    activeExec && ['queued', 'planning', 'running'].includes(streamingStatus && activeExec.id === activeExecId ? streamingStatus : activeExec.status);

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Autonomous AI Agents</h1>
          <p className="text-sm text-slate-400">
            LangGraph stateful orchestration with durable PostgreSQL checkpoints, hybrid RAG, and Human-in-the-Loop gates.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500 px-4 py-2 text-xs font-semibold text-white shadow-[0_0_20px_rgba(99,102,241,0.35)] hover:brightness-110 transition"
        >
          <Plus className="h-4 w-4" /> Create Agent
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: 'Active Agents', value: agentsQuery.data?.length ?? 0, icon: Bot, tone: 'text-indigo-300' },
          { label: 'Total Executions', value: totalRuns, icon: Activity, tone: 'text-cyan-300' },
          { label: 'Pending Approvals', value: pendingApprovals.length, icon: ShieldAlert, tone: pendingApprovals.length ? 'text-amber-300' : 'text-slate-300' },
          { label: 'Completion Rate', value: `${completionRate}%`, icon: CheckCircle2, tone: 'text-emerald-300' },
        ].map(({ label, value, icon: Icon, tone }) => (
          <div key={label} className="rounded-xl glass-card p-4 flex items-center justify-between">
            <div>
              <p className="text-[11px] uppercase tracking-wider text-slate-400">{label}</p>
              <p className={`text-2xl font-bold mt-1 ${tone}`}>{value}</p>
            </div>
            <Icon className={`h-6 w-6 opacity-70 ${tone}`} />
          </div>
        ))}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Agent Create / Edit Drawer */}
      {showForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveAgentMutation.mutate();
          }}
          className="rounded-2xl glass-card p-5 space-y-3 border border-indigo-500/30"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">{editingAgent ? 'Edit Agent Configuration' : 'Create Autonomous Agent'}</h2>
            <button type="button" onClick={() => setShowForm(false)} className="text-xs text-slate-400 hover:text-white">
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              required
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder="Agent Name"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <select
              value={formType}
              onChange={(e) => setFormType(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            >
              <option value="supervisor">Supervisor</option>
              <option value="research">Research</option>
              <option value="analysis">Analysis</option>
              <option value="document">Document</option>
              <option value="data">Data</option>
              <option value="workflow">Workflow</option>
              <option value="custom">Custom</option>
            </select>
            <select
              value={formTier}
              onChange={(e) => setFormTier(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            >
              <option value="fast">Fast tier</option>
              <option value="balanced">Balanced tier</option>
              <option value="reasoning">Reasoning tier</option>
            </select>
          </div>
          <input
            value={formDesc}
            onChange={(e) => setFormDesc(e.target.value)}
            placeholder="Concise description of responsibilities"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <textarea
            required
            rows={2}
            value={formPrompt}
            onChange={(e) => setFormPrompt(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1 text-slate-300">
              <span>Max Steps</span>
              <input
                type="number"
                min={1}
                max={25}
                value={formMaxSteps}
                onChange={(e) => setFormMaxSteps(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
            </label>
            <label className="space-y-1 text-slate-300">
              <span>Max Tasks</span>
              <input
                type="number"
                min={1}
                max={12}
                value={formMaxTasks}
                onChange={(e) => setFormMaxTasks(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
            </label>
            <label className="space-y-1 text-slate-300">
              <span>Timeout (s)</span>
              <input
                type="number"
                min={10}
                max={300}
                value={formTimeout}
                onChange={(e) => setFormTimeout(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
            </label>
            <label className="flex items-center gap-2 pt-5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={requireAlwaysApproval}
                onChange={(e) => setRequireAlwaysApproval(e.target.checked)}
                className="rounded border-slate-600"
              />
              Always require approval
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setShowForm(false)} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saveAgentMutation.isPending}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              {saveAgentMutation.isPending ? 'Saving…' : editingAgent ? 'Save Changes' : 'Create Agent'}
            </button>
          </div>
        </form>
      )}

      {/* Agent Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
        {agentsQuery.data?.map((agent) => {
          const selected = agent.id === activeAgentId;
          return (
            <div
              key={agent.id}
              onClick={() => setSelectedAgentId(agent.id)}
              className={`rounded-xl border p-4 cursor-pointer transition space-y-2 ${
                selected
                  ? 'border-indigo-500 bg-indigo-500/15 shadow-[0_0_20px_rgba(99,102,241,0.18)]'
                  : 'border-indigo-500/15 bg-[#0a1026]/80 hover:border-indigo-500/40'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Bot className="h-4 w-4 text-cyan-300 shrink-0" />
                  <span className="text-sm font-semibold text-white truncate">{agent.name}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openEdit(agent);
                    }}
                    className="text-slate-500 hover:text-cyan-300"
                    title="Edit agent"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteMutation.mutate(agent.id);
                    }}
                    className="text-slate-500 hover:text-rose-400"
                    title="Archive agent"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <p className="text-xs text-slate-400 line-clamp-2">{agent.description}</p>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-200">{agent.agentType}</span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">{agent.modelTier}</span>
                <span className="ml-auto text-[10px] text-slate-400">{agent._count?.executions ?? 0} runs</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-indigo-500/15 pb-2">
        {[
          { id: 'execute' as const, label: 'Execute & Monitor', icon: Play },
          { id: 'approvals' as const, label: `Approvals (${pendingApprovals.length})`, icon: ShieldAlert },
          { id: 'history' as const, label: `History (${totalRuns})`, icon: History },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
              tab === id ? 'bg-indigo-500/20 text-white border border-indigo-500/30' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </div>

      {/* TAB 1: Execute & Monitor */}
      {tab === 'execute' && (
        <div className="space-y-5">
          <form onSubmit={handleRun} className="rounded-2xl glass-card p-4 space-y-3">
            <div className="flex flex-wrap gap-3 items-center">
              <input
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Give the agent a complex multi-step objective..."
                className="flex-1 min-w-[260px] rounded-xl border border-indigo-500/25 bg-slate-950/80 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={runMutation.isPending || !activeAgentId || !goal.trim()}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-500 to-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-50"
              >
                {runMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                Execute Agent
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {QUICK_OBJECTIVES.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setGoal(q)}
                  className="rounded-full border border-indigo-500/20 bg-slate-900/70 px-3 py-1 text-[11px] text-slate-300 hover:border-cyan-400/40 hover:text-white transition"
                >
                  {q.length > 62 ? `${q.slice(0, 62)}…` : q}
                </button>
              ))}
            </div>
          </form>

          {activeExec ? (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Left 2/3: Plan + HITL Banner + Report */}
              <div className="lg:col-span-2 space-y-4">
                <div className="rounded-2xl glass-card p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-cyan-300">{activeExec.agent?.name ?? 'Agent'}</span>
                        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[activeExec.status] ?? STATUS_STYLE.pending}`}>
                          {streamingStatus && activeExec.id === activeExecId ? streamingStatus : activeExec.status}
                        </span>
                      </div>
                      <h2 className="text-base font-semibold text-white">{activeExec.goal}</h2>
                      {activeExec.interpretedObjective && (
                        <p className="text-xs text-slate-400">Plan focus: {activeExec.interpretedObjective}</p>
                      )}
                    </div>
                    {isActiveRunning && (
                      <button
                        type="button"
                        onClick={() => cancelMutation.mutate(activeExec.id)}
                        disabled={cancelMutation.isPending}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
                      >
                        <Square className="h-3.5 w-3.5" /> Cancel
                      </button>
                    )}
                  </div>

                  {/* Metrics Row */}
                  <div className="flex flex-wrap gap-4 text-[11px] text-slate-400 border-t border-indigo-500/10 pt-3">
                    <span className="inline-flex items-center gap-1">
                      <Activity className="h-3 w-3 text-indigo-400" /> {activeExec.stepsUsed} steps
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3 text-cyan-400" /> {activeExec.durationMs ? `${activeExec.durationMs}ms` : 'running…'}
                    </span>
                    <span>Retries: {activeExec.retryCount ?? 0}</span>
                    {activeExec.totalTokens > 0 && <span>Tokens: {activeExec.totalTokens}</span>}
                    {activeExec.modelName && <span>Model: {activeExec.modelName}</span>}
                  </div>

                  {/* Inline Human-in-the-Loop Approval Gate */}
                  {activeExec.status === 'awaiting_approval' && pendingApprovalForActive && (
                    <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 space-y-3">
                      <div className="flex items-start gap-2.5 text-xs text-amber-100">
                        <ShieldAlert className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <p className="font-semibold">
                            Human Approval Required — <code>{pendingApprovalForActive.operationName}</code> ({pendingApprovalForActive.riskTier})
                          </p>
                          <p className="text-amber-200/90">{pendingApprovalForActive.approvalReason}</p>
                        </div>
                      </div>
                      <input
                        value={approvalComment[pendingApprovalForActive.id] ?? ''}
                        onChange={(e) =>
                          setApprovalComment((prev) => ({ ...prev, [pendingApprovalForActive.id]: e.target.value }))
                        }
                        placeholder="Optional approval note or rejection reason..."
                        className="w-full rounded-lg border border-amber-500/30 bg-slate-950/70 px-3 py-1.5 text-xs text-white"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={approvalMutation.isPending}
                          onClick={() =>
                            approvalMutation.mutate({
                              id: pendingApprovalForActive.id,
                              decision: 'approve',
                              comment: approvalComment[pendingApprovalForActive.id],
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Approve & Resume
                        </button>
                        <button
                          type="button"
                          disabled={approvalMutation.isPending}
                          onClick={() =>
                            approvalMutation.mutate({
                              id: pendingApprovalForActive.id,
                              decision: 'reject',
                              comment: approvalComment[pendingApprovalForActive.id],
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                        >
                          <XCircle className="h-3.5 w-3.5" /> Reject
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Planned Tasks */}
                  {(activeExec.tasks?.length || activeExec.planJson?.length) ? (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Execution Plan & Tasks</h3>
                      <div className="space-y-2">
                        {(activeExec.tasks && activeExec.tasks.length > 0
                          ? activeExec.tasks.map((t) => ({
                              key: t.taskKey,
                              type: t.taskType,
                              description: t.taskDescription,
                              deps: t.dependencies,
                              status: t.status,
                              summary: t.result?.summary || t.errorMessage || '',
                              durationMs: t.durationMs,
                            }))
                          : (activeExec.planJson ?? []).map((s, idx) => ({
                              key: s.id ?? `step_${idx + 1}`,
                              type: s.type ?? s.owner ?? 'task',
                              description: s.description,
                              deps: s.dependencies ?? [],
                              status: s.status,
                              summary: s.result_summary || s.summary || '',
                              durationMs: s.duration_ms,
                            }))
                        ).map((task) => (
                          <div key={task.key} className="rounded-lg border border-indigo-500/15 bg-slate-950/60 p-3 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-[11px] text-cyan-300">{task.key}</span>
                                <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-200">{task.type}</span>
                                {task.deps.length > 0 && (
                                  <span className="text-[10px] text-slate-500">deps: {task.deps.join(', ')}</span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                {task.durationMs != null && <span className="text-[10px] text-slate-500">{task.durationMs}ms</span>}
                                <span className={`rounded-full border px-2 py-0.5 text-[10px] ${STATUS_STYLE[task.status] ?? STATUS_STYLE.pending}`}>
                                  {task.status}
                                </span>
                              </div>
                            </div>
                            <p className="text-xs text-slate-200">{task.description}</p>
                            {task.summary && <p className="text-[11px] text-slate-400">{task.summary}</p>}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* Final Report */}
                  {activeExec.finalOutput && (
                    <div className="space-y-2 pt-2 border-t border-indigo-500/10">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Final Agent Report</h3>
                      <div className="rounded-xl border border-indigo-500/15 bg-slate-950/70 p-4 prose prose-invert prose-sm max-w-none text-slate-200">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{activeExec.finalOutput}</ReactMarkdown>
                      </div>
                    </div>
                  )}

                  {/* Verified Citations */}
                  {Array.isArray(activeExec.citationsJson) && activeExec.citationsJson.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Verified Citations</h3>
                      <div className="flex flex-wrap gap-2">
                        {activeExec.citationsJson.map((c) => (
                          <div
                            key={`${c.chunkId}-${c.citationIndex}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/25 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-200"
                            title={c.quotedText}
                          >
                            <FileText className="h-3 w-3" />
                            <span>[{c.citationIndex}] {c.documentName} p.{c.pageNumber}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {activeExec.errorMessage && (
                    <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                      {activeExec.errorMessage}
                    </div>
                  )}
                </div>
              </div>

              {/* Right 1/3: Real-time Event Timeline */}
              <div className="rounded-2xl glass-card p-4 space-y-3 h-fit">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">Live Execution Timeline</h3>
                  {isActiveRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />}
                </div>
                {displayedEvents.length === 0 ? (
                  <p className="text-xs text-slate-500">Events stream here as LangGraph nodes execute…</p>
                ) : (
                  <ol className="space-y-2.5 border-l border-indigo-500/25 pl-3">
                    {displayedEvents.map((ev) => (
                      <li key={`${ev.sequenceNumber}-${ev.eventType}`} className="text-xs space-y-0.5 relative">
                        <span className="absolute -left-[17px] top-1.5 h-2 w-2 rounded-full bg-cyan-400" />
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] text-indigo-300">{ev.eventType}</span>
                          {ev.nodeName && <span className="text-[10px] text-slate-500">{ev.nodeName}</span>}
                        </div>
                        <p className="text-slate-300 leading-snug">{ev.message}</p>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl glass-card p-10 text-center text-sm text-slate-400">
              Select an agent above and submit an objective to launch your first stateful LangGraph execution!
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Approvals Queue */}
      {tab === 'approvals' && (
        <div className="space-y-3">
          {(approvalsQuery.data ?? []).length === 0 ? (
            <div className="rounded-2xl glass-card p-8 text-center text-sm text-slate-400">
              No human-in-the-loop approval requests yet. Trigger a high-impact goal (like email or delete) to test LangGraph interrupts.
            </div>
          ) : (
            approvalsQuery.data!.map((ap) => (
              <div key={ap.id} className="rounded-xl glass-card p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs text-cyan-300 font-medium">
                      {ap.execution?.agent?.name ?? 'Agent'} — <code>{ap.operationName}</code> ({ap.riskTier})
                    </p>
                    <p className="text-sm font-semibold text-white">{ap.execution?.goal}</p>
                  </div>
                  <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${STATUS_STYLE[ap.status]}`}>
                    {ap.status}
                  </span>
                </div>
                <p className="text-xs text-slate-300">{ap.approvalReason}</p>
                {ap.rejectionReason && (
                  <p className="text-xs text-rose-300">Note: {ap.rejectionReason}</p>
                )}
                {ap.status === 'PENDING' && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <input
                      value={approvalComment[ap.id] ?? ''}
                      onChange={(e) => setApprovalComment((prev) => ({ ...prev, [ap.id]: e.target.value }))}
                      placeholder="Optional note or rejection reason..."
                      className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={approvalMutation.isPending}
                      onClick={() => approvalMutation.mutate({ id: ap.id, decision: 'approve', comment: approvalComment[ap.id] })}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                    </button>
                    <button
                      type="button"
                      disabled={approvalMutation.isPending}
                      onClick={() => approvalMutation.mutate({ id: ap.id, decision: 'reject', comment: approvalComment[ap.id] })}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                    >
                      <XCircle className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 3: Execution History */}
      {tab === 'history' && (
        <div className="space-y-2.5">
          {(executionsQuery.data ?? []).map((run) => (
            <button
              key={run.id}
              type="button"
              onClick={() => {
                setActiveExecId(run.id);
                setTab('execute');
              }}
              className="w-full text-left rounded-xl glass-card p-4 hover:border-cyan-400/40 transition flex flex-wrap items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <p className="text-xs text-indigo-300">{run.agent?.name ?? 'Agent'} · {new Date(run.createdAt).toLocaleString()}</p>
                <p className="text-sm font-medium text-white truncate">{run.goal}</p>
              </div>
              <div className="flex items-center gap-3 text-xs shrink-0">
                <span className="text-slate-400">{run.stepsUsed} steps</span>
                {run.durationMs != null && <span className="text-slate-400">{run.durationMs}ms</span>}
                <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${STATUS_STYLE[run.status] ?? STATUS_STYLE.pending}`}>
                  {run.status}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

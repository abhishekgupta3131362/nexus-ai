import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Edit3,
  Globe,
  KeyRound,
  Loader2,
  Play,
  Plus,
  Puzzle,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { extractApiError } from '@/services/authService';
import {
  createPlugin,
  deletePlugin,
  getPluginCatalog,
  listPlugins,
  testPlugin,
  updatePlugin,
} from '@/services/pluginService';
import type {
  PluginAuthType,
  PluginCatalogItem,
  PluginCategory,
  PluginItem,
  PluginType,
} from '@/types/plugins';

type Tab = 'installed' | 'store';

const TYPE_LABEL: Record<PluginType, string> = {
  BUILTIN: 'Built-in',
  OPENAPI_HTTP: 'HTTP API',
  MCP_SERVER: 'MCP Server',
  WEBHOOK: 'Webhook',
};

export function PluginsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('installed');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<PluginItem | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState<{ id?: string; text: string; ok: boolean } | null>(null);

  // Modal fields
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<PluginCategory>('custom');
  const [pluginType, setPluginType] = useState<PluginType>('OPENAPI_HTTP');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [authType, setAuthType] = useState<PluginAuthType>('NONE');
  const [secretValue, setSecretValue] = useState('');
  const [capabilitiesInput, setCapabilitiesInput] = useState('');
  const [requiresApproval, setRequiresApproval] = useState(true);

  const installedQuery = useQuery({ queryKey: ['plugins'], queryFn: listPlugins });
  const catalogQuery = useQuery({ queryKey: ['plugins-catalog'], queryFn: getPluginCatalog });

  const installedSlugs = useMemo(
    () => new Set((installedQuery.data ?? []).map((p) => p.slug)),
    [installedQuery.data],
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      const capabilities = capabilitiesInput
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);

      if (editing) {
        return updatePlugin(editing.id, {
          name: name.trim(),
          description: description.trim(),
          category,
          endpointUrl: endpointUrl.trim(),
          authType,
          ...(secretValue.trim() ? { secretValue: secretValue.trim() } : {}),
          capabilities,
          requiresApproval,
        });
      }
      return createPlugin({
        name: name.trim(),
        slug: slug.trim() || undefined,
        description: description.trim(),
        category,
        pluginType,
        endpointUrl: endpointUrl.trim() || undefined,
        authType,
        secretValue: secretValue.trim() || undefined,
        capabilities,
        requiresApproval,
        isEnabled: true,
      });
    },
    onSuccess: (saved) => {
      setShowModal(false);
      setEditing(null);
      setError('');
      setSecretValue('');
      setFeedback({ text: `Saved plugin "${saved.name}".`, ok: true });
      setTab('installed');
      void qc.invalidateQueries({ queryKey: ['plugins'] });
    },
    onError: (err) => setError(extractApiError(err, 'Failed to save plugin')),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, isEnabled }: { id: string; isEnabled: boolean }) => updatePlugin(id, { isEnabled }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['plugins'] }),
    onError: (err) => setFeedback({ text: extractApiError(err, 'Failed to toggle plugin'), ok: false }),
  });

  const deleteMutation = useMutation({
    mutationFn: deletePlugin,
    onSuccess: () => {
      setFeedback({ text: 'Plugin uninstalled.', ok: true });
      void qc.invalidateQueries({ queryKey: ['plugins'] });
    },
    onError: (err) => setFeedback({ text: extractApiError(err, 'Failed to remove plugin'), ok: false }),
  });

  const testMutation = useMutation({
    mutationFn: testPlugin,
    onSuccess: (res, id) => {
      setFeedback({ id, text: res.message, ok: res.ok });
    },
    onError: (err) => setFeedback({ text: extractApiError(err, 'Plugin test failed'), ok: false }),
  });

  function openNewCustom() {
    setEditing(null);
    setName('');
    setSlug('');
    setDescription('');
    setCategory('custom');
    setPluginType('OPENAPI_HTTP');
    setEndpointUrl('');
    setAuthType('NONE');
    setSecretValue('');
    setCapabilitiesInput('');
    setRequiresApproval(true);
    setError('');
    setShowModal(true);
  }

  function openFromCatalog(item: PluginCatalogItem) {
    setEditing(null);
    setName(item.name);
    setSlug(item.slug);
    setDescription(item.description);
    setCategory(item.category);
    setPluginType(item.pluginType);
    setEndpointUrl('');
    setAuthType(item.pluginType === 'BUILTIN' ? 'NONE' : 'BEARER');
    setSecretValue('');
    setCapabilitiesInput(item.capabilities.join(', '));
    setRequiresApproval(item.requiresApproval);
    setError('');
    setShowModal(true);
  }

  function openEdit(plugin: PluginItem) {
    setEditing(plugin);
    setName(plugin.name);
    setSlug(plugin.slug);
    setDescription(plugin.description);
    setCategory(plugin.category);
    setPluginType(plugin.pluginType);
    setEndpointUrl(plugin.endpointUrl ?? '');
    setAuthType(plugin.authType);
    setSecretValue('');
    setCapabilitiesInput(plugin.capabilities.join(', '));
    setRequiresApproval(plugin.requiresApproval);
    setError('');
    setShowModal(true);
  }

  function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    saveMutation.mutate();
  }

  const filterMatch = (item: { name: string; description: string; category: string }) => {
    const q = search.trim().toLowerCase();
    const okCat = categoryFilter === 'all' || item.category === categoryFilter;
    const okQ =
      !q ||
      item.name.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q);
    return okCat && okQ;
  };

  const filteredInstalled = (installedQuery.data ?? []).filter(filterMatch);
  const filteredCatalog = (catalogQuery.data ?? []).filter(filterMatch);

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2.5">
            <Puzzle className="h-6 w-6 text-cyan-300" />
            Plugins &amp; Connectors
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Add custom HTTPS APIs, MCP Servers, or Webhooks — all secrets are AES-256-GCM encrypted and gated by RBAC &amp; SSRF guards.
          </p>
        </div>
        <button
          type="button"
          onClick={openNewCustom}
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500 px-4 py-2.5 text-xs font-semibold text-white shadow-[0_0_20px_rgba(99,102,241,0.35)] hover:brightness-110 transition"
        >
          <Plus className="h-4 w-4" /> Add Custom Plugin
        </button>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs ${
            feedback.ok
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Tabs + Search + Category Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('installed')}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
              tab === 'installed'
                ? 'bg-indigo-500/25 text-white border border-indigo-400/40'
                : 'text-slate-400 hover:text-white border border-transparent'
            }`}
          >
            Installed ({installedQuery.data?.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('store')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
              tab === 'store'
                ? 'bg-indigo-500/25 text-white border border-indigo-400/40'
                : 'text-slate-400 hover:text-white border border-transparent'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-300" />
            Plugin Store ({catalogQuery.data?.length ?? 0})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search plugins..."
              className="rounded-xl border border-indigo-500/20 bg-[#0b1024] pl-8 pr-3 py-2 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-xl border border-indigo-500/20 bg-[#0b1024] px-3 py-2 text-xs text-slate-200 focus:outline-none"
          >
            <option value="all">All Categories</option>
            <option value="built-in">Built-in</option>
            <option value="search">Search</option>
            <option value="productivity">Productivity</option>
            <option value="developer">Developer</option>
            <option value="analytics">Analytics</option>
            <option value="communication">Communication</option>
            <option value="custom">Custom</option>
          </select>
        </div>
      </div>

      {/* Installed Plugins Grid */}
      {tab === 'installed' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {installedQuery.isLoading && (
            <div className="col-span-full flex items-center gap-2 text-sm text-slate-400 py-8 justify-center">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading plugins…
            </div>
          )}

          {filteredInstalled.map((plugin) => (
            <div key={plugin.id} className="glass-card rounded-2xl p-5 flex flex-col justify-between gap-4">
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/20 border border-indigo-400/30">
                      <Puzzle className="h-4 w-4 text-cyan-300" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white truncate flex items-center gap-1.5">
                        {plugin.name}
                        {plugin.isVerified && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                      </p>
                      <p className="text-[11px] text-slate-400">{TYPE_LABEL[plugin.pluginType]} • {plugin.category}</p>
                    </div>
                  </div>

                  {/* Enable Toggle */}
                  <button
                    type="button"
                    onClick={() => toggleMutation.mutate({ id: plugin.id, isEnabled: !plugin.isEnabled })}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                      plugin.isEnabled ? 'bg-cyan-500' : 'bg-slate-700'
                    }`}
                    title={plugin.isEnabled ? 'Disable plugin' : 'Enable plugin'}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                        plugin.isEnabled ? 'translate-x-4' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <p className="text-xs text-slate-300 leading-relaxed line-clamp-2">{plugin.description}</p>

                <div className="flex flex-wrap gap-1.5">
                  {plugin.requiresApproval && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
                      <ShieldCheck className="h-3 w-3" /> Approval Required
                    </span>
                  )}
                  {plugin.hasSecret && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200">
                      <KeyRound className="h-3 w-3" /> {plugin.secretHint ?? 'Key saved'}
                    </span>
                  )}
                  {plugin.endpointUrl && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 max-w-full truncate">
                      <Globe className="h-3 w-3 shrink-0" /> {new URL(plugin.endpointUrl).hostname}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-3 border-t border-indigo-500/15">
                <button
                  type="button"
                  disabled={testMutation.isPending}
                  onClick={() => testMutation.mutate(plugin.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/20"
                >
                  <Play className="h-3 w-3" /> Test
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openEdit(plugin)}
                    className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-[11px] text-slate-300 hover:border-indigo-400 hover:text-white inline-flex items-center gap-1"
                  >
                    <Edit3 className="h-3 w-3" /> Configure
                  </button>
                  {plugin.pluginType !== 'BUILTIN' && (
                    <button
                      type="button"
                      onClick={() => deleteMutation.mutate(plugin.id)}
                      className="rounded-lg border border-rose-500/25 p-1.5 text-rose-300 hover:bg-rose-500/15"
                      title="Uninstall plugin"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Plugin Store Catalog */}
      {tab === 'store' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredCatalog.map((item) => {
            const isInstalled = installedSlugs.has(item.slug);
            return (
              <div key={item.slug} className="glass-card rounded-2xl p-5 flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-white flex items-center gap-1.5">
                        {item.name}
                        {item.isVerified && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                      </p>
                      <p className="text-[11px] text-slate-400">{TYPE_LABEL[item.pluginType]} • {item.category}</p>
                    </div>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] ${
                        item.availability === 'live'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : 'border-indigo-500/30 bg-indigo-500/10 text-indigo-200'
                      }`}
                    >
                      {item.availability === 'live' ? 'Built-in Live' : 'Custom URL'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">{item.description}</p>
                  <div className="flex flex-wrap gap-1 pt-1">
                    {item.capabilities.map((cap) => (
                      <span key={cap} className="rounded bg-slate-900 border border-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isInstalled}
                  onClick={() => openFromCatalog(item)}
                  className={`w-full rounded-xl py-2 text-xs font-semibold transition ${
                    isInstalled
                      ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 cursor-default'
                      : 'bg-gradient-to-r from-indigo-500 to-purple-500 text-white hover:brightness-110'
                  }`}
                >
                  {isInstalled ? '✓ Installed' : '+ Install & Configure'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Configure Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-2xl glass-card border border-indigo-500/40 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">
                {editing ? `Configure ${editing.name}` : 'Add Custom Plugin / Connector'}
              </h2>
              <button type="button" onClick={() => setShowModal(false)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1 text-slate-300">
                <span>Plugin Name</span>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Tavily Web Search"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </label>
              <label className="space-y-1 text-slate-300">
                <span>Category</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as PluginCategory)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                >
                  <option value="custom">Custom</option>
                  <option value="search">Search</option>
                  <option value="productivity">Productivity</option>
                  <option value="developer">Developer</option>
                  <option value="analytics">Analytics</option>
                  <option value="communication">Communication</option>
                  <option value="built-in">Built-in</option>
                </select>
              </label>
            </div>

            {!editing && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="space-y-1 text-slate-300">
                  <span>Connector Type</span>
                  <select
                    value={pluginType}
                    onChange={(e) => setPluginType(e.target.value as PluginType)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  >
                    <option value="OPENAPI_HTTP">HTTP / OpenAPI Tool</option>
                    <option value="MCP_SERVER">MCP Server (HTTPS)</option>
                    <option value="WEBHOOK">Webhook</option>
                  </select>
                </label>
                <label className="space-y-1 text-slate-300">
                  <span>Auth Type</span>
                  <select
                    value={authType}
                    onChange={(e) => setAuthType(e.target.value as PluginAuthType)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  >
                    <option value="NONE">No Auth</option>
                    <option value="BEARER">Bearer Token</option>
                    <option value="API_KEY_HEADER">API Key Header</option>
                  </select>
                </label>
              </div>
            )}

            <label className="block space-y-1 text-xs text-slate-300">
              <span>Description</span>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What can this plugin do for your agents?"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              />
            </label>

            {pluginType !== 'BUILTIN' && (
              <>
                <label className="block space-y-1 text-xs text-slate-300">
                  <span>HTTPS Endpoint URL (optional — private/localhost IPs blocked)</span>
                  <input
                    type="url"
                    value={endpointUrl}
                    onChange={(e) => setEndpointUrl(e.target.value)}
                    placeholder="https://api.example.com/v1/mcp"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                </label>
                <label className="block space-y-1 text-xs text-slate-300">
                  <span>
                    API Key / Token {editing?.hasSecret ? `(saved: ${editing.secretHint} — leave blank to keep)` : '(encrypted at rest)'}
                  </span>
                  <input
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="sk-..."
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                </label>
              </>
            )}

            <label className="block space-y-1 text-xs text-slate-300">
              <span>Capabilities (comma-separated)</span>
              <input
                value={capabilitiesInput}
                onChange={(e) => setCapabilitiesInput(e.target.value)}
                placeholder="web_search, summarize_url"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              />
            </label>

            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={requiresApproval}
                onChange={(e) => setRequiresApproval(e.target.checked)}
                className="rounded border-slate-600"
              />
              Require Human-in-the-Loop approval before agents call this plugin
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saveMutation.isPending}
                className="rounded-lg bg-gradient-to-r from-indigo-500 to-purple-500 px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
              >
                {saveMutation.isPending ? 'Saving…' : editing ? 'Save Changes' : 'Install Plugin'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

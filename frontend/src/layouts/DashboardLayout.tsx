import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Bell,
  Bot,
  ChevronDown,
  ChevronRight,
  Crown,
  FileDown,
  FolderOpen,
  GitBranch,
  History,
  Home,
  Images,
  LayoutGrid,
  Link2,
  LogOut,
  Mail,
  Menu,
  Mic,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wrench,
  X,
} from 'lucide-react';
import { useAuthStore } from '@/contexts/authStore';
import { useUiStore } from '@/contexts/uiStore';
import { useSystemHealth } from '@/hooks/useSystemHealth';
import { logoutUser } from '@/services/authService';

const WORKSPACE_LINKS = [
  { to: '/knowledge', label: 'Knowledge Base', icon: FolderOpen },
  { to: '/gallery', label: 'Image Gallery', icon: Images },
  { to: '/diagrams', label: 'Diagram Studio', icon: GitBranch },
  { to: '/pdf', label: 'PDF Studio', icon: FileDown },
  { to: '/voice', label: 'Voice Assistant', icon: Mic },
  { to: '/agents', label: 'AI Agents', icon: Bot },
  { to: '/plugins', label: 'Plugins', icon: Puzzle },
  { to: '/workflows', label: 'Workflows', icon: Wrench },
  { to: '/chat', label: 'Chat History', icon: History },
];

export function DashboardLayout() {
  const navigate = useNavigate();
  const { sidebarOpen, toggleSidebar, setSidebarOpen } = useUiStore();
  const { user, organizations, activeOrgId, setActiveOrgId, clearSession } = useAuthStore();
  const { data: health } = useSystemHealth();
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [workspaceOpen, setWorkspaceOpen] = useState(true);
  const [generalOpen, setGeneralOpen] = useState(true);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        navigate('/chat');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [navigate]);

  async function handleLogout() {
    try {
      await logoutUser();
    } finally {
      clearSession();
      navigate('/login', { replace: true });
    }
  }

  function handleShare() {
    void navigator.clipboard?.writeText(window.location.href);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1600);
  }

  const initials = (user?.name || 'AG')
    .split(/\s+/)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
    .slice(0, 2);

  const isOnline = health?.dependencies.database.status === 'up';
  const filteredWorkspace = WORKSPACE_LINKS.filter((item) =>
    item.label.toLowerCase().includes(sidebarSearch.trim().toLowerCase()),
  );

  return (
    <div className="min-h-screen flex omni-bg text-zinc-900">
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-20 bg-zinc-900/40 backdrop-blur-[1px] lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Far-left Slim Icon Rail (desktop) */}
      <aside className="hidden lg:flex w-14 shrink-0 flex-col items-center justify-between border-r border-[#eceae6] bg-white py-3.5">
        <div className="flex flex-col items-center gap-4">
          {/* Logo Slot (easily swappable when user shares new logo) */}
          <button
            type="button"
            onClick={() => navigate('/')}
            className="h-9 w-9 overflow-hidden rounded-xl border border-stone-900/10 shadow-sm bg-black hover:scale-105 transition p-0.5"
            title="RockAI"
          >
            <img
              src="/abhi-logo.jpg?v=3"
              alt="RockAI"
              className="h-full w-full object-contain scale-[1.45]"
            />
          </button>

          <div className="flex flex-col items-center gap-2 pt-2 text-zinc-500">
            <button
              type="button"
              onClick={() => navigate('/chat')}
              className="p-2 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="New Chat"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/knowledge')}
              className="p-2 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="Knowledge Base"
            >
              <FolderOpen className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/gallery')}
              className="p-2 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="Image Gallery"
            >
              <Images className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/diagrams')}
              className="p-2 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="Diagram Studio (Mermaid)"
            >
              <GitBranch className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/pdf')}
              className="p-2 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="PDF Studio (jsPDF / React-PDF / PDFKit)"
            >
              <FileDown className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/voice')}
              className="p-2 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="Voice Assistant (Real-time Anti-Hallucination)"
            >
              <Mic className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/plugins')}
              className="p-2 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="Plugins & Connectors"
            >
              <Link2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-col items-center gap-2.5 text-zinc-500">
          <button
            type="button"
            className="p-2 rounded-lg text-amber-600 bg-amber-50"
            title="Light theme active"
          >
            <Sun className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="p-2 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
            title="Settings"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-stone-200 bg-stone-100 text-[11px] font-bold text-zinc-700 hover:border-rose-300 hover:text-rose-600 transition"
            title={`Sign out (${user?.name ?? 'User'})`}
          >
            {initials || 'AG'}
          </button>
        </div>
      </aside>

      {/* Main Navigation Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-30 w-60 shrink-0 border-r border-[#eceae6] bg-white flex flex-col transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'
        }`}
      >
        {/* Brand Title */}
        <div className="flex h-14 items-center justify-between px-4 border-b border-transparent">
          <div className="flex items-center gap-2 mx-auto lg:mx-auto">
            <span className="text-[15px] font-bold tracking-tight text-zinc-900">RockAI</span>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="text-zinc-400 hover:text-zinc-900 lg:hidden"
            aria-label="Close menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Action Buttons */}
        <div className="px-3.5 pb-3 space-y-2">
          <button
            type="button"
            onClick={() => {
              setSidebarOpen(false);
              navigate('/agents');
            }}
            className="w-full flex items-center justify-center gap-1.5 rounded-full omni-accent-btn px-3.5 py-2 text-xs font-semibold text-white transition"
          >
            <Plus className="h-3.5 w-3.5" /> New Agent
          </button>
          <button
            type="button"
            onClick={() => {
              setSidebarOpen(false);
              navigate('/plugins');
            }}
            className="w-full flex items-center justify-center gap-1.5 rounded-full border border-[#e7e5e4] bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-stone-50 transition"
          >
            <Puzzle className="h-3.5 w-3.5 text-zinc-500" /> Import Plugin
          </button>

          {/* Search */}
          <div className="relative pt-1.5">
            <Search className="h-3.5 w-3.5 text-zinc-400 absolute left-3 top-[17px]" />
            <input
              value={sidebarSearch}
              onChange={(e) => setSidebarSearch(e.target.value)}
              placeholder="Search..."
              className="w-full rounded-xl border border-[#eceae6] bg-[#fafaf9] pl-8 pr-11 py-1.5 text-xs text-zinc-800 placeholder:text-zinc-400 focus:border-amber-400 focus:bg-white focus:outline-none"
            />
            <span className="pointer-events-none absolute right-2.5 top-[15px] rounded border border-stone-200 bg-white px-1 text-[9px] text-zinc-400 font-medium">
              ⌘ F
            </span>
          </div>
        </div>

        {/* Collapsible Navigation Groups */}
        <nav className="flex-1 px-3 py-1 space-y-3 overflow-y-auto text-xs">
          <NavLink
            to="/"
            end
            onClick={() => setSidebarOpen(false)}
            className={({ isActive }) =>
              `flex items-center gap-2.5 rounded-lg px-2.5 py-2 font-medium transition ${
                isActive ? 'bg-amber-50 text-amber-800' : 'text-zinc-600 hover:bg-stone-50 hover:text-zinc-900'
              }`
            }
          >
            <LayoutGrid className="h-4 w-4" /> Dashboards
          </NavLink>

          {/* Workspace Group */}
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => setWorkspaceOpen((v) => !v)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 font-medium text-zinc-700 hover:text-zinc-900"
            >
              <span className="inline-flex items-center gap-2.5">
                <FolderOpen className="h-4 w-4 text-zinc-500" /> Workspace
              </span>
              {workspaceOpen ? <ChevronDown className="h-3.5 w-3.5 text-zinc-400" /> : <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />}
            </button>
            {workspaceOpen && (
              <div className="ml-4 border-l border-stone-200 pl-3 space-y-0.5 py-0.5">
                {filteredWorkspace.map(({ to, label }) => (
                  <NavLink
                    key={to}
                    to={to}
                    onClick={() => setSidebarOpen(false)}
                    className={({ isActive }) =>
                      `block rounded-lg px-2.5 py-1.5 text-[12px] transition ${
                        isActive
                          ? 'bg-orange-50 font-semibold text-zinc-900'
                          : 'text-zinc-500 hover:bg-stone-50 hover:text-zinc-900'
                      }`
                    }
                  >
                    {label}
                  </NavLink>
                ))}
              </div>
            )}
          </div>

          {/* General Group */}
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => setGeneralOpen((v) => !v)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 font-medium text-zinc-700 hover:text-zinc-900"
            >
              <span className="inline-flex items-center gap-2.5">
                <Home className="h-4 w-4 text-zinc-500" /> General
              </span>
              {generalOpen ? <ChevronDown className="h-3.5 w-3.5 text-zinc-400" /> : <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />}
            </button>
            {generalOpen && (
              <div className="ml-4 border-l border-stone-200 pl-3 space-y-0.5 py-0.5">
                <NavLink
                  to="/settings"
                  onClick={() => setSidebarOpen(false)}
                  className={({ isActive }) =>
                    `block rounded-lg px-2.5 py-1.5 text-[12px] transition ${
                      isActive ? 'bg-orange-50 font-semibold text-zinc-900' : 'text-zinc-500 hover:bg-stone-50 hover:text-zinc-900'
                    }`
                  }
                >
                  Settings &amp; Account
                </NavLink>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full text-left flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] text-zinc-500 hover:bg-rose-50 hover:text-rose-600 transition"
                >
                  <LogOut className="h-3 w-3" /> Sign out
                </button>
              </div>
            )}
          </div>

          {organizations.length > 1 && (
            <div className="pt-2">
              <select
                value={activeOrgId ?? ''}
                onChange={(e) => setActiveOrgId(e.target.value)}
                className="w-full rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-[11px] text-zinc-700"
              >
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({org.role})
                  </option>
                ))}
              </select>
            </div>
          )}
        </nav>

        {/* Bottom Warm Amber Premium Card */}
        <div className="m-3 rounded-2xl omni-premium-card p-3.5 text-white">
          <div className="flex items-center gap-1.5 text-xs font-bold">
            <Sparkles className="h-3.5 w-3.5 text-amber-200" />
            Premium Plan
          </div>
          <p className="mt-1 text-[11px] text-amber-50/90 leading-snug">
            Upgrade to Premium Plan to unlock more features you need.
          </p>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="mt-3 w-full rounded-lg bg-white py-1.5 text-[11px] font-semibold text-zinc-900 hover:bg-amber-50 transition"
          >
            Upgrade Premium
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex flex-1 flex-col min-w-0">
        {/* Clean Minimal White Header */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-[#eceae6] bg-white px-4 lg:px-6">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={toggleSidebar}
              className="rounded-lg p-1.5 text-zinc-500 hover:bg-stone-100 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>

            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="inline-flex items-center gap-1.5 rounded-lg omni-accent-btn px-3 py-1.5 text-[11px] font-semibold text-white transition"
            >
              <Crown className="h-3 w-3" /> Upgrade Plan
            </button>

            <button
              type="button"
              onClick={() => navigate('/chat')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#eceae6] bg-white px-3 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-stone-50 transition"
            >
              <History className="h-3.5 w-3.5 text-zinc-500" /> History
            </button>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 text-zinc-500">
            <span
              className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-medium"
              title="Database connectivity"
            >
              <span className={`h-1.5 w-1.5 rounded-full ${isOnline ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              <span className={isOnline ? 'text-emerald-700' : 'text-amber-700'}>
                {isOnline ? 'Online' : 'Waking up'}
              </span>
            </span>

            <button
              type="button"
              onClick={handleShare}
              className="p-1.5 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title={copiedLink ? 'Link copied!' : 'Share'}
            >
              <Share2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/chat')}
              className="p-1.5 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="Messages"
            >
              <Mail className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/agents')}
              className="p-1.5 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition"
              title="Agent Approvals & Alerts"
            >
              <Bell className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="p-1.5 rounded-lg hover:bg-stone-100 hover:text-zinc-900 transition lg:hidden"
              title="Settings"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 omni-subpage">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Bot,
  ChevronRight,
  FolderOpen,
  History,
  Home,
  LogOut,
  Maximize2,
  Menu,
  Moon,
  Puzzle,
  Rocket,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  Sun,
  Wrench,
  X,
} from 'lucide-react';
import { useAuthStore } from '@/contexts/authStore';
import { useUiStore } from '@/contexts/uiStore';
import { useSystemHealth } from '@/hooks/useSystemHealth';
import { logoutUser } from '@/services/authService';

const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/knowledge', label: 'Knowledge Base', icon: FolderOpen, end: false },
  { to: '/agents', label: 'Agents', icon: Bot, end: false },
  { to: '/plugins', label: 'Plugins', icon: Puzzle, end: false },
  { to: '/workflows', label: 'Tools', icon: Wrench, end: false },
  { to: '/chat', label: 'History', icon: History, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
];

export function DashboardLayout() {
  const navigate = useNavigate();
  const { sidebarOpen, toggleSidebar, setSidebarOpen, darkMode, toggleDarkMode } = useUiStore();
  const { user, organizations, activeOrgId, setActiveOrgId, clearSession } = useAuthStore();
  const { data: health } = useSystemHealth();
  const [chatSearch, setChatSearch] = useState('');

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

  function handleFullscreen() {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.();
    } else {
      void document.exitFullscreen?.();
    }
  }

  const initials = (user?.name || 'AG')
    .split(/\s+/)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
    .slice(0, 2);

  const isOnline = health?.dependencies.database.status === 'up';

  return (
    <div className={`min-h-screen flex cosmic-bg ${darkMode ? 'text-slate-100' : 'light-mode text-slate-900'}`}>
      {sidebarOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-20 bg-slate-950/75 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-30 w-64 shrink-0 border-r border-indigo-500/15 bg-[#070b1a]/95 backdrop-blur-xl flex flex-col transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand Mascot */}
        <div className="px-4 pt-4 pb-3 text-center relative">
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="absolute right-3 top-3 text-slate-400 hover:text-white lg:hidden"
            aria-label="Close menu"
          >
            <X className="h-5 w-5" />
          </button>
          <div className="mx-auto h-20 w-20 rounded-2xl overflow-hidden border border-cyan-400/35 shadow-[0_0_28px_rgba(56,189,248,0.28)] bg-[#070b18]">
            <img
              src="/abhi-logo.jpg?v=2"
              alt="Abhi the Rockstar"
              className="h-full w-full object-cover object-top"
            />
          </div>
          <p className="mt-2.5 text-xl font-black tracking-tight italic bg-gradient-to-r from-amber-300 via-yellow-200 to-orange-400 bg-clip-text text-transparent">
            Abhi the Rockstar
          </p>
          <p className="text-[11px] text-slate-400">Your AI Companion ⚡</p>
        </div>

        {/* New Chat Button */}
        <div className="px-3.5 pb-2.5 space-y-2.5">
          <button
            type="button"
            onClick={() => navigate('/chat')}
            className="w-full flex items-center justify-between rounded-xl bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500 px-3.5 py-2.5 text-xs font-semibold text-white shadow-[0_0_20px_rgba(99,102,241,0.45)] hover:brightness-110 transition"
          >
            <span className="inline-flex items-center gap-2">
              <SquarePen className="h-4 w-4" /> New Chat
            </span>
            <span className="rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-mono">Ctrl + N</span>
          </button>

          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              value={chatSearch}
              onChange={(e) => setChatSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && chatSearch.trim()) {
                  navigate('/chat');
                }
              }}
              placeholder="Search chats..."
              className="w-full rounded-xl border border-slate-800 bg-[#0b1024] pl-8 pr-3 py-2 text-xs text-slate-200 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Nav Links */}
        <nav className="flex-1 px-3 py-1 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={() => setSidebarOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-medium transition ${
                  isActive
                    ? 'bg-gradient-to-r from-blue-600/35 to-indigo-600/20 text-white border border-indigo-400/35 shadow-[inset_0_0_16px_rgba(59,130,246,0.2)]'
                    : 'text-slate-400 hover:bg-slate-800/50 hover:text-white border border-transparent'
                }`
              }
            >
              <Icon className="h-4 w-4" />
              {label}
            </NavLink>
          ))}
        </nav>

        {/* Active Org Selector (when multi-org) */}
        {organizations.length > 1 && (
          <div className="px-3.5 pb-2">
            <select
              value={activeOrgId ?? ''}
              onChange={(e) => setActiveOrgId(e.target.value)}
              className="w-full rounded-lg border border-slate-800 bg-[#0b1024] px-2.5 py-1.5 text-[11px] text-slate-300"
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name} ({org.role})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Upgrade Promo Card */}
        <div className="mx-3 mb-2.5 rounded-2xl border border-purple-500/35 bg-gradient-to-b from-purple-950/50 to-indigo-950/40 p-3.5 text-center">
          <div className="mx-auto mb-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-purple-500/20">
            <Rocket className="h-4 w-4 text-amber-300" />
          </div>
          <p className="text-xs font-bold text-white">Upgrade to Pro</p>
          <p className="mt-0.5 text-[10px] text-slate-400 leading-snug">
            Unlock more powerful features &amp; models
          </p>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="mt-2.5 w-full rounded-lg bg-gradient-to-r from-indigo-500 to-purple-500 py-1.5 text-[11px] font-semibold text-white hover:brightness-110"
          >
            Upgrade →
          </button>
        </div>

        {/* User Footer */}
        <div className="border-t border-indigo-500/15 p-3 flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-600/30 border border-indigo-400/40 text-xs font-bold text-indigo-200">
            {initials || 'AG'}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-white truncate">{user?.name ?? 'User'}</p>
            <p className="text-[10px] text-slate-400 truncate">
              {organizations.find((o) => o.id === activeOrgId)?.role ?? 'Free Plan'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-rose-300"
            title="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-slate-600 hidden" />
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex flex-1 flex-col min-w-0">
        {/* Top Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-indigo-500/15 bg-[#070b1a]/70 backdrop-blur-md px-4 lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleSidebar}
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <Sparkles className="h-4 w-4 text-purple-400" />
            <span className="text-xs sm:text-sm font-medium tracking-wide text-slate-200">
              Dream • Search • Learn • Achieve
            </span>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleDarkMode}
              className="inline-flex items-center gap-1 rounded-full border border-slate-700/80 bg-[#0d132b] px-2 py-1 text-slate-300 hover:border-indigo-500"
              title="Toggle theme"
            >
              <Sun className={`h-3.5 w-3.5 ${!darkMode ? 'text-amber-400' : 'text-slate-500'}`} />
              <Moon className={`h-3.5 w-3.5 ${darkMode ? 'text-cyan-300' : 'text-slate-500'}`} />
            </button>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium">
              <span
                className={`h-2 w-2 rounded-full ${
                  isOnline ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]' : 'bg-amber-400'
                }`}
              />
              <span className={isOnline ? 'text-emerald-300' : 'text-amber-300'}>
                {isOnline ? 'Online' : 'Connecting'}
              </span>
            </span>
            <button
              type="button"
              onClick={handleFullscreen}
              className="text-slate-400 hover:text-white hidden sm:inline-flex"
              title="Toggle fullscreen"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 lg:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

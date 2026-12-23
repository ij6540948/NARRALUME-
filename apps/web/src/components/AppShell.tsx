import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Bell,
  Box,
  Clapperboard,
  FolderOpen,
  History,
  Home,
  Layers,
  LayoutGrid,
  Moon,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Upload,
  User,
  Waypoints,
  X,
} from 'lucide-react';

import { BrandLogo } from './BrandLogo';
import { ExportModal } from './ExportModal';
import { RevisionList } from './RevisionList';
import { useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

interface AppShellProps {
  children: React.ReactNode;
  inWorkspace?: boolean;
  /** 当前页自己的操作，放在导出旁边 */
  actions?: React.ReactNode;
  /** 当前页自己有导出窗口时用它的 */
  onExport?: () => void;
  searchValue?: string;
  onSearchChange?: (v: string) => void;
}

const MODE_TABS: Array<{ id: CreationMode; testId: string; label: string; icon: React.ReactNode }> = [
  { id: 'guided', testId: 'mode-guided', label: '引导制作', icon: <Layers className="h-3.5 w-3.5" /> },
  { id: 'assisted', testId: 'mode-assisted', label: 'AI 辅助', icon: <Sparkles className="h-3.5 w-3.5" /> },
  { id: 'manual', testId: 'mode-manual', label: '专业手动', icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
  { id: 'auto', testId: 'mode-auto', label: '自动成片', icon: <Clapperboard className="h-3.5 w-3.5" /> },
];

export const AppShell: React.FC<AppShellProps> = ({
  children,
  inWorkspace = false,
  actions,
  onExport,
  searchValue = '',
  onSearchChange,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams<{ projectId?: string }>();
  const {
    theme,
    toggleTheme,
    ready,
    bootstrap,
    backendOnline,
    projects,
    activeProjectId,
    activeMode,
    setActiveMode,
    toastMessage,
    setToast,
  } = useStudioStore();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const currentProjectId = params.projectId || activeProjectId;
  const currentProject = projects.find((p) => p.id === currentProjectId);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(t);
  }, [toastMessage, setToast]);

  const isStudioRoute =
    inWorkspace ||
    location.pathname.startsWith('/projects/') ||
    ['/guided', '/assisted', '/manual', '/auto', '/studio'].includes(location.pathname);

  const currentModeFromPath: CreationMode = location.pathname.includes('assisted')
    ? 'assisted'
    : location.pathname.includes('manual')
      ? 'manual'
      : location.pathname.includes('auto')
        ? 'auto'
        : location.pathname.includes('guided')
          ? 'guided'
          : activeMode;

  const handleModeSwitch = (mode: CreationMode) => {
    setActiveMode(mode);
    navigate(currentProjectId ? `/projects/${currentProjectId}/${mode}` : `/${mode}`);
  };

  const navItems = [
    { to: '/', label: '首页', icon: Home, active: location.pathname === '/' },
    { to: '/projects', label: '项目', icon: FolderOpen, active: location.pathname === '/projects' },
    { to: '/media', label: '素材', icon: Layers, active: location.pathname === '/media' },
    {
      to: currentProjectId ? `/projects/${currentProjectId}/${currentModeFromPath}` : `/${currentModeFromPath}`,
      label: '工作台',
      icon: LayoutGrid,
      active: isStudioRoute,
    },
  ];

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      {/* Unified Single-Logo Top Header Bar matching reference 01_创作首页.png */}
      <header className="flex h-[58px] shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg)] px-5">
        <div className="flex min-w-0 items-center gap-3">
          <Link to="/" className="shrink-0">
            <BrandLogo />
          </Link>
          {isStudioRoute && currentProject && (
            <>
              <span className="h-4 w-px bg-[var(--border)]" />
              <span className="truncate text-[14px] font-medium text-[var(--text)]">
                {currentProject.title}
              </span>
            </>
          )}
        </div>

        {/* Center 4-Mode Switcher inside workspace OR Search Bar on home */}
        {isStudioRoute ? (
          <div
            role="tablist"
            aria-label="创作模式切换"
            className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-1"
          >
            {MODE_TABS.map((tab) => {
              const isAct = currentModeFromPath === tab.id && !/\/(canvas|stage)$/.test(location.pathname);
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isAct}
                  data-testid={tab.testId}
                  onClick={() => handleModeSwitch(tab.id)}
                  className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-all ${
                    isAct
                      ? 'btn-iris text-white'
                      : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="relative hidden w-full max-w-[340px] md:block">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted-dim)]" />
            <input
              type="search"
              value={searchValue}
              onChange={(e) => onSearchChange?.(e.target.value)}
              placeholder="搜索项目、素材或创意..."
              aria-label="搜索项目、素材或创意"
              className="w-full rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] py-1.5 pl-10 pr-4 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)]"
            />
          </div>
        )}

        {/* Right Action Controls */}
        <div className="flex shrink-0 items-center gap-2.5">
          {isStudioRoute && currentProject && (
            <>
              <nav aria-label="画布和预演" className="flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5">
                {[
                  { to: 'canvas', label: '画布', icon: Waypoints },
                  { to: 'stage', label: '三维预演', icon: Box },
                ].map(({ to, label, icon: Icon }) => (
                  <NavLink key={to} title={label} aria-label={label} to={`/projects/${currentProject.id}/${to}`} className={({ isActive }) => `flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium ${isActive ? 'bg-[var(--surface-raised)] text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}>
                    <Icon className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">{label}</span>
                  </NavLink>
                ))}
              </nav>
              {actions}
              <button
                type="button"
                data-testid="topbar-history-btn"
                onClick={() => setHistoryOpen(!historyOpen)}
                title="版本历史"
                aria-label="版本历史"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                <History className="h-4 w-4" />
              </button>
              <button
                type="button"
                data-testid="topbar-export-btn"
                onClick={() => (onExport ? onExport() : setExportOpen(true))}
                className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>导出</span>
              </button>
            </>
          )}

          <button
            type="button"
            data-testid="theme-toggle"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换霜瓷白主题' : '切换矿物黑主题'}
            aria-label="切换深浅主题"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)]"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => navigate('/settings')}
            title="任务与通知"
            aria-label="通知"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]"
          >
            <Bell className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => navigate('/settings')}
            title="创作者空间"
            aria-label="创作者空间"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] text-[var(--text)]"
          >
            <User className="h-4 w-4" />
          </button>
        </div>
      </header>

      {ready && !backendOnline && (
        <div role="alert" className="flex shrink-0 items-center justify-center gap-3 border-b border-[var(--border)] bg-[var(--surface-raised)] px-5 py-2 text-[13px] text-[var(--text)]">
          <span>主控没有连接，现在的操作不会保存。</span>
          <button type="button" onClick={() => void bootstrap()} className="text-[var(--accent)] underline underline-offset-2">
            重新连接
          </button>
        </div>
      )}

      {/* Body Row: Left Fixed Navigation Rail (NO duplicate Logo) + Main Viewport */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-[156px] shrink-0 flex-col justify-between border-r border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-4">
          <nav aria-label="主导航" className="flex flex-col gap-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.label}
                  to={item.to}
                  className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[14px] font-medium transition-colors ${
                    item.active
                      ? 'bg-[var(--surface-raised)] text-[var(--text)] shadow-sm ring-1 ring-[var(--border-subtle)]'
                      : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
                  }`}
                >
                  <Icon className="h-[17px] w-[17px] shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="border-t border-[var(--border-subtle)] pt-3">
            <Link
              to="/settings"
              className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[14px] font-medium transition-colors ${
                location.pathname === '/settings'
                  ? 'bg-[var(--surface-raised)] text-[var(--text)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
              }`}
            >
              <Settings className="h-[17px] w-[17px] shrink-0" />
              <span>设置</span>
            </Link>
          </div>
        </aside>

        <main className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          {children}

          {historyOpen && currentProject && (
            <aside className="fixed bottom-4 right-4 top-[68px] z-40 flex w-[336px] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-2xl">
              <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex items-center gap-2 text-[14.5px] font-semibold">
                  <History className="h-4 w-4 text-[var(--accent)]" />
                  <span>项目版本历史</span>
                </div>
                <button type="button" onClick={() => setHistoryOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto text-[12.5px]">
                <RevisionList project={currentProject} />
              </div>
            </aside>
          )}

          {currentProject && (
            <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={currentProject} />
          )}

          {toastMessage && (
            <div
              role="status"
              className="fixed bottom-5 right-6 z-50 flex items-center gap-2 rounded-xl border border-[var(--accent)] bg-[var(--surface-raised)] px-4 py-2.5 text-[13px] text-[var(--text)] shadow-xl"
            >
              <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
              <span>{toastMessage}</span>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

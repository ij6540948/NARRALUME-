import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Box, Clapperboard, FolderOpen, History, Home, Layers, LayoutGrid, Settings, SlidersHorizontal, Sparkles, Upload, Waypoints, X } from 'lucide-react';

import { BrandLogo } from './BrandLogo';
import { ExportModal } from './ExportModal';
import { RevisionList } from './RevisionList';
import { AccountMenu, GlobalSearch, ProjectSwitch, TopBell } from './TopBar';
import { startTour, tourSeen } from '@/lib/tour';
import { useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

interface AppShellProps {
  children: React.ReactNode;
  inWorkspace?: boolean;
  /** 当前页自己的操作，放在导出旁边 */
  actions?: React.ReactNode;
  /** 当前页自己有导出窗口时用它的 */
  onExport?: () => void;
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
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams<{ projectId?: string }>();
  const {
    ready,
    bootstrap,
    backendOnline,
    projects,
    activeProjectId,
    activeMode,
    setActiveMode,
  } = useStudioStore();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const currentProjectId = params.projectId || activeProjectId;
  const currentProject = projects.find((p) => p.id === currentProjectId);

  const online = ready && backendOnline;
  useEffect(() => {
    if (online && location.pathname === '/' && !tourSeen()) startTour();
  }, [online, location.pathname]);

  const isStudioRoute =
    inWorkspace ||
    location.pathname.startsWith('/projects/') ||
    ['/guided', '/assisted', '/manual', '/auto'].includes(location.pathname);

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
    { to: '/', id: 'home', label: '首页', icon: Home, active: location.pathname === '/' },
    { to: '/projects', id: 'projects', label: '项目', icon: FolderOpen, active: isStudioRoute || location.pathname === '/projects' },
    { to: '/media', id: 'media', label: '素材', icon: Layers, active: location.pathname === '/media' },
    { to: '/studio', id: 'studio', label: '工作台', icon: LayoutGrid, active: location.pathname === '/studio' },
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
              <ProjectSwitch project={currentProject} place={location.pathname.split('/')[3] ?? 'guided'} />
            </>
          )}
        </div>

        {/* 项目里：四种做法随时切换 */}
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
        ) : null}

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
                className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[13px] font-medium"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>导出</span>
              </button>
            </>
          )}

          <GlobalSearch small={isStudioRoute} />
          <TopBell />
          <AccountMenu onTour={() => (navigate('/'), window.setTimeout(startTour, 400))} />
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
                  data-testid={`nav-${item.id}`}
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
              data-testid="nav-settings"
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

        </main>
      </div>
    </div>
  );
};

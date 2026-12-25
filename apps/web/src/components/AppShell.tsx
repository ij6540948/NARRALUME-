import React, { useEffect, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import * as Tabs from '@radix-ui/react-tabs';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AudioLines, Box, Clapperboard, Flame, FolderOpen, History, Home, Layers, LayoutGrid, Monitor, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Settings, SlidersHorizontal, Sparkles, Upload, Waypoints, X } from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';

import { BrandLogo } from './BrandLogo';
import { EgressConsentButton } from './EgressConsentDialog';
import { ExportModal } from './ExportModal';
import { ResizableGroup, ResizableHandle, ResizablePanel, usePanelRef } from './ResizableShell';
import { RevisionList } from './RevisionList';
import { AccountMenu, GlobalSearch, ProjectSwitch, StudioHealthLight, TopBell } from './TopBar';
import { toHotkeysHookBinding } from '@/lib/shortcuts';
import { startTour, tourSeen } from '@/lib/tour';
import { useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

interface AppShellProps {
  children: React.ReactNode;
  inWorkspace?: boolean;
  /** Page-specific actions shown beside Export. */
  actions?: React.ReactNode;
  /** Custom export modal handler when the active page owns export (e.g. ManualEditor). */
  onExport?: () => void;
}

const MODE_TABS: Array<{ id: CreationMode; testId: string; labelKey: string; icon: React.ReactNode }> = [
  { id: 'guided', testId: 'mode-guided', labelKey: 'modes.guided', icon: <Layers className="h-3.5 w-3.5" /> },
  { id: 'assisted', testId: 'mode-assisted', labelKey: 'modes.assisted', icon: <Sparkles className="h-3.5 w-3.5" /> },
  { id: 'manual', testId: 'mode-manual', labelKey: 'modes.manual', icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
  { id: 'auto', testId: 'mode-auto', labelKey: 'modes.auto', icon: <Clapperboard className="h-3.5 w-3.5" /> },
];

const COMPACT_BREAKPOINT = 1440;

function isCompactViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth < COMPACT_BREAKPOINT;
}

function openDetachedPreview(projectId: string): void {
  const win = window.open(`/projects/${projectId}/preview`, `narralume-preview-${projectId}`, 'popup,width=1280,height=720');
  win?.focus();
}

export const AppShell: React.FC<AppShellProps> = ({
  children,
  inWorkspace = false,
  actions,
  onExport,
}) => {
  const { t } = useTranslation();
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
    shortcuts,
    resetLayoutVersion,
  } = useStudioStore();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [compactViewport, setCompactViewport] = useState<boolean>(isCompactViewport);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(isCompactViewport);
  const sidebarPanelRef = usePanelRef();

  const currentProjectId = params.projectId || activeProjectId;
  const currentProject = projects.find((p) => p.id === currentProjectId);

  const online = ready && backendOnline;
  useEffect(() => {
    if (online && location.pathname === '/' && !tourSeen()) startTour();
  }, [online, location.pathname]);

  useEffect(() => {
    const onResize = () => setCompactViewport(isCompactViewport());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (resetLayoutVersion > 0) setSidebarCollapsed(isCompactViewport());
  }, [resetLayoutVersion]);

  const isStudioRoute =
    inWorkspace ||
    location.pathname.startsWith('/projects/') ||
    ['/guided', '/assisted', '/manual', '/auto'].includes(location.pathname);

  const previewBinding = toHotkeysHookBinding(shortcuts['preview.window']);
  useHotkeys(
    previewBinding || 'mod+shift+p',
    () => {
      if (currentProject) openDetachedPreview(currentProject.id);
    },
    {
      scopes: ['workspace'],
      enableOnFormTags: false,
      preventDefault: true,
      enabled: Boolean(isStudioRoute && currentProject && previewBinding),
    },
    [isStudioRoute, currentProject?.id, previewBinding],
  );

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

  const toggleSidebar = () => {
    const panel = sidebarPanelRef.current;
    if (!panel) {
      setSidebarCollapsed((v) => !v);
      return;
    }
    if (panel.isCollapsed()) {
      panel.expand();
      setSidebarCollapsed(false);
    } else {
      panel.collapse();
      setSidebarCollapsed(true);
    }
  };

  const navItems = [
    { to: '/', id: 'home', label: t('nav.home'), icon: Home, active: location.pathname === '/' },
    { to: '/projects', id: 'projects', label: t('nav.projects'), icon: FolderOpen, active: isStudioRoute || location.pathname === '/projects' },
    { to: '/viral', id: 'viral', label: t('nav.viral', { defaultValue: '爆款专区' }), icon: Flame, active: location.pathname.startsWith('/viral') },
    { to: '/media', id: 'media', label: t('nav.media'), icon: Layers, active: location.pathname === '/media' },
    { to: '/studio', id: 'studio', label: t('nav.studio'), icon: LayoutGrid, active: location.pathname === '/studio' },
  ];

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <a
        href="#main-content"
        data-testid="skip-to-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-lg focus:bg-[var(--accent)] focus:px-3.5 focus:py-2 focus:text-[13px] focus:font-medium focus:text-[var(--on-accent)] focus:shadow-lg"
      >
        {t('nav.skipToMain')}
      </a>

      {/* Unified Single-Logo Top Header Bar */}
      <header className="flex h-[56px] shrink-0 items-center justify-between gap-2 xl:gap-3 border-b border-[var(--border-subtle)] bg-[var(--rail-bg)] px-3.5 xl:px-4">
        <div className="flex shrink-0 items-center gap-2">
          <Link to="/" className="shrink-0 whitespace-nowrap">
            <BrandLogo />
          </Link>
          {isStudioRoute && currentProject && (
            <>
              <span className="hidden h-4 w-px shrink-0 bg-[var(--border)] sm:inline-block" />
              <ProjectSwitch project={currentProject} place={location.pathname.split('/')[3] ?? 'guided'} />
            </>
          )}
        </div>

        {/* Workspace creation mode switcher */}
        {isStudioRoute ? (
          <Tabs.Root
            value={/\/(canvas|stage|sound)$/.test(location.pathname) ? '' : currentModeFromPath}
            onValueChange={(v) => v && handleModeSwitch(v as CreationMode)}
            className="shrink-0"
          >
            <Tabs.List
              aria-label={t('topbar.modeSwitch')}
              className="flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-1 shadow-[var(--shadow-tab-active)]"
            >
              {MODE_TABS.map((tab) => {
                const isAct = currentModeFromPath === tab.id && !/\/(canvas|stage|sound)$/.test(location.pathname);
                return (
                  <Tabs.Trigger
                    key={tab.id}
                    value={tab.id}
                    data-testid={tab.testId}
                    className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 2xl:px-3 text-[12.5px] font-medium whitespace-nowrap transition-colors ${
                      isAct
                        ? 'btn-iris text-[var(--on-accent)]'
                        : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                    }`}
                  >
                    {tab.icon}
                    <span>{t(tab.labelKey)}</span>
                  </Tabs.Trigger>
                );
              })}
            </Tabs.List>
            {MODE_TABS.map((tab) => (
              <Tabs.Content key={tab.id} value={tab.id} className="sr-only" />
            ))}
          </Tabs.Root>
        ) : null}

        {/* Right Action Controls */}
        <div className="flex shrink-0 items-center gap-1.5">
          {isStudioRoute && currentProject && (
            <>
              <nav aria-label={t('nav.canvasAndStage')} className="hidden min-[1440px]:flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5">
                {[
                  { to: 'canvas', label: t('nav.canvas'), icon: Waypoints },
                  { to: 'stage', label: t('nav.stage'), icon: Box },
                  { to: 'sound', label: t('nav.sound', { defaultValue: '声音台' }), icon: AudioLines },
                ].map(({ to, label, icon: Icon }) => (
                  <NavLink key={to} data-testid={`topbar-nav-${to}`} title={label} aria-label={label} to={`/projects/${currentProject.id}/${to}`} className={({ isActive }) => `flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-full px-2 min-[1820px]:px-2.5 text-[12.5px] font-medium whitespace-nowrap transition-colors ${isActive ? 'bg-[var(--surface-raised)] text-[var(--text)] shadow-[var(--shadow-tab-active)]' : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'}`}>
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="hidden min-[1820px]:inline">{label}</span>
                  </NavLink>
                ))}
              </nav>

              {/* Compact overflow menu for secondary studio destinations below 1440px (A29-02) */}
              <Popover.Root open={moreOpen} onOpenChange={setMoreOpen}>
                <Popover.Trigger
                  data-testid="topbar-more-btn"
                  aria-label={t('nav.moreActions')}
                  title={t('nav.moreActions')}
                  className="flex min-[1440px]:hidden h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)]"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="end" sideOffset={8} className="z-[70] w-[190px] rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-1.5 text-[var(--text)] shadow-[var(--shadow-elevated)]">
                    {[
                      { to: 'canvas', label: t('nav.canvas'), icon: Waypoints },
                      { to: 'stage', label: t('nav.stage'), icon: Box },
                      { to: 'sound', label: t('nav.sound', { defaultValue: '声音台' }), icon: AudioLines },
                    ].map(({ to, label, icon: Icon }) => (
                      <Link key={to} data-testid={`topbar-more-${to}`} to={`/projects/${currentProject.id}/${to}`} onClick={() => setMoreOpen(false)} className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)]">
                        <Icon className="h-4 w-4 text-[var(--muted)]" />
                        <span>{label}</span>
                      </Link>
                    ))}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>

              {actions}

              <button
                type="button"
                data-testid="open-preview-window"
                onClick={() => openDetachedPreview(currentProject.id)}
                title={t('topbar.openPreviewWindow')}
                aria-label={t('topbar.openPreviewWindow')}
                className="flex h-8 w-8 min-[1760px]:w-auto min-[1760px]:px-3 items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[12.5px] font-medium whitespace-nowrap text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)]"
              >
                <Monitor className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden min-[1760px]:inline">{t('topbar.previewWindow')}</span>
              </button>

              <EgressConsentButton projectId={currentProject.id} projectTitle={currentProject.title} />

              <button
                type="button"
                data-testid="topbar-history-btn"
                onClick={() => setHistoryOpen(!historyOpen)}
                title={t('topbar.history')}
                aria-label={t('topbar.history')}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)]"
              >
                <History className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                data-testid="topbar-export-btn"
                title={t('topbar.exportHint', { defaultValue: '批量导出多画幅/字幕/剪映草稿' })}
                onClick={() => (onExport ? onExport() : setExportOpen(true))}
                className="btn-iris flex h-8 items-center gap-1.5 rounded-full px-3 xl:px-3.5 text-[12.5px] font-medium whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5 shrink-0" />
                <span>{t('topbar.export', { defaultValue: '导出成片' })}</span>
              </button>
              <span className="mx-0.5 hidden h-4 w-px bg-[var(--border-subtle)] xl:inline-block" aria-hidden="true" />
            </>
          )}

          <GlobalSearch small={isStudioRoute} />
          <StudioHealthLight compact={isStudioRoute} />
          <TopBell />
          <AccountMenu onTour={() => (navigate('/'), window.setTimeout(startTour, 400))} />
        </div>
      </header>

      {ready && !backendOnline && (
        <div role="alert" className="flex shrink-0 items-center justify-center gap-3 border-b border-[var(--border)] bg-[var(--surface-raised)] px-5 py-2 text-[13px] text-[var(--text)]">
          <span>{t('topbar.offlineBanner')}</span>
          <button type="button" onClick={() => void bootstrap()} className="text-[var(--accent)] underline underline-offset-2">
            {t('topbar.reconnect')}
          </button>
        </div>
      )}

      {/* Body Row: Resizable & Collapsible Left Navigation Rail + Main Viewport */}
      <ResizableGroup orientation="horizontal" storageId="shell-nav" className="flex min-h-0 flex-1 overflow-hidden">
        <ResizablePanel
          id="shell-sidebar"
          panelRef={sidebarPanelRef}
          collapsible
          collapsedSize={60}
          minSize={164}
          maxSize={240}
          defaultSize={compactViewport ? 60 : 168}
          onResize={(size) => setSidebarCollapsed(size.inPixels <= 84)}
          className="flex h-full flex-col bg-[var(--rail-bg)]"
        >
          <aside className={`flex h-full flex-col justify-between py-3.5 ${sidebarCollapsed ? 'items-center px-2' : 'px-2.5'}`}>
            <nav aria-label={t('nav.mainNav')} className="flex w-full flex-col gap-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.id}
                    data-testid={`nav-${item.id}`}
                    to={item.to}
                    title={sidebarCollapsed ? item.label : undefined}
                    aria-label={item.label}
                    className={`relative flex items-center rounded-xl py-2.5 text-[13.5px] font-medium transition-colors ${
                      sidebarCollapsed ? 'justify-center px-2' : 'gap-3 px-3.5'
                    } ${
                      item.active
                        ? 'bg-[var(--surface-raised)] text-[var(--text)] shadow-[var(--shadow-tab-active)] ring-1 ring-[var(--border-subtle)]'
                        : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
                    }`}
                  >
                    {item.active && !sidebarCollapsed && (
                      <span aria-hidden="true" className="absolute bottom-2 left-0.5 top-2 w-[3px] rounded-full bg-[var(--accent)]" />
                    )}
                    <Icon className={`h-[17px] w-[17px] shrink-0 ${item.active ? 'text-[var(--accent)]' : ''}`} />
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </Link>
                );
              })}
            </nav>

            <div className="flex w-full flex-col gap-1 border-t border-[var(--border-subtle)] pt-3">
              <Link
                to="/settings"
                data-testid="nav-settings"
                title={sidebarCollapsed ? t('nav.settings') : undefined}
                aria-label={t('nav.settings')}
                className={`relative flex items-center rounded-xl py-2.5 text-[13.5px] font-medium transition-colors ${
                  sidebarCollapsed ? 'justify-center px-2' : 'gap-3 px-3.5'
                } ${
                  location.pathname === '/settings'
                    ? 'bg-[var(--surface-raised)] text-[var(--text)] shadow-[var(--shadow-tab-active)] ring-1 ring-[var(--border-subtle)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
                }`}
              >
                {location.pathname === '/settings' && !sidebarCollapsed && (
                  <span aria-hidden="true" className="absolute bottom-2 left-0.5 top-2 w-[3px] rounded-full bg-[var(--accent)]" />
                )}
                <Settings className={`h-[17px] w-[17px] shrink-0 ${location.pathname === '/settings' ? 'text-[var(--accent)]' : ''}`} />
                {!sidebarCollapsed && <span className="truncate">{t('nav.settings')}</span>}
              </Link>
              <button
                type="button"
                data-testid="toggle-sidebar"
                onClick={toggleSidebar}
                aria-label={sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
                title={sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
                className={`flex items-center rounded-xl py-2 text-[12.5px] text-[var(--muted)] transition-colors hover:bg-[var(--surface)] hover:text-[var(--text)] ${
                  sidebarCollapsed ? 'justify-center px-2' : 'gap-3 px-3.5'
                }`}
              >
                {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4 shrink-0" /> : <PanelLeftClose className="h-4 w-4 shrink-0" />}
                {!sidebarCollapsed && <span className="truncate">{t('nav.collapseSidebar')}</span>}
              </button>
            </div>
          </aside>
        </ResizablePanel>

        <ResizableHandle orientation="horizontal" label={t('nav.mainNav')} className="border-r border-[var(--border-subtle)]" />

        <ResizablePanel id="shell-main" minSize={400} className="flex h-full min-w-0 flex-1 flex-col">
          <main id="main-content" tabIndex={-1} className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-clip">
            {children}

            {historyOpen && currentProject && (
              <aside className="fixed bottom-4 right-4 top-[66px] z-40 flex w-[340px] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow-elevated)]">
                <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
                  <div className="flex items-center gap-2 text-[14.5px] font-semibold">
                    <History className="h-4 w-4 text-[var(--accent)]" />
                    <span>{t('topbar.versionHistory')}</span>
                  </div>
                  <button type="button" aria-label={t('common.close')} onClick={() => setHistoryOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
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
        </ResizablePanel>
      </ResizableGroup>
    </div>
  );
};

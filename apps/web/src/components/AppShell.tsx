import React, { useEffect, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Tabs from '@radix-ui/react-tabs';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AudioLines, Box, Clapperboard, Flame, FolderOpen, History, Home, Layers, LayoutGrid, Monitor, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Settings, SlidersHorizontal, Sparkles, Upload, Waypoints } from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';

import { BrandLogo } from './BrandLogo';
import { EgressConsentButton } from './EgressConsentDialog';
import { ExportModal } from './ExportModal';
import { RevisionList } from './RevisionList';
import { StudioDrawer } from './StudioDrawer';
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

const GHOST_ICON_BTN = 'flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]';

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
  const [sidebarExpanded, setSidebarExpanded] = useState(false);

  const currentProjectId = params.projectId || activeProjectId;
  const currentProject = projects.find((p) => p.id === currentProjectId);

  const online = ready && backendOnline;
  useEffect(() => {
    if (online && location.pathname === '/' && !tourSeen()) startTour();
  }, [online, location.pathname]);

  useEffect(() => {
    if (resetLayoutVersion > 0) setSidebarExpanded(false);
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

  const toggleSidebar = () => setSidebarExpanded((v) => !v);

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
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 xl:gap-3 border-b border-[var(--border-subtle)] bg-[var(--rail-bg)] px-3.5 xl:px-4">
        <div className="flex shrink-0 items-center gap-2">
          <Link to="/" className="shrink-0 whitespace-nowrap">
            <BrandLogo />
          </Link>
          {isStudioRoute && currentProject && (
            <>
              <span className="hidden h-4 w-px shrink-0 bg-[var(--border-subtle)] sm:inline-block" aria-hidden="true" />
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
              className="flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--surface-well)] p-1 ring-1 ring-[var(--border-subtle)]"
            >
              {MODE_TABS.map((tab) => {
                const isAct = currentModeFromPath === tab.id && !/\/(canvas|stage|sound)$/.test(location.pathname);
                return (
                  <Tabs.Trigger
                    key={tab.id}
                    value={tab.id}
                    data-testid={tab.testId}
                    className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 2xl:px-3 text-[12.5px] font-medium whitespace-nowrap transition-colors ${
                      isAct
                        ? 'bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-tab-active)] ring-1 ring-[var(--border-subtle)]'
                        : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                    }`}
                  >
                    <span className={isAct ? 'text-[var(--accent)]' : ''} aria-hidden="true">{tab.icon}</span>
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
        <div className="flex shrink-0 items-center gap-1">
          {isStudioRoute && currentProject && (
            <>
              <nav aria-label={t('nav.canvasAndStage')} className="hidden min-[1440px]:flex items-center gap-0.5">
                {[
                  { to: 'canvas', label: t('nav.canvas'), icon: Waypoints },
                  { to: 'stage', label: t('nav.stage'), icon: Box },
                  { to: 'sound', label: t('nav.sound', { defaultValue: '声音台' }), icon: AudioLines },
                ].map(({ to, label, icon: Icon }) => (
                  <NavLink key={to} data-testid={`topbar-nav-${to}`} title={label} aria-label={label} to={`/projects/${currentProject.id}/${to}`} className={({ isActive }) => `flex h-8 min-w-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 min-[1820px]:px-2.5 text-[12.5px] font-medium whitespace-nowrap transition-colors ${isActive ? 'bg-[var(--surface-raised)] text-[var(--text)]' : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'}`}>
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="hidden min-[1820px]:inline">{label}</span>
                  </NavLink>
                ))}
              </nav>

              {/* Compact overflow menu for secondary studio destinations below 1440px (A29-02) */}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    data-testid="topbar-more-btn"
                    aria-label={t('nav.moreActions')}
                    title={t('nav.moreActions')}
                    className={`${GHOST_ICON_BTN} min-[1440px]:hidden`}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content align="end" sideOffset={8} className="z-[70] min-w-[180px] rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] p-1.5 text-[var(--text)] shadow-[var(--shadow-elevated)]">
                    {[
                      { to: 'canvas', label: t('nav.canvas'), icon: Waypoints },
                      { to: 'stage', label: t('nav.stage'), icon: Box },
                      { to: 'sound', label: t('nav.sound', { defaultValue: '声音台' }), icon: AudioLines },
                    ].map(({ to, label, icon: Icon }) => (
                      <DropdownMenu.Item key={to} asChild>
                        <Link data-testid={`topbar-more-${to}`} to={`/projects/${currentProject.id}/${to}`} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-[var(--text)] outline-none transition-colors data-[highlighted]:bg-[var(--surface-hover)]">
                          <Icon className="h-4 w-4 text-[var(--muted)]" />
                          <span>{label}</span>
                        </Link>
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>

              {actions}

              <button
                type="button"
                data-testid="open-preview-window"
                onClick={() => openDetachedPreview(currentProject.id)}
                title={t('topbar.openPreviewWindow')}
                aria-label={t('topbar.openPreviewWindow')}
                className="flex h-8 w-8 min-[1760px]:w-auto min-[1760px]:px-2.5 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-medium whitespace-nowrap text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              >
                <Monitor className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden min-[1760px]:inline">{t('topbar.previewWindow')}</span>
              </button>

              <EgressConsentButton projectId={currentProject.id} projectTitle={currentProject.title} />

              <button
                type="button"
                data-testid="topbar-history-btn"
                onClick={() => setHistoryOpen((v) => !v)}
                title={t('topbar.history')}
                aria-label={t('topbar.history')}
                className={`${GHOST_ICON_BTN} ${historyOpen ? 'bg-[var(--surface-raised)] text-[var(--text)]' : ''}`}
              >
                <History className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                data-testid="topbar-export-btn"
                title={t('topbar.exportHint', { defaultValue: '批量导出多画幅/字幕/剪映草稿' })}
                onClick={() => (onExport ? onExport() : setExportOpen(true))}
                className="btn-iris ml-0.5 flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 xl:px-3.5 text-[12.5px] font-medium whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5 shrink-0" />
                <span>{t('topbar.export', { defaultValue: '导出成片' })}</span>
              </button>
              <span className="mx-1 hidden h-4 w-px bg-[var(--border-subtle)] xl:inline-block" aria-hidden="true" />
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
          <button type="button" onClick={() => void bootstrap()} className="cursor-pointer text-[var(--accent)] underline underline-offset-2">
            {t('topbar.reconnect')}
          </button>
        </div>
      )}

      {/* Body Row: Sleek 68px Icon+Label Left Navigation Rail (expandable to 184px) + Main Viewport */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside
          className={`flex h-full shrink-0 flex-col justify-between border-r border-[var(--border-subtle)] bg-[var(--rail-bg)] py-3 ${
            sidebarExpanded ? 'w-[184px] px-2.5' : 'w-[68px] px-1.5'
          }`}
        >
          <nav aria-label={t('nav.mainNav')} className="flex w-full flex-col gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.id}
                  data-testid={`nav-${item.id}`}
                  to={item.to}
                  title={!sidebarExpanded ? item.label : undefined}
                  aria-label={item.label}
                  aria-current={item.active ? 'page' : undefined}
                  className={`flex w-full items-center rounded-xl font-medium transition-colors ${
                    sidebarExpanded
                      ? 'flex-row gap-2.5 px-3 py-2 text-[13px]'
                      : 'flex-col justify-center gap-1 px-1 py-2 text-[11px] leading-tight'
                  } ${
                    item.active
                      ? 'bg-[var(--surface-raised)] text-[var(--text)]'
                      : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                  }`}
                >
                  <Icon className={`h-[18px] w-[18px] shrink-0 ${item.active ? 'text-[var(--accent)]' : ''}`} />
                  <span className={sidebarExpanded ? 'truncate' : 'max-w-full truncate text-[11px] leading-tight'}>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="flex w-full flex-col gap-1 border-t border-[var(--border-subtle)] pt-2.5">
            <Link
              to="/settings"
              data-testid="nav-settings"
              title={!sidebarExpanded ? t('nav.settings') : undefined}
              aria-label={t('nav.settings')}
              aria-current={location.pathname === '/settings' ? 'page' : undefined}
              className={`flex w-full items-center rounded-xl font-medium transition-colors ${
                sidebarExpanded
                  ? 'flex-row gap-2.5 px-3 py-2 text-[13px]'
                  : 'flex-col justify-center gap-1 px-1 py-2 text-[11px] leading-tight'
              } ${
                location.pathname === '/settings'
                  ? 'bg-[var(--surface-raised)] text-[var(--text)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
              }`}
            >
              <Settings className={`h-[18px] w-[18px] shrink-0 ${location.pathname === '/settings' ? 'text-[var(--accent)]' : ''}`} />
              <span className={sidebarExpanded ? 'truncate' : 'max-w-full truncate text-[11px] leading-tight'}>{t('nav.settings')}</span>
            </Link>
            <button
              type="button"
              data-testid="toggle-sidebar"
              onClick={toggleSidebar}
              aria-label={sidebarExpanded ? t('nav.collapseSidebar') : t('nav.expandSidebar')}
              title={sidebarExpanded ? t('nav.collapseSidebar') : t('nav.expandSidebar')}
              className={`flex w-full cursor-pointer items-center rounded-xl py-2 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] ${
                sidebarExpanded ? 'gap-2.5 px-3' : 'justify-center px-1'
              }`}
            >
              {sidebarExpanded ? <PanelLeftClose className="h-4 w-4 shrink-0" /> : <PanelLeftOpen className="h-4 w-4 shrink-0" />}
              {sidebarExpanded && <span className="truncate">{t('nav.collapseSidebar')}</span>}
            </button>
          </div>
        </aside>

        <main id="main-content" tabIndex={-1} className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-clip">
          {children}

          {currentProject && (
            <StudioDrawer
              open={historyOpen}
              onOpenChange={setHistoryOpen}
              widthClass="w-[min(360px,92vw)]"
              title={
                <>
                  <History className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                  <span>{t('topbar.versionHistory')}</span>
                </>
              }
            >
              <RevisionList project={currentProject} />
            </StudioDrawer>
          )}

          {currentProject && (
            <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={currentProject} />
          )}
        </main>
      </div>
    </div>
  );
};

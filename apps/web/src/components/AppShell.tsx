import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  Clapperboard,
  Command,
  FolderOpen,
  Globe,
  HelpCircle,
  History,
  Home,
  Layers,
  LayoutGrid,
  Moon,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Undo2,
  Upload,
  User,
  X,
  XCircle,
} from 'lucide-react';

import { AccountSwitcherPopover } from './AccountSwitcherPopover';
import { BrandLogo } from './BrandLogo';
import { ExportModal } from './ExportModal';
import { narralumeApi } from '@/lib/api';
import { tUi } from '@/lib/i18n';
import { useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

interface AppShellProps {
  children: React.ReactNode;
  inWorkspace?: boolean;
  searchValue?: string;
  onSearchChange?: (v: string) => void;
}

export const AppShell: React.FC<AppShellProps> = ({
  children,
  inWorkspace = false,
  searchValue = '',
  onSearchChange,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams<{ projectId?: string }>();
  const {
    theme,
    toggleTheme,
    locale,
    toggleLocale,
    backendOnline,
    projects,
    activeProjectId,
    activeMode,
    setActiveMode,
    projectHistoryStack,
    rollbackProjectRevision,
    toastMessage,
    setToast,
  } = useStudioStore();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [liveJobs, setLiveJobs] = useState<Array<Record<string, unknown>>>([]);
  const [serverRevisions, setServerRevisions] = useState<Array<{ id: string; command: string; created_at: string }>>([]);
  const [lineageSummary, setLineageSummary] = useState<{ nodes: number; edges: number; counts?: Record<string, number> } | null>(null);
  const [compareInfo, setCompareInfo] = useState<string | null>(null);

  const currentProjectId = params.projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const currentProject = projects.find((p) => p.id === currentProjectId) || projects[0];
  const historyItems = projectHistoryStack[currentProjectId] ?? [];

  const MODE_TABS: Array<{ id: CreationMode; testId: string; label: string; icon: React.ReactNode }> = [
    { id: 'guided', testId: 'mode-guided', label: tUi(locale, 'mode_guided'), icon: <Layers className="h-3.5 w-3.5" /> },
    { id: 'assisted', testId: 'mode-assisted', label: tUi(locale, 'mode_assisted'), icon: <Sparkles className="h-3.5 w-3.5" /> },
    { id: 'manual', testId: 'mode-manual', label: tUi(locale, 'mode_manual'), icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
    { id: 'auto', testId: 'mode-auto', label: tUi(locale, 'mode_auto'), icon: <Clapperboard className="h-3.5 w-3.5" /> },
  ];

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(t);
  }, [toastMessage, setToast]);

  // Global keyboard shortcuts: Ctrl+K Command Palette & ? Shortcuts Help (A01-10, A21-12/21, A29-10)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if (!isInput && e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        const modes: CreationMode[] = ['guided', 'assisted', 'manual', 'auto'];
        handleModeSwitch(modes[Number(e.key) - 1]);
        return;
      }
      if (!isInput && e.key === '?') {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!historyOpen || !backendOnline || !currentProjectId) return;
    narralumeApi
      .listRevisions(currentProjectId)
      .then((res) => setServerRevisions(res.items ?? []))
      .catch(() => {});
    narralumeApi
      .getProjectLineage(currentProjectId)
      .then((lin) => setLineageSummary({ nodes: lin.nodes.length, edges: lin.edges.length, counts: lin.counts }))
      .catch(() => {});
  }, [historyOpen, backendOnline, currentProjectId]);

  // Poll real live task queue + SSE EventSource auto-reconnect with Last-Event-ID replay (A01-08, A21-15, A29-05)
  useEffect(() => {
    if (!tasksOpen || !backendOnline) return;
    let active = true;
    const loadJobs = () => {
      narralumeApi
        .listJobs()
        .then((res) => {
          if (active) setLiveJobs((res.items ?? []).slice(0, 20));
        })
        .catch(() => {});
    };
    loadJobs();
    const timer = window.setInterval(loadJobs, 4000);
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/v1/events');
      es.onmessage = () => {
        if (active) loadJobs();
      };
    } catch {
      // fallback polling active
    }
    return () => {
      active = false;
      window.clearInterval(timer);
      es?.close();
    };
  }, [tasksOpen, backendOnline]);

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
    navigate(`/projects/${currentProjectId}/${mode}`);
  };

  const navItems = [
    { to: '/', label: tUi(locale, 'nav_home'), icon: Home, active: location.pathname === '/' },
    { to: '/projects', label: tUi(locale, 'nav_projects'), icon: FolderOpen, active: location.pathname === '/projects' },
    { to: '/media', label: tUi(locale, 'nav_media'), icon: Layers, active: location.pathname === '/media' },
    {
      to: `/projects/${currentProjectId}/${currentModeFromPath}`,
      label: tUi(locale, 'nav_studio'),
      icon: LayoutGrid,
      active: isStudioRoute,
    },
  ];

  const commandActions = [
    { label: '前往创作首页', hint: '导航', run: () => navigate('/') },
    { label: '打开素材库与参考资产包', hint: '素材', run: () => navigate('/media') },
    { label: '打开项目与系列管理', hint: '项目', run: () => navigate('/projects') },
    { label: '切换引导制作模式', hint: '模式', run: () => handleModeSwitch('guided') },
    { label: '切换 AI 辅助导演模式', hint: '模式', run: () => handleModeSwitch('assisted') },
    { label: '切换专业手动剪辑模式', hint: '模式', run: () => handleModeSwitch('manual') },
    { label: '切换自动成片与工作流模式', hint: '模式', run: () => handleModeSwitch('auto') },
    { label: '打开实时任务中心', hint: '任务', run: () => setTasksOpen(true) },
    { label: '打开商业级多格式导出', hint: '导出', run: () => setExportOpen(true) },
    { label: '打开独立全屏预览窗口', hint: '预览', run: () => navigate(`/preview/${currentProjectId}`) },
    { label: '打开 30 岗位 AI 专家团队与订阅账号池', hint: 'AI大脑', run: () => navigate('/settings') },
    { label: '打开可视化 DAG 工作流编排画布', hint: '工作流', run: () => navigate(`/projects/${currentProjectId}/auto`) },
    { label: '打开爆款拆解与批量复创工坊', hint: '爆款', run: () => navigate('/media') },
    { label: '打开专业多轨调色 / 字幕 / 品牌叠层工具', hint: '剪辑', run: () => navigate(`/projects/${currentProjectId}/manual`) },
    { label: '打开算力节点与模型设置', hint: '设置', run: () => navigate('/settings') },
    { label: '切换中英文界面 (ZH / EN)', hint: '语言', run: () => toggleLocale() },
    { label: '切换矿物黑 / 霜瓷白主题', hint: '外观', run: () => toggleTheme() },
    ...projects.slice(0, 6).map((p) => ({
      label: `打开工程：${p.title}`,
      hint: '工程',
      run: () => navigate(`/projects/${p.id}/${p.active_mode || 'guided'}`),
    })),
  ].filter((a) => !cmdQuery.trim() || a.label.toLowerCase().includes(cmdQuery.trim().toLowerCase()));

  const activeJobCount = liveJobs.filter((j) => ['queued', 'running', 'leased'].includes(String(j.state))).length;

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <a
        href="#narralume-main-content"
        data-testid="skip-to-main-link"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-2 focus:z-[999] focus:rounded-lg focus:bg-[var(--accent)] focus:px-3 focus:py-1.5 focus:text-xs focus:font-semibold focus:text-white"
      >
        跳至主创作区
      </a>
      {/* Unified Single-Logo Top Header Bar matching reference 01_创作首页.png */}
      <header role="banner" aria-label="叙光顶栏导航" className="flex h-[58px] shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg)] px-5">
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
              const isAct = currentModeFromPath === tab.id;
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
              placeholder={tUi(locale, 'search_placeholder')}
              aria-label="搜索项目、素材或创意"
              className="w-full rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] py-1.5 pl-10 pr-4 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)]"
            />
          </div>
        )}

        {/* Right Action Controls */}
        <div className="flex shrink-0 items-center gap-2">
          {isStudioRoute && currentProject && (
            <>
              <button
                type="button"
                data-testid="topbar-history-btn"
                onClick={() => setHistoryOpen(!historyOpen)}
                title="查看版本历史与一键回滚"
                aria-label="版本历史"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                <History className="h-4 w-4" />
              </button>
              <button
                type="button"
                data-testid="topbar-export-btn"
                onClick={() => setExportOpen(true)}
                className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{tUi(locale, 'export_btn')}</span>
              </button>
            </>
          )}

          <button
            type="button"
            data-testid="topbar-command-btn"
            onClick={() => setCmdOpen(true)}
            title="快捷命令面板 (Ctrl+K)"
            aria-label="快捷命令面板"
            className="hidden h-8 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 text-[11.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)] lg:flex"
          >
            <Command className="h-3.5 w-3.5" />
            <span>K</span>
          </button>

          <AccountSwitcherPopover />

          <button
            type="button"
            data-testid="locale-toggle"
            onClick={toggleLocale}
            title={locale === 'zh' ? 'Switch to English UI' : '切换中文界面'}
            aria-label="切换中英文界面"
            className="flex h-8 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 text-[11.5px] font-medium text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
          >
            <Globe className="h-3.5 w-3.5" />
            <span>{locale === 'zh' ? '中' : 'EN'}</span>
          </button>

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
            data-testid="topbar-tasks-btn"
            onClick={() => setTasksOpen((v) => !v)}
            title={tUi(locale, 'task_center')}
            aria-label="任务中心"
            className={`relative flex h-8 w-8 items-center justify-center rounded-full border transition-colors ${
              tasksOpen
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
            }`}
          >
            <Activity className="h-4 w-4" />
            {activeJobCount > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[9.5px] font-semibold text-white">
                {activeJobCount}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="topbar-help-btn"
            onClick={() => setHelpOpen(true)}
            title="快捷键与新手引导 (?)"
            aria-label="快捷键帮助"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
          >
            <HelpCircle className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => navigate('/settings')}
            title="创作者空间与算力设置"
            aria-label="创作者空间"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] text-[var(--text)]"
          >
            <User className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Body Row: Left Fixed Navigation Rail (NO duplicate Logo) + Main Viewport */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-[156px] shrink-0 flex-col justify-between border-r border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-4">
          <nav aria-label="主导航" className="flex flex-col gap-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.to}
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
              <span>{tUi(locale, 'nav_settings')}</span>
            </Link>
          </div>
        </aside>

        <main id="narralume-main-content" role="main" tabIndex={-1} className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          {children}

          {/* Collapsible Live Task Queue Drawer (A01-08, A21-15) */}
          {tasksOpen && (
            <aside
              data-testid="collapsible-task-drawer"
              className="fixed bottom-4 right-4 top-[68px] z-40 flex w-[360px] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-2xl"
            >
              <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex items-center gap-2 text-[14.5px] font-semibold">
                  <Activity className="h-4 w-4 text-[var(--accent)]" />
                  <span>{tUi(locale, 'task_center')}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {backendOnline && (
                    <button
                      type="button"
                      onClick={() => narralumeApi.listJobs().then((r) => setLiveJobs((r.items ?? []).slice(0, 20))).catch(() => {})}
                      className="rounded-lg p-1 text-[var(--muted)] hover:text-[var(--text)]"
                      title="刷新队列"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button type="button" onClick={() => setTasksOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto text-[12px]">
                {!backendOnline ? (
                  <p className="py-6 text-center text-[var(--muted)]">主控端未连接，启动主控服务后在此实时显示所有渲染与生成任务。</p>
                ) : liveJobs.length === 0 ? (
                  <p className="py-6 text-center text-[var(--muted)]">当前无排队或进行中的任务。点击生成镜头或导出成片后将在此追踪实时进度。</p>
                ) : (
                  liveJobs.map((job) => {
                    const jid = String(job.id);
                    const state = String(job.state || 'queued');
                    const pct = typeof job.progress === 'number' ? Math.round(job.progress * 100) : null;
                    return (
                      <div key={jid} className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-[var(--text)]">{String(job.kind)}</span>
                          <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--accent)]">
                            {state}{pct !== null ? ` · ${pct}%` : ''}
                          </span>
                        </div>
                        {job.wait_reason ? (
                          <div className="text-[11px] text-[var(--muted)]">{String(job.wait_reason)}</div>
                        ) : null}
                        <div className="flex items-center justify-end gap-1.5 pt-1">
                          {['queued', 'running', 'leased', 'WAITING_DEVICE'].includes(state) && (
                            <button
                              type="button"
                              onClick={() =>
                                narralumeApi
                                  .cancelJob(jid)
                                  .then(() => {
                                    setToast('已取消任务并通知算力机清理资源');
                                    return narralumeApi.listJobs();
                                  })
                                  .then((r) => setLiveJobs((r.items ?? []).slice(0, 20)))
                                  .catch(() => {})
                              }
                              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--muted)] hover:border-[var(--error)] hover:text-[var(--error)]"
                            >
                              <XCircle className="h-3 w-3" />
                              <span>取消</span>
                            </button>
                          )}
                          {['failed', 'cancelled', 'retry_wait'].includes(state) && (
                            <button
                              type="button"
                              onClick={() =>
                                narralumeApi
                                  .retryJob(jid)
                                  .then(() => {
                                    setToast('已重新入队执行');
                                    return narralumeApi.listJobs();
                                  })
                                  .then((r) => setLiveJobs((r.items ?? []).slice(0, 20)))
                                  .catch(() => {})
                              }
                              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--accent)] hover:border-[var(--accent)]"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>重试</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </aside>
          )}

          {historyOpen && currentProject && (
            <aside className="fixed bottom-4 right-4 top-[68px] z-40 flex w-[336px] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-2xl">
              <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex items-center gap-2 text-[14.5px] font-semibold">
                  <History className="h-4 w-4 text-[var(--accent)]" />
                  <span>{tUi(locale, 'history_title')}</span>
                </div>
                <button type="button" onClick={() => setHistoryOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto text-[12.5px]">
                <div className="rounded-xl border border-[var(--accent)]/50 bg-[var(--accent-soft)] p-3">
                  <div className="font-medium text-[var(--text)]">当前版本</div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                    {currentProject.title} · 共 {(currentProject.shots ?? []).length} 镜
                  </div>
                  {lineageSummary && (
                    <div className="mt-1.5 text-[10.5px] text-[var(--accent)]">
                      资产血缘谱系：{lineageSummary.nodes} 节点 / {lineageSummary.edges} 条溯源依赖
                    </div>
                  )}
                </div>
                {compareInfo && (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/80 p-2.5 text-[11.5px] text-[var(--text)]">
                    {compareInfo}
                  </div>
                )}
                {historyItems.map((h, i) => (
                  <div key={`${h.revision}-${i}`} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--text)]">{h.label}</div>
                      <div className="timecode text-[11px] text-[var(--muted-dim)]">{h.ts}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => rollbackProjectRevision(currentProject.id, h.revision)}
                      className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--accent)] hover:border-[var(--accent)]"
                    >
                      <Undo2 className="h-3 w-3" />
                      <span>恢复</span>
                    </button>
                  </div>
                ))}
                {serverRevisions.slice(0, 8).map((rev, rIdx) => (
                  <div key={rev.id} className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-[12px] font-medium text-[var(--text)]">{rev.command}</div>
                        <div className="timecode text-[10.5px] text-[var(--muted-dim)]">{rev.created_at.slice(11, 19)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => rollbackProjectRevision(currentProject.id, rev.id)}
                        className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        <Undo2 className="h-3 w-3" />
                        <span>回滚</span>
                      </button>
                    </div>
                    {backendOnline && (
                      <div className="flex items-center gap-2 text-[10.5px] text-[var(--muted)]">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const np = await narralumeApi.saveRevisionAsProject(currentProject.id, rev.id);
                              setToast(`已将该历史版本另存为独立新项目《${np.title}》`);
                              navigate(`/projects/${np.id}/assisted`);
                            } catch (err) {
                              setToast(`另存失败：${String(err)}`);
                            }
                          }}
                          className="hover:text-[var(--accent)]"
                        >
                          另存为新项目
                        </button>
                        {rIdx > 0 && serverRevisions[0] && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const diff = await narralumeApi.compareRevisions(currentProject.id, rev.id, serverRevisions[0].id);
                                const sd = (diff.shot_diff || {}) as Record<string, number>;
                                setCompareInfo(`版本对比：新增 ${sd.added_count || 0} 镜 · 删除 ${sd.removed_count || 0} 镜 · 变更 ${sd.changed_count || 0} 镜`);
                              } catch {
                                setCompareInfo('版本对比失败');
                              }
                            }}
                            className="hover:text-[var(--accent)]"
                          >
                            与最新版对比
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {historyItems.length === 0 && serverRevisions.length === 0 && (
                  <p className="py-4 text-center text-[12px] text-[var(--muted)]">
                    采纳 AI 导演方案或编辑分镜后，历史检查点将自动记录在此，支持随时一键回滚。
                  </p>
                )}
              </div>
            </aside>
          )}

          {currentProject && (
            <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={currentProject} />
          )}

          {/* Global Command Palette (Ctrl+K) (A21-12) */}
          <Dialog.Root open={cmdOpen} onOpenChange={setCmdOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs" />
              <Dialog.Content
                data-testid="command-palette-modal"
                className="fixed left-1/2 top-[16%] z-50 w-[92vw] max-w-[540px] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl"
              >
                <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
                  <Search className="h-4 w-4 text-[var(--muted)]" />
                  <input
                    autoFocus
                    type="text"
                    value={cmdQuery}
                    onChange={(e) => setCmdQuery(e.target.value)}
                    placeholder="搜索命令、工程、模式或工具..."
                    className="flex-1 bg-transparent text-[13.5px] text-[var(--text)] outline-none placeholder:text-[var(--muted-dim)]"
                  />
                  <Dialog.Title className="sr-only">快捷命令面板</Dialog.Title>
                  <button type="button" onClick={() => setCmdOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="max-h-[340px] overflow-y-auto p-2">
                  {commandActions.map((act, idx) => (
                    <button
                      key={`${act.label}-${idx}`}
                      type="button"
                      onClick={() => {
                        act.run();
                        setCmdOpen(false);
                        setCmdQuery('');
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13px] text-[var(--text)] hover:bg-[var(--accent-soft)]"
                    >
                      <span>{act.label}</span>
                      <span className="rounded-full bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">{act.hint}</span>
                    </button>
                  ))}
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>

          {/* Keyboard Shortcuts & Creator Quick Guide (?) (A01-10, A21-21, A29-10) */}
          <Dialog.Root open={helpOpen} onOpenChange={setHelpOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs" />
              <Dialog.Content
                data-testid="shortcuts-help-modal"
                className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-[560px] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
              >
                <div className="mb-4 flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                  <Dialog.Title className="text-[16px] font-semibold text-[var(--text)]">
                    {tUi(locale, 'shortcuts_help')}
                  </Dialog.Title>
                  <button type="button" onClick={() => setHelpOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="space-y-4 text-[12.5px]">
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      ['Ctrl / ⌘ + K', '全局快捷命令与工程跳转'],
                      ['?', '打开/关闭本快捷键与指南'],
                      ['Space', '时间线 / 预览播放与暂停'],
                      ['S', '专业剪辑：在播放头精准分割片段'],
                      ['J / K / L', '快退 / 暂停 / 播放'],
                      ['Ctrl + Z / Y', '时间线撤销 / 重做'],
                      ['@素材名', '在提示词或导演对话中引用素材/参考包'],
                      ['双击分栏线', '重置自定义工作台分栏宽度'],
                    ].map(([k, desc]) => (
                      <div key={k} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-2">
                        <span className="text-[var(--muted)]">{desc}</span>
                        <kbd className="rounded bg-[var(--surface-raised)] px-2 py-0.5 text-[11px] font-medium text-[var(--text)]">{k}</kbd>
                      </div>
                    ))}
                  </div>
                  <div className="rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 p-3 text-[12px] text-[var(--text)]">
                    <div className="font-semibold">三模式无缝协同流程</div>
                    <p className="mt-1 text-[var(--muted)]">
                      1. 首页一句话或爆款雷达立项 → 2.「引导制作 / AI 辅助」完成剧本分镜与角色/场景参考包锁定 → 3.「专业手动」多轨精剪配音加字幕 → 4.「自动成片」可视化流程批量调度并导出 1080p/9:16 成片。
                    </p>
                  </div>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>

          {toastMessage && (
            <div
              role="status"
              className="fixed right-6 top-[66px] z-50 flex items-center gap-2.5 rounded-xl border border-[var(--accent)] bg-[var(--surface-raised)] px-4 py-2.5 text-[13px] text-[var(--text)] shadow-xl"
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
              <span>{toastMessage}</span>
              {(toastMessage.includes('失败') || toastMessage.includes('错误')) && (
                <button
                  type="button"
                  onClick={() => navigate('/settings')}
                  className="ml-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]"
                >
                  诊断修复
                </button>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Bot,
  Camera,
  CheckCircle2,
  Clapperboard,
  Command,
  Copy,
  Film,
  FolderOpen,
  Globe2,
  HelpCircle,
  History,
  Home,
  Image as ImageIcon,
  Info,
  Layers,
  LogOut,
  Mic,
  Monitor,
  Moon,
  Radar,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  SplitSquareHorizontal,
  Sun,
  Undo2,
  Upload,
  Users,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';

import { AccountSwitcherPopover } from './AccountSwitcherPopover';
import { BrandLogo } from './BrandLogo';
import { ExportModal } from './ExportModal';
import { MediaCreationDrawer } from './MediaCreationDrawer';
import { StudioCopilotPanel } from './StudioCopilotPanel';
import { StudioObjectInspector } from './StudioObjectInspector';
import { StudioPopover } from './StudioControls';
import { formatApiError, narralumeApi } from '@/lib/api';
import { formatFriendlyJobError } from '@/lib/friendlyErrors';
import { tUi } from '@/lib/i18n';
import { isBackendProjectId, useStudioStore, type UiScaleMode } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

interface AppShellProps {
  children: React.ReactNode;
  inWorkspace?: boolean;
  searchValue?: string;
  onSearchChange?: (v: string) => void;
}

const JOB_KIND_ZH: Record<string, string> = {
  'video.generate': '视频镜头生成',
  'video.extend': '末帧续写延长',
  'video.retake': '视频局部重拍',
  'image.generate': '图像生成 / 改图',
  'image.keyframe': '首帧关键帧生成',
  'enhance.video': '超分 / 补帧增强',
  'audio.tts': '角色情绪配音',
  'audio.music': '背景配乐生成',
  'audio.sfx': '画面同步音效',
  'audio.lip': '人物口型同步',
  'audio.mix': '多轨音频混音',
  'asr.transcribe': '离线语音转字幕',
  'ocr.extract': '画面文字识别',
  'media.proxy': '流畅代理转码',
  'render.final': '高清成片渲染导出',
  'lora.train': '专属角色外观训练',
};

const JOB_STATE_ZH: Record<string, string> = {
  queued: '排队中',
  leased: '已派发',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  retry_wait: '等待重试',
  WAITING_DEVICE: '等待算力机',
  WAITING_MANUAL: '等待确认',
  paused: '已暂停',
};

const SCALE_OPTIONS: Array<{ id: UiScaleMode; label: string }> = [
  { id: 'auto', label: '自动' },
  { id: '90', label: '90%' },
  { id: '100', label: '100%' },
  { id: '110', label: '110%' },
];

/**
 * Clean-Sheet Flagship Studio Shell (Runway Gen-4 × Kling 3.0 × Figma × CapCut Web).
 * - Zero topbar row of 8 utility icons: Brand on left + ONE unified Workspace Menu on right (plus project switcher & export ONLY inside an active project).
 * - Zero overloaded 9-icon sidebar: ONLY 4 natural creative spaces (创作 / 片场 / 资产 / 爆款) + 1 quiet Settings anchor at bottom.
 * - Native right-docked <StudioObjectInspector /> so tools follow the selected Character / Image / Video / Shot in place.
 */
export const AppShell: React.FC<AppShellProps> = ({
  children,
  inWorkspace = false,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams<{ projectId?: string }>();
  const {
    theme,
    toggleTheme,
    uiScale,
    setUiScale,
    locale,
    toggleLocale,
    backendOnline,
    projects,
    activeProjectId,
    activeMode,
    activeShotId,
    setActiveMode,
    studioDrawerOpen,
    studioDrawerTab,
    studioDrawerContext,
    openStudioDrawer,
    closeStudioDrawer,
    closeObjectInspector,
    bumpStudioObjectsVersion,
    openCopilot,
    liveAvailability,
    selectProject,
    updateShot,
    bootstrap,
    projectHistoryStack,
    rollbackProjectRevision,
    toastMessage,
    toastLevel,
    toastAction,
    setToast,
  } = useStudioStore();

  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [atlasOpen, setAtlasOpen] = useState(false);
  const [atlasQuery, setAtlasQuery] = useState('');
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [lanEnabled, setLanEnabled] = useState<boolean>(false);
  const [lanSessionRequired, setLanSessionRequired] = useState<boolean>(true);
  const [lanBoundHost, setLanBoundHost] = useState<string>('127.0.0.1');
  const [lanSessions, setLanSessions] = useState<Array<{ id: string; label: string; role: string; expires_at: string }>>([]);
  const [lanMe, setLanMe] = useState<{ authenticated: boolean; role: string; can_write: boolean } | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const [lanAuthNeeded, setLanAuthNeeded] = useState(false);
  const [lanTokenInput, setLanTokenInput] = useState('');
  const [cmdQuery, setCmdQuery] = useState('');
  const [liveJobs, setLiveJobs] = useState<Array<Record<string, unknown>>>([]);
  const [serverRevisions, setServerRevisions] = useState<Array<{ id: string; command: string; created_at: string }>>([]);
  const [lineageSummary, setLineageSummary] = useState<{ nodes: number; edges: number; counts?: Record<string, number> } | null>(null);
  const [compareInfo, setCompareInfo] = useState<string | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const sseCursorRef = useRef<number>(0);

  const openStudioTool = (tab: 'image' | 'video' | 'audio' | 'camera' = 'image', subMode?: string) => {
    openStudioDrawer(tab, subMode ? { subMode } : null);
    setAtlasOpen(false);
    setWorkspaceMenuOpen(false);
  };

  useEffect(() => {
    const onOpenStudio = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: 'image' | 'video' | 'audio' | 'camera' }>).detail;
      openStudioTool(detail?.tab || 'image');
    };
    const onOpenAtlas = () => {
      setAtlasOpen(true);
      setWorkspaceMenuOpen(false);
    };
    const onOpenCopilot = (ev: Event) => {
      const detail = (ev as CustomEvent<{ query?: string }>).detail;
      openCopilot(detail?.query || '');
    };
    const onLanAuthRequired = () => setLanAuthNeeded(true);
    const onOpenTasks = () => {
      setTasksOpen(true);
      setHistoryOpen(false);
      setAtlasOpen(false);
      setWorkspaceMenuOpen(false);
    };
    window.addEventListener('narralume:open-studio', onOpenStudio);
    window.addEventListener('narralume:open-atlas', onOpenAtlas);
    window.addEventListener('narralume:open-copilot', onOpenCopilot);
    window.addEventListener('narralume:lan-auth-required', onLanAuthRequired);
    window.addEventListener('narralume:open-tasks', onOpenTasks);
    return () => {
      window.removeEventListener('narralume:open-studio', onOpenStudio);
      window.removeEventListener('narralume:open-atlas', onOpenAtlas);
      window.removeEventListener('narralume:open-copilot', onOpenCopilot);
      window.removeEventListener('narralume:lan-auth-required', onLanAuthRequired);
      window.removeEventListener('narralume:open-tasks', onOpenTasks);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
    if (location.pathname === '/settings' || location.pathname === '/wall') {
      closeObjectInspector();
    }
  }, [location.pathname, closeObjectInspector]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const tok = sp.get('lan_token');
    if (!tok) return;
    narralumeApi
      .exchangeLanSession(tok)
      .then((res) => {
        sp.delete('lan_token');
        const nextUrl = `${window.location.pathname}${sp.toString() ? `?${sp.toString()}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);
        setLanAuthNeeded(false);
        setToast(`局域网设备已授权连接（${res.role === 'owner' ? '所有者控制' : '只读监看'}）`, 'success');
        narralumeApi.getLanSessionMe().then(setLanMe).catch(() => {});
        bootstrap();
      })
      .catch((err) => setToast(`局域网授权令牌无效或已过期：${formatApiError(err)}`, 'error'));
  }, [bootstrap, setToast]);

  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi
      .getHealth()
      .then((h) => {
        const lanObj = h?.lan_access as {
          urls?: string[];
          lan_enabled?: boolean;
          enabled?: boolean;
          bind_host?: string;
          bound_host?: string;
        } | undefined;
        if (Array.isArray(lanObj?.urls) && lanObj.urls.length > 0) setLanUrls(lanObj.urls);
        const resolvedLanEnabled = lanObj?.lan_enabled ?? lanObj?.enabled;
        if (typeof resolvedLanEnabled === 'boolean') setLanEnabled(resolvedLanEnabled);
        const resolvedBindHost = lanObj?.bind_host ?? lanObj?.bound_host;
        if (typeof resolvedBindHost === 'string') setLanBoundHost(resolvedBindHost);
      })
      .catch(() => {});
    narralumeApi
      .getLanSessionMe()
      .then((me) => setLanMe(me))
      .catch(() => setLanMe(null));
  }, [backendOnline]);

  useEffect(() => {
    if (!workspaceMenuOpen || !backendOnline) return;
    narralumeApi
      .getLanSessionMe()
      .then((me) => setLanMe(me))
      .catch(() => {});
    narralumeApi
      .listLanSessions()
      .then((res) => setLanSessions((res.items || []).filter((s) => !s.revoked)))
      .catch(() => {});
    narralumeApi
      .getSystemSecurity()
      .then((sec) => {
        if (typeof sec.lan_enabled === 'boolean') setLanEnabled(sec.lan_enabled);
        if (typeof sec.lan_session_required === 'boolean') setLanSessionRequired(sec.lan_session_required);
      })
      .catch(() => {});
  }, [workspaceMenuOpen, backendOnline]);

  const handleLogoutLanSession = async () => {
    if (!backendOnline || lanBusy) return;
    setLanBusy(true);
    try {
      await narralumeApi.logoutLanSession();
      setLanMe({ authenticated: false, role: 'anonymous', can_write: false });
      setWorkspaceMenuOpen(false);
      setLanAuthNeeded(true);
      setToast('已退出当前局域网设备会话', 'success');
    } catch (err) {
      setToast(`退出局域网会话失败：${formatApiError(err)}`, 'error');
    } finally {
      setLanBusy(false);
    }
  };

  const handleIssueLanLink = async (role: 'owner' | 'viewer') => {
    if (!backendOnline || lanBusy) return;
    setLanBusy(true);
    try {
      const created = await narralumeApi.createLanSession({
        label: role === 'owner' ? '局域网遥控端' : '副屏只读监看端',
        role,
        ttl_hours: 24,
      });
      const base = lanUrls[0] || window.location.origin;
      const pairUrl = `${base}/?lan_token=${encodeURIComponent(created.token)}`;
      navigator.clipboard?.writeText(pairUrl).catch(() => {});
      setToast(`已复制${role === 'owner' ? '控制' : '只读监看'}授权链接`, 'success');
      const list = await narralumeApi.listLanSessions().catch(() => ({ items: [] }));
      setLanSessions((list.items || []).filter((s) => !s.revoked));
    } catch (err) {
      setToast(`签发授权链接失败：${formatApiError(err)}`, 'error');
    } finally {
      setLanBusy(false);
    }
  };

  const handleToggleLanEnabled = async () => {
    if (!backendOnline || lanBusy) return;
    setLanBusy(true);
    try {
      const next = !lanEnabled;
      await narralumeApi.updateSystemSecurity({ lan_enabled: next });
      setLanEnabled(next);
      setToast(next ? '已开启局域网多端接入' : '已关闭局域网多端接入', 'success');
    } catch (err) {
      setToast(`更新局域网策略失败：${formatApiError(err)}`, 'error');
    } finally {
      setLanBusy(false);
    }
  };

  const handleToggleLanSessionRequired = async () => {
    if (!backendOnline || lanBusy) return;
    setLanBusy(true);
    try {
      const next = !lanSessionRequired;
      await narralumeApi.updateSystemSecurity({ lan_session_required: next });
      setLanSessionRequired(next);
      setToast(next ? '已开启局域网令牌保护' : '已切为私有内网免密直连', 'success');
    } catch (err) {
      setToast(`切换授权模式失败：${formatApiError(err)}`, 'error');
    } finally {
      setLanBusy(false);
    }
  };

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
    const durationMs = toastLevel === 'error' ? 10000 : toastLevel === 'warning' ? 6000 : 4000;
    const t = window.setTimeout(() => setToast(null), durationMs);
    return () => window.clearTimeout(t);
  }, [toastMessage, toastLevel, toastAction, setToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (e.key === 'Escape') {
        setAtlasOpen(false);
        setWorkspaceMenuOpen(false);
        setTasksOpen(false);
        setHistoryOpen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if (!isInput && e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        const modes: CreationMode[] = ['guided', 'assisted', 'manual', 'auto'];
        const nextMode = modes[Number(e.key) - 1];
        handleModeSwitch(nextMode);
        return;
      }
      if (!isInput && e.key === '?') {
        e.preventDefault();
        openCopilot('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentProjectId, navigate, setActiveMode, openCopilot]);

  useEffect(() => {
    if (!historyOpen || !backendOnline || !currentProjectId) return;
    narralumeApi.listRevisions(currentProjectId).then((res) => setServerRevisions(res.items ?? [])).catch(() => {});
    narralumeApi
      .getProjectLineage(currentProjectId)
      .then((lin) => setLineageSummary({ nodes: lin.nodes.length, edges: lin.edges.length, counts: lin.counts }))
      .catch(() => {});
  }, [historyOpen, backendOnline, currentProjectId]);

  useEffect(() => {
    if (!backendOnline) return;
    let active = true;
    let projectRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let jobsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let leaderHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let sseHydrated = false;
    const tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const LEASE_KEY = 'narralume_sse_leader_v1';
    const LEASE_TTL_MS = 10000;
    const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('narralume-sse-v1') : null;

    const loadJobs = (force = false) => {
      if (!active || (!force && typeof document !== 'undefined' && document.hidden)) return;
      narralumeApi
        .listJobs()
        .then((res) => {
          if (active) setLiveJobs((res.items ?? []).slice(0, 20));
        })
        .catch(() => {});
    };
    const scheduleJobsRefresh = () => {
      if (!active || jobsRefreshTimer) return;
      jobsRefreshTimer = setTimeout(() => {
        jobsRefreshTimer = null;
        loadJobs(true);
      }, 450);
    };
    const scheduleProjectSync = () => {
      if (!active || projectRefreshTimer) return;
      projectRefreshTimer = setTimeout(() => {
        projectRefreshTimer = null;
        if (!active) return;
        const curPid = useStudioStore.getState().activeProjectId;
        if (isBackendProjectId(curPid)) {
          void selectProject(curPid);
        }
        bumpStudioObjectsVersion();
      }, 350);
    };

    const handleRealtimeEvent = (evType: string, rawData?: string) => {
      if (!active) return;
      scheduleJobsRefresh();
      if (
        evType === 'job.committed' ||
        evType === 'project.updated' ||
        evType === 'reference_pack.created' ||
        evType === 'reference_pack.updated' ||
        evType === 'workflow.run.completed' ||
        (typeof rawData === 'string' && /(job\.committed|project\.updated|reference_pack\.created)/.test(rawData))
      ) {
        scheduleProjectSync();
      }
    };

    if (bc) {
      bc.onmessage = (ev: MessageEvent) => {
        const d = ev.data as { type?: string; evType?: string; rawData?: string; cursor?: number } | null;
        if (!d || d.type !== 'sse_event') return;
        if (typeof d.cursor === 'number' && d.cursor > sseCursorRef.current) {
          sseCursorRef.current = d.cursor;
        }
        handleRealtimeEvent(String(d.evType || 'message'), d.rawData);
      };
    }

    const tryAcquireLeader = (): boolean => {
      try {
        const now = Date.now();
        const raw = window.localStorage.getItem(LEASE_KEY);
        const parsed = raw ? (JSON.parse(raw) as { id?: string; exp?: number }) : null;
        if (!parsed || !parsed.exp || parsed.exp < now || parsed.id === tabId) {
          window.localStorage.setItem(LEASE_KEY, JSON.stringify({ id: tabId, exp: now + LEASE_TTL_MS }));
          return true;
        }
        return false;
      } catch {
        return true;
      }
    };
    const releaseLeader = () => {
      try {
        const raw = window.localStorage.getItem(LEASE_KEY);
        const parsed = raw ? (JSON.parse(raw) as { id?: string }) : null;
        if (parsed?.id === tabId) window.localStorage.removeItem(LEASE_KEY);
      } catch {
        // ignore
      }
    };

    loadJobs(true);
    const timer = window.setInterval(() => loadJobs(false), 15000);
    let es: EventSource | null = null;
    const closeSse = () => {
      if (es) {
        es.close();
        es = null;
      }
      sseHydrated = false;
      if (leaderHeartbeatTimer) {
        clearInterval(leaderHeartbeatTimer);
        leaderHeartbeatTimer = null;
      }
      releaseLeader();
    };
    const openSse = () => {
      if (!active || es || (typeof document !== 'undefined' && document.hidden)) return;
      if (!tryAcquireLeader()) return;
      try {
        sseHydrated = false;
        const cursorQ = sseCursorRef.current > 0 ? `?cursor=${sseCursorRef.current}` : '';
        const source = new EventSource(`/api/v1/events${cursorQ}`);
        leaderHeartbeatTimer = setInterval(() => {
          if (active && es && !(typeof document !== 'undefined' && document.hidden)) {
            tryAcquireLeader();
          }
        }, 4000);
        const onSseEvent = (ev: Event) => {
          const msg = ev as MessageEvent;
          const evId = Number(msg.lastEventId || 0);
          if (evId > 0) {
            if (evId <= sseCursorRef.current) return;
            sseCursorRef.current = evId;
          }
          // Skip historical replay burst before initial heartbeat so page load never triggers a 50-request storm
          if (!active || !sseHydrated) return;
          const rawData = typeof msg.data === 'string' ? msg.data : undefined;
          handleRealtimeEvent(ev.type, rawData);
          bc?.postMessage({ type: 'sse_event', evType: ev.type, rawData, cursor: sseCursorRef.current });
        };
        source.addEventListener('heartbeat', (ev: Event) => {
          sseHydrated = true;
          try {
            const parsed = JSON.parse((ev as MessageEvent).data || '{}') as { cursor?: number };
            if (typeof parsed.cursor === 'number' && parsed.cursor > sseCursorRef.current) {
              sseCursorRef.current = parsed.cursor;
            }
          } catch {
            // ignore
          }
        });
        source.onmessage = onSseEvent;
        for (const evName of [
          'job.created',
          'job.updated',
          'job.leased',
          'job.committed',
          'job.failed',
          'job.cancelled',
          'project.updated',
          'reference_pack.created',
          'reference_pack.updated',
          'workflow.run.started',
          'workflow.run.completed',
          'workflow.dag.progressed',
          'worker.registered',
        ]) {
          source.addEventListener(evName, onSseEvent);
        }
        es = source;
      } catch {
        releaseLeader();
      }
    };

    openSse();
    const onVis = () => {
      if (document.hidden) {
        closeSse();
      } else {
        loadJobs(true);
        openSse();
      }
    };
    const onPageHide = () => closeSse();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    return () => {
      active = false;
      window.clearInterval(timer);
      if (projectRefreshTimer) clearTimeout(projectRefreshTimer);
      if (jobsRefreshTimer) clearTimeout(jobsRefreshTimer);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      closeSse();
      bc?.close();
    };
  }, [backendOnline, selectProject, bumpStudioObjectsVersion]);

  useEffect(() => {
    if (!tasksOpen || !backendOnline) return;
    narralumeApi
      .listJobs()
      .then((res) => setLiveJobs((res.items ?? []).slice(0, 20)))
      .catch(() => {});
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
    if (backendOnline && isBackendProjectId(currentProjectId)) {
      const targetPid = currentProjectId;
      void narralumeApi
        .projectCommand(targetPid, {
          command: 'update_meta',
          payload: { active_mode: mode },
        })
        .then((res) => {
          if (res?.revision?.id) {
            useStudioStore.setState((s) => ({
              projects: s.projects.map((p) =>
                p.id === targetPid ? { ...p, active_mode: mode, current_revision: res.revision.id } : p,
              ),
            }));
          }
        })
        .catch(() => {});
    }
    navigate(`/projects/${currentProjectId}/${mode}`);
  };

  // ONLY 4 Natural Creative Spaces (Runway / Kling / CapCut standard — ZERO 9-icon sidebar bloat!)
  const leftRailNav = [
    {
      key: 'home',
      label: '创作',
      icon: Home,
      active: location.pathname === '/' || location.pathname === '/projects',
      run: () => navigate('/'),
    },
    {
      key: 'studio',
      label: '片场',
      icon: Clapperboard,
      active: isStudioRoute,
      run: () => navigate(`/projects/${currentProjectId}/${currentModeFromPath}`),
    },
    {
      key: 'objects',
      label: '资产',
      icon: Users,
      active: location.pathname === '/media',
      run: () => navigate('/media?tab=packs'),
    },
    {
      key: 'viral',
      label: '爆款',
      icon: Globe2,
      active: location.pathname === '/viral',
      run: () => navigate('/viral?view=adapt'),
    },
  ];

  const atlasGroups: Array<{
    group: string;
    items: Array<{ label: string; desc: string; keywords?: string; availKey?: string; icon: React.ComponentType<{ className?: string }>; run: () => void }>;
  }> = [
    {
      group: '围绕作品 · 拍片工作台',
      items: [
        { label: '引导制作', desc: '从一句话、剧本到分镜成片', keywords: '新手 引导 向导 剧本 分镜', availKey: 'always_ready', icon: Layers, run: () => handleModeSwitch('guided') },
        { label: 'AI 辅助导演', desc: '对话式共创、多 Take 对比与回滚', keywords: '导演 协作 对话 修改 take', availKey: 'always_ready', icon: Sparkles, run: () => handleModeSwitch('assisted') },
        { label: '专业多轨精剪', desc: '多轨时间线、调色、文字剪辑与剪映草稿', keywords: '剪辑 时间线 多轨 调色 字幕 粗剪', availKey: 'always_ready', icon: SlidersHorizontal, run: () => handleModeSwitch('manual') },
        { label: '全自动成片工厂', desc: '可视流水线、批量变体与随时接管', keywords: '自动 批量 工作流 流水线', availKey: 'always_ready', icon: Clapperboard, run: () => handleModeSwitch('auto') },
        { label: '独立全屏监看窗', desc: '无干扰副屏审看当前工程', keywords: '预览 全屏 审片', availKey: 'always_ready', icon: Monitor, run: () => navigate(`/preview/${currentProjectId}`) },
      ],
    },
    {
      group: '围绕人物 · 道具 · 场景',
      items: [
        { label: '角色 / 道具 / 场景参考库', desc: '锁脸一致性、服装、声线与表情管理', keywords: '角色 人物 道具 场景 锁脸 一致性', availKey: 'lora_or_ref_pack', icon: Users, run: () => navigate('/media?tab=packs') },
        { label: '数字人口播对口型', desc: '单张人像 + 文案/音频生成自然口播', keywords: '数字人 口播 对口型', availKey: 'video_generation', icon: Sparkles, run: () => openStudioTool('video', 'digital_human') },
        { label: '3D 导演运镜与白模预演', desc: '推拉摇移环绕机位预演与轨迹绑定', keywords: '运镜 3d 机位 镜头 预演', availKey: 'always_ready', icon: Camera, run: () => openStudioTool('camera') },
        { label: '全部音视频与图片素材库', desc: '语义检索、去重与点击即开操控台', keywords: '素材 上传 去重 资产库', availKey: 'always_ready', icon: FolderOpen, run: () => navigate('/media?tab=assets') },
      ],
    },
    {
      group: '围绕图 · 视频 · 声音精修',
      items: [
        { label: 'AI 生图 / 涂抹改图与换装', desc: '局部重绘、换装、扩图、高清放大', keywords: '生图 改图 换装 遮罩 重绘 扩图', availKey: 'image_generation', icon: ImageIcon, run: () => openStudioTool('image') },
        { label: '图片一键拆透明图层', desc: '单图拆 2–6 层透明 PNG 图层', keywords: '拆图层 图层 透明 png 抠图', availKey: 'image_generation', icon: Layers, run: () => openStudioTool('image', 'image_layers') },
        { label: 'AI 视频生成与局部精修', desc: '首尾帧、去物换字、续写与动作迁移', keywords: '视频 图生视频 续写 去物 动作迁移', availKey: 'video_generation', icon: Film, run: () => openStudioTool('video') },
        { label: '视频 4K 超分与 60fps 补帧', desc: '直传已有视频一键增强画质与帧率', keywords: '超分 补帧 60fps 4k', availKey: 'video_enhance', icon: Sparkles, run: () => openStudioTool('video', 'video_enhance') },
        { label: '配音 · 声音克隆 · 字幕降噪', desc: '情绪配音、克隆音色、口型与离线字幕', keywords: '配音 声音克隆 字幕 降噪 配乐 音效', availKey: 'audio_studio', icon: Mic, run: () => openStudioTool('audio') },
      ],
    },
    {
      group: '爆款复刻与工作室设置',
      items: [
        { label: '全球热点趋势雷达', desc: '按赛道追踪高播爆款选题并立项', keywords: '热点 趋势 爆款', availKey: 'always_ready', icon: Radar, run: () => navigate('/viral?view=radar') },
        { label: '双片逐镜拆解与元素替换', desc: '拆解节奏骨架、合规换主角/换商品', keywords: '拆解 拉片 复刻 替换', availKey: 'always_ready', icon: SplitSquareHorizontal, run: () => navigate('/viral?view=breakdown') },
        { label: '六轴深度原创改编与出海', desc: '世界观/角色/反转重建 + 多语量产', keywords: '出海 多语言 改编 变体', availKey: 'always_ready', icon: Globe2, run: () => navigate('/viral?view=adapt') },
        { label: '长视频智能切竖屏', desc: '挑高光、人物居中批量切 9:16 短视频', keywords: '长视频 切短 竖屏', availKey: 'always_ready', icon: Film, run: () => navigate('/viral?view=shorts') },
        { label: '工作室算力监控大屏', desc: '副屏监看 GPU 集群与全网播放', keywords: '监控 大屏 算力', availKey: 'always_ready', icon: Monitor, run: () => navigate('/wall') },
        { label: '30 岗位 AI 团队与算力设置', desc: '账号池轮切、模型热切、多卡配对与备份', keywords: 'ai 团队 模型 算力 gpu 设置', availKey: 'ai_brain', icon: Bot, run: () => navigate('/settings') },
      ],
    },
  ];

  const filteredAtlasGroups = atlasGroups
    .map((g) => ({
      ...g,
      items: g.items.filter((it) => {
        const q = atlasQuery.trim().toLowerCase();
        if (!q) return true;
        return `${it.label} ${it.desc} ${it.keywords || ''}`.toLowerCase().includes(q);
      }),
    }))
    .filter((g) => g.items.length > 0);

  const commandActions = [
    { label: '前往创作首页', hint: '创作', run: () => navigate('/') },
    { label: '角色 / 道具 / 场景参考库', hint: '资产', run: () => navigate('/media?tab=packs') },
    { label: '全部图片与音视频素材库', hint: '素材', run: () => navigate('/media?tab=assets') },
    { label: '管理全部作品与剧集', hint: '作品', run: () => navigate('/projects') },
    { label: '切换引导制作模式', hint: '片场', run: () => handleModeSwitch('guided') },
    { label: '切换 AI 辅助导演模式', hint: '片场', run: () => handleModeSwitch('assisted') },
    { label: '切换专业多轨精剪模式', hint: '片场', run: () => handleModeSwitch('manual') },
    { label: '切换全自动成片模式', hint: '片场', run: () => handleModeSwitch('auto') },
    { label: '打开 AI 创作工坊（生图/视频/配音/3D运镜）', hint: '创作', run: () => openStudioTool('image') },
    { label: '打开爆款复刻与原创改编', hint: '爆款', run: () => navigate('/viral?view=adapt') },
    { label: '打开长视频切竖屏', hint: '切片', run: () => navigate('/viral?view=shorts') },
    { label: '打开商业级多格式导出', hint: '导出', run: () => setExportOpen(true) },
    { label: '打开实时任务中心', hint: '任务', run: () => setTasksOpen(true) },
    { label: '打开工作室副屏大屏 (/wall)', hint: '大屏', run: () => navigate('/wall') },
    { label: '打开设置中心与算力管理', hint: '设置', run: () => navigate('/settings') },
    { label: '切换中英文界面 (ZH / EN)', hint: '语言', run: () => toggleLocale() },
    { label: '切换深浅主题外观', hint: '外观', run: () => toggleTheme() },
    ...projects.slice(0, 6).map((p) => ({
      label: `打开作品：${p.title}`,
      hint: '作品',
      run: () => navigate(`/projects/${p.id}/${p.active_mode || 'guided'}`),
    })),
  ].filter((a) => !cmdQuery.trim() || a.label.toLowerCase().includes(cmdQuery.trim().toLowerCase()));

  const activeJobCount = liveJobs.filter((j) => ['queued', 'running', 'leased'].includes(String(j.state))).length;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <a
        href="#narralume-main-content"
        data-testid="skip-to-main-link"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-2 focus:z-[999] focus:rounded-lg focus:bg-[var(--accent)] focus:px-3 focus:py-1.5 focus:text-xs focus:font-semibold focus:text-[var(--on-accent)]"
      >
        跳至主创作区
      </a>

      {/* Serene Minimal 48px Header: Brand Left · Optional Studio Switcher Center · Single Workspace Menu Right */}
      <header
        role="banner"
        aria-label="叙光顶栏导航"
        className="relative z-30 flex h-[48px] shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--header-bg)] px-4 text-[var(--text)] backdrop-blur-xl"
      >
        {/* Left: Single Brand Logo + (inside project only) Project Title */}
        <div className="flex min-w-0 shrink items-center gap-2.5">
          <button
            type="button"
            data-testid="brand-home-btn"
            onClick={() => navigate('/')}
            className="shrink-0 cursor-pointer text-left"
          >
            <BrandLogo inverted={false} />
          </button>
          {isStudioRoute && currentProject && (
            <>
              <span className="hidden h-3.5 w-px shrink-0 bg-[var(--border)] sm:inline-block" />
              <span
                className="hidden min-w-0 max-w-[180px] truncate text-[12.5px] font-medium text-[var(--muted)] sm:inline-block"
                title={currentProject.title}
              >
                {currentProject.title}
              </span>
            </>
          )}
        </div>

        {/* Center: ONLY inside an active project workspace (completely empty breathing space outside!) */}
        {isStudioRoute ? (
          <div
            role="tablist"
            aria-label="创作模式切换"
            className="flex max-w-[56vw] shrink-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-[var(--surface-raised)]/80 p-0.5 md:max-w-none md:overflow-visible"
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
                  className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    isAct
                      ? 'bg-[var(--surface)] text-[var(--text)] shadow-2xs'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex-1" />
        )}

        {/* Right: Zero Row of 8 Icons — ONLY Export (in workspace) + Single Clean Workspace Menu */}
        <div className="flex shrink-0 items-center gap-2">
          {isStudioRoute && currentProject && (
            <>
              <button
                type="button"
                data-testid="topbar-history-btn"
                onClick={() => {
                  setHistoryOpen((v) => !v);
                  setTasksOpen(false);
                  setAtlasOpen(false);
                }}
                title="版本历史与回滚"
                aria-label="版本历史"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--muted)] transition hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <History className="h-4 w-4" />
              </button>
              <button
                type="button"
                data-testid="topbar-export-btn"
                onClick={() => setExportOpen(true)}
                className="btn-iris flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-[12px] font-medium"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{tUi(locale, 'export_btn')}</span>
              </button>
            </>
          )}

          {/* Single Quiet Workspace Profile / Preferences Menu (Runway / ChatGPT / Figma Pattern) */}
          <StudioPopover
            open={workspaceMenuOpen}
            onOpenChange={setWorkspaceMenuOpen}
            align="end"
            side="bottom"
            contentClassName="w-[316px] p-3 space-y-3"
            testId="workspace-menu-popover"
            trigger={
              <button
                type="button"
                data-testid="workspace-menu-btn"
                title="工作台菜单（任务、外观、语言、快捷键、多端接入）"
                aria-label="工作台菜单"
                className="relative flex h-8 items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] pl-1.5 pr-3 text-[12px] font-medium text-[var(--text)] transition hover:border-[var(--border)]"
              >
                <span className="flex h-5.5 w-5.5 items-center justify-center rounded-full bg-[var(--accent)] text-[10.5px] font-semibold text-[var(--on-accent)]">
                  叙
                </span>
                <span className="hidden sm:inline">工作台</span>
                {activeJobCount > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--cinema-mark)] px-1 text-[9.5px] font-semibold text-white">
                    {activeJobCount}
                  </span>
                )}
              </button>
            }
          >
            {/* Quick Actions Row: Tasks / Command / Copilot / Full Atlas */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="topbar-tasks-btn"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  setTasksOpen((v) => !v);
                }}
                className="flex items-center justify-between rounded-xl bg-[var(--bg)] px-2.5 py-2 text-[12px] font-medium text-[var(--text)] transition hover:bg-[var(--surface-raised)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5 text-[var(--muted)]" />
                  <span>任务队列</span>
                </span>
                {activeJobCount > 0 && (
                  <span className="rounded-full bg-[var(--cinema-mark)] px-1.5 text-[10px] text-white">{activeJobCount}</span>
                )}
              </button>
              <button
                type="button"
                data-testid="topbar-command-btn"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  setCmdOpen(true);
                }}
                className="flex items-center justify-between rounded-xl bg-[var(--bg)] px-2.5 py-2 text-[12px] font-medium text-[var(--text)] transition hover:bg-[var(--surface-raised)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Command className="h-3.5 w-3.5 text-[var(--muted)]" />
                  <span>快速搜索</span>
                </span>
                <span className="text-[10px] text-[var(--muted-dim)]">⌘K</span>
              </button>
              <button
                type="button"
                data-testid="topbar-help-btn"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  openCopilot('');
                }}
                className="flex items-center gap-1.5 rounded-xl bg-[var(--bg)] px-2.5 py-2 text-[12px] font-medium text-[var(--text)] transition hover:bg-[var(--surface-raised)]"
              >
                <HelpCircle className="h-3.5 w-3.5 text-[var(--muted)]" />
                <span>AI 引导与快捷键</span>
              </button>
              <button
                type="button"
                data-testid="topbar-tools-launcher"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  setAtlasOpen(true);
                }}
                className="flex items-center gap-1.5 rounded-xl bg-[var(--bg)] px-2.5 py-2 text-[12px] font-medium text-[var(--text)] transition hover:bg-[var(--surface-raised)]"
              >
                <Wand2 className="h-3.5 w-3.5 text-[var(--muted)]" />
                <span>能力速查图谱</span>
              </button>
            </div>

            {/* Appearance · Language · Display Scale */}
            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--muted)]">外观与语言</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="theme-toggle"
                    onClick={toggleTheme}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text)] hover:bg-[var(--surface-raised)]"
                  >
                    {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                    <span>{theme === 'dark' ? '浅色画廊' : '深色暗房'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="locale-toggle"
                    onClick={toggleLocale}
                    className="rounded-lg bg-[var(--bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text)] hover:bg-[var(--surface-raised)]"
                  >
                    {locale === 'zh' ? '中' : 'EN'}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--muted)]">显示缩放</span>
                <div className="flex items-center gap-1">
                  {SCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setUiScale(opt.id)}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                        uiScale === opt.id
                          ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* AI Account + Monitor Wall + Settings */}
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[12px]">
              <div className="flex items-center gap-1.5">
                <AccountSwitcherPopover compact inverted={false} />
                <span className="text-[var(--muted)]">云端 AI 账号</span>
              </div>
              <button
                type="button"
                data-testid="rail-nav-wall"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  navigate('/wall');
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text)] hover:bg-[var(--surface-raised)]"
              >
                <Monitor className="h-3.5 w-3.5 text-[var(--muted)]" />
                <span>算力大屏</span>
              </button>
            </div>

            {/* Progressive Disclosure: LAN Multi-Device Access */}
            <details className="group/lan border-t border-[var(--border-subtle)] pt-2 text-[11.5px]">
              <summary className="flex cursor-pointer select-none list-none items-center justify-between text-[var(--muted)] hover:text-[var(--text)] [&::-webkit-details-marker]:hidden">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Smartphone className="h-3.5 w-3.5 text-[var(--success)]" />
                  <span>局域网手机 / iPad 多端访问</span>
                </span>
                <span className="text-[10.5px]">{lanBoundHost === '0.0.0.0' || lanBoundHost === '::' ? '已开放' : '仅本机'}</span>
              </summary>
              <div data-testid="lan-access-popover" className="mt-2 space-y-2">
                <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg)] px-2.5 py-1.5">
                  <span className="timecode truncate text-[11px] font-medium text-[var(--text)]">
                    {lanUrls[0] || (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8000')}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const u = lanUrls[0] || window.location.origin;
                      navigator.clipboard?.writeText(u).catch(() => {});
                      setToast(`已复制局域网地址：${u}`, 'success');
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>复制</span>
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    data-testid="lan-issue-owner-btn"
                    disabled={lanBusy}
                    onClick={() => handleIssueLanLink('owner')}
                    className="rounded-lg bg-[var(--bg)] py-1.5 text-[11px] font-medium hover:bg-[var(--surface-raised)]"
                  >
                    复制控制链接
                  </button>
                  <button
                    type="button"
                    data-testid="lan-issue-viewer-btn"
                    disabled={lanBusy}
                    onClick={() => handleIssueLanLink('viewer')}
                    className="rounded-lg bg-[var(--bg)] py-1.5 text-[11px] font-medium hover:bg-[var(--surface-raised)]"
                  >
                    复制监看链接
                  </button>
                </div>
                <div className="flex items-center justify-between text-[10.5px] text-[var(--muted)]">
                  <button
                    type="button"
                    data-testid="lan-session-required-toggle"
                    disabled={lanBusy}
                    onClick={handleToggleLanSessionRequired}
                    className="hover:text-[var(--text)] hover:underline"
                  >
                    {lanSessionRequired ? '切为内网免密' : '切回令牌保护'}
                  </button>
                  <button type="button" disabled={lanBusy} onClick={handleToggleLanEnabled} className="hover:text-[var(--text)] hover:underline">
                    {lanEnabled ? '已启用多端' : '启用局域网'}
                  </button>
                </div>
                {lanSessions.length > 0 && (
                  <div className="space-y-1">
                    {lanSessions.slice(0, 3).map((sess) => (
                      <div key={sess.id} className="flex items-center justify-between rounded bg-[var(--bg)] px-2 py-1 text-[10.5px]">
                        <span className="truncate">{sess.label}</span>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await narralumeApi.revokeLanSession(sess.id);
                              setLanSessions((prev) => prev.filter((x) => x.id !== sess.id));
                              setToast('已吊销会话', 'success');
                            } catch (err) {
                              setToast(`吊销失败：${formatApiError(err)}`, 'error');
                            }
                          }}
                          className="text-[var(--error)] hover:underline"
                        >
                          吊销
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </details>

            {lanMe?.authenticated && (lanMe.role === 'owner' || lanMe.role === 'viewer') && (
              <div className="border-t border-[var(--border-subtle)] pt-2">
                <button
                  type="button"
                  data-testid="lan-logout-btn"
                  disabled={lanBusy}
                  onClick={() => void handleLogoutLanSession()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 py-1.5 text-[11.5px] font-medium text-rose-600 transition hover:bg-rose-500/15 disabled:opacity-50 dark:text-rose-300"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>退出当前局域网会话（{lanMe.role === 'owner' ? '控制端' : '只读监看'}）</span>
                </button>
              </div>
            )}
          </StudioPopover>
        </div>
      </header>

      {/* Main Studio Row: Ultra-Minimal 4+1 Left Rail + Full-Bleed Canvas + Native Right Object Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside
          aria-label="工作室主导航"
          className="hidden w-[60px] shrink-0 flex-col items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--rail-bg)] py-3.5 md:flex"
        >
          <nav className="flex w-full flex-col items-center gap-1.5 px-1.5">
            {leftRailNav.map((item) => {
              const NavIcon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  data-testid={`rail-nav-${item.key}`}
                  onClick={item.run}
                  title={item.label}
                  className={`flex w-full flex-col items-center justify-center gap-1 rounded-xl py-2.5 text-[10.5px] font-medium transition ${
                    item.active
                      ? 'bg-[var(--surface)] text-[var(--text)] shadow-2xs ring-1 ring-[var(--border-subtle)]'
                      : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                  }`}
                >
                  <NavIcon className="h-[18px] w-[18px]" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Single Quiet Bottom Settings Anchor */}
          <div className="flex w-full flex-col items-center px-1.5 pt-2">
            <button
              type="button"
              data-testid="rail-nav-settings"
              onClick={() => navigate('/settings')}
              title="设置中心、AI 团队与算力"
              className={`flex w-full flex-col items-center justify-center gap-1 rounded-xl py-2 text-[10.5px] font-medium transition ${
                location.pathname === '/settings'
                  ? 'bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border-subtle)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
            >
              <Settings className="h-[17px] w-[17px]" />
              <span>设置</span>
            </button>
          </div>
        </aside>

        <main
          ref={mainRef}
          id="narralume-main-content"
          role="main"
          tabIndex={-1}
          className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        >
          {lanAuthNeeded && (
            <div
              data-testid="lan-auth-required-banner"
              className="mx-auto my-3 flex max-w-[1160px] flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[12.5px] shadow-sm"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-semibold text-[var(--text)]">当前局域网设备尚未完成主控授权</div>
                <div className="text-[11.5px] text-[var(--muted)]">
                  请在主控浏览器右上角「工作台」→「局域网多端访问」复制控制链接并打开，或粘贴令牌到右侧解锁。
                </div>
              </div>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const raw = lanTokenInput.trim();
                  if (!raw || lanBusy) return;
                  let tok = raw;
                  try {
                    if (raw.includes('lan_token=')) {
                      const u = new URL(raw.startsWith('http') ? raw : `http://local/?${raw.split('?')[1] || raw}`);
                      tok = u.searchParams.get('lan_token') || raw;
                    }
                  } catch {
                    // raw token
                  }
                  setLanBusy(true);
                  try {
                    const res = await narralumeApi.exchangeLanSession(tok);
                    setLanAuthNeeded(false);
                    setLanTokenInput('');
                    setToast(`局域网设备已授权连接（${res.role === 'owner' ? '所有者控制' : '只读监看'}）`, 'success');
                    bootstrap();
                    window.location.reload();
                  } catch (err) {
                    setToast(`授权失败：${formatApiError(err)}`, 'error');
                  } finally {
                    setLanBusy(false);
                  }
                }}
              >
                <input
                  type="text"
                  data-testid="lan-token-paste-input"
                  value={lanTokenInput}
                  onChange={(e) => setLanTokenInput(e.target.value)}
                  placeholder="粘贴主控授权链接或令牌…"
                  className="w-60 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                />
                <button
                  type="submit"
                  data-testid="lan-token-unlock-btn"
                  disabled={lanBusy || !lanTokenInput.trim()}
                  className="btn-iris rounded-full px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
                >
                  {lanBusy ? '授权中…' : '立即解锁'}
                </button>
              </form>
            </div>
          )}

          <div className="relative z-[1] min-h-full pb-16 md:pb-0">{children}</div>

          {/* Collapsible Live Task Queue Drawer */}
          {tasksOpen && (
            <aside
              data-testid="collapsible-task-drawer"
              className="fixed bottom-4 right-4 top-[58px] z-40 flex w-[352px] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-2xl"
            >
              <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex items-center gap-2 text-[14px] font-semibold">
                  <Activity className="h-4 w-4 text-[var(--accent)]" />
                  <span>{tUi(locale, 'task_center')}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {backendOnline && (
                    <button
                      type="button"
                      onClick={() =>
                        narralumeApi
                          .listJobs()
                          .then((r) => setLiveJobs((r.items ?? []).slice(0, 20)))
                          .catch((err) => setToast(`刷新失败：${formatApiError(err)}`, 'error'))
                      }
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
                  <p className="py-6 text-center text-[var(--muted)]">主控端未连接。</p>
                ) : liveJobs.length === 0 ? (
                  <p className="py-6 text-center text-[var(--muted)]">当前无排队或进行中的任务。</p>
                ) : (
                  liveJobs.map((job) => {
                    const jid = String(job.id);
                    const state = String(job.state || 'queued');
                    const pct = typeof job.progress === 'number' ? Math.round(job.progress * 100) : null;
                    return (
                      <div key={jid} className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-[var(--text)]">
                            {JOB_KIND_ZH[String(job.kind)] || String(job.kind)}
                          </span>
                          <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--accent)]">
                            {JOB_STATE_ZH[state] || state}
                            {pct !== null ? ` · ${pct}%` : ''}
                          </span>
                        </div>
                        {job.wait_reason ? (
                          <div className="text-[11px] leading-relaxed text-[var(--muted)]">
                            {formatFriendlyJobError(String(job.wait_reason))}
                          </div>
                        ) : null}
                        <div className="flex items-center justify-end gap-1.5 pt-1">
                          {['queued', 'running', 'leased', 'WAITING_DEVICE'].includes(state) && (
                            <button
                              type="button"
                              onClick={() =>
                                narralumeApi
                                  .cancelJob(jid)
                                  .then(() => {
                                    setToast('已取消任务', 'success');
                                    return narralumeApi.listJobs();
                                  })
                                  .then((r) => setLiveJobs((r.items ?? []).slice(0, 20)))
                                  .catch((err) => setToast(`取消失败：${formatApiError(err)}`, 'error'))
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
                                    setToast('已重新入队', 'success');
                                    return narralumeApi.listJobs();
                                  })
                                  .then((r) => setLiveJobs((r.items ?? []).slice(0, 20)))
                                  .catch((err) => setToast(`重试失败：${formatApiError(err)}`, 'error'))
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
            <aside className="fixed bottom-4 right-4 top-[58px] z-40 flex w-[332px] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-2xl">
              <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex items-center gap-2 text-[14px] font-semibold">
                  <History className="h-4 w-4 text-[var(--accent)]" />
                  <span>{tUi(locale, 'history_title')}</span>
                </div>
                <button type="button" onClick={() => setHistoryOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto text-[12px]">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--accent-soft)] p-3">
                  <div className="font-medium text-[var(--text)]">当前版本</div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                    {currentProject.title} · 共 {(currentProject.shots ?? []).length} 镜
                  </div>
                  {lineageSummary && (
                    <div className="mt-1 text-[10.5px] text-[var(--muted)]">
                      血缘谱系：{lineageSummary.nodes} 节点 / {lineageSummary.edges} 依赖
                    </div>
                  )}
                </div>
                {compareInfo && (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[11.5px]">{compareInfo}</div>
                )}
                {historyItems.map((h, i) => (
                  <div key={`${h.revision}-${i}`} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--text)]">{h.label}</div>
                      <div className="timecode text-[10.5px] text-[var(--muted-dim)]">{h.ts}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => rollbackProjectRevision(currentProject.id, h.revision)}
                      className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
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
                        <div className="truncate font-medium text-[var(--text)]">{rev.command}</div>
                        <div className="timecode text-[10.5px] text-[var(--muted-dim)]">{rev.created_at.slice(11, 19)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => rollbackProjectRevision(currentProject.id, rev.id)}
                        className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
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
                              await bootstrap();
                              await selectProject(np.id);
                              setToast(`已另存为独立新作品《${np.title}》`, 'success');
                              navigate(`/projects/${np.id}/assisted`);
                            } catch (err) {
                              setToast(`另存失败：${formatApiError(err)}`, 'error');
                            }
                          }}
                          className="hover:text-[var(--text)]"
                        >
                          另存为新作品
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
                            className="hover:text-[var(--text)]"
                          >
                            与最新版对比
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </aside>
          )}
        </main>

        {/* Native Right-Docked Unified Object Contextual Inspector */}
        <StudioObjectInspector overlayMode={isStudioRoute} />
      </div>

      {currentProject && (
        <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={currentProject} />
      )}

      <MediaCreationDrawer
        open={studioDrawerOpen}
        onOpenChange={(v) => {
          if (!v) closeStudioDrawer();
        }}
        projectId={currentProjectId}
        activeShot={
          isStudioRoute
            ? currentProject?.shots?.find((s) => s.id === (studioDrawerContext?.shotId || activeShotId)) ||
              currentProject?.shots?.[0]
            : undefined
        }
        initialTab={studioDrawerTab}
        onCameraApplied={(cam) => {
          const targetShotId = studioDrawerContext?.shotId || activeShotId;
          const targetShot = currentProject?.shots?.find((s) => s.id === targetShotId) || currentProject?.shots?.[0];
          if (currentProject && targetShot) {
            void updateShot(currentProject.id, targetShot.id, {
              camera: { ...(targetShot.camera || {}), ...cam },
            });
          }
        }}
      />

      <StudioCopilotPanel />

      {/* Object-Oriented Capability Atlas Dialog */}
      <Dialog.Root open={atlasOpen} onOpenChange={setAtlasOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs" />
          <Dialog.Content
            data-testid="tools-launcher-popover"
            className="fixed left-1/2 top-[10%] z-50 w-[min(940px,calc(100vw-28px))] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl outline-none"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
              <Dialog.Title className="text-[14px] font-semibold">全站能力速查图谱</Dialog.Title>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
                  <input
                    type="search"
                    value={atlasQuery}
                    onChange={(e) => setAtlasQuery(e.target.value)}
                    placeholder="按对象或功能搜索…"
                    className="w-[210px] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] py-1 pl-8 pr-3 text-[12px] text-[var(--text)]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setAtlasOpen(false)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="grid max-h-[70vh] grid-cols-1 gap-5 overflow-y-auto p-5 sm:grid-cols-2 lg:grid-cols-4">
              {filteredAtlasGroups.map((grp) => (
                <div key={grp.group} className="space-y-1.5">
                  <div className="eyebrow-label px-2 pb-1">{grp.group}</div>
                  {grp.items.map((tool) => {
                    const TIcon = tool.icon;
                    return (
                      <button
                        key={tool.label}
                        type="button"
                        onClick={() => {
                          setAtlasOpen(false);
                          setAtlasQuery('');
                          tool.run();
                        }}
                        className="group flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-[var(--surface-raised)]"
                      >
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)] text-[var(--muted)] group-hover:bg-[var(--accent)] group-hover:text-[var(--on-accent)]">
                          <TIcon className="h-3.5 w-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate text-[12.5px] font-medium text-[var(--text)]">{tool.label}</span>
                            {tool.availKey && liveAvailability[tool.availKey] && (
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  liveAvailability[tool.availKey].ready ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'
                                }`}
                              />
                            )}
                          </div>
                          <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--muted)]">{tool.desc}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Global Command Palette (Ctrl+K) */}
      <Dialog.Root open={cmdOpen} onOpenChange={setCmdOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs" />
          <Dialog.Content
            data-testid="command-palette-modal"
            className="fixed left-1/2 top-[16%] z-50 w-[92vw] max-w-[520px] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl outline-none"
          >
            <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
              <Search className="h-4 w-4 text-[var(--muted)]" />
              <input
                autoFocus
                type="text"
                value={cmdQuery}
                onChange={(e) => setCmdQuery(e.target.value)}
                placeholder="搜索命令、作品、角色或工具…"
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
                  className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13px] text-[var(--text)] hover:bg-[var(--surface-raised)]"
                >
                  <span>{act.label}</span>
                  <span className="rounded-md bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">{act.hint}</span>
                </button>
              ))}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Portal Top-Center Toast */}
      {typeof document !== 'undefined' &&
        toastMessage &&
        createPortal(
          <div
            role={toastLevel === 'error' ? 'alert' : 'status'}
            aria-live={toastLevel === 'error' ? 'assertive' : 'polite'}
            data-testid="studio-toast"
            data-toast-level={toastLevel}
            className={`pointer-events-auto fixed left-1/2 top-14 z-[120] flex w-fit max-w-[min(520px,calc(100vw-32px))] -translate-x-1/2 items-start gap-2.5 rounded-xl px-4 py-2.5 text-[12.5px] text-[var(--text)] shadow-2xl backdrop-blur-xl ${
              toastLevel === 'error'
                ? 'border border-rose-500/80 bg-[var(--surface)]/98'
                : toastLevel === 'warning'
                  ? 'border border-[var(--cinema-mark)]/70 bg-[var(--surface)]/98'
                  : toastLevel === 'success'
                    ? 'border border-emerald-500/60 bg-[var(--surface)]/98'
                    : 'border border-[var(--border)] bg-[var(--surface)]/98'
            }`}
          >
            <span className="mt-0.5 shrink-0">
              {toastLevel === 'error' ? (
                <AlertTriangle className="h-4 w-4 text-rose-500" />
              ) : toastLevel === 'warning' ? (
                <AlertCircle className="h-4 w-4 text-[var(--cinema-mark)]" />
              ) : toastLevel === 'success' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              ) : (
                <Info className="h-4 w-4 text-[var(--accent)]" />
              )}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="break-words leading-relaxed">{toastMessage}</div>
              {(toastLevel === 'error' || toastAction) && (
                <button
                  type="button"
                  onClick={() => {
                    const targetRoute = toastAction?.route || '/settings';
                    setToast(null);
                    navigate(targetRoute);
                  }}
                  className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  {toastAction?.label || '查看/诊断'}
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setToast(null)}
              className="mt-0.5 shrink-0 rounded p-0.5 text-[var(--muted)] hover:text-[var(--text)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>,
          document.body,
        )}

      {/* Mobile Bottom Touch Bar (< 768px) */}
      <nav
        aria-label="移动端主导航"
        className="safe-pb fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-[var(--border-subtle)] bg-[var(--header-bg)] px-2 pt-1.5 backdrop-blur-xl md:hidden"
      >
        {[
          { key: 'm-home', label: '创作', icon: Home, active: location.pathname === '/', run: () => navigate('/') },
          { key: 'm-studio', label: '片场', icon: Clapperboard, active: isStudioRoute, run: () => navigate(`/projects/${currentProjectId}/${currentModeFromPath}`) },
          { key: 'm-objects', label: '资产', icon: Users, active: location.pathname === '/media', run: () => navigate('/media?tab=packs') },
          { key: 'm-viral', label: '爆款', icon: Globe2, active: location.pathname === '/viral', run: () => navigate('/viral?view=adapt') },
          { key: 'm-settings', label: '设置', icon: Settings, active: location.pathname === '/settings', run: () => navigate('/settings') },
        ].map((item) => {
          const MIcon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              onClick={item.run}
              className={`flex min-w-[54px] flex-col items-center gap-0.5 rounded-xl px-2 py-1 text-[10px] font-medium ${
                item.active ? 'text-[var(--text)]' : 'text-[var(--muted)]'
              }`}
            >
              <MIcon className="h-4.5 w-4.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bot,
  Camera,
  Check,
  CheckCircle2,
  Clapperboard,
  Command,
  Copy,
  Cpu,
  Film,
  FolderOpen,
  Globe,
  Globe2,
  Grip,
  HelpCircle,
  History,
  Home,
  Image as ImageIcon,
  Info,
  Layers,
  LayoutGrid,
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
  Wand2,
  X,
  XCircle,
} from 'lucide-react';

import { AccountSwitcherPopover } from './AccountSwitcherPopover';
import { AmbientCinemaBackdrop } from './AmbientCinemaBackdrop';
import { BrandLogo } from './BrandLogo';
import { ExportModal } from './ExportModal';
import { MediaCreationDrawer } from './MediaCreationDrawer';
import { StudioCopilotPanel } from './StudioCopilotPanel';
import { formatApiError, narralumeApi } from '@/lib/api';
import { tUi } from '@/lib/i18n';
import { useStudioStore } from '@/store/useStudioStore';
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
    activeShotId,
    setActiveMode,
    studioDrawerOpen,
    studioDrawerTab,
    studioDrawerContext,
    openStudioDrawer,
    closeStudioDrawer,
    openCopilot,
    liveAvailability,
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
  const [toolsPopoverOpen, setToolsPopoverOpen] = useState(false);
  const [atlasQuery, setAtlasQuery] = useState('');
  const [lanPopoverOpen, setLanPopoverOpen] = useState(false);
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [lanEnabled, setLanEnabled] = useState<boolean>(false);
  const [lanSessionRequired, setLanSessionRequired] = useState<boolean>(true);
  const [lanBoundHost, setLanBoundHost] = useState<string>('127.0.0.1');
  const [lanSessions, setLanSessions] = useState<Array<{ id: string; label: string; role: string; expires_at: string }>>([]);
  const [lanBusy, setLanBusy] = useState(false);
  const [lanAuthNeeded, setLanAuthNeeded] = useState(false);
  const [lanTokenInput, setLanTokenInput] = useState('');
  const [cmdQuery, setCmdQuery] = useState('');
  const [liveJobs, setLiveJobs] = useState<Array<Record<string, unknown>>>([]);
  const [serverRevisions, setServerRevisions] = useState<Array<{ id: string; command: string; created_at: string }>>([]);
  const [lineageSummary, setLineageSummary] = useState<{ nodes: number; edges: number; counts?: Record<string, number> } | null>(null);
  const [compareInfo, setCompareInfo] = useState<string | null>(null);
  const [mainScrolled, setMainScrolled] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);
  const sseCursorRef = useRef<number>(0);

  const openStudioTool = (tab: 'image' | 'video' | 'audio' | 'camera' = 'image', subMode?: string) => {
    openStudioDrawer(tab, subMode ? { subMode } : null);
    setToolsPopoverOpen(false);
  };

  useEffect(() => {
    const onOpenStudio = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: 'image' | 'video' | 'audio' | 'camera' }>).detail;
      openStudioTool(detail?.tab || 'image');
    };
    const onOpenAtlas = () => {
      setToolsPopoverOpen(true);
      setLanPopoverOpen(false);
    };
    const onOpenCopilot = (ev: Event) => {
      const detail = (ev as CustomEvent<{ query?: string }>).detail;
      openCopilot(detail?.query || '');
    };
    const onLanAuthRequired = () => {
      setLanAuthNeeded(true);
    };
    const onOpenTasks = () => {
      setTasksOpen(true);
      setHistoryOpen(false);
      setToolsPopoverOpen(false);
      setLanPopoverOpen(false);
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
    setMainScrolled(false);
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [location.pathname]);

  // Auto-exchange ?lan_token= on remote LAN devices into secure HttpOnly session cookie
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
        setToast(`局域网设备已授权连接（权限：${res.role === 'owner' ? '所有者控制' : '只读监看'}）`);
        bootstrap();
      })
      .catch((err) => {
        setToast(`局域网授权令牌无效或已过期：${formatApiError(err)}`);
      });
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
  }, [backendOnline]);

  useEffect(() => {
    if (!lanPopoverOpen || !backendOnline) return;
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
  }, [lanPopoverOpen, backendOnline]);

  const handleIssueLanLink = async (role: 'owner' | 'viewer') => {
    if (!backendOnline || lanBusy) return;
    setLanBusy(true);
    try {
      const created = await narralumeApi.createLanSession({
        label: role === 'owner' ? '局域网遥控端 (iPad/手机)' : '副屏只读监看端',
        role,
        ttl_hours: 24,
      });
      const base = lanUrls[0] || window.location.origin;
      const pairUrl = `${base}/?lan_token=${encodeURIComponent(created.token)}`;
      navigator.clipboard?.writeText(pairUrl).catch(() => {});
      setToast(`已签发${role === 'owner' ? '所有者控制' : '只读监看'}授权链接并复制到剪贴板（24小时有效）`);
      const list = await narralumeApi.listLanSessions().catch(() => ({ items: [] }));
      setLanSessions((list.items || []).filter((s) => !s.revoked));
    } catch (err) {
      setToast(`签发授权链接失败：${formatApiError(err)}`);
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
      setToast(
        next
          ? '已开启局域网多端接入策略（若当前仅监听 127.0.0.1，请重启主控生效）'
          : '已关闭局域网多端接入策略（重启主控后仅本机可访问）',
      );
    } catch (err) {
      setToast(`更新局域网策略失败：${formatApiError(err)}`);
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
      setToast(
        next
          ? '已开启局域网令牌保护：远端设备需凭一次性授权链接访问'
          : '已切换为私有局域网免令牌直连：同网段电脑 / iPad / 手机打开地址即可直接使用',
      );
    } catch (err) {
      setToast(`切换局域网授权模式失败：${formatApiError(err)}`);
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

  // Global keyboard shortcuts: Ctrl+K Command Palette & ? Shortcuts Help (A01-10, A21-12/21, A29-10)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (e.key === 'Escape') {
        setToolsPopoverOpen(false);
        setLanPopoverOpen(false);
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
        setActiveMode(nextMode);
        navigate(`/projects/${currentProjectId}/${nextMode}`);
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
    narralumeApi
      .listRevisions(currentProjectId)
      .then((res) => setServerRevisions(res.items ?? []))
      .catch(() => {});
    narralumeApi
      .getProjectLineage(currentProjectId)
      .then((lin) => setLineageSummary({ nodes: lin.nodes.length, edges: lin.edges.length, counts: lin.counts }))
      .catch(() => {});
  }, [historyOpen, backendOnline, currentProjectId]);

  // Poll real live task queue so topbar badge is always truthful even before opening drawer
  useEffect(() => {
    if (!backendOnline) return;
    let active = true;
    const loadJobs = (force = false) => {
      if (!force && typeof document !== 'undefined' && document.hidden) return;
      narralumeApi
        .listJobs()
        .then((res) => {
          if (active) setLiveJobs((res.items ?? []).slice(0, 20));
        })
        .catch(() => {});
    };
    loadJobs(true);
    const timer = window.setInterval(() => loadJobs(false), tasksOpen ? 4000 : 15000);
    const onVis = () => {
      if (!document.hidden) loadJobs(true);
    };
    document.addEventListener('visibilitychange', onVis);
    let es: EventSource | null = null;
    if (tasksOpen) {
      try {
        const cursorQ = sseCursorRef.current > 0 ? `?cursor=${sseCursorRef.current}` : '';
        es = new EventSource(`/api/v1/events${cursorQ}`);
        const onSseEvent = (ev: Event) => {
          const msg = ev as MessageEvent;
          const evId = Number(msg.lastEventId || 0);
          if (evId > 0) {
            if (evId <= sseCursorRef.current) return;
            sseCursorRef.current = evId;
          }
          if (active) loadJobs(true);
        };
        es.addEventListener('heartbeat', (ev: Event) => {
          try {
            const parsed = JSON.parse((ev as MessageEvent).data || '{}') as { cursor?: number };
            if (typeof parsed.cursor === 'number' && parsed.cursor > sseCursorRef.current) {
              sseCursorRef.current = parsed.cursor;
            }
          } catch {
            // ignore malformed heartbeat
          }
        });
        es.onmessage = onSseEvent;
        for (const evName of [
          'job.created',
          'job.updated',
          'job.leased',
          'job.committed',
          'job.failed',
          'job.cancelled',
          'workflow.run.started',
          'workflow.run.completed',
          'workflow.dag.progressed',
          'workflow.shot.qc_retry',
          'workflow.shot.promoted_upscale',
          'workflow.shot.lipsync_dispatched',
          'worker.registered',
        ]) {
          es.addEventListener(evName, onSseEvent);
        }
      } catch {
        // fallback polling active
      }
    }
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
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

  const searchTab = new URLSearchParams(location.search).get('tab') || '';

  const isHomeRoute = location.pathname === '/';
  const heroOverlayMode = isHomeRoute && !mainScrolled;

  // Airy 6-item editorial top spatial links (localized via tUi)
  const spatialNav = [
    { key: 'home', label: tUi(locale, 'nav_home'), active: isHomeRoute, run: () => navigate('/') },
    {
      key: 'studio',
      label: tUi(locale, 'nav_studio'),
      active: isStudioRoute,
      run: () => navigate(`/projects/${currentProjectId}/${currentModeFromPath}`),
    },
    { key: 'projects', label: tUi(locale, 'nav_projects'), active: location.pathname === '/projects', run: () => navigate('/projects') },
    { key: 'viral', label: tUi(locale, 'nav_viral'), active: location.pathname === '/viral', run: () => navigate('/viral') },
    { key: 'media', label: tUi(locale, 'nav_media_global'), active: location.pathname === '/media', run: () => navigate('/media?tab=assets') },
    { key: 'wall', label: tUi(locale, 'nav_wall'), active: location.pathname === '/wall', run: () => navigate('/wall') },
  ];

  // Categorized Full-Studio Interactive Atlas: EVERY feature with plain-language keywords + live availability
  const atlasGroups: Array<{
    group: string;
    items: Array<{ label: string; desc: string; keywords?: string; availKey?: string; icon: React.ComponentType<{ className?: string }>; run: () => void }>;
  }> = [
    {
      group: '影视制片工作台（4 大模式）',
      items: [
        { label: '引导制作', desc: '新手首选 · 5 步从一句话到成片', keywords: '新手 引导 向导 剧本 分镜', availKey: 'always_ready', icon: Layers, run: () => handleModeSwitch('guided') },
        { label: 'AI 辅助导演', desc: '边聊边拍 · 多版对比 · 差异回滚', keywords: '导演 协作 对话 换装 修改 take', availKey: 'always_ready', icon: Sparkles, run: () => handleModeSwitch('assisted') },
        { label: '专业多轨精剪', desc: '六轨时间线调色 · 配音字幕 · 品牌包装', keywords: '剪辑 时间线 多轨 调色 lut 转场 字幕', availKey: 'always_ready', icon: SlidersHorizontal, run: () => handleModeSwitch('manual') },
        { label: '全自动生产', desc: '透明可视流水线 · 批量变体 · 随时接管', keywords: '自动 批量 工作流 流水线 节点 排产', availKey: 'always_ready', icon: Clapperboard, run: () => handleModeSwitch('auto') },
        { label: '独立全屏监看窗', desc: '无干扰副屏审看当前工程成片', keywords: '预览 全屏 审片 监看', availKey: 'always_ready', icon: Monitor, run: () => navigate(`/preview/${currentProjectId}`) },
      ],
    },
    {
      group: '视觉 · 声音 · 角色独立工坊',
      items: [
        { label: 'AI 生图 / 局部改图与换装', desc: '涂抹重绘 · 服装换装 · 扩图 · 去物', keywords: '生图 改图 换装 衣服 遮罩 局部重绘 去物 背景 扩图 超分', availKey: 'image_generation', icon: ImageIcon, run: () => openStudioTool('image') },
        { label: 'AI 视频生成与局部精修', desc: '首尾帧 · 音画同出 · 去物换字 · 动作迁移', keywords: '视频 图生视频 续写 延长 换字 动作迁移 首尾帧', availKey: 'video_generation', icon: Film, run: () => openStudioTool('video') },
        { label: '视频 4K 超分与 60fps 补帧', desc: '直接上传已有视频变高清或补成流畅 60 帧（无需首尾帧）', keywords: '视频超分 超分 放大 变清晰 补帧 60fps 4k 画质增强', availKey: 'video_enhance', icon: Sparkles, run: () => openStudioTool('video', 'video_enhance') },
        { label: '配音 · 声音克隆 · 口型同步', desc: '多角色情绪配音 · 口型对齐 · 降噪转字幕', keywords: '声音 配音 声音克隆 克隆 口型 口型同步 字幕 转字幕 降噪 人声分离 配乐 音效 tts asr', availKey: 'audio_studio', icon: Mic, run: () => openStudioTool('audio') },
        { label: '3D 导演运镜与景别', desc: '推拉摇移环绕动态预演与焦距控制', keywords: '运镜 3d 机位 镜头 推镜 拉镜 环绕 构图', availKey: 'always_ready', icon: Camera, run: () => openStudioTool('camera') },
        { label: '虚拟演员与参考资产包', desc: '跨镜头锁脸、服装、商品与场景一致', keywords: '角色 人物 演员 锁脸 一致性 参考包 lora', availKey: 'lora_or_ref_pack', icon: Wand2, run: () => navigate('/media?tab=packs') },
        { label: '本地素材库与去重', desc: '统一管理图片/视频/音频，右键直达精修', keywords: '素材 上传 去重 资产库', availKey: 'always_ready', icon: FolderOpen, run: () => navigate('/media?tab=assets') },
      ],
    },
    {
      group: '爆款出海与全网监察',
      items: [
        { label: '全球热点趋势雷达', desc: '追踪各国爆款选题风向并一键立项', keywords: '热点 趋势 选题 爆款', availKey: 'always_ready', icon: Radar, run: () => navigate('/viral?view=radar') },
        { label: '双片逐镜拆解（拉片）', desc: '拆解节奏钩子、镜头节拍与对白结构', keywords: '拆解 拉片 复刻 节奏 钩子', availKey: 'always_ready', icon: SplitSquareHorizontal, run: () => navigate('/viral?view=breakdown') },
        { label: '跨市场多语量产', desc: '原创本土化改编 · 英/日/西多语批量变体', keywords: '出海 多语言 英语 日语 本土化 批量 变体', availKey: 'always_ready', icon: Globe2, run: () => navigate('/viral?view=adapt') },
        { label: '全网浏览量与完播率监察', desc: 'YouTube/抖音/TikTok 播放增速预警与回流', keywords: '监测 监察 播放量 观看率 完播率 回流', availKey: 'always_ready', icon: Activity, run: () => navigate('/viral?view=monitor') },
        { label: '工作室副屏大屏', desc: '独立副屏实时监看全网播放与 GPU 算力', keywords: '大屏 副屏 监控墙', availKey: 'always_ready', icon: Monitor, run: () => navigate('/wall') },
      ],
    },
    {
      group: 'AI 助手 · 算力 · 系统设置',
      items: [
        { label: 'AI 引导与能力搜索助手', desc: '用大白话提问，查本机可用状态并直达操作', keywords: '帮助 指南 新手 怎么用 不会 助手', availKey: 'always_ready', icon: HelpCircle, run: () => openCopilot('') },
        { label: '30 岗位 AI 专家团队', desc: '多账号自动轮切与自定义专家提示词', keywords: 'ai 团队 账号 订阅 编剧 轮切', availKey: 'ai_brain', icon: Bot, run: () => navigate('/settings?tab=ai') },
        { label: '开放模型与能力组合', desc: 'MiniMax H3 / Wan / 超分 / 语音自由热切', keywords: '模型 引擎 minimax wan 切换', availKey: 'always_ready', icon: Cpu, run: () => navigate('/settings?tab=models') },
        { label: '本地多卡 GPU 集群', desc: '显存监控 · 6 卡配对扩容 · 夜间排产', keywords: '算力 gpu 显卡 集群 配对 夜间', availKey: 'cluster_6gpu', icon: Cpu, run: () => navigate('/settings?tab=cluster') },
        { label: '画质皮肤与备份维护', desc: '画廊纸白/暗房 · 局域网安全 · 备份恢复', keywords: '皮肤 主题 备份 诊断 局域网', availKey: 'always_ready', icon: Settings, run: () => navigate('/settings?tab=general') },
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
    { label: '打开爆款拆解与批量复创工坊', hint: '爆款', run: () => navigate('/viral?view=breakdown') },
    { label: '打开全网发布浏览量与完播率监察', hint: '监察', run: () => navigate('/viral?view=monitor') },
    { label: '打开专业工作室副屏大屏模式 (/wall)', hint: '大屏', run: () => navigate('/wall') },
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

  // Context-aware zero-friction production journey status for studio routes
  const projShots = currentProject?.shots ?? [];
  const generatedShotsCount = projShots.filter((s) => Boolean(s.preview_url)).length;
  const timelineClipsCount = (currentProject?.timeline_data?.tracks ?? []).reduce(
    (sum, t) => sum + (t.clips?.length ?? 0),
    0,
  );
  const journeySteps = [
    {
      num: 1,
      label: '剧本分镜',
      done: projShots.length > 0,
      meta: projShots.length > 0 ? `${projShots.length} 镜` : '待拆镜',
      active: currentModeFromPath === 'guided',
      run: () => handleModeSwitch('guided'),
    },
    {
      num: 2,
      label: 'AI 导演与画面',
      done: generatedShotsCount > 0,
      meta: generatedShotsCount > 0 ? `${generatedShotsCount}/${projShots.length} 已出片` : '待生成',
      active: currentModeFromPath === 'assisted' || currentModeFromPath === 'auto',
      run: () => handleModeSwitch(generatedShotsCount === 0 ? 'auto' : 'assisted'),
    },
    {
      num: 3,
      label: '多轨精剪配音',
      done: generatedShotsCount > 0 && timelineClipsCount > 0,
      meta: generatedShotsCount > 0 ? `${timelineClipsCount} 片段` : '待生成入轨',
      active: currentModeFromPath === 'manual',
      run: () => handleModeSwitch('manual'),
    },
    {
      num: 4,
      label: '高清成片交付',
      done: currentProject?.status === 'completed',
      meta: currentProject?.status === 'completed' ? '已完成' : '导出',
      active: exportOpen,
      run: () => setExportOpen(true),
    },
  ];
  const nextNaturalAction =
    projShots.length === 0
      ? { label: '下一步：生成剧本与分镜', run: () => handleModeSwitch('guided') }
      : generatedShotsCount === 0
        ? { label: '下一步：一键生成镜头画面', run: () => handleModeSwitch('auto') }
        : currentModeFromPath !== 'manual'
          ? { label: '下一步：进入多轨精剪与配音', run: () => handleModeSwitch('manual') }
          : { label: '下一步：一键导出高清成片', run: () => setExportOpen(true) };

  return (
    <div className="relative flex h-screen w-full flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <a
        href="#narralume-main-content"
        data-testid="skip-to-main-link"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-2 focus:z-[999] focus:rounded-lg focus:bg-[var(--accent)] focus:px-3 focus:py-1.5 focus:text-xs focus:font-semibold focus:text-[var(--on-accent)]"
      >
        跳至主创作区
      </a>

      {/* Zero-Chrome Floating Cinema Header (3 Calm Anchors · Zero Left Sidebar Wall · Zero Top Button Spam) */}
      <header
        role="banner"
        aria-label="叙光顶栏导航"
        className={`z-30 flex h-[54px] shrink-0 items-center justify-between gap-2 px-3.5 transition-all duration-300 md:px-5 ${
          heroOverlayMode
            ? 'fixed inset-x-0 top-0 border-b border-white/10 bg-black/22 text-white backdrop-blur-md'
            : isHomeRoute
              ? 'fixed inset-x-0 top-0 border-b border-[var(--border-subtle)] bg-[var(--header-bg)] text-[var(--text)] backdrop-blur-xl'
              : 'relative border-b border-[var(--border-subtle)] bg-[var(--header-bg)] text-[var(--text)] backdrop-blur-xl'
        }`}
      >
        {/* Anchor 1 · Single Clean Cinema Brand */}
        <div className="flex min-w-0 shrink items-center gap-2">
          <button type="button" data-testid="brand-home-btn" onClick={() => navigate('/')} className="shrink-0 cursor-pointer text-left">
            <BrandLogo inverted={heroOverlayMode} />
          </button>
          {isStudioRoute && currentProject && (
            <>
              <span className="hidden h-3.5 w-px shrink-0 bg-[var(--border)] lg:inline-block" />
              <span
                className="hidden min-w-0 max-w-[110px] truncate text-[12px] font-medium text-[var(--text)] lg:inline-block xl:max-w-[152px]"
                title={currentProject.title}
              >
                {currentProject.title}
              </span>
            </>
          )}
        </div>

        {/* Anchor 2 · Airy Editorial Spatial Nav (or 4-Mode Studio Pill inside Workspace) */}
        {isStudioRoute ? (
          <div
            role="tablist"
            aria-label="创作模式切换"
            className="flex max-w-[56vw] shrink-0 items-center gap-0.5 overflow-x-auto rounded-full border border-[var(--border-subtle)] bg-[var(--surface)]/90 p-0.5 shadow-2xs md:max-w-none md:overflow-visible"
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
                  className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-[11.5px] font-medium xl:gap-1.5 xl:px-2.5 xl:text-[12px] ${
                    isAct
                      ? 'btn-iris'
                      : 'text-[var(--muted)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <nav aria-label="主空间导航" className="hidden items-center gap-7 md:flex">
            {spatialNav.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={item.run}
                className={`relative py-1 text-[13px] tracking-[0.02em] transition-colors ${
                  heroOverlayMode
                    ? item.active
                      ? 'font-semibold text-white'
                      : 'text-white/70 hover:text-white'
                    : item.active
                      ? 'font-semibold text-[var(--text)]'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                <span>{item.label}</span>
                {item.active && (
                  <span
                    aria-hidden="true"
                    className={`absolute inset-x-0 -bottom-[17px] h-[1.5px] rounded-full ${
                      heroOverlayMode ? 'bg-white' : 'bg-[var(--accent)]'
                    }`}
                  />
                )}
              </button>
            ))}
          </nav>
        )}

        {/* Anchor 3 · Full-Studio Atlas Trigger + Single Quiet Unified Glass Utility Capsule */}
        <div className="flex shrink-0 items-center gap-1.5">
          {isStudioRoute && currentProject && (
            <>
              <button
                type="button"
                data-testid="topbar-history-btn"
                onClick={() => {
                  setHistoryOpen((v) => !v);
                  setTasksOpen(false);
                  setToolsPopoverOpen(false);
                  setLanPopoverOpen(false);
                }}
                title="查看版本历史与一键回滚"
                aria-label="版本历史"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text)]/80 transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <History className="h-4 w-4" />
              </button>
              <button
                type="button"
                data-testid="topbar-export-btn"
                onClick={() => setExportOpen(true)}
                className="btn-iris flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-medium"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{tUi(locale, 'export_btn')}</span>
              </button>
            </>
          )}

          {/* Interactive Full-Studio Feature Atlas Trigger (1-Click Access to ALL 20 Capabilities) */}
          <div className="relative">
            <button
              type="button"
              data-testid="topbar-tools-launcher"
              onClick={() => {
                setToolsPopoverOpen((v) => !v);
                setLanPopoverOpen(false);
                setTasksOpen(false);
                setHistoryOpen(false);
              }}
              title="展开全部 20 项专业工坊与设置全景"
              aria-label="全部功能全景"
              className={`flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-all ${
                heroOverlayMode
                  ? toolsPopoverOpen
                    ? 'border-white/50 bg-white text-[#121211]'
                    : 'border-white/18 bg-white/10 text-white/92 backdrop-blur-md hover:border-white/40 hover:bg-white/18'
                  : toolsPopoverOpen
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                    : 'border-[var(--border)] bg-[var(--surface)]/85 text-[var(--text)] hover:border-[var(--accent)]'
              }`}
            >
              <Grip className="h-3.5 w-3.5" />
              <span className="hidden whitespace-nowrap sm:inline">全部功能</span>
            </button>
          </div>

          {/* Single Quiet Unified Studio Utility Capsule (replaces 9 separate noisy topbar buttons) */}
          <div
            className={`flex items-center gap-0.5 rounded-full border p-0.5 backdrop-blur-md transition-colors ${
              heroOverlayMode
                ? 'border-white/16 bg-black/32'
                : 'border-[var(--border-subtle)] bg-[var(--surface)]/85'
            }`}
          >
            {/* LAN Multi-Device Popover */}
            <div className="relative">
              <button
                type="button"
                data-testid="topbar-lan-btn"
                onClick={() => {
                  setLanPopoverOpen((v) => !v);
                  setToolsPopoverOpen(false);
                  setTasksOpen(false);
                  setHistoryOpen(false);
                }}
                title="局域网手机 / iPad / 电脑多端控制地址"
                aria-label="局域网多端访问"
                className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                  heroOverlayMode
                    ? lanPopoverOpen
                      ? 'bg-white/22 text-white'
                      : 'text-white/75 hover:bg-white/14 hover:text-white'
                    : lanPopoverOpen
                      ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                      : 'text-[var(--text)]/80 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="hidden sm:block">
              <AccountSwitcherPopover compact inverted={heroOverlayMode} />
            </div>

            <button
              type="button"
              data-testid="topbar-command-btn"
              onClick={() => setCmdOpen(true)}
              title="快捷命令面板 (Ctrl+K)"
              aria-label="快捷命令面板"
              className={`hidden h-7 w-7 items-center justify-center rounded-full transition-colors sm:flex ${
                heroOverlayMode
                  ? 'text-white/80 hover:bg-white/14 hover:text-white'
                  : 'text-[var(--text)]/80 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
            >
              <Command className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              data-testid="locale-toggle"
              onClick={toggleLocale}
              title={locale === 'zh' ? 'Switch to English UI' : '切换中文界面'}
              aria-label="切换中英文界面"
              className={`flex h-7 items-center justify-center rounded-full px-2 text-[11px] font-medium transition-colors ${
                heroOverlayMode
                  ? 'text-white/80 hover:bg-white/14 hover:text-white'
                  : 'text-[var(--text)]/80 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
            >
              <span>{locale === 'zh' ? '中' : 'EN'}</span>
            </button>

            <button
              type="button"
              data-testid="theme-toggle"
              onClick={toggleTheme}
              title={theme === 'dark' ? '切换画廊纸白模式' : '切换电影暗房模式'}
              aria-label="切换深浅主题"
              className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                heroOverlayMode
                  ? 'text-white/80 hover:bg-white/14 hover:text-white'
                  : 'text-[var(--text)]/80 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              data-testid="topbar-tasks-btn"
              onClick={() => {
                setTasksOpen((v) => !v);
                setHistoryOpen(false);
                setToolsPopoverOpen(false);
                setLanPopoverOpen(false);
              }}
              title={tUi(locale, 'task_center')}
              aria-label="任务中心"
              className={`relative flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                heroOverlayMode
                  ? tasksOpen
                    ? 'bg-white/22 text-white'
                    : 'text-white/80 hover:bg-white/14 hover:text-white'
                  : tasksOpen
                    ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                    : 'text-[var(--text)]/80 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              {activeJobCount > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--cinema-mark)] px-1 text-[9px] font-semibold text-white">
                  {activeJobCount}
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="topbar-help-btn"
              onClick={() => openCopilot('')}
              title="AI 引导助手、能力搜索与快捷键 (?)"
              aria-label="AI 引导与帮助"
              className={`hidden h-7 w-7 items-center justify-center rounded-full transition-colors sm:flex ${
                heroOverlayMode
                  ? 'text-white/80 hover:bg-white/14 hover:text-white'
                  : 'text-[var(--text)]/80 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => navigate('/settings')}
              title="工作室设置与算力管理"
              aria-label="工作室设置"
              className={`hidden h-7 w-7 items-center justify-center rounded-full transition-colors sm:flex ${
                heroOverlayMode
                  ? 'text-white/80 hover:bg-white/14 hover:text-white'
                  : location.pathname === '/settings'
                    ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                    : 'text-[var(--text)]/80 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Top-Level Popovers rendered OUTSIDE <header> so header backdrop-blur NEVER traps fixed click-outside backdrops */}
      {toolsPopoverOpen && (
        <>
          <div className="fixed inset-x-0 bottom-0 top-[54px] z-40 bg-black/45 backdrop-blur-xs" onClick={() => setToolsPopoverOpen(false)} />
          <div
            data-testid="tools-launcher-popover"
            className="fixed left-1/2 top-[62px] z-50 w-[min(980px,calc(100vw-28px))] -translate-x-1/2 overflow-hidden rounded-[22px] border border-[var(--border)] bg-[var(--surface)] text-left text-[var(--text)] shadow-[var(--shadow-float)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="h-2 w-2 rounded-full bg-[var(--cinema-mark)]" />
                <span className="text-[13px] font-semibold tracking-wide text-[var(--text)]">
                  叙光全功能交互图谱
                </span>
                <span className="hidden text-[11.5px] text-[var(--muted)] sm:inline">
                  全部制片工坊、爆款出海、浏览量监察、AI 团队与算力均在此一键直达
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
                  <input
                    type="search"
                    value={atlasQuery}
                    onChange={(e) => setAtlasQuery(e.target.value)}
                    placeholder="快速筛选任意功能…"
                    className="w-[180px] rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] py-1 pl-8 pr-3 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)] sm:w-[220px]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setToolsPopoverOpen(false)}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid max-h-[72vh] grid-cols-1 gap-5 overflow-y-auto p-5 sm:grid-cols-2 lg:grid-cols-4">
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
                          setToolsPopoverOpen(false);
                          setAtlasQuery('');
                          tool.run();
                        }}
                        className="group flex w-full items-start gap-2.5 rounded-xl border border-transparent px-2.5 py-2 text-left transition-all hover:border-[var(--border-subtle)] hover:bg-[var(--surface-raised)]"
                      >
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)] text-[var(--muted)] ring-1 ring-[var(--border-subtle)] transition-colors group-hover:bg-[var(--accent)] group-hover:text-[var(--on-accent)] group-hover:ring-transparent">
                          <TIcon className="h-3.5 w-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate text-[12.5px] font-semibold text-[var(--text)]">{tool.label}</span>
                            {tool.availKey && liveAvailability[tool.availKey] && (
                              <span
                                title={liveAvailability[tool.availKey].detail}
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

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg)]/70 px-5 py-2.5 text-[11.5px] text-[var(--muted)]">
              <div className="flex items-center gap-2">
                <Smartphone className="h-3.5 w-3.5 text-[var(--success)]" />
                <span>局域网 iPad / 手机遥控地址：</span>
                <span className="timecode font-semibold text-[var(--text)]">
                  {lanUrls[0] || (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8000')}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const u = lanUrls[0] || window.location.origin;
                    navigator.clipboard?.writeText(u).catch(() => {});
                    setToast(`已复制局域网地址：${u}`);
                  }}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] text-[var(--text)] hover:border-[var(--accent)]"
                >
                  复制
                </button>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setToolsPopoverOpen(false);
                    setCmdOpen(true);
                  }}
                  className="hover:text-[var(--text)]"
                >
                  快捷命令 ⌘K
                </button>
                <span>·</span>
                <button
                  type="button"
                  onClick={() => {
                    setToolsPopoverOpen(false);
                    navigate('/projects');
                  }}
                  className="hover:text-[var(--text)]"
                >
                  管理全部工程 ({projects.length})
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {lanPopoverOpen && (
        <>
          <div className="fixed inset-x-0 bottom-0 top-[54px] z-40" onClick={() => setLanPopoverOpen(false)} />
          <div
            data-testid="lan-access-popover"
            className="fixed right-4 top-[62px] z-50 w-[332px] max-w-[calc(100vw-24px)] space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left text-[var(--text)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-[var(--success)]" />
                <span className="text-[12.5px] font-semibold text-[var(--text)]">局域网多端遥控（iPad / 手机 / 电脑）</span>
              </div>
              <button type="button" onClick={() => setLanPopoverOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2 text-[11.5px]">
              <div>
                <div className="font-medium text-[var(--text)]">
                  监听状态：{lanBoundHost === '0.0.0.0' || lanBoundHost === '::' ? `已开放局域网 (${lanBoundHost})` : `仅本机回环 (${lanBoundHost || '127.0.0.1'})`}
                </div>
                <div className="text-[10.5px] text-[var(--muted)]">
                  远端设备需凭下方签发的一次性授权链接登录，防止未授权操控
                </div>
              </div>
              <button
                type="button"
                disabled={lanBusy}
                onClick={handleToggleLanEnabled}
                className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                  lanEnabled
                    ? 'border-[var(--success)]/50 bg-[var(--success)]/10 text-[var(--success)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'
                }`}
              >
                {lanEnabled ? '已启用' : '启用局域网'}
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2 text-[11.5px]">
              <div>
                <div className="font-medium text-[var(--text)]">
                  访问方式：{lanSessionRequired ? '需一次性授权链接（默认安全）' : '私有内网免令牌直连'}
                </div>
                <div className="text-[10.5px] text-[var(--muted)]">
                  {lanSessionRequired ? '适合多人/公共网络，防止局域网陌生人误操作' : '适合工作室封闭内网，所有电脑/iPad 打开网址即用'}
                </div>
              </div>
              <button
                type="button"
                data-testid="lan-session-required-toggle"
                disabled={lanBusy}
                onClick={handleToggleLanSessionRequired}
                className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                  !lanSessionRequired
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'
                }`}
              >
                {lanSessionRequired ? '切为免密直连' : '切回令牌保护'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="lan-issue-owner-btn"
                disabled={lanBusy}
                onClick={() => handleIssueLanLink('owner')}
                className="btn-iris rounded-xl px-2.5 py-1.5 text-[11px] font-medium"
              >
                复制所有者遥控链接
              </button>
              <button
                type="button"
                data-testid="lan-issue-viewer-btn"
                disabled={lanBusy}
                onClick={() => handleIssueLanLink('viewer')}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                复制只读监看链接
              </button>
            </div>
            <div className="space-y-1.5">
              {(lanUrls.length > 0 ? lanUrls : [typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8000']).map((url) => (
                <div key={url} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2">
                  <span className="timecode truncate text-[12px] font-semibold text-[var(--text)]">{url}</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(url).catch(() => {});
                      setToast(`已复制局域网访问地址：${url}`);
                    }}
                    className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] ring-1 ring-[var(--border)] hover:ring-[var(--accent)]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>复制</span>
                  </button>
                </div>
              ))}
            </div>
            {lanSessions.length > 0 && (
              <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
                <div className="text-[11px] font-medium text-[var(--muted)]">已授权远端会话 ({lanSessions.length})</div>
                <div className="max-h-[110px] space-y-1 overflow-y-auto">
                  {lanSessions.map((sess) => (
                    <div key={sess.id} className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg)]/80 px-2.5 py-1 text-[11px]">
                      <span className="truncate text-[var(--text)]">
                        {sess.label} · {sess.role === 'owner' ? '所有者' : '只读'}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await narralumeApi.revokeLanSession(sess.id);
                            setLanSessions((prev) => prev.filter((x) => x.id !== sess.id));
                            setToast('已吊销该局域网设备会话');
                          } catch (err) {
                            setToast(`吊销失败：${formatApiError(err)}`);
                          }
                        }}
                        className="shrink-0 text-[var(--error)] hover:underline"
                      >
                        吊销
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="rounded-xl bg-[var(--surface-raised)]/80 px-3 py-2 text-[11px] text-[var(--muted)]">
              若手机/iPad 首次无法打开，请在本机 Windows 防火墙放行 TCP 8000 端口（或将网络设为「专用网络」）。
            </div>
          </div>
        </>
      )}

      {/* Edge-to-Edge Full-Width Viewport (Zero Left Sidebar Wall!) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main
          ref={mainRef}
          id="narralume-main-content"
          role="main"
          tabIndex={-1}
          onScroll={(e) => {
            if (isHomeRoute) {
              setMainScrolled(e.currentTarget.scrollTop > 360);
            }
          }}
          className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        >
          {location.pathname !== '/' && <AmbientCinemaBackdrop variant="subtle" />}
          {lanAuthNeeded && (
            <div
              data-testid="lan-auth-required-banner"
              className="mx-auto my-3 flex max-w-[1160px] flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent)]/50 bg-[var(--surface)] px-4 py-3 text-[12.5px] shadow-sm"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-semibold text-[var(--text)]">当前局域网设备尚未完成主控授权（已拦下数据接口）</div>
                <div className="text-[11.5px] text-[var(--muted)]">
                  请在主控电脑浏览器右上角点击「局域网多端遥控」→「复制所有者遥控链接」并在此浏览器打开，或直接把完整链接/授权码粘贴到右侧立即解锁。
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
                    // use raw token
                  }
                  setLanBusy(true);
                  try {
                    const res = await narralumeApi.exchangeLanSession(tok);
                    setLanAuthNeeded(false);
                    setLanTokenInput('');
                    setToast(`局域网设备已授权连接（权限：${res.role === 'owner' ? '所有者控制' : '只读监看'}）`);
                    bootstrap();
                    window.location.reload();
                  } catch (err) {
                    setToast(`授权失败：${formatApiError(err)}`);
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
          {isStudioRoute && currentProject && (
            <div
              data-testid="studio-journey-rail"
              className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--header-bg)] px-4 py-1.5 backdrop-blur-xl md:px-5"
            >
              <div className="flex items-center gap-1 overflow-x-auto py-0.5 text-[11.5px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {journeySteps.map((st, idx) => (
                  <React.Fragment key={st.num}>
                    <button
                      type="button"
                      onClick={st.run}
                      className={`flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 transition-colors ${
                        st.active
                          ? 'bg-[var(--accent-soft)] font-semibold text-[var(--text)]'
                          : st.done
                            ? 'text-[var(--text)] hover:bg-[var(--surface-raised)]'
                            : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                      }`}
                    >
                      <span
                        className={`flex h-4 w-4 items-center justify-center rounded-full text-[9.5px] font-semibold ${
                          st.done
                            ? 'bg-[var(--success)] text-white'
                            : st.active
                              ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                              : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                        }`}
                      >
                        {st.done ? <Check className="h-2.5 w-2.5" /> : st.num}
                      </span>
                      <span className="whitespace-nowrap">{st.label}</span>
                      <span className="hidden text-[10px] text-[var(--muted-dim)] xl:inline">· {st.meta}</span>
                    </button>
                    {idx < journeySteps.length - 1 && (
                      <span className="text-[10px] text-[var(--border)]">/</span>
                    )}
                  </React.Fragment>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openStudioTool('image')}
                  className="hidden items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)]/80 px-2.5 py-0.5 text-[11px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] md:flex"
                >
                  <ImageIcon className="h-3 w-3" />
                  <span>生图/改图</span>
                </button>
                <button
                  type="button"
                  onClick={() => openStudioTool('audio')}
                  className="hidden items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)]/80 px-2.5 py-0.5 text-[11px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] md:flex"
                >
                  <Mic className="h-3 w-3" />
                  <span>配音/口型</span>
                </button>
                <button
                  type="button"
                  onClick={() => openStudioTool('camera')}
                  className="hidden items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)]/80 px-2.5 py-0.5 text-[11px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] md:flex"
                >
                  <Camera className="h-3 w-3" />
                  <span>3D 运镜</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/media?tab=packs')}
                  className="hidden items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)]/80 px-2.5 py-0.5 text-[11px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] xl:flex"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>参考包</span>
                </button>
                <button
                  type="button"
                  data-testid="studio-next-step-btn"
                  onClick={nextNaturalAction.run}
                  className="btn-iris flex items-center gap-1.5 rounded-full px-3 py-0.5 text-[11.5px] font-medium"
                >
                  <span className="whitespace-nowrap">{nextNaturalAction.label}</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
          <div className="relative z-[1] min-h-full pb-16 md:pb-0">{children}</div>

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
                      onClick={() =>
                        narralumeApi
                          .listJobs()
                          .then((r) => setLiveJobs((r.items ?? []).slice(0, 20)))
                          .catch((err) => setToast(`刷新任务队列失败：${formatApiError(err)}`, 'error'))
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
                          <span className="truncate font-medium text-[var(--text)]">
                            {JOB_KIND_ZH[String(job.kind)] || String(job.kind)}
                          </span>
                          <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--accent)]">
                            {JOB_STATE_ZH[state] || state}
                            {pct !== null ? ` · ${pct}%` : ''}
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
                                    setToast('已取消任务并通知算力机清理资源', 'success');
                                    return narralumeApi.listJobs();
                                  })
                                  .then((r) => setLiveJobs((r.items ?? []).slice(0, 20)))
                                  .catch((err) => setToast(`取消任务失败：${formatApiError(err)}`, 'error'))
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
                                    setToast('已重新入队执行', 'success');
                                    return narralumeApi.listJobs();
                                  })
                                  .then((r) => setLiveJobs((r.items ?? []).slice(0, 20)))
                                  .catch((err) => setToast(`重试任务失败：${formatApiError(err)}`, 'error'))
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
                              setToast(`另存失败：${formatApiError(err)}`);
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
              const targetShot = currentProject?.shots?.find((s) => s.id === activeShotId) || currentProject?.shots?.[0];
              if (currentProject && targetShot) {
                void updateShot(currentProject.id, targetShot.id, {
                  camera: { ...(targetShot.camera || {}), ...cam },
                });
              }
            }}
          />

          <StudioCopilotPanel />

          {/* Global Command Palette (Ctrl+K) (A21-12) */}
          <Dialog.Root open={cmdOpen} onOpenChange={setCmdOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs" />
              <Dialog.Content
                data-testid="command-palette-modal"
                className="fixed left-1/2 top-[16%] z-50 w-[92vw] max-w-[540px] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl outline-none focus:outline-none"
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

          {typeof document !== 'undefined' &&
            toastMessage &&
            createPortal(
              <div
                role={toastLevel === 'error' ? 'alert' : 'status'}
                aria-live={toastLevel === 'error' ? 'assertive' : 'polite'}
                data-testid="studio-toast"
                data-toast-level={toastLevel}
                className={`pointer-events-auto fixed bottom-6 right-6 z-[120] flex w-fit max-w-[min(460px,calc(100vw-32px))] items-start gap-2.5 rounded-2xl px-4 py-3 text-[12.5px] text-[var(--text)] shadow-2xl backdrop-blur-xl transition-all ${
                  toastLevel === 'error'
                    ? 'border-2 border-rose-600/80 bg-[var(--surface)]/98 ring-1 ring-rose-500/20 dark:border-rose-500/80'
                    : toastLevel === 'warning'
                      ? 'border border-[var(--cinema-mark)]/70 bg-[var(--surface)]/98 ring-1 ring-[var(--cinema-mark)]/18'
                      : toastLevel === 'success'
                        ? 'border border-emerald-500/65 bg-[var(--surface)]/98 ring-1 ring-emerald-500/15'
                        : 'border border-[var(--border)] bg-[var(--surface)]/98'
                }`}
              >
                <span className="mt-0.5 shrink-0">
                  {toastLevel === 'error' ? (
                    <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                  ) : toastLevel === 'warning' ? (
                    <AlertCircle className="h-4 w-4 text-[var(--cinema-mark)]" />
                  ) : toastLevel === 'success' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Info className="h-4 w-4 text-[var(--accent)]" />
                  )}
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="break-words leading-relaxed">{toastMessage}</div>
                  {(toastLevel === 'error' || toastAction) && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          const targetRoute = toastAction?.route || '/settings';
                          setToast(null);
                          navigate(targetRoute);
                        }}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                          toastLevel === 'error'
                            ? 'border border-rose-500/55 bg-rose-500/10 text-rose-700 hover:bg-rose-500/20 dark:text-rose-200'
                            : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                        }`}
                      >
                        {toastAction?.label || '查看/诊断'}
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="关闭提示"
                  onClick={() => setToast(null)}
                  className="mt-0.5 shrink-0 rounded-full p-0.5 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>,
              document.body,
            )}
        </main>
      </div>

      {/* Mobile / Phone Bottom Touch Navigation Bar (< 768px for iPhone / Android LAN Control) */}
      <nav
        aria-label="移动端主导航"
        className="safe-pb fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-[var(--border-subtle)] bg-[var(--header-bg)] px-2 pt-1.5 backdrop-blur-xl md:hidden"
      >
        {[
          { key: 'm-home', label: '首页', icon: Home, active: location.pathname === '/', run: () => navigate('/') },
          { key: 'm-studio', label: '工作台', icon: LayoutGrid, active: isStudioRoute, run: () => navigate(`/projects/${currentProjectId}/${currentModeFromPath}`) },
          { key: 'm-tools', label: '工坊', icon: Wand2, active: studioDrawerOpen, run: () => openStudioTool('image') },
          { key: 'm-viral', label: '爆款', icon: Globe2, active: location.pathname === '/viral', run: () => navigate('/viral?view=adapt') },
          { key: 'm-settings', label: '设置', icon: Settings, active: location.pathname === '/settings', run: () => navigate('/settings') },
        ].map((item) => {
          const MIcon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              onClick={item.run}
              className={`flex min-w-[56px] flex-col items-center gap-0.5 rounded-xl px-2 py-1 text-[10px] font-medium transition ${
                item.active ? 'text-[var(--text)]' : 'text-[var(--muted)]'
              }`}
            >
              <MIcon className={`h-4.5 w-4.5 ${item.active ? 'scale-105' : ''}`} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};

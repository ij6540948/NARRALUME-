import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {
  ArrowRight,
  AtSign,
  BookOpen,
  Camera,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  GitCompareArrows,
  GripVertical,
  History,
  Image as ImageIcon,
  Lock,
  Maximize2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  User,
  UserCheck,
  Volume2,
  VolumeX,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';

import { AiProcessVisibilityPanel } from '@/components/AiProcessVisibilityPanel';
import { AppShell } from '@/components/AppShell';
import { AssetMentionInput } from '@/components/AssetMentionInput';
import { BeforeAfterCompare } from '@/components/BeforeAfterCompare';
import { FlowingNMark } from '@/components/BrandLogo';
import { ContextualActionBar } from '@/components/ContextualActionBar';
import { LiveExecutionDock } from '@/components/LiveExecutionDock';
import { LiveSamplingOverlay } from '@/components/LiveSamplingOverlay';
import { MediaPreview } from '@/components/MediaPreview';
import { StudioDropdownMenu, StudioSlider } from '@/components/StudioControls';
import { VoiceDictationButton } from '@/components/VoiceDictationButton';
import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';
import { useLiveJobPreview } from '@/hooks/useLiveJobPreview';
import { formatApiError, narralumeApi } from '@/lib/api';
import { formatShortDuration } from '@/lib/nleCore';
import { isBackendProjectId, useStudioStore, type StudioObjectPackData } from '@/store/useStudioStore';
import type { DirectorMessage, RealTakeItem, ShotItem } from '@/lib/types';

interface TakeCandidate {
  id: string;
  label: string;
  note: string;
  preview_url: string;
  mime?: string | null;
}

interface CharacterBibleItem {
  id: string;
  name: string;
  role: string;
  appearance: string;
  costume: string;
  voice: string;
  expression?: string;
  packType?: 'character' | 'scene' | 'product' | 'style';
  rawPack?: StudioObjectPackData;
}

const VOICE_PRESET_LABELS: Record<string, string> = {
  cool_female: '清冷女声',
  warm_narrator: '温柔旁白',
  steady_male: '沉稳男声',
  youth_bright: '少年清亮',
  noir_deep: '低沉悬疑',
  anchor_clear: '清晰口播',
};

const DEFAULT_CHARACTERS: CharacterBibleItem[] = [];

function sanitizeDirectorText(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/[\[【]\s*锁定[：:][^\]】]*[\]】]\s*/g, '')
    .replace(
      /[（(]?\s*(?:shot_id|asset_id|project_id|plan_id|take_id|session_id|id)\s*[：:=]?\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*[)）]?/gi,
      '',
    )
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/[（(]\s*[)）]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([，。！？；、])/g, '$1')
    .trim();
}

function extractAssetIdFromPreviewUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const m = url.match(/\/api\/v1\/assets\/([^/?#]+)/i);
  if (!m || !m[1]) return undefined;
  try {
    return decodeURIComponent(m[1]).trim() || undefined;
  } catch {
    return m[1].trim() || undefined;
  }
}

function isMediaUrlVideo(url?: string | null, mime?: string | null): boolean {
  const m = (mime || '').toLowerCase().trim();
  if (m.startsWith('video/')) return true;
  if (m.startsWith('image/')) return false;
  const u = (url || '').trim();
  if (/\.(mp4|mov|webm|mkv|avi|m4v)(\?.*)?$/i.test(u)) return true;
  if (/\.(png|jpe?g|webp|gif|bmp|avif|svg)(\?.*)?$/i.test(u)) return false;
  return false;
}

const DraggableAssistedShotCard: React.FC<{
  shot: ShotItem;
  idx: number;
  active: boolean;
  isSampling: boolean;
  onSelect: () => void;
  onToggleLock: () => void;
  onSingleGenerate: () => void;
  onOpenRefine: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onDropReorder: (fromId: string, toId: string) => void;
}> = ({
  shot,
  idx,
  active,
  isSampling,
  onSelect,
  onToggleLock,
  onSingleGenerate,
  onOpenRefine,
  onDuplicate,
  onDelete,
  onDropReorder,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const cleanDrag = draggable({
      element: el,
      getInitialData: () => ({ kind: 'assisted-shot', shotId: shot.id }),
    });
    const cleanDrop = dropTargetForElements({
      element: el,
      onDragEnter: () => setDragOver(true),
      onDragLeave: () => setDragOver(false),
      onDrop: ({ source }) => {
        setDragOver(false);
        if (source.data.kind === 'assisted-shot') {
          const fromId = String(source.data.shotId || '');
          if (fromId && fromId !== shot.id) {
            onDropReorder(fromId, shot.id);
          }
        }
      },
    });
    return () => {
      cleanDrag();
      cleanDrop();
    };
  }, [shot.id, onDropReorder]);

  return (
    <div
      ref={cardRef}
      title="点击切换监看 · 拖拽卡片调整镜头排序"
      className={`group relative aspect-[16/10] w-[124px] shrink-0 cursor-grab overflow-hidden rounded-xl border bg-[#0E0E0D] transition-all active:cursor-grabbing lg:w-full ${
        dragOver
          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]'
          : active
            ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/45 shadow-md'
            : isSampling
              ? 'border-emerald-400/70 ring-1 ring-emerald-400/40'
              : 'border-[var(--border-subtle)] opacity-85 hover:opacity-100'
      }`}
    >
      <button type="button" onClick={onSelect} className="h-full w-full">
        <MediaPreview
          compact
          src={shot.preview_url}
          alt={shot.title}
          className="h-full w-full object-cover"
        />
      </button>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/82 via-black/20 to-transparent px-2 pb-1.5 pt-4 text-[10px] text-white">
        <div className="flex items-center justify-between gap-1">
          <span className="truncate font-medium">{shot.title}</span>
          <span className="timecode shrink-0 text-[9.5px] text-white/75">
            {((shot.duration_frames || 72) / 24).toFixed(1)}s
          </span>
        </div>
      </div>
      <span className="timecode pointer-events-none absolute left-1.5 top-1.5 inline-flex items-center gap-0.5 rounded bg-black/72 px-1.5 py-0.5 text-[9.5px] font-semibold text-white backdrop-blur-sm">
        <GripVertical className="h-2.5 w-2.5 opacity-60" />
        {String(idx + 1).padStart(2, '0')}
        {isSampling ? ' · 采样中' : ''}
      </span>
      <div className="absolute right-1.5 top-1.5 flex items-center gap-1">
        {shot.locked && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleLock();
            }}
            title="已锁定 · 点击解锁"
            className="rounded-full bg-white p-1 text-[#111110] backdrop-blur-sm"
          >
            <Lock className="h-2.5 w-2.5" />
          </button>
        )}
        <StudioDropdownMenu
          align="end"
          side="bottom"
          contentClassName="w-[208px]"
          items={[
            {
              id: 'lock',
              label: shot.locked ? '解锁镜头' : '锁定镜头',
              desc: shot.locked ? '允许 AI 导演与重拍修改此镜' : '防止后续批量生成或提案误改',
              icon: shot.locked ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />,
              onSelect: onToggleLock,
            },
            {
              id: 'retake',
              label: '单镜试拍生成',
              desc: '仅重跑本镜画面，不干扰其他镜头',
              icon: <Sparkles className="h-3.5 w-3.5" />,
              disabled: shot.locked,
              onSelect: onSingleGenerate,
            },
            {
              id: 'refine',
              label: '精修 / 局部改图',
              desc: '打开媒体工坊对本镜进行精修或运镜',
              icon: <Wand2 className="h-3.5 w-3.5" />,
              onSelect: onOpenRefine,
            },
            {
              id: 'duplicate',
              label: '复制镜头',
              desc: '按本镜描述复制一镜追加到末尾',
              icon: <Copy className="h-3.5 w-3.5" />,
              onSelect: onDuplicate,
            },
            {
              id: 'delete',
              label: '删除镜头',
              desc: shot.locked ? '请先解锁后再删除' : '从当前镜头序列中移除该镜',
              icon: <Trash2 className="h-3.5 w-3.5" />,
              danger: true,
              disabled: shot.locked,
              separatorBefore: true,
              onSelect: onDelete,
            },
          ]}
          trigger={
            <button
              type="button"
              onClick={(e) => e.stopPropagation()}
              aria-label={`镜头 ${idx + 1} 快捷菜单`}
              title="镜头快捷操作"
              className={`rounded-full bg-black/68 p-1 text-white/90 backdrop-blur-sm transition-opacity hover:bg-[var(--accent)] hover:text-[var(--on-accent)] ${
                active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              <MoreHorizontal className="h-3 w-3" />
            </button>
          }
        />
      </div>
    </div>
  );
};

export const AssistedPage: React.FC = () => {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId?: string }>();
  const {
    projects,
    activeProjectId,
    selectProject,
    backendOnline,
    aiBrainReady,
    videoWorkersOnline,
    agentSessionIds,
    directorMessages,
    setActiveAgentSession,
    projectHistoryStack,
    sendDirectorPrompt,
    applyDirectorProposal,
    rejectDirectorProposal,
    rollbackProjectRevision,
    updateShot,
    updateProjectSettings,
    addShot,
    reorderShots,
    submitShotGenerate,
    openStudioDrawer,
    inspectStudioObject,
    selectedStudioObject,
    studioObjectsVersion,
    activeShotId,
    setActiveShotId,
    sharedPlayheadFrame,
    setSharedPlayheadFrame,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [selectedShotIdx, setSelectedShotIdx] = useState(0);
  const [selectedOption, setSelectedOption] = useState('opt-a');
  const [rightTab, setRightTab] = useState<'chat' | 'bible' | 'history'>('chat');
  const [chatInput, setChatInput] = useState('');
  const [planningDepth, setPlanningDepth] = useState<'normal' | 'deep'>('normal');
  const [playing, setPlaying] = useState(false);
  const [previewMuted, setPreviewMuted] = useState(false);
  const previewWrapRef = useRef<HTMLDivElement | null>(null);
  const [playheadFrame, setPlayheadFrame] = useState(() => Math.max(0, sharedPlayheadFrame || 0));
  const [diffOpen, setDiffOpen] = useState(false);
  const [serverPreviewInfo, setServerPreviewInfo] = useState<string | null>(null);
  const [serverPreviewOps, setServerPreviewOps] = useState<Array<Record<string, unknown>>>([]);
  const [serverPreviewWarnings, setServerPreviewWarnings] = useState<string[]>([]);
  const [quickEditOpen, setQuickEditOpen] = useState(false);
  const [optimizingQuickPrompt, setOptimizingQuickPrompt] = useState(false);
  const [takesOpen, setTakesOpen] = useState(false);
  const [takesCompareMode, setTakesCompareMode] = useState(false);
  const [cloudFlowOpen, setCloudFlowOpen] = useState(false);
  const [cloudFlowBusy, setCloudFlowBusy] = useState(false);
  const [flowHandoff, setFlowHandoff] = useState<Record<string, unknown> | null>(null);
  const [realTakes, setRealTakes] = useState<RealTakeItem[]>([]);
  const [wardrobePreset, setWardrobePreset] = useState('');
  const [selectedTakesByShot, setSelectedTakesByShot] = useState<Record<string, string>>({});
  const [liveJobs, setLiveJobs] = useState<Array<Record<string, unknown>>>([]);
  const [aiPaused, setAiPaused] = useState(false);
  const [directorThinking, setDirectorThinking] = useState(false);
  const isCoastStarter = !project || project.id === 'coast-light' || project.title.includes('海岸');
  const [continuityLocks, setContinuityLocks] = useState<string[]>(
    isCoastStarter ? ['主角 · 锈棕连帽大衣', '冷调海岸暮色'] : [`风格锁 · ${project?.title || '本片视觉一致'}`, '跨镜人物与服装锁定'],
  );
  const [characters, setCharacters] = useState<CharacterBibleItem[]>(DEFAULT_CHARACTERS);
  const [newCharName, setNewCharName] = useState('');
  const [newCharCostume, setNewCharCostume] = useState('');
  const [serverRevisions, setServerRevisions] = useState<Array<{ id: string; command: string; created_at: string }>>([]);
  const [agentSessions, setAgentSessions] = useState<Array<{ id: string; mode: string; message_count: number; messages?: unknown[]; created_at: string }>>([]);
  const [agentAuditLogs, setAgentAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [showAuditLogs, setShowAuditLogs] = useState(false);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, backendOnline, selectProject]);

  const prevSucceededJobIdsRef = useRef<Set<string>>(new Set());

  // Hydrate continuity locks from project.settings.continuity_locks cleanly on project switch
  useEffect(() => {
    if (!project?.id) return;
    prevSucceededJobIdsRef.current = new Set();
    const persisted = (project.settings as Record<string, unknown> | undefined)?.continuity_locks;
    if (Array.isArray(persisted)) {
      setContinuityLocks(persisted.map((x) => String(x)).filter(Boolean));
      return;
    }
    const coast = project.id === 'coast-light' || project.title.includes('海岸');
    setContinuityLocks(
      coast ? ['主角 · 锈棕连帽大衣', '冷调海岸暮色'] : [`风格锁 · ${project.title || '本片视觉一致'}`, '跨镜人物与服装锁定'],
    );
  }, [project?.id, project?.settings?.continuity_locks]);

  // Hydrate Character & Visual Bible dynamically by merging BOTH Reference Packs and Characters (no clobber!)
  useEffect(() => {
    if (!backendOnline || !project?.id) return;
    Promise.all([
      narralumeApi.listReferencePacks(project.id).catch(() => ({ items: [] })),
      narralumeApi.listCharacters(project.id).catch(() => ({ items: [] })),
    ]).then(([pkRes, chRes]) => {
      const merged: CharacterBibleItem[] = [];
      const seen = new Set<string>();
      for (const c of chRes.items || []) {
        const key = `${String(c.name || '').trim().toLowerCase()}`;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push({
          id: String(c.id),
          name: String(c.name),
          role: String(c.role || '主角'),
          appearance: String(c.appearance || '保持人物特征一致'),
          costume: String(c.costume || '保持服装一致'),
          voice: '锁定音色模板',
          packType: 'character',
        });
      }
      for (const pk of pkRes.items || []) {
        const key = `${String(pk.name || '').trim().toLowerCase()}`;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const attrs = (pk.attributes as Record<string, unknown> | undefined) || {};
        const pType =
          pk.pack_type === 'character' || pk.pack_type === 'scene' || pk.pack_type === 'product' || pk.pack_type === 'style'
            ? pk.pack_type
            : 'style';
        merged.push({
          id: String(pk.id),
          name: String(pk.name || '未命名设定'),
          role:
            pType === 'character'
              ? '角色参考包'
              : pType === 'scene'
                ? '场景参考包'
                : pType === 'product'
                  ? '道具参考包'
                  : '风格预设',
          appearance: String(pk.description || '已在参考资产包锁定视觉特征'),
          costume: String(attrs.costume || pk.description || '随参考包保持一致'),
          voice: attrs.voice_profile ? String(attrs.voice_profile) : '跟随项目配音设定',
          expression: attrs.default_expression ? String(attrs.default_expression) : undefined,
          packType: pType,
          rawPack: {
            id: String(pk.id),
            project_id: pk.project_id ? String(pk.project_id) : project.id,
            pack_type: pType,
            name: String(pk.name || '未命名设定'),
            description: pk.description ? String(pk.description) : '',
            ref_asset_ids: Array.isArray(pk.ref_asset_ids)
              ? (pk.ref_asset_ids as unknown[]).map((x) => String(x || '')).filter(Boolean)
              : [],
            ref_weights:
              pk.ref_weights && typeof pk.ref_weights === 'object'
                ? (pk.ref_weights as Record<string, number>)
                : {},
            attributes: attrs,
            shot_states: Array.isArray(pk.shot_states)
              ? (pk.shot_states as Array<{ shot_label: string; wardrobe: string; expression: string; note: string }>)
              : [],
          },
        });
      }
      setCharacters(merged);
    });
  }, [backendOnline, project?.id, rightTab, studioObjectsVersion]);

  // Adaptive real-time job polling: 4s when jobs are active, 18s when idle, paused in background tabs
  useEffect(() => {
    if (!backendOnline || !project?.id) return;
    let alive = true;
    let timer = 0;
    const poll = (force = false) => {
      if (!force && typeof document !== 'undefined' && document.hidden) {
        timer = window.setTimeout(() => poll(false), 18000);
        return;
      }
      narralumeApi
        .listJobs(project.id)
        .then((res) => {
          if (!alive) return;
          const items = (res.items || []) as Array<Record<string, unknown>>;
          setLiveJobs(items);
          const succeededNow = items
            .filter((j) => String(j.state || '').toLowerCase() === 'succeeded')
            .map((j) => String(j.id || ''))
            .filter(Boolean);
          const prevSet = prevSucceededJobIdsRef.current;
          if (prevSet.size > 0 && succeededNow.some((id) => !prevSet.has(id))) {
            void selectProject(project.id);
          }
          prevSucceededJobIdsRef.current = new Set(succeededNow);
          const hasActive = items.some((j) =>
            ['queued', 'running', 'waiting_device', 'dispatched'].includes(String(j.state || '').toLowerCase()),
          );
          timer = window.setTimeout(() => poll(false), hasActive ? 4000 : 18000);
        })
        .catch(() => {
          if (alive) timer = window.setTimeout(() => poll(false), 18000);
        });
    };
    const onVis = () => {
      if (!document.hidden && alive) {
        window.clearTimeout(timer);
        poll(true);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    poll(true);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [backendOnline, project?.id]);

  const activeJobsList = liveJobs.filter((j) =>
    ['queued', 'running', 'waiting_device', 'dispatched'].includes(String(j.state || '').toLowerCase()),
  );
  const failedJobsList = liveJobs.filter((j) => String(j.state || '').toLowerCase() === 'failed');
  const completedJobsCount = liveJobs.filter((j) => String(j.state || '').toLowerCase() === 'succeeded').length;
  const aiProgressPct = activeJobsList.length > 0 && liveJobs.length > 0 ? Math.round((completedJobsCount / liveJobs.length) * 100) : null;

  const formatAuditEventTitle = (evt: string): string => {
    const map: Record<string, string> = {
      director_plan: 'AI 导演生成方案',
      proposal_applied: '已采纳导演方案',
      proposal_rejected: '已跳过该方案',
      auto_organize: '自动整理项目素材',
      shot_generated: '提交镜头生成任务',
      batch_dispatch: '批量派发分镜任务',
      'job.created': '创建生成任务',
      'job.leased': '算力节点已认领任务',
      'job.committed': '生成成果已入库',
      'job.failed': '任务执行失败',
      'job.cancelled': '已取消任务',
      'project.created': '新建影视工程',
      'project.updated': '工程内容已更新',
      'project.restored': '已回滚工程版本',
      'reference_pack.created': '新建参考资产包',
      'reference_pack.updated': '更新参考资产包',
      'agent.plan_created': 'AI 导演生成方案',
      'agent.plan_applied': '已采纳导演方案',
      'agent.plan_rejected': '已拒绝导演方案',
      'agent.auto_organize': 'AI 自动整理素材',
      'agent.batch_create': 'AI 批量创建素材任务',
      'studio.images_queued': '图像创作任务入队',
      'studio.videos_queued': '视频生成任务入队',
      'studio.video_edit_queued': '视频局部编辑任务入队',
      'workflow.run.started': '启动自动化流水线',
      'workflow.run.completed': '自动化流水线已完成',
    };
    return map[evt] || evt.replace(/[._]/g, ' ');
  };

  const formatAuditPayloadSummary = (payload: unknown): string => {
    if (!payload || typeof payload !== 'object') return '操作已完成并保存至工程历史';
    const obj = payload as Record<string, unknown>;
    const parts: string[] = [];
    if (obj.prompt) {
      const cleanP = sanitizeDirectorText(String(obj.prompt));
      if (cleanP) parts.push(`指令：${cleanP.slice(0, 42)}`);
    }
    if (obj.count !== undefined) parts.push(`处理 ${String(obj.count)} 项`);
    if (obj.summary) {
      const cleanS = sanitizeDirectorText(String(obj.summary));
      if (cleanS) parts.push(cleanS);
    }
    if (obj.message) {
      const cleanM = sanitizeDirectorText(String(obj.message));
      if (cleanM) parts.push(cleanM);
    }
    return parts.join(' · ') || '已同步更新当前工程状态';
  };

  // Always load server revisions on project mount / revision change so top "撤销回滚" works after page reload
  useEffect(() => {
    if (!backendOnline || !project?.id) {
      setServerRevisions([]);
      return;
    }
    narralumeApi
      .listRevisions(project.id)
      .then((res) => setServerRevisions(res.items ?? []))
      .catch(() => {});
  }, [backendOnline, project?.id, project?.current_revision]);

  useEffect(() => {
    if (!backendOnline || !project?.id) return;
    if (rightTab === 'chat') {
      narralumeApi
        .listAgentSessions(project.id)
        .then((res) => setAgentSessions(res.items ?? []))
        .catch((err) => {
          setToast(`加载历史导演会话失败：${formatApiError(err)}`, 'warning');
        });
    }
    if (rightTab === 'history') {
      narralumeApi
        .listRevisions(project.id)
        .then((res) => setServerRevisions(res.items ?? []))
        .catch((err) => {
          setToast(`加载版本历史失败：${formatApiError(err)}`, 'warning');
        });
      narralumeApi
        .getAgentAuditLog(project.id, 40)
        .then((res) => setAgentAuditLogs(res.items ?? []))
        .catch((err) => {
          setToast(`加载导演操作日志失败：${formatApiError(err)}`, 'warning');
        });
    }
  }, [backendOnline, project?.id, rightTab, setToast]);

  const shots = project?.shots ?? [];
  const totalFrames = Math.max(120, shots.reduce((acc, s) => acc + (s.duration_frames || 144), 0));

  useEffect(() => {
    if (!activeShotId || shots.length === 0) return;
    const foundIdx = shots.findIndex((s) => s.id === activeShotId);
    if (foundIdx >= 0) setSelectedShotIdx(foundIdx);
  }, [activeShotId, shots]);

  useEffect(() => {
    setSharedPlayheadFrame(playheadFrame);
  }, [playheadFrame, setSharedPlayheadFrame]);

  // Real interactive 24fps playback advancing playheadFrame & syncing active shot
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (now - last >= 1000 / 24) {
        last = now;
        setPlayheadFrame((prev) => (prev + 1 >= totalFrames ? 0 : prev + 1));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, totalFrames]);

  // Sync selectedShotIdx whenever playheadFrame moves across shot boundaries
  useEffect(() => {
    if (shots.length === 0) return;
    let cursor = 0;
    for (let i = 0; i < shots.length; i++) {
      const dur = shots[i].duration_frames || 144;
      if (playheadFrame >= cursor && playheadFrame < cursor + dur) {
        setSelectedShotIdx(i);
        break;
      }
      cursor += dur;
    }
  }, [playheadFrame, shots]);

  const safeIdx = Math.min(selectedShotIdx, Math.max(0, shots.length - 1));
  const activeShot = shots[safeIdx] || shots[0];

  // Fetch REAL Takes from backend database for the active shot (A15-01/02)
  useEffect(() => {
    if (!backendOnline || !project?.id || !activeShot?.id) {
      setRealTakes([]);
      return;
    }
    narralumeApi
      .listShotTakes(project.id, activeShot.id)
      .then((res) => setRealTakes(res.items || []))
      .catch(() => setRealTakes([]));
  }, [backendOnline, project?.id, activeShot?.id, activeShot?.status, takesOpen]);

  const hasActiveAssistedJobs =
    liveJobs.some((j) => ['running', 'leased', 'queued'].includes(String(j.state || '').toLowerCase())) ||
    shots.some((s) => ['running', 'generating', 'leased', 'queued'].includes(String(s.status || '').toLowerCase()));
  const livePreview = useLiveJobPreview(project?.id, backendOnline, hasActiveAssistedJobs);

  if (!project) return null;

  const messages =
    directorMessages[project.id] ||
    (isCoastStarter
      ? directorMessages['coast-light']
      : [
          {
            role: 'director' as const,
            text: `已加载工程《${project.title}》（共 ${shots.length} 镜）。为你预备了可直接对比采纳的延展方案，也可直接输入自然语言导演指令重新规划（已锁定镜头受保护）。`,
            proposals: [
              {
                option_id: 'opt-a',
                title: '方案一 · 中景跟随延续',
                camera_plan: '中景 · 缓慢推进跟拍',
                duration_frames: 144,
                description: `承接《${project.title}》当前画面光影与角色服装锁，补充一镜流畅叙事跟拍推进。`,
              },
              {
                option_id: 'opt-b',
                title: '方案二 · 情绪特写转折',
                camera_plan: '特写 · 侧逆光定格',
                duration_frames: 120,
                description: `紧扣《${project.title}》剧情张力，以人物神态与关键道具特写强化情绪钩子。`,
              },
            ],
          },
        ]) ||
    [];
  const lastMessage = messages[messages.length - 1];
  const lastWasExplicitReject = Boolean(lastMessage && lastMessage.role === 'director' && /已拒绝该组方案/.test(lastMessage.text || ''));
  const latestDirectorMsg = lastWasExplicitReject
    ? undefined
    : [...messages].reverse().find((m) => m.role === 'director' && m.proposals && m.proposals.length > 0);
  const chosenProposal =
    latestDirectorMsg?.proposals?.find((p) => p.option_id === selectedOption) || latestDirectorMsg?.proposals?.[0];
  const historyItems = projectHistoryStack[project.id] ?? [];
  const fallbackServerRevisionId = serverRevisions[1]?.id;
  const canRollback = historyItems.length > 0 || Boolean(fallbackServerRevisionId);

  const formatTakeStateLabel = (raw?: string): string => {
    const low = String(raw || '').toLowerCase();
    const map: Record<string, string> = {
      succeeded: '已出片',
      generated: '已出片',
      ready: '已出片',
      running: '生成中',
      leased: '渲染中',
      queued: '排队中',
      paused: '已暂停',
      waiting_device: '等待算力机',
      failed: '生成失败',
      canceled: '已取消',
      cancelled: '已取消',
    };
    return map[low] || raw || '待执行';
  };
  const shotTakes: TakeCandidate[] =
    realTakes.length > 0
      ? realTakes.map((t) => ({
          id: t.id,
          label: `${t.label} · ${formatTakeStateLabel(t.job_state)}`,
          note: t.wait_reason || (t.model_lock_ids?.length ? `引擎：${t.model_lock_ids[0]}` : '实测候选版本'),
          preview_url: t.preview_url || activeShot?.preview_url || '',
          mime: t.mime ?? null,
        }))
      : activeShot
        ? [
            {
              id: `${activeShot.id}-take-1`,
              label: 'Take 1 · 当前版本',
              note: '当前镜头预览（点击右上角「+ 拍新候选 Take」生成更多真实版本）',
              preview_url: activeShot.preview_url || '',
              mime: null,
            },
          ]
        : [];
  const activeTakeId = activeShot
    ? selectedTakesByShot[activeShot.id] || activeShot.selected_take_id || shotTakes[0]?.id
    : '';
  const activeTake = shotTakes.find((t) => t.id === activeTakeId) || shotTakes[0];
  const matchedRealTake = realTakes.find((t) => t.id === activeTake?.id);
  const activeShotPreviewUrl = activeTake?.preview_url || activeShot?.preview_url || undefined;
  const activeShotAssetId =
    matchedRealTake?.output_asset_ids?.[0] ||
    (activeShot?.asset_id && !activeShot.asset_id.startsWith('placeholder') ? activeShot.asset_id : undefined) ||
    extractAssetIdFromPreviewUrl(activeShotPreviewUrl);
  const isActiveShotVideo = isMediaUrlVideo(activeShotPreviewUrl, activeTake?.mime);

  const openMediaStudioForShot = (shot?: ShotItem, subMode?: string) => {
    const target = shot || activeShot;
    if (target?.id) setActiveShotId(target.id);
    const pUrl = target?.id === activeShot?.id ? activeShotPreviewUrl : target?.preview_url || undefined;
    const aid =
      target?.id === activeShot?.id
        ? activeShotAssetId
        : (target?.asset_id && !target.asset_id.startsWith('placeholder') ? target.asset_id : undefined) ||
          extractAssetIdFromPreviewUrl(pUrl);
    const vid = isMediaUrlVideo(pUrl, target?.id === activeShot?.id ? activeTake?.mime : undefined);
    openStudioDrawer(vid ? 'video' : 'image', {
      shotId: target?.id,
      assetId: aid,
      previewUrl: pUrl,
      subMode,
      promptPrefill: target?.prompt,
    });
  };

  const handleReorderShots = (fromId: string, toId: string) => {
    const ids = shots.map((s) => s.id);
    const fi = ids.indexOf(fromId);
    const ti = ids.indexOf(toId);
    if (fi < 0 || ti < 0 || fi === ti) return;
    const next = [...ids];
    const [moved] = next.splice(fi, 1);
    next.splice(ti, 0, moved);
    void reorderShots(project.id, next);
  };

  const handleDeleteShot = async (shot: ShotItem) => {
    if (shot.locked) {
      setToast('当前镜头已锁定受保护，请先解锁后再删除', 'warning');
      return;
    }
    const remaining = shots.filter((s) => s.id !== shot.id);
    useStudioStore.setState((s) => ({
      projects: s.projects.map((p) => (p.id === project.id ? { ...p, shots: remaining } : p)),
    }));
    if (activeShot?.id === shot.id) {
      setSelectedShotIdx((prev) => Math.max(0, Math.min(prev, Math.max(0, remaining.length - 1))));
      setActiveShotId(remaining[0]?.id ?? null);
    }
    if (backendOnline && isBackendProjectId(project.id)) {
      try {
        const res = await narralumeApi.projectCommand(project.id, {
          expected_revision: project.current_revision,
          command: 'delete_shot',
          payload: { shot_id: shot.id },
        });
        if (res?.project) {
          useStudioStore.setState((s) => ({
            projects: s.projects.map((p) =>
              p.id === project.id
                ? { ...p, current_revision: res.revision?.id || res.project.current_revision, shots: res.project.shots ?? remaining }
                : p,
            ),
          }));
        }
      } catch (err) {
        setToast(`删除镜头同步失败：${formatApiError(err)}`, 'error');
        void selectProject(project.id);
        return;
      }
    }
    setToast(`已删除镜头「${shot.title}」`, 'success');
  };

  const jumpToShot = (idx: number) => {
    setSelectedShotIdx(idx);
    if (shots[idx]?.id) setActiveShotId(shots[idx].id);
    let start = 0;
    for (let i = 0; i < idx; i++) start += shots[i]?.duration_frames || 144;
    setPlayheadFrame(start);
  };

  const handleOpenDiffPreview = async () => {
    if (!chosenProposal) {
      setToast('当前没有待对比的导演提案，请先发送修改指令生成方案', 'warning');
      return;
    }
    setDiffOpen(true);
    setServerPreviewInfo(null);
    setServerPreviewOps([]);
    setServerPreviewWarnings([]);
    if (backendOnline && latestDirectorMsg?.plan_id) {
      try {
        const res = await narralumeApi.previewAgentPlan(
          latestDirectorMsg.plan_id,
          chosenProposal.option_id,
          project.current_revision,
        );
        const diffObj = (res.diff && typeof res.diff === 'object' ? res.diff : {}) as Record<string, unknown>;
        const diffAction = String(diffObj.action || 'append_shot');
        const ops = Array.isArray(diffObj.operations)
          ? (diffObj.operations as Array<Record<string, unknown>>)
          : Array.isArray(res.operations)
            ? (res.operations as Array<Record<string, unknown>>)
            : [];
        const rawWarnings = Array.isArray(res.critic_warnings)
          ? res.critic_warnings
          : Array.isArray(diffObj.critic_warnings)
            ? diffObj.critic_warnings
            : [];
        setServerPreviewOps(ops);
        setServerPreviewWarnings(rawWarnings.map((w) => sanitizeDirectorText(String(w || ''))).filter(Boolean));
        setServerPreviewInfo(`主控端已生成结构化差异预演（操作：${diffAction}，共 ${ops.length || 1} 项变更，需创作者人工审批生效）`);
      } catch (err) {
        setServerPreviewInfo(`主控预演暂不可用（${formatApiError(err)}），当前展示本地差异预演，确认后写入新版本并保留回滚检查点。`);
      }
    }
  };

  const handleResumeAssisted = () => {
    setAiPaused(false);
    if (activeShot) {
      void submitShotGenerate(project.id, activeShot.id);
      setToast(`已开始生成镜头 ${safeIdx + 1}「${activeShot.title}」`);
    }
  };

  const handlePauseAssisted = async () => {
    if (backendOnline && activeJobsList.length > 0) {
      setToast(`正在向主控发送暂停指令（共 ${activeJobsList.length} 项任务）…`);
      const results = await Promise.allSettled(
        activeJobsList.map((j) => narralumeApi.cancelJob(String(j.id), 'assisted_paused')),
      );
      const okCnt = results.filter((r) => r.status === 'fulfilled').length;
      const errCnt = results.length - okCnt;
      const refreshed = await narralumeApi.listJobs(project.id).catch(() => null);
      if (refreshed) setLiveJobs((refreshed.items || []) as Array<Record<string, unknown>>);
      setAiPaused(true);
      setToast(
        errCnt > 0
          ? `已确认暂停 ${okCnt} 项，另有 ${errCnt} 项停止请求未获主控确认（请刷新核实队列状态）`
          : `主控已确认暂停 AI 辅助生成并撤回 ${okCnt} 项待执行队列，可自由修改台词或切入精剪`,
      );
      return;
    }
    setAiPaused(true);
    setToast('已暂停 AI 辅助生成，你现在可以自由修改台词或切入精剪');
  };

  const handleTakeoverAssisted = async () => {
    let errCnt = 0;
    if (backendOnline && activeJobsList.length > 0) {
      const results = await Promise.allSettled(
        activeJobsList.map((j) => narralumeApi.cancelJob(String(j.id), 'assisted_human_takeover')),
      );
      errCnt = results.filter((r) => r.status === 'rejected').length;
      const refreshed = await narralumeApi.listJobs(project.id).catch(() => null);
      if (refreshed) setLiveJobs((refreshed.items || []) as Array<Record<string, unknown>>);
    }
    setAiPaused(true);
    setQuickEditOpen(true);
    setToast(
      errCnt > 0
        ? `已打开人工接管面板，但有 ${errCnt} 项后台任务取消未获确认，请留意队列状态`
        : '已确认切换为人工接管并暂停后台队列：可在上方直接改词/换装，或点击顶部切入专业手动精剪',
    );
  };

  const handleRetryAssisted = async () => {
    if (!backendOnline) {
      setToast('主控服务未连接，请先启动主控服务后再重试失败任务', 'warning');
      return;
    }
    const results = await Promise.allSettled(failedJobsList.map((j) => narralumeApi.retryJob(String(j.id))));
    const okCnt = results.filter((r) => r.status === 'fulfilled').length;
    setToast(okCnt > 0 ? `已重新提交 ${okCnt} 项失败任务` : '暂无可重试的失败任务或主控未响应', okCnt > 0 ? 'success' : 'warning');
  };

  const handleStopAssisted = async () => {
    setAiPaused(false);
    if (backendOnline && activeJobsList.length > 0) {
      const results = await Promise.allSettled(activeJobsList.map((j) => narralumeApi.cancelJob(String(j.id))));
      const okCnt = results.filter((r) => r.status === 'fulfilled').length;
      const errCnt = results.length - okCnt;
      const refreshed = await narralumeApi.listJobs(project.id).catch(() => null);
      if (refreshed) setLiveJobs((refreshed.items || []) as Array<Record<string, unknown>>);
      setToast(errCnt > 0 ? `已停止 ${okCnt} 项，${errCnt} 项取消失败待同步` : `已确认停止全部 ${okCnt} 项镜头生成任务`, errCnt > 0 ? 'warning' : 'success');
      return;
    }
    setToast('当前无运行中的镜头生成任务', 'info');
  };

  const handleSend = async () => {
    if (!chatInput.trim()) {
      setToast('请先输入或口述想让 AI 导演执行的修改指令', 'warning');
      return;
    }
    const text = chatInput.trim();
    setChatInput('');
    const lockPrefix = continuityLocks.length ? `[锁定：${continuityLocks.join('、')}] ` : '';
    setDirectorThinking(true);
    try {
      await sendDirectorPrompt(project.id, `${lockPrefix}${text}`, planningDepth);
    } finally {
      setDirectorThinking(false);
    }
  };

  const handleConfirmApply = async () => {
    if (!chosenProposal) {
      setToast('当前没有可采纳的导演提案，请先发送指令生成方案', 'warning');
      return;
    }
    setDiffOpen(false);
    const prevCount = shots.length;
    await applyDirectorProposal(project.id, latestDirectorMsg?.plan_id, chosenProposal.option_id);
    const updatedProj = useStudioStore.getState().projects.find((p) => p.id === project.id);
    const nextShots = updatedProj?.shots ?? [];
    if (nextShots.length > prevCount) {
      const targetIdx = Math.min(prevCount, nextShots.length - 1);
      setSelectedShotIdx(targetIdx);
      if (nextShots[targetIdx]?.id) setActiveShotId(nextShots[targetIdx].id);
      let start = 0;
      for (let i = 0; i < targetIdx; i++) start += nextShots[i]?.duration_frames || 144;
      setPlayheadFrame(start);
    }
  };

  const handleSelectTake = async (take: TakeCandidate) => {
    if (!activeShot) {
      setToast('请先在左侧选择要切换候选版本的镜头', 'warning');
      return;
    }
    setSelectedTakesByShot((prev) => ({ ...prev, [activeShot.id]: take.id }));
    if (backendOnline) {
      try {
        await narralumeApi.selectShotTake(project.id, activeShot.id, take.id, project.current_revision);
        await selectProject(project.id);
        setToast(`已切换镜头 ${safeIdx + 1} 为 ${take.label}`, 'success');
        return;
      } catch (err) {
        setToast(`主控同步选片受阻（${formatApiError(err)}），已暂存本地镜头切换`, 'warning');
      }
    }
    await updateShot(project.id, activeShot.id, { selected_take_id: take.id, preview_url: take.preview_url });
    if (!backendOnline) {
      setToast(`已切换镜头 ${safeIdx + 1} 为 ${take.label}`, 'success');
    }
  };

  const handleWardrobeRetake = async () => {
    if (!activeShot) {
      setToast('请先选择一个镜头后再执行局部换装重拍', 'warning');
      return;
    }
    if (!wardrobePreset.trim()) {
      setToast('请先输入目标服装或造型描述（如：黑色风衣、复古衬衫）', 'warning');
      return;
    }
    const updatedPrompt = `${activeShot.prompt.replace(/\[服装：[^\]]+\]\s*/g, '')} [服装：${wardrobePreset.trim()}]`;
    await updateShot(project.id, activeShot.id, { prompt: updatedPrompt });
    await submitShotGenerate(project.id, activeShot.id, 'video.retake');
    setQuickEditOpen(false);
    setToast(`已提交单镜局部换装重拍（${wardrobePreset.trim()}），其余已锁定镜头不受影响`, 'success');
  };

  const handleAddCharacterLock = async () => {
    if (!newCharName.trim()) {
      setToast('请先填写角色姓名后再写入角色设定锁', 'warning');
      return;
    }
    const baseItem = {
      name: newCharName.trim(),
      role: '跨集角色',
      appearance: '跨集面部与发色保持一致',
      costume: newCharCostume.trim() || '自定义标志服装',
      voice: '专属固定音色',
    };
    let resolvedId = `char-${Date.now().toString(36)}`;
    if (backendOnline) {
      try {
        const created = await narralumeApi.createCharacter({
          project_id: project.id,
          name: baseItem.name,
          role: baseItem.role,
          appearance: baseItem.appearance,
          costume: baseItem.costume,
        });
        if (created && typeof created.id === 'string' && created.id) {
          resolvedId = created.id;
        }
      } catch (err) {
        setToast(`写入角色锁失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    const item: CharacterBibleItem = { id: resolvedId, ...baseItem, packType: 'character' };
    setCharacters((prev) => [...prev, item]);
    const nextLocks = [...continuityLocks, `${item.name} · ${item.costume}`];
    setContinuityLocks(nextLocks);
    void updateProjectSettings(project.id, { continuity_locks: nextLocks });
    setNewCharName('');
    setNewCharCostume('');
    setToast(`已将「${item.name}」写入故事圣经并锁定跨集一致性`, 'success');
  };

  const toggleLockTag = (tag: string) => {
    const nextLocks = continuityLocks.includes(tag)
      ? continuityLocks.filter((t) => t !== tag)
      : [...continuityLocks, tag];
    setContinuityLocks(nextLocks);
    void updateProjectSettings(project.id, { continuity_locks: nextLocks });
  };

  const dockIsActive = activeJobsList.length > 0 || aiPaused || failedJobsList.length > 0;
  const timelineTracks = project.timeline_data?.tracks || [];
  const a1TrackCount = timelineTracks.find((t) => t.id === 'A1' || (t.kind === 'audio' && t.name.includes('对白')))?.clips?.length || 0;
  const t1TrackCount = timelineTracks.find((t) => t.kind === 'subtitle' || t.id === 'T1')?.clips?.length || 0;

  return (
    <AppShell inWorkspace>
      <div
        className={`flex min-h-[calc(100vh-48px)] flex-col overflow-hidden bg-[var(--bg)] lg:h-[calc(100vh-48px)] ${
          dockIsActive ? 'pb-20' : ''
        }`}
      >
        {/* Ultra-Slim 40px Single Hairline Stage Bar (Zero stacked header under AppShell) */}
        <div className="flex min-h-[40px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)]/85 px-3.5 py-1 text-[12px]">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5 text-[12.5px] font-semibold tracking-tight text-[var(--text)]">
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>AI 导演工作台</span>
            </span>
            <span className="hidden h-3.5 w-px bg-[var(--border-subtle)] sm:inline-block" />
            <WorkstationAgentStrip
              compact
              station="assisted_director"
              projectId={project.id}
              className="!rounded-lg !border-[var(--border-subtle)] !bg-[var(--bg)]/60 !py-0.5"
              agents={[
                { role: 'director', label: '总导演调度', actionLabel: '总导演拆解', hint: '结合当前镜头与连续性锁定，提出调度与叙事升级方案' },
                { role: 'character_designer', label: '角色服装圣经', actionLabel: '角色定妆锁', hint: '审查并补全出场角色的外貌、服装与跨镜锚点' },
                { role: 'take_critic', label: '多候选审片官', actionLabel: '审片选优建议', hint: '点评当前镜头及多个候选 Take 的表演、景别与构图优劣' },
                { role: 'consistency_auditor', label: '连续性复审官', actionLabel: '连续性体检', hint: '核查跨镜头人物脸型、服装与影调是否发生漂移' },
              ]}
              buildPrompt={(role) => {
                const shotCtx = activeShot
                  ? `当前焦点：第 ${safeIdx + 1}/${shots.length} 镜「${activeShot.title}」，描述：${activeShot.prompt}`
                  : `当前项目尚无镜头，创意：${project.prompt}`;
                const charCtx = characters.map((c) => `${c.name}（${c.costume}）`).join('、');
                return `项目：《${project.title}》（共 ${shots.length} 镜）\n${shotCtx}\n已登记角色锁：${charCtx || '暂无'}\n连续性约束：${continuityLocks.join('、')}\n请以【${role}】身份给出简洁可执行的专业建议。`;
              }}
              buildContext={() => ({
                active_shot_id: activeShot?.id,
                shot_count: shots.length,
                takes_count: shotTakes.length,
                continuity_locks: continuityLocks,
              })}
              onApplyResult={(role, data) => {
                const cleanSuggestion = sanitizeDirectorText(data.suggestions[0] || data.summary);
                if (role === 'character_designer') {
                  const sd = data.structured_data || {};
                  const rawChars = Array.isArray(sd.characters) ? (sd.characters as Array<Record<string, unknown>>) : [];
                  if (rawChars.length > 0 && rawChars[0]?.name) {
                    const c0 = rawChars[0];
                    setNewCharName(String(c0.name));
                    setNewCharCostume(String(c0.costume || c0.appearance || ''));
                    setRightTab('bible');
                  } else if (cleanSuggestion) {
                    setRightTab('bible');
                    setNewCharCostume(cleanSuggestion.slice(0, 60));
                  }
                } else if (role === 'take_critic') {
                  setTakesOpen(true);
                  setQuickEditOpen(false);
                  if (cleanSuggestion) setChatInput(cleanSuggestion.slice(0, 120));
                } else if (cleanSuggestion) {
                  setRightTab('chat');
                  setChatInput(cleanSuggestion.slice(0, 160));
                }
              }}
              applyLabel="填入导演指令 / 面板"
            />
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => toggleLockTag('跨镜角色与光影锁')}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                continuityLocks.includes('跨镜角色与光影锁') || continuityLocks.length > 0
                  ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
              title="开启后 AI 导演提案自动保持跨镜角色外貌、服装与影调一致"
            >
              <Lock className="h-3 w-3 text-[var(--accent)]" />
              <span>一致性锁 ({continuityLocks.length})</span>
            </button>

            <button
              type="button"
              data-testid="ai-rollback-btn"
              disabled={!canRollback}
              onClick={() => rollbackProjectRevision(project.id, historyItems.length === 0 ? fallbackServerRevisionId : undefined)}
              title={
                canRollback
                  ? '撤销上一次 AI 方案采纳，恢复改前镜头序列'
                  : '当前处于初始版本，采纳导演方案或修改镜头后才可撤销回滚'
              }
              className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium text-[var(--text)] transition hover:bg-[var(--surface-raised)] disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span>撤销回滚</span>
            </button>

            <button
              type="button"
              data-testid="ai-shot-inspector-btn"
              disabled={!activeShot}
              title={
                activeShot
                  ? '原地打开镜头操控台（局部精修、末帧续写、配音口型、4K 超分或存为角色包）'
                  : '请先新增或选中一个镜头再打开镜头操控台'
              }
              onClick={() => {
                if (!activeShot) return;
                inspectStudioObject({
                  kind: 'shot',
                  id: activeShot.id,
                  projectId: project.id,
                  title: activeShot.title,
                  prompt: activeShot.prompt,
                  assetId: activeShotAssetId,
                  previewUrl: activeShotPreviewUrl,
                  mime: activeTake?.mime || undefined,
                  status: activeShot.status,
                  locked: activeShot.locked,
                  durationFrames: activeShot.duration_frames,
                });
              }}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition disabled:opacity-40 ${
                activeShot && selectedStudioObject?.kind === 'shot' && selectedStudioObject.id === activeShot.id
                  ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                  : 'bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]'
              }`}
            >
              <Sliders className="h-3 w-3" />
              <span>镜头操控台</span>
            </button>

            <span className="hidden h-3.5 w-px bg-[var(--border-subtle)] sm:inline-block" />

            <button
              type="button"
              onClick={() => navigate(`/projects/${project.id}/manual`)}
              className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium text-[var(--muted)] transition hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>专业精剪</span>
            </button>
          </div>
        </div>

        {/* True Edge-to-Edge 3-Pane CapCut / Runway Hairline Workspace (Zero box-in-box borders) */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 lg:grid-cols-[188px_1fr_388px] xl:grid-cols-[204px_1fr_412px]">
          {/* Left Shot Filmstrip (FIRST <aside> inside <main>, first span.timecode = shots.length) */}
          <aside className="studio-pane flex flex-row gap-2 overflow-x-auto border-b border-[var(--border-subtle)] p-2.5 lg:h-full lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto lg:border-b-0 lg:border-r">
            <div className="flex shrink-0 items-center justify-between px-1 pb-0.5 text-[11.5px] font-semibold text-[var(--muted)]">
              <span>镜头列表</span>
              <span className="timecode rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">{shots.length}</span>
            </div>
            {shots.map((shot, idx) => {
              const active = idx === safeIdx;
              const isSampling = livePreview.shotId === shot.id && Boolean(livePreview.activeJobId);
              return (
                <DraggableAssistedShotCard
                  key={shot.id}
                  shot={shot}
                  idx={idx}
                  active={active}
                  isSampling={isSampling}
                  onSelect={() => jumpToShot(idx)}
                  onToggleLock={() => {
                    updateShot(project.id, shot.id, { locked: !shot.locked });
                    setToast(shot.locked ? `已解锁镜头 ${idx + 1}` : `已锁定镜头 ${idx + 1}，防止误改`);
                  }}
                  onSingleGenerate={() => {
                    jumpToShot(idx);
                    void submitShotGenerate(project.id, shot.id);
                  }}
                  onOpenRefine={() => {
                    jumpToShot(idx);
                    const vid = isMediaUrlVideo(shot.preview_url);
                    openMediaStudioForShot(shot, shot.preview_url ? (vid ? 'video_edit' : 'image_edit') : undefined);
                  }}
                  onDuplicate={() => {
                    void addShot(project.id, `${shot.title} (副本)`, shot.prompt);
                    setToast(`已复制镜头「${shot.title}」`, 'success');
                  }}
                  onDelete={() => void handleDeleteShot(shot)}
                  onDropReorder={handleReorderShots}
                />
              );
            })}
            <button
              type="button"
              onClick={() => addShot(project.id)}
              className="flex shrink-0 items-center justify-center gap-1 rounded-lg border border-dashed border-[var(--border)] bg-[var(--bg)]/60 px-3 py-2 text-[12px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] lg:mt-auto lg:w-full"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="whitespace-nowrap">新增镜头</span>
            </button>
          </aside>

          {/* Center Maximized Unobstructed Broadcast Monitor + Integrated Transport & Bottom Sequence Rail */}
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg)] lg:h-full">
            <div className="flex min-h-[180px] flex-1 flex-col p-2.5 pb-2">
            <div ref={previewWrapRef} className="cinema-monitor relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl">
              {hasActiveAssistedJobs && livePreview.activeJobId && livePreview.activeJobId !== 'preview-paused' && (
                <LiveSamplingOverlay preview={livePreview} shotId={activeShot?.id} />
              )}
              {hasActiveAssistedJobs && !livePreview.livePreviewEnabled && (
                <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5 rounded-full border border-white/18 bg-black/78 px-3 py-1 text-[11px] text-white/90 backdrop-blur-md">
                  <span>实时预览已按省流模式暂停</span>
                  <button
                    type="button"
                    onClick={() => livePreview.setLivePreviewEnabled(true)}
                    className="underline hover:text-white"
                  >
                    开启
                  </button>
                </div>
              )}
              {activeShot ? (
                activeTake?.preview_url || activeShot.preview_url ? (
                  <MediaPreview
                    src={activeTake?.preview_url || activeShot.preview_url}
                    mime={activeTake?.mime}
                    alt={activeShot.title}
                    playing={playing}
                    muted={previewMuted}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div
                    data-testid="assisted-monitor-empty-state"
                    className="flex max-w-[420px] flex-col items-center justify-center gap-2.5 px-6 text-center text-white"
                  >
                    <Sparkles className="h-7 w-7 text-white/60" />
                    <div className="text-[14.5px] font-semibold">
                      {hasActiveAssistedJobs ? '镜头渲染排队中 · 等待算力节点返回画面' : '暂无预览画面 · 在右侧对话或点击下方生成'}
                    </div>
                    <p className="line-clamp-2 text-[12px] leading-relaxed text-white/60">
                      当前镜头：{activeShot.title}
                      {activeShot.prompt ? ` — ${sanitizeDirectorText(activeShot.prompt).slice(0, 72)}` : ''}
                    </p>
                    {!hasActiveAssistedJobs && (
                      <button
                        type="button"
                        disabled={activeShot.locked}
                        title={activeShot.locked ? '当前镜头已锁定，请先解锁后再提交生成' : '立即提交当前镜头生成预览画面'}
                        onClick={() => submitShotGenerate(project.id, activeShot.id)}
                        className="mt-1 rounded-full bg-white px-4 py-1.5 text-[12px] font-semibold text-[#111110] hover:bg-white/90 disabled:opacity-45"
                      >
                        生成当前镜头预览
                      </button>
                    )}
                  </div>
                )
              ) : (
                <div
                  data-testid="assisted-monitor-empty-state"
                  className="flex max-w-[440px] flex-col items-center justify-center gap-3 px-6 text-center text-white"
                >
                  <Sparkles className="h-8 w-8 text-white/75" />
                  <div className="text-[16px] font-semibold">暂无预览画面 · 在右侧和 AI 导演对话开拍</div>
                  <p className="text-[12.5px] leading-relaxed text-white/65">
                    当前工程还没有分镜画面。你可以直接告诉右侧 AI 导演想要什么镜头，或点击下方快速开拍。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => sendDirectorPrompt(project.id, `请根据作品《${project.title}》的创意构思开场分镜与两个镜头方案`, planningDepth)}
                      className="rounded-full bg-white px-4 py-1.5 text-[12.5px] font-semibold text-[#111110] hover:bg-white/90"
                    >
                      AI 构思开场方案
                    </button>
                    <button
                      type="button"
                      onClick={() => addShot(project.id)}
                      className="rounded-full border border-white/25 bg-white/10 px-4 py-1.5 text-[12.5px] text-white hover:bg-white/20"
                    >
                      + 新增第一镜
                    </button>
                  </div>
                </div>
              )}

              {/* Subtle Unobtrusive Cinema Slate Badge (Bottom-Left Only · Zero Cluttered Overlays!) */}
              {activeShot && (
                <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2 rounded-full border border-white/14 bg-black/62 px-3 py-1 text-[11px] text-white/92 backdrop-blur-md">
                  <span className="timecode font-semibold text-white">SHOT {String(safeIdx + 1).padStart(2, '0')}</span>
                  <span className="opacity-40">·</span>
                  <span className="max-w-[240px] truncate">{activeShot.title}</span>
                  {activeShot.locked && <Lock className="h-3 w-3 text-emerald-300" />}
                </div>
              )}

              {activeShot?.status === 'waiting_device' && (
                <div className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/75 px-3 py-1 text-[11px] text-[#CCFBF1] backdrop-blur-sm">
                  已入队 · 等待算力机上线
                </div>
              )}
            </div>
            </div>

            {/* Clean Single-Row Hairline Transport + Focused Director Tool Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface)]/75 px-3.5 py-2 text-[12px] text-[var(--muted)]">
              {/* Left: Transport Scrub Bar */}
              <div className="flex min-w-[220px] flex-1 items-center gap-2.5">
                <button
                  type="button"
                  data-testid="ai-play-btn"
                  onClick={() => setPlaying(!playing)}
                  aria-label="播放预览"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                >
                  {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </button>
                <span data-testid="ai-playhead-tc" className="timecode shrink-0 text-[11.5px]">
                  {formatShortDuration(playheadFrame)} / {formatShortDuration(totalFrames)}
                </span>
                <StudioSlider
                  value={playheadFrame}
                  min={0}
                  max={totalFrames}
                  step={1}
                  ariaLabel="AI 辅助序列播放进度条"
                  className="min-w-[80px] flex-1"
                  onValueChange={(val) => setPlayheadFrame(Math.round(val))}
                />
                <button
                  type="button"
                  onClick={() => setPreviewMuted((m) => !m)}
                  title={previewMuted ? '取消静音' : '静音预览'}
                  aria-label={previewMuted ? '取消静音' : '静音预览'}
                  className="rounded p-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  {previewMuted ? <VolumeX className="h-4 w-4 text-[var(--accent)]" /> : <Volume2 className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const el = previewWrapRef.current;
                    if (el && el.requestFullscreen) {
                      el.requestFullscreen().catch(() => {});
                    } else if (activeShot?.selected_take_id) {
                      window.open(`/preview/${activeShot.selected_take_id}`, '_blank', 'noopener');
                    }
                  }}
                  title="全屏监看预览"
                  aria-label="全屏监看预览"
                  className="rounded p-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <Maximize2 className="h-4 w-4" />
                </button>
              </div>

              {/* Right: Focused 4-Action Director Bar */}
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="ai-takes-compare-btn"
                  onClick={() => {
                    const next = !takesOpen;
                    setTakesOpen(next);
                    setQuickEditOpen(false);
                    setCloudFlowOpen(false);
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
                    takesOpen
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                  }`}
                >
                  <Camera className="h-3 w-3" />
                  <span>多 Take ({shotTakes.length})</span>
                </button>

                <button
                  type="button"
                  data-testid="ai-quick-edit-btn"
                  disabled={!activeShot}
                  onClick={() => {
                    const next = !quickEditOpen;
                    setQuickEditOpen(next);
                    setTakesOpen(false);
                    setCloudFlowOpen(false);
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition disabled:opacity-40 ${
                    quickEditOpen
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                  }`}
                >
                  <Pencil className="h-3 w-3" />
                  <span>改词/换装</span>
                </button>

                <button
                  type="button"
                  data-testid="ai-open-media-studio-btn"
                  onClick={() => openMediaStudioForShot(activeShot)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>精修与运镜</span>
                </button>

                {activeShot && (
                  <StudioDropdownMenu
                    align="end"
                    side="top"
                    testId="ai-monitor-more-menu"
                    contentClassName="w-[214px]"
                    items={[
                      {
                        id: 'extend',
                        label: '末帧续写延长',
                        desc: activeShot.locked
                          ? '当前镜头已锁定'
                          : !isActiveShotVideo || (!activeShotAssetId && !activeShotPreviewUrl)
                            ? '请先生成动态视频后再执行末帧续写'
                            : '衔接尾帧自然延长当前镜头',
                        icon: <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />,
                        disabled: activeShot.locked || !isActiveShotVideo || (!activeShotAssetId && !activeShotPreviewUrl),
                        onSelect: () => {
                          void submitShotGenerate(project.id, activeShot.id, 'video.extend');
                        },
                      },
                      {
                        id: 'lock',
                        label: activeShot.locked ? '解锁当前镜头' : '锁定满意镜头',
                        desc: activeShot.locked ? '恢复允许重拍与提案覆盖' : '保护当前镜头不被后续改动覆盖',
                        icon: activeShot.locked ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />,
                        onSelect: () => {
                          updateShot(project.id, activeShot.id, { locked: !activeShot.locked });
                          setToast(activeShot.locked ? '已解除该镜头锁定' : '已锁定该满意镜头，后续改动不会覆盖');
                        },
                      },
                      {
                        id: 'cloud',
                        label: cloudFlowBusy ? '准备通道中…' : '云端协作出片',
                        desc: '直连或导出云端创作包回流本镜',
                        icon: <Cloud className="h-3.5 w-3.5" />,
                        disabled: cloudFlowBusy,
                        separatorBefore: true,
                        onSelect: () => {
                          setCloudFlowOpen(true);
                          setQuickEditOpen(false);
                          setTakesOpen(false);
                          if (!backendOnline) {
                            setFlowHandoff({
                              flow_url: 'https://labs.google/fx/tools/flow',
                              copy_ready_prompt: activeShot.prompt,
                              instructions: '启动主控端后，若已登记账号将自动直连云端出片，或一键使用云端订阅积分。',
                            });
                            return;
                          }
                          setCloudFlowBusy(true);
                          void (async () => {
                            try {
                              const res = await narralumeApi.googleVeoGenerate({
                                project_id: project.id,
                                shot_id: activeShot.id,
                                aspect_ratio: project.settings?.aspect || '16:9',
                              });
                              if (res.status === 'SUCCEEDED' && typeof res.preview_url === 'string') {
                                await updateShot(project.id, activeShot.id, { preview_url: res.preview_url, status: 'ready' });
                                await selectProject(project.id);
                                setToast('云端通道已生成成片并自动挂载至本镜头与时间线！');
                                setCloudFlowOpen(false);
                              } else if (res.flow_handoff && typeof res.flow_handoff === 'object') {
                                setFlowHandoff(res.flow_handoff as Record<string, unknown>);
                                setToast('已生成云端创作包，可直接使用订阅积分生成并回传');
                              }
                            } catch (err) {
                              const ho = await narralumeApi
                                .googleFlowHandoff(project.id, activeShot.id, project.settings?.aspect || '16:9')
                                .catch(() => null);
                              if (ho) setFlowHandoff(ho);
                              setToast(`云端直连提示：${formatApiError(err)}`);
                            } finally {
                              setCloudFlowBusy(false);
                            }
                          })();
                        },
                      },
                    ]}
                    trigger={
                      <button
                        type="button"
                        aria-label="更多镜头操作"
                        title="末帧续写、锁定镜头与云端协作出片"
                        className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </button>
                    }
                  />
                )}
              </div>
            </div>

            {/* Object-Oriented Shot Contextual Action Strip (Directly below monitor, zero page leave!) */}
            {activeShot && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface)]/50 px-3.5 py-1.5">
                <ContextualActionBar
                  compact
                  projectId={project.id}
                  objectType={isActiveShotVideo ? 'video' : 'image'}
                  assetId={activeShotAssetId}
                  shotId={activeShot.id}
                  previewUrl={activeShotPreviewUrl}
                  mime={activeTake?.mime || undefined}
                  prompt={activeShot.prompt}
                  label={activeShot.title}
                  onExtendShot={
                    !activeShot.locked && isActiveShotVideo && (activeShotAssetId || activeShotPreviewUrl)
                      ? () => void submitShotGenerate(project.id, activeShot.id, 'video.extend')
                      : undefined
                  }
                />
              </div>
            )}

            {/* Inline Collapsible Drawers (Only Rendered When Actively Opened) */}
            {cloudFlowOpen && activeShot && (
              <div className="max-h-[220px] shrink-0 space-y-2 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
                    <Cloud className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>云端订阅主力出片（支持导入回流至当前镜头）</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={cloudFlowBusy || !backendOnline}
                      onClick={async () => {
                        setCloudFlowBusy(true);
                        try {
                          const res = await narralumeApi.googleVeoGenerate({
                            project_id: project.id,
                            shot_id: activeShot.id,
                            aspect_ratio: project.settings?.aspect || '16:9',
                            use_api_fallback: true,
                          });
                          if (res.status === 'SUCCEEDED' && typeof res.preview_url === 'string') {
                            await updateShot(project.id, activeShot.id, { preview_url: res.preview_url, status: 'ready' });
                            await selectProject(project.id);
                            setToast('备用通道已完成云端出片并自动挂载至本镜头与时间线！', 'success');
                            setCloudFlowOpen(false);
                          } else {
                            setToast(String(res.message || '暂未配置备用密钥，请使用订阅网页通道'), 'warning');
                          }
                        } catch (err) {
                          setToast(`备用直连失败：${formatApiError(err)}`, 'error');
                        } finally {
                          setCloudFlowBusy(false);
                        }
                      }}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-40"
                    >
                      启用备用直连
                    </button>
                    <a
                      href={String(flowHandoff?.flow_url || 'https://labs.google/fx/tools/flow')}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>打开网页通道</span>
                    </a>
                    <label className="btn-iris flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-[11px]">
                      <Upload className="h-3 w-3" />
                      <span>导入成片</span>
                      <input
                        type="file"
                        accept="video/*,image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (!f) return;
                          if (!backendOnline) {
                            setToast('主控服务未连接，请先启动主控服务后再导入云端成片', 'warning');
                            return;
                          }
                          try {
                            const uploaded = await narralumeApi.uploadAssetFile(f, project.id);
                            const imp = await narralumeApi.googleFlowImport(project.id, activeShot.id, String(uploaded.id));
                            await updateShot(project.id, activeShot.id, { preview_url: imp.preview_url, status: 'ready' });
                            await selectProject(project.id);
                            setToast('已将云端成片自动挂载至本镜头与时间线！', 'success');
                            setCloudFlowOpen(false);
                          } catch (err) {
                            setToast(`导入成片失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                      />
                    </label>
                    <button type="button" onClick={() => setCloudFlowOpen(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg)] p-2 text-[11.5px] text-[var(--muted)]">
                  <span className="line-clamp-2">{String(flowHandoff?.copy_ready_prompt || activeShot.prompt)}</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(String(flowHandoff?.copy_ready_prompt || activeShot.prompt)).catch(() => {});
                      setToast('已复制导演提示词');
                    }}
                    className="flex shrink-0 items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>复制</span>
                  </button>
                </div>
              </div>
            )}

            {quickEditOpen && activeShot && (
              <div data-testid="ai-quick-edit-drawer" className="max-h-[220px] shrink-0 space-y-2 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-[12px]">
                <div className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_165px]">
                  <input
                    type="text"
                    value={activeShot.prompt}
                    onChange={(e) => updateShot(project.id, activeShot.id, { prompt: e.target.value })}
                    aria-label="镜头画面描述"
                    className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                  />
                  <input
                    type="text"
                    value={wardrobePreset}
                    onChange={(e) => setWardrobePreset(e.target.value)}
                    placeholder="目标服装/造型（如：黑色风衣）"
                    aria-label="服装换装描述"
                    className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--muted)]">仅作用于当前镜头，已锁定镜头受保护</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="assisted-quick-optimize-prompt-btn"
                      disabled={optimizingQuickPrompt || !activeShot.prompt.trim()}
                      onClick={async () => {
                        if (!backendOnline) {
                          setToast('连接主控端后可使用 AI 润色提示词', 'warning');
                          return;
                        }
                        setOptimizingQuickPrompt(true);
                        try {
                          const opt = await narralumeApi.optimizePrompt(project.id, {
                            prompt: activeShot.prompt,
                            shot_id: activeShot.id,
                            target_engine: 'video.generate',
                          });
                          if (opt.optimized_prompt) {
                            await updateShot(project.id, activeShot.id, {
                              prompt: opt.optimized_prompt,
                              ...(typeof opt.negative_prompt === 'string' && opt.negative_prompt.trim()
                                ? { negative_prompt: opt.negative_prompt.trim() }
                                : {}),
                            });
                            setToast('已由 AI 提示词精修师优化本镜描述', 'success');
                          }
                        } catch (err) {
                          setToast(`AI 润色失败：${formatApiError(err)}`, 'error');
                        } finally {
                          setOptimizingQuickPrompt(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-45"
                    >
                      <Sparkles className={`h-3 w-3 text-[var(--accent)] ${optimizingQuickPrompt ? 'animate-spin' : ''}`} />
                      <span>{optimizingQuickPrompt ? '润色中…' : 'AI 润色提示词'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickEditOpen(false);
                        setToast('已保存当前镜头局部改词');
                      }}
                      className="rounded-lg border border-[var(--border)] px-3 py-1 text-[12px] hover:border-[var(--accent)]"
                    >
                      保存改词
                    </button>
                    <button
                      type="button"
                      disabled={activeShot.locked}
                      title={activeShot.locked ? '当前镜头已锁定受保护，请先解锁后再执行局部换装重拍' : '仅重拍当前镜头服装造型，其余已锁定镜头不受影响'}
                      onClick={handleWardrobeRetake}
                      className="btn-iris rounded-lg px-3.5 py-1 font-medium disabled:opacity-40"
                    >
                      局部换装重拍
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Multi-Take Candidate Comparison Drawer */}
            {takesOpen && (
              <div data-testid="ai-takes-compare-drawer" className="max-h-[240px] shrink-0 space-y-2.5 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text)]">
                    {activeShot ? `镜头 ${safeIdx + 1} · 多 Take 候选对比挑选` : '多 Take 候选对比挑选'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {shotTakes.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => setTakesCompareMode((v) => !v)}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] ${
                          takesCompareMode ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
                        }`}
                      >
                        {takesCompareMode ? '返回列表' : '左右滑块对比'}
                      </button>
                    )}
                    {backendOnline && activeShot && shotTakes.length >= 2 && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const sel = await narralumeApi.autoSelectBestTake(project.id, activeShot.id);
                            await selectProject(project.id);
                            setToast(`AI 选片完成：${sel.rationale || '已锁定最佳候选版本'}`, 'success');
                          } catch (err) {
                            setToast(`AI 智能选片失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                        className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        AI 智能选优
                      </button>
                    )}
                    {activeShot && (
                      <button
                        type="button"
                        disabled={activeShot.locked}
                        title={activeShot.locked ? '当前镜头已锁定受保护，请先解锁后再拍摄新候选 Take' : '为当前镜头额外生成一个新的候选版本用于对比挑选'}
                        onClick={() => submitShotGenerate(project.id, activeShot.id)}
                        className="rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-0.5 text-[11px] text-[var(--accent)] disabled:opacity-40"
                      >
                        + 拍新候选 Take
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setTakesOpen(false)}
                      aria-label="关闭多 Take 对比"
                      className="rounded-full p-0.5 text-[var(--muted)] hover:text-[var(--text)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                {shotTakes.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/50 px-3 py-4 text-center text-[11.5px] text-[var(--muted)]">
                    当前工程暂无镜头候选版本，请先点击左侧「新增镜头」或在右侧采纳 AI 导演提案。
                  </div>
                ) : takesCompareMode && shotTakes.length >= 2 && shotTakes[0]?.preview_url && (activeTake?.preview_url || shotTakes[1]?.preview_url) ? (
                  (() => {
                    const beforeTake = shotTakes[0];
                    const afterTake = activeTake && activeTake.id !== beforeTake.id ? activeTake : shotTakes[1];
                    const isVideo = Boolean(
                      beforeTake.mime?.startsWith('video/') ||
                        afterTake?.mime?.startsWith('video/') ||
                        /\.mp4$/i.test(beforeTake.preview_url || '') ||
                        /\.mp4$/i.test(afterTake?.preview_url || ''),
                    );
                    return (
                      <BeforeAfterCompare
                        beforeUrl={beforeTake.preview_url}
                        afterUrl={afterTake?.preview_url || beforeTake.preview_url}
                        beforeLabel={beforeTake.label}
                        afterLabel={afterTake?.label || beforeTake.label}
                        mediaType={isVideo ? 'video' : 'image'}
                      />
                    );
                  })()
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    {shotTakes.map((tk) => {
                      const picked = tk.id === activeTakeId;
                      return (
                        <button
                          key={tk.id}
                          type="button"
                          onClick={() => handleSelectTake(tk)}
                          className={`flex items-center gap-2.5 rounded-xl border p-2 text-left ${
                            picked ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)]/60'
                          }`}
                        >
                          <MediaPreview src={tk.preview_url} mime={tk.mime} alt={tk.label} className="h-12 w-20 shrink-0 rounded-lg object-cover" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1 font-medium text-[var(--text)]">
                              <span className="truncate">{tk.label}</span>
                              {picked && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                            </div>
                            <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--muted)]">{tk.note}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Right Edge-to-Edge Conversational Panel: AI 导演 | 角色与世界观 | 版本历史 */}
          <aside className="studio-pane flex min-h-[380px] flex-col overflow-hidden border-t border-[var(--border-subtle)] lg:h-full lg:border-l lg:border-t-0">
            <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px]">
              {[
                { id: 'chat', label: 'AI 导演', icon: Sparkles },
                { id: 'bible', label: '角色与世界观', icon: BookOpen },
                { id: 'history', label: '版本历史', icon: History },
              ].map((t) => {
                const Icon = t.icon;
                const active = rightTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`ai-right-tab-${t.id}`}
                    onClick={() => setRightTab(t.id as 'chat' | 'bible' | 'history')}
                    className={`flex flex-1 items-center justify-center gap-1 rounded-md py-1.5 font-medium transition-colors ${
                      active ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            {rightTab === 'chat' && (
              <div className="flex min-h-0 flex-1 flex-col p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--bg)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPlanningDepth('normal')}
                      className={`whitespace-nowrap rounded-full px-2.5 py-0.5 ${planningDepth === 'normal' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      快速方案
                    </button>
                    <button
                      type="button"
                      onClick={() => setPlanningDepth('deep')}
                      className={`whitespace-nowrap rounded-full px-2.5 py-0.5 ${planningDepth === 'deep' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      深度复核
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="ai-diff-preview-btn"
                      disabled={!chosenProposal}
                      title={chosenProposal ? '查看所选方案修改前后的画面与镜头差异' : '当前暂无待审导演方案，发送指令生成提案后可对比差异'}
                      onClick={handleOpenDiffPreview}
                      className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40"
                    >
                      <GitCompareArrows className="h-3 w-3" />
                      <span>差异预览</span>
                    </button>
                    {backendOnline && (
                      <StudioDropdownMenu
                        align="end"
                        side="bottom"
                        testId="ai-chat-more-menu"
                        contentClassName="w-[208px]"
                        items={[
                          {
                            id: 'new-session',
                            label: '+ 新建导演会话',
                            desc: '开启干净上下文独立推演新方案',
                            icon: <Plus className="h-3.5 w-3.5" />,
                            badge: (
                              <span className="timecode rounded-full bg-[var(--surface-raised)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                                {Math.max(1, agentSessions.length)}
                              </span>
                            ),
                            onSelect: () => {
                              void (async () => {
                                try {
                                  const s = await narralumeApi.createAgentSession(project.id, 'assisted');
                                  setAgentSessions((prev) => [
                                    { id: s.id, mode: 'assisted', message_count: 0, messages: [], created_at: new Date().toISOString() },
                                    ...prev,
                                  ]);
                                  setActiveAgentSession(project.id, s.id, []);
                                  setToast(`已新建导演会话（共 ${agentSessions.length + 1} 个）`, 'success');
                                } catch (err) {
                                  setToast(`新建导演会话失败：${formatApiError(err)}`, 'error');
                                }
                              })();
                            },
                          },
                          {
                            id: 'auto-organize',
                            label: '自动整理项目素材',
                            desc: '按镜头与资产类型归档整理工程素材',
                            icon: <Sparkles className="h-3.5 w-3.5" />,
                            onSelect: () => {
                              void (async () => {
                                try {
                                  const res = await narralumeApi.agentAutoOrganize(project.id);
                                  setToast(`AI 导演已自动整理 ${res.organized_count} 项项目素材并归档`, 'success');
                                } catch (err) {
                                  setToast(`自动整理素材失败：${formatApiError(err)}`, 'error');
                                }
                              })();
                            },
                          },
                        ]}
                        trigger={
                          <button
                            type="button"
                            aria-label="会话与素材整理菜单"
                            className="flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                          >
                            <MoreHorizontal className="h-3.5 w-3.5" />
                          </button>
                        }
                      />
                    )}
                  </div>
                </div>

                {backendOnline && agentSessions.length > 1 && (
                  <div className="mb-2 flex items-center gap-1 overflow-x-auto pb-1 text-[10.5px]">
                    {agentSessions.slice(0, 6).map((sess, sIdx) => {
                      const activeSess = agentSessionIds[project.id] === sess.id || (!agentSessionIds[project.id] && sIdx === 0);
                      return (
                        <div
                          key={sess.id}
                          className={`flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 ${
                            activeSess
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const loaded = Array.isArray(sess.messages) ? (sess.messages as DirectorMessage[]) : [];
                              setActiveAgentSession(project.id, sess.id, loaded);
                              setToast(`已切换至导演会话 #${agentSessions.length - sIdx}（${sess.message_count} 条记录）`);
                            }}
                            className="hover:underline"
                          >
                            会话 {agentSessions.length - sIdx} ({sess.message_count})
                          </button>
                          <button
                            type="button"
                            title="删除该会话"
                            aria-label={`删除会话 ${sess.id}`}
                            onClick={async () => {
                              try {
                                await narralumeApi.deleteAgentSession(sess.id);
                                const remaining = agentSessions.filter((x) => x.id !== sess.id);
                                setAgentSessions(remaining);
                                if (agentSessionIds[project.id] === sess.id) {
                                  const next = remaining[0];
                                  setActiveAgentSession(project.id, next ? next.id : '', next && Array.isArray(next.messages) ? (next.messages as DirectorMessage[]) : []);
                                }
                                setToast('已删除该导演会话', 'success');
                              } catch (err) {
                                setToast(`删除导演会话失败：${formatApiError(err)}`, 'error');
                              }
                            }}
                            className="opacity-70 hover:text-[var(--error)] hover:opacity-100"
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {rightTab === 'chat' && (() => {
                  const lockedShotsCount = shots.filter((s) => s.locked).length;
                  const renderedShotsCount = shots.filter((s) => Boolean(s.preview_url)).length;
                  const latestWarnings = (latestDirectorMsg?.critic_warnings || [])
                    .map((w) => sanitizeDirectorText(w))
                    .filter(Boolean);
                  const proposalCount = latestDirectorMsg?.proposals?.length || 0;
                  const directorTone: 'running' | 'paused' | 'waiting' | 'failed' | 'done' | 'ready' = directorThinking
                    ? 'running'
                    : aiPaused
                      ? 'paused'
                      : activeJobsList.length > 0
                        ? 'running'
                        : failedJobsList.length > 0
                          ? 'failed'
                          : chosenProposal
                            ? 'waiting'
                            : completedJobsCount > 0
                              ? 'done'
                              : 'ready';
                  const directorBadge = directorThinking
                    ? '方案推演中'
                    : aiPaused
                      ? '已暂停接管'
                      : activeJobsList.length > 0
                        ? `生成中 (${activeJobsList.length})`
                        : failedJobsList.length > 0
                          ? `待重试 (${failedJobsList.length})`
                          : chosenProposal
                            ? '待确认方案'
                            : '协同就绪';
                  const directorAction = directorThinking
                    ? `正在按「${planningDepth === 'deep' ? '深度复核' : '快速方案'}」推演分镜与连续性方案…`
                    : aiPaused
                      ? '已暂停 AI 派发 · 可直接修改当前镜或切入精剪'
                      : activeJobsList.length > 0
                        ? `正在渲染 ${activeJobsList.length} 个镜头任务（当前：第 ${safeIdx + 1} 镜）`
                        : failedJobsList.length > 0
                          ? `${failedJobsList.length} 项镜头任务未完成，可一键定向重修`
                          : chosenProposal
                            ? `已规划 ${proposalCount} 组导演提案，当前预览「${sanitizeDirectorText(chosenProposal.title) || chosenProposal.title}」`
                            : activeShot
                              ? `聚焦镜头 ${safeIdx + 1}/${shots.length}「${activeShot.title}」，随时听候微调指令`
                              : '等待建立首个分镜或输入导演构思指令';
                  const directorRationale = chosenProposal
                    ? `${chosenProposal.camera_plan ? `运镜规划：${sanitizeDirectorText(chosenProposal.camera_plan)}；` : ''}按「${planningDepth === 'deep' ? '深度连续性复核' : '快速方案推演'}」结合 ${continuityLocks.length} 项画面锁与 ${lockedShotsCount} 个受保护锁定镜头生成差异方案，确认前不会改动原工程。`
                    : `已挂载 ${characters.length} 项角色与风格锁，锁定镜头（${lockedShotsCount} 镜）全程防改写；你可以随时对比候选、回滚历史版本或直接人工接管。`;
                  const directorCaps = [
                    'AI 分镜导演',
                    planningDepth === 'deep' ? '深度连续性复核' : '快速方案推演',
                    characters.length > 0 ? `角色与风格锁 (${characters.length})` : '单镜局部精修',
                    videoWorkersOnline > 0 ? `本地视频算力 ×${videoWorkersOnline}` : aiBrainReady ? '在线编剧大脑' : '结构化导演预演',
                  ];
                  const directorNextSteps = chosenProposal
                    ? [
                        { id: 'diff', label: '对比差异并采纳', active: true, onClick: () => void handleOpenDiffPreview() },
                        { id: 'gen', label: '生成当前镜头', onClick: () => activeShot && void submitShotGenerate(project.id, activeShot.id) },
                        { id: 'manual', label: '进入专业精剪', onClick: () => navigate(`/projects/${project.id}/manual`) },
                      ]
                    : [
                        { id: 'gen', label: activeShot ? `生成第 ${safeIdx + 1} 镜` : '新增分镜', active: true, onClick: () => activeShot && void submitShotGenerate(project.id, activeShot.id) },
                        { id: 'takes', label: '对比多候选 Take', onClick: () => setTakesOpen(true) },
                        { id: 'manual', label: '切入多轨精剪', onClick: () => navigate(`/projects/${project.id}/manual`) },
                      ];

                  return (
                  <AiProcessVisibilityPanel
                    variant="director"
                    testId="assisted-ai-process-bar"
                    title="AI 导演协同进程"
                    statusTone={directorTone}
                    statusBadge={directorBadge}
                    currentAction={directorAction}
                    rationale={directorRationale}
                    capabilities={directorCaps}
                    warnings={latestWarnings}
                    defaultExpanded={false}
                    autoExpandWhenActive
                    deliverables={[
                      {
                        id: 'shots',
                        label: '分镜',
                        meta: `${shots.length}镜`,
                        ready: shots.length > 0,
                        onClick: () => {
                          if (activeShot) {
                            inspectStudioObject({
                              kind: 'shot',
                              id: activeShot.id,
                              projectId: project.id,
                              title: activeShot.title,
                              prompt: activeShot.prompt,
                              assetId: activeShot.asset_id || undefined,
                              previewUrl: activeShot.preview_url || undefined,
                              status: activeShot.status,
                              locked: activeShot.locked,
                              durationFrames: activeShot.duration_frames,
                            });
                          }
                        },
                      },
                      {
                        id: 'rendered',
                        label: '实片',
                        meta: `${renderedShotsCount}镜`,
                        ready: renderedShotsCount > 0,
                        onClick: () => setTakesOpen(true),
                      },
                      {
                        id: 'bible',
                        label: '角色锁',
                        meta: `${characters.length}项`,
                        ready: characters.length > 0,
                        onClick: () => setRightTab('bible'),
                      },
                      {
                        id: 'revisions',
                        label: '快照',
                        meta: `${historyItems.length + serverRevisions.length}版`,
                        ready: historyItems.length + serverRevisions.length > 0,
                        onClick: () => setRightTab('history'),
                      },
                    ]}
                    qc={{
                      status:
                        failedJobsList.length > 0
                          ? 'fail'
                          : latestWarnings.length > 0
                            ? 'warn'
                            : completedJobsCount > 0
                              ? 'pass'
                              : 'pending',
                      headline:
                        failedJobsList.length > 0
                          ? `${failedJobsList.length} 项镜头失败待重试`
                          : latestWarnings.length > 0
                            ? `连续性复核提示 ${latestWarnings.length} 条`
                            : completedJobsCount > 0
                              ? `已完成 ${completedJobsCount} 项渲染 · 支持一键回滚`
                              : `已保护 ${lockedShotsCount} 个锁定镜头`,
                      reworkCount: failedJobsList.length,
                      onRetryFailed: () => void handleRetryAssisted(),
                    }}
                    nextSteps={directorNextSteps}
                    isRunning={(activeJobsList.length > 0 && !aiPaused) || directorThinking}
                    isPaused={aiPaused}
                    hasFailed={failedJobsList.length > 0}
                    onStartOrResume={handleResumeAssisted}
                    onPause={() => void handlePauseAssisted()}
                    onStop={() => void handleStopAssisted()}
                    onTakeover={() => void handleTakeoverAssisted()}
                    onRetry={() => void handleRetryAssisted()}
                    onEditCurrent={() => setQuickEditOpen(true)}
                    editCurrentLabel="改当前镜"
                  />
                  );
                })()}

                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
                  {messages.map((m, idx) => {
                    const cleanMsgText = sanitizeDirectorText(m.text) || m.text;
                    const cleanWarnings = (m.critic_warnings || [])
                      .map((w) => sanitizeDirectorText(w))
                      .filter(Boolean);
                    return (
                    <div key={idx} className="space-y-2.5">
                      <div className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)]">
                          {m.role === 'user' ? <User className="h-3.5 w-3.5" /> : <FlowingNMark size={14} />}
                        </span>
                        <div className="flex-1 space-y-1.5 rounded-xl bg-[var(--surface-raised)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--text)]">
                          <div>{cleanMsgText}</div>
                          {cleanWarnings.length > 0 && (
                            <div className="space-y-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)]/60 px-2.5 py-1.5 text-[11px] text-[var(--text)]">
                              <div className="font-semibold text-[var(--accent)]">AI 导演连续性复核提示</div>
                              {cleanWarnings.map((w, wi) => (
                                <div key={wi}>· {w}</div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {m.proposals && m.proposals.length > 0 && (
                        <div className="space-y-2">
                          {m.proposals.map((opt) => {
                            const chosen = selectedOption === opt.option_id;
                            const cleanTitle = sanitizeDirectorText(opt.title) || opt.title;
                            const cleanDesc = sanitizeDirectorText(opt.description) || opt.description;
                            return (
                              <button
                                key={opt.option_id}
                                type="button"
                                onClick={() => setSelectedOption(opt.option_id)}
                                className={`flex w-full items-center gap-3 rounded-xl border p-2 text-left transition-all ${
                                  chosen
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg)]/50 hover:border-[var(--border)]'
                                }`}
                              >
                                <MediaPreview
                                  compact
                                  src={opt.preview_url}
                                  alt={cleanTitle}
                                  className="h-14 w-22 shrink-0 rounded-lg object-cover"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="truncate text-[13px] font-semibold text-[var(--text)]">
                                      {cleanTitle}
                                    </span>
                                    <span className="timecode shrink-0 text-[10.5px] text-[var(--accent)]">
                                      {formatShortDuration(opt.duration_frames)}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-[var(--muted)]">
                                    {cleanDesc}
                                  </p>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    );
                  })}
                </div>

                {/* Approve / Reject / Regenerate Actions + Pinned Chat Input */}
                <div className="shrink-0 pt-2">
                {messages.length <= 1 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {[
                      '把开场改为 3 秒强悬念特写镜头',
                      '增加一段人物微表情推进与反转镜头',
                      '统一全片冷调电影光影与景深层次',
                    ].map((starter) => (
                      <button
                        key={starter}
                        type="button"
                        onClick={() => sendDirectorPrompt(project.id, starter, planningDepth)}
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                      >
                        {starter}
                      </button>
                    ))}
                  </div>
                )}
                {!chosenProposal && (
                  <div className="mb-1.5 text-center text-[11px] text-[var(--muted-dim)]">
                    暂无待审提案 · 在下方输入导演指令后可在此采纳、拒绝或换一组
                  </div>
                )}
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    data-testid="ai-apply-proposal-btn"
                    disabled={!chosenProposal}
                    title={
                      chosenProposal
                        ? '采纳当前选中的导演方案并写入工程（随时可一键回滚）'
                        : '当前暂无待审导演方案，请先在下方发送导演指令生成提案'
                    }
                    onClick={handleConfirmApply}
                    className="btn-iris rounded-full py-1.5 text-[12.5px] font-medium disabled:opacity-40"
                  >
                    采纳方案
                  </button>
                  <button
                    type="button"
                    data-testid="ai-reject-proposal-btn"
                    disabled={!chosenProposal}
                    title={
                      chosenProposal
                        ? '拒绝当前待审方案，保持原工程与镜头序列不变'
                        : '当前暂无待审导演方案，无需执行拒绝操作'
                    }
                    onClick={() => void rejectDirectorProposal(project.id, undefined, latestDirectorMsg?.plan_id)}
                    className="flex items-center justify-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-1.5 text-[12.5px] text-[var(--muted)] hover:border-[var(--error)] hover:text-[var(--error)] disabled:opacity-40"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    <span>拒绝</span>
                  </button>
                  <button
                    type="button"
                    disabled={!chosenProposal}
                    title={
                      chosenProposal
                        ? '让 AI 导演重新提供另一组不同景别与节奏的备选方案'
                        : '当前暂无待审导演方案，请先在下方输入导演指令生成首组方案'
                    }
                    onClick={() => sendDirectorPrompt(project.id, '请提供另一组不同景别与节奏的备选方案', planningDepth)}
                    className="flex items-center justify-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>换一组</span>
                  </button>
                </div>

                {/* Chat Input with live @asset & @pack mentions + Microphone Dictation (A03-08, A14-04) */}
                <div className="mt-2 flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)]/60 py-1.5 pl-4 pr-1.5">
                  <AssetMentionInput
                    projectId={project.id}
                    value={chatInput}
                    onChange={setChatInput}
                    onSubmit={handleSend}
                    backendOnline={backendOnline}
                    testId="ai-director-chat-input"
                    placeholder="告诉你想怎样修改，或点右侧麦克风直接口述，输入 @ 引用素材…"
                    className="min-w-0 w-full bg-transparent text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none"
                  />
                  <VoiceDictationButton
                    value={chatInput}
                    onChange={setChatInput}
                    variant="icon"
                    tone="surface"
                    testId="assisted-voice-dictation-btn"
                  />
                  <button
                    type="button"
                    onClick={handleSend}
                    aria-label="发送导演指令"
                    className="btn-iris flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                </div>
              </div>
            )}

            {rightTab === 'bible' && (
              <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3 text-[12.5px]">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                  <div className="font-semibold text-[var(--text)]">跨集角色、服装与音色锁</div>
                  <p className="mt-1 text-[11.5px] text-[var(--muted)]">
                    无需跳页即可核对并锁定全系列人物外形、服装与声线，AI 导演提案与单镜重拍将自动遵循。
                  </p>
                </div>
                {(() => {
                  const savedSettingsChars = Array.isArray((project.settings as Record<string, unknown> | undefined)?.characters)
                    ? ((project.settings as Record<string, unknown>).characters as Array<Record<string, unknown>>)
                    : [];
                  return characters.map((ch) => {
                    const savedMeta = savedSettingsChars.find(
                      (sc) =>
                        String(sc.id || '').trim() === String(ch.id || '').trim() ||
                        String(sc.name || '').trim().toLowerCase() === ch.name.trim().toLowerCase(),
                    );
                    const effectiveCostume =
                      (savedMeta?.costume ? String(savedMeta.costume).trim() : '') || ch.costume;
                    const effectiveVoiceRaw =
                      (savedMeta?.voice ? String(savedMeta.voice).trim() : '') || ch.voice;
                    const effectiveExpression =
                      (savedMeta?.expression ? String(savedMeta.expression).trim() : '') || ch.expression;
                    const charKeyId = ch.id || ch.name;
                    const isInspectingThis =
                      (selectedStudioObject?.kind === 'character_bible' &&
                        (selectedStudioObject.id === charKeyId || selectedStudioObject.name === ch.name)) ||
                      (selectedStudioObject?.kind === 'pack' &&
                        ch.rawPack &&
                        selectedStudioObject.id === ch.rawPack.id);

                    return (
                      <div
                        key={ch.id}
                        className={`space-y-1 rounded-xl border bg-[var(--surface-raised)] p-3 transition ${
                          isInspectingThis
                            ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/35'
                            : 'border-[var(--border-subtle)]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[var(--text)]">
                            {ch.name} <span className="text-[11px] font-normal text-[var(--muted)]">· {ch.role}</span>
                          </span>
                          <span className="flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] text-[var(--accent)]">
                            <Lock className="h-2.5 w-2.5" />
                            已锁
                          </span>
                        </div>
                        <div className="text-[11.5px] text-[var(--muted)]">形象：{ch.appearance}</div>
                        <div className="text-[11.5px] text-[var(--muted)]">服装：{effectiveCostume}</div>
                        <div className="text-[11.5px] text-[var(--muted)]">
                          音色：{VOICE_PRESET_LABELS[effectiveVoiceRaw] || effectiveVoiceRaw}
                          {effectiveExpression ? ` · 表情：${effectiveExpression}` : ''}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
                          <button
                            type="button"
                            data-testid={`assisted-char-inspector-btn-${charKeyId}`}
                            title="在导演工作台右侧原地微调锁脸强度、服装造型、专属声线与演出表情"
                            onClick={() => {
                              if (ch.rawPack) {
                                inspectStudioObject({
                                  kind: 'pack',
                                  id: ch.rawPack.id,
                                  packType: ch.rawPack.pack_type,
                                  name: ch.rawPack.name,
                                  projectId: project.id,
                                  pack: ch.rawPack,
                                });
                                return;
                              }
                              const existingSettingsChars = Array.isArray(
                                (project.settings as Record<string, unknown> | undefined)?.characters,
                              )
                                ? ((project.settings as Record<string, unknown>).characters as Array<Record<string, unknown>>)
                                : [];
                              const alreadyPresent = existingSettingsChars.some(
                                (c) =>
                                  String(c.id || c.name || '') === charKeyId ||
                                  String(c.name || '') === ch.name,
                              );
                              if (!alreadyPresent) {
                                useStudioStore.setState((s) => ({
                                  projects: s.projects.map((p) =>
                                    p.id === project.id
                                      ? {
                                          ...p,
                                          settings: {
                                            ...p.settings,
                                            characters: [
                                              ...existingSettingsChars,
                                              {
                                                id: charKeyId,
                                                name: ch.name,
                                                role: ch.role,
                                                appearance: ch.appearance,
                                                costume: effectiveCostume,
                                                voice: effectiveVoiceRaw,
                                                ...(effectiveExpression ? { expression: effectiveExpression } : {}),
                                              },
                                            ],
                                          },
                                        }
                                      : p,
                                  ),
                                }));
                              }
                              inspectStudioObject({
                                kind: 'character_bible',
                                id: charKeyId,
                                name: ch.name,
                                role: ch.role,
                                appearance: ch.appearance,
                                costume: effectiveCostume,
                                voice: effectiveVoiceRaw,
                                expression: effectiveExpression,
                                projectId: project.id,
                              });
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                              isInspectingThis
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]'
                            }`}
                          >
                            <UserCheck className="h-3 w-3" />
                            <span>
                              {ch.rawPack && ch.rawPack.pack_type !== 'character'
                                ? '对象操控台'
                                : '人物操控台（锁脸/服装/声线/表情）'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const mention = `@${ch.name} `;
                              setChatInput((prev) => (prev.endsWith(mention) ? prev : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${mention}`));
                              setRightTab('chat');
                              setToast(`已将 @${ch.name} 引用填入导演对话`, 'info');
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                          >
                            <AtSign className="h-3 w-3" />
                            <span>@ 引用进导演对话</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openStudioDrawer('image', {
                                shotId: activeShot?.id,
                                promptPrefill: `角色定妆照：${ch.name}（${ch.role}），外观：${ch.appearance}，服装：${effectiveCostume}，电影棚拍半身肖像，干净中性背景，面部清晰且跨镜一致`,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                          >
                            <ImageIcon className="h-3 w-3" />
                            <span>AI 生成定妆照</span>
                          </button>
                          {(!ch.packType || ch.packType === 'character') && (
                            <button
                              type="button"
                              onClick={async () => {
                                if (!backendOnline) {
                                  setToast(`已登记角色「${ch.name}」专属形象模型训练请求（连接主控端后执行）`);
                                  return;
                                }
                                try {
                                  const res = await narralumeApi.trainCharacterLora(ch.id, 500);
                                  setToast(`已为角色「${ch.name}」派发专属身份模型训练任务（状态：${String(res.state || 'queued')}）`);
                                } catch (err) {
                                  setToast(`专属模型训练提示：${formatApiError(err)}`);
                                }
                              }}
                              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                            >
                              训练角色专属身份模型
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  });
                })()}
                <div className="mt-auto space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                  <div className="text-[12px] font-medium text-[var(--text)]">新增跨集角色锁</div>
                  <input
                    type="text"
                    value={newCharName}
                    onChange={(e) => setNewCharName(e.target.value)}
                    placeholder="角色姓名（如：记者顾川）"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
                  />
                  <input
                    type="text"
                    value={newCharCostume}
                    onChange={(e) => setNewCharCostume(e.target.value)}
                    placeholder="标志服装（如：灰蓝风衣 + 复古胶片机）"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
                  />
                  <button type="button" onClick={handleAddCharacterLock} className="btn-iris w-full rounded-lg py-1.5 text-[12px] font-medium">
                    写入角色设定并锁定
                  </button>
                </div>
              </div>
            )}

            {rightTab === 'history' && (
              <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto p-3 text-[12.5px]">
                <div className="flex items-center gap-1 rounded-lg bg-[var(--bg)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setShowAuditLogs(false)}
                    className={`flex-1 rounded-md py-1 ${!showAuditLogs ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                  >
                    版本检查点
                  </button>
                  <button
                    type="button"
                    data-testid="ai-audit-log-toggle"
                    onClick={() => setShowAuditLogs(true)}
                    className={`flex-1 rounded-md py-1 ${showAuditLogs ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                  >
                    导演操作日志 ({agentAuditLogs.length})
                  </button>
                </div>

                {showAuditLogs ? (
                  <div className="space-y-2">
                    {agentAuditLogs.length === 0 ? (
                      <p className="py-6 text-center text-[12px] text-[var(--muted)]">暂无记录，AI 导演提案、整理素材与批量派发将自动记录在此。</p>
                    ) : (
                      agentAuditLogs.slice(0, 25).map((lg, idx) => (
                        <div key={String(lg.id || idx)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-2.5 text-[11.5px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[var(--text)]">{formatAuditEventTitle(String(lg.event_type || '操作记录'))}</span>
                            <span className="timecode text-[10px] text-[var(--muted-dim)]">{String(lg.created_at || '').slice(11, 19)}</span>
                          </div>
                          <div className="mt-1 truncate text-[10.5px] text-[var(--muted)]">{formatAuditPayloadSummary(lg.payload)}</div>
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <>
                    <div className="rounded-xl border border-[var(--accent)]/50 bg-[var(--accent-soft)] p-3">
                      <div className="font-semibold text-[var(--text)]">当前工作版本</div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                        共 {shots.length} 个镜头 · 已锁定 {shots.filter((s) => s.locked).length} 镜
                      </div>
                    </div>
                    {historyItems.map((h, i) => (
                      <div key={`${h.revision}-${i}`} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--text)]">{h.label}</div>
                          <div className="timecode text-[11px] text-[var(--muted-dim)]">{h.ts}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => rollbackProjectRevision(project.id, h.revision)}
                          className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--accent)] hover:border-[var(--accent)]"
                        >
                          <Undo2 className="h-3 w-3" />
                          <span>回滚</span>
                        </button>
                      </div>
                    ))}
                    {serverRevisions.slice(0, 8).map((rev) => (
                      <div key={rev.id} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-2.5">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--text)]">{rev.command}</div>
                          <div className="timecode text-[10.5px] text-[var(--muted-dim)]">{rev.created_at.slice(11, 19)}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => rollbackProjectRevision(project.id, rev.id)}
                          className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          <Undo2 className="h-3 w-3" />
                          <span>恢复</span>
                        </button>
                      </div>
                    ))}
                    {historyItems.length === 0 && serverRevisions.length === 0 && (
                      <p className="py-6 text-center text-[12px] text-[var(--muted)]">
                        采纳方案后，改前快照将自动出现在这里，随时一键无损回滚。
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
          </aside>
        </div>

        {/* Global MediaCreationDrawer in AppShell is invoked via openStudioDrawer */}

        {/* Before / After Diff Preview Modal wired to /agent/plans/{id}/preview */}
        <Dialog.Root open={diffOpen} onOpenChange={setDiffOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-[680px] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--text)] shadow-2xl">
              <div className="flex items-center justify-between">
                <Dialog.Title className="flex items-center gap-2 text-[17px] font-semibold">
                  <GitCompareArrows className="h-4 w-4 text-[var(--accent)]" />
                  <span>改前 / 改后可视化差异预览</span>
                </Dialog.Title>
                <Dialog.Close className="text-[var(--muted)] hover:text-[var(--text)]">
                  <X className="h-4 w-4" />
                </Dialog.Close>
              </div>
              <Dialog.Description className="mt-1 text-[12.5px] text-[var(--muted)]">
                确认差异后再正式写入工程，已锁定镜头与历史版本均受保护，采纳后随时可一键撤销回滚。
              </Dialog.Description>
              {serverPreviewInfo && (
                <div className="mt-2.5 space-y-2 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2 text-[11.5px] text-[var(--text)]">
                  <div>{serverPreviewInfo}</div>
                  {serverPreviewOps.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[var(--muted)]">
                      {serverPreviewOps.slice(0, 6).map((op, idx) => (
                        <li key={idx}>
                          <span className="font-medium text-[var(--text)]">{String(op.command || op.op || '变更操作')}</span>
                          {op.title ? `：${sanitizeDirectorText(String(op.title))}` : op.prompt ? `：${sanitizeDirectorText(String(op.prompt)).slice(0, 48)}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                  {serverPreviewWarnings.length > 0 && (
                    <div className="rounded-md border border-[var(--cinema-mark)]/45 bg-[var(--surface)]/80 px-2.5 py-1.5 text-[11px] text-[var(--cinema-mark)]">
                      审校提示：{serverPreviewWarnings.join('；')}
                    </div>
                  )}
                </div>
              )}

              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
                  <div className="mb-2 text-[12px] font-medium text-[var(--muted)]">修改前（当前序列 · {shots.length} 镜）</div>
                  <MediaPreview src={activeShot?.preview_url} alt="修改前" className="aspect-[16/9] w-full rounded-lg object-cover" />
                  <div className="mt-2 text-[13px] font-medium">{activeShot?.title}</div>
                  <div className="timecode mt-1 text-[11.5px] text-[var(--muted)]">
                    当前总时长：{formatShortDuration(totalFrames)}
                  </div>
                </div>

                {(() => {
                  const ops = Array.isArray((chosenProposal as unknown as Record<string, unknown> | undefined)?.operations)
                    ? ((chosenProposal as unknown as Record<string, unknown>).operations as Array<Record<string, unknown>>)
                    : [];
                  const isUpdateOnly =
                    ops.length > 0 && ops.every((op) => ['update_shot', 'shot.update', 'patch_shot'].includes(String(op.command || op.op || '')));
                  const targetIdx = ops[0]?.shot_id ? shots.findIndex((s) => s.id === String(ops[0].shot_id)) : safeIdx;
                  const nextCount = isUpdateOnly ? shots.length : shots.length + 1;
                  const deltaFrames = isUpdateOnly ? 0 : chosenProposal?.duration_frames || 144;
                  return (
                    <div className="rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] p-3.5">
                      <div className="mb-2 text-[12px] font-medium text-[var(--accent)]">
                        {isUpdateOnly
                          ? `修改后（原位更新第 ${Math.max(1, targetIdx + 1)} 镜 · 共 ${nextCount} 镜）`
                          : `修改后（拟新增镜头 · ${nextCount} 镜）`}
                      </div>
                      <MediaPreview
                        src={chosenProposal?.preview_url}
                        alt="修改后"
                        className="aspect-[16/9] w-full rounded-lg object-cover"
                      />
                      <div className="mt-2 text-[13px] font-semibold">
                        {sanitizeDirectorText(chosenProposal?.title) || '方案一 · 中景跟随'}
                      </div>
                      <p className="mt-1 text-[11.5px] text-[var(--muted)]">
                        {sanitizeDirectorText(chosenProposal?.description)}
                      </p>
                      <div className="timecode mt-1 text-[11.5px] text-[var(--text)]">
                        变更后总时长：{formatShortDuration(totalFrames + deltaFrames)}
                        {deltaFrames > 0 ? `（+${formatShortDuration(deltaFrames)}）` : '（时长不变，原镜更新）'}
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="mt-5 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setDiffOpen(false);
                    void rejectDirectorProposal(project.id, undefined, latestDirectorMsg?.plan_id);
                  }}
                  className="rounded-full border border-[var(--border)] px-4 py-1.5 text-[13px] text-[var(--muted)] hover:text-[var(--error)]"
                >
                  拒绝此方案
                </button>
                <button
                  type="button"
                  data-testid="ai-diff-confirm-apply"
                  onClick={handleConfirmApply}
                  className="btn-iris rounded-full px-5 py-1.5 text-[13px] font-medium"
                >
                  确认差异并采纳
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Flush Edge-to-Edge Bottom Sequence & Generate Bar (Zero floating card gap) */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 py-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => jumpToShot(Math.max(0, safeIdx - 1))}
              title="上一镜"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] p-1.5 text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => jumpToShot(Math.min(shots.length - 1, safeIdx + 1))}
              title="下一镜"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] p-1.5 text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
            >
              <SkipForward className="h-3.5 w-3.5" />
            </button>
            <span className="timecode text-[12px] text-[var(--muted)]">
              {shots.length === 0 ? '共 0 镜' : `第 ${safeIdx + 1} / ${shots.length} 镜`}
            </span>
            {(a1TrackCount > 0 || t1TrackCount > 0) && (
              <span className="hidden rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)] xl:inline-block">
                {a1TrackCount > 0 ? `配音 ${a1TrackCount}` : ''}
                {a1TrackCount > 0 && t1TrackCount > 0 ? ' · ' : ''}
                {t1TrackCount > 0 ? `字幕 ${t1TrackCount}` : ''}
              </span>
            )}
          </div>

          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
            {shots.map((shot, idx) => (
              <button
                key={shot.id}
                type="button"
                onClick={() => jumpToShot(idx)}
                className={`relative h-[46px] w-[92px] shrink-0 overflow-hidden rounded-lg border bg-[#151515] transition-all ${
                  idx === safeIdx ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40' : 'border-[var(--border-subtle)] opacity-80 hover:opacity-100'
                }`}
              >
                <MediaPreview compact src={shot.preview_url} alt={shot.title} className="h-full w-full object-cover" />
                <span className="timecode absolute bottom-1 left-1.5 text-[10px] text-white drop-shadow">
                  {String(idx + 1).padStart(2, '0')} · {formatShortDuration(shot.duration_frames)}
                </span>
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={!activeShot || activeShot.locked}
            title={
              !activeShot
                ? '当前工程还没有分镜镜头，请先新增镜头或让 AI 导演生成开场方案'
                : activeShot.locked
                  ? '当前镜头已锁定受保护，请先解锁后再提交生成'
                  : '提交当前选中镜头至算力队列生成预览视频'
            }
            onClick={() => activeShot && submitShotGenerate(project.id, activeShot.id)}
            className="btn-iris flex shrink-0 items-center gap-2 rounded-full px-5 py-2 text-[13px] font-medium disabled:opacity-40"
          >
            <Sparkles className="h-4 w-4" />
            <span>生成当前镜头</span>
          </button>
        </div>

        {/* Live Visual Execution Dock (Hidden Automatically When Idle so Bottom Is Never Obstructed) */}
        <LiveExecutionDock
          visible
          defaultMinimized={activeJobsList.length === 0}
          modeLabel="AI 辅助导演"
          statusTitle={
            aiPaused
              ? '已暂停 AI 批量生成 · 可随时手动调整'
              : activeJobsList.length > 0
                ? `正在生成 ${activeJobsList.length} 个镜头任务`
                : failedJobsList.length > 0
                  ? `${failedJobsList.length} 项任务需要重试`
                  : shots.length === 0
                    ? '待创建分镜 · 点击左侧「新增镜头」开始'
                    : `当前选中：镜头 ${safeIdx + 1}/${shots.length} · ${activeShot?.title || '准备就绪'}`
          }
          statusSubtitle={
            activeJobsList.length > 0
              ? '生成期间可随时暂停、单镜改词或切入专业手动时间轴接管'
              : '点击「开始执行」生成当前镜头，或随时暂停 / 人工接管微调'
          }
          previewUrl={
            livePreview.hasLivePreview && livePreview.previewUrl
              ? livePreview.previewUrl
              : activeTake?.preview_url || activeShot?.preview_url
          }
          progressPct={aiProgressPct}
          rationale={
            chosenProposal
              ? `依据「${planningDepth === 'deep' ? '深度复核' : '快速方案'}」与 ${continuityLocks.length} 项画面锁生成方案，${shots.filter((s) => s.locked).length} 个锁定镜头受保护。`
              : `协同微调第 ${safeIdx + 1}/${shots.length} 镜，支持随时暂停、停止、改词或回滚历史版本。`
          }
          capabilities={[
            'AI 分镜导演',
            planningDepth === 'deep' ? '深度连续性复核' : '快速方案推演',
            characters.length > 0 ? `角色锁 (${characters.length})` : '画面一致性锁',
          ]}
          deliverablesSummary={`分镜 ${shots.length} 镜 · 已完成任务 ${completedJobsCount} 项`}
          qcSummary={
            failedJobsList.length > 0
              ? `${failedJobsList.length} 项待重试`
              : (latestDirectorMsg?.critic_warnings?.length || 0) > 0
                ? `${latestDirectorMsg?.critic_warnings?.length} 条连续性复核提示`
                : '镜头连续性正常'
          }
          nextStep={chosenProposal ? '确认差异并写入工程' : '继续对话微调或切入精剪'}
          isRunning={activeJobsList.length > 0 && !aiPaused}
          isPaused={aiPaused}
          hasFailed={failedJobsList.length > 0}
          stages={[
            { id: 'plan', label: '导演构思', state: messages.length > 0 ? 'done' : 'active' },
            { id: 'shot', label: `分镜确认 (${shots.length}镜)`, state: shots.length > 0 ? 'done' : 'pending' },
            {
              id: 'gen',
              label: '画面/视频生成',
              state: aiPaused ? 'paused' : activeJobsList.length > 0 ? 'active' : completedJobsCount > 0 ? 'done' : 'pending',
            },
            { id: 'edit', label: '精剪成片', state: 'pending' },
          ]}
          jobs={liveJobs.slice(0, 6).map((j) => {
            const stLow = String(j.state || '').toLowerCase();
            return {
              id: String(j.id),
              title:
                String(j.kind) === 'video.generate'
                  ? 'AI 视频生成'
                  : String(j.kind) === 'image.keyframe' || String(j.kind) === 'image.generate'
                    ? 'AI 关键帧生图'
                    : String(j.kind) === 'render.final'
                      ? '多轨成片渲染'
                      : String(j.kind || '创作任务'),
              status:
                stLow === 'succeeded'
                  ? '已完成'
                  : stLow === 'running'
                    ? '生成中'
                    : stLow === 'waiting_device'
                      ? '等待算力上线'
                      : stLow === 'failed'
                        ? '失败'
                        : stLow === 'canceled' || stLow === 'cancelled'
                          ? '已停止'
                          : '排队中',
              stateRaw: stLow,
            };
          })}
          onStartOrResume={handleResumeAssisted}
          onPause={() => void handlePauseAssisted()}
          onTakeover={() => void handleTakeoverAssisted()}
          onRetry={() => void handleRetryAssisted()}
          onStop={() => void handleStopAssisted()}
          onOpenSettings={() => openMediaStudioForShot(activeShot)}
          onRetryJob={(jid) => {
            narralumeApi
              .retryJob(jid)
              .then(() => setToast('已重新提交该任务', 'success'))
              .catch((err) => setToast(`重试失败：${formatApiError(err)}`, 'error'));
          }}
          onCancelJob={(jid) => {
            narralumeApi
              .cancelJob(jid)
              .then(() => setToast('主控已确认取消该任务', 'success'))
              .catch((err) => setToast(`取消失败：${formatApiError(err)}`, 'error'));
          }}
        />
      </div>
    </AppShell>
  );
};

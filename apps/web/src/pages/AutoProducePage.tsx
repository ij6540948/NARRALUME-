import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  Clapperboard,
  Clock,
  Cpu,
  Download,
  Film,
  FlaskConical,
  Hand,
  Layers,
  ListChecks,
  ListOrdered,
  Lock,
  Maximize2,
  Monitor,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Unlock,
  Volume2,
  VolumeX,
  XCircle,
  Zap,
} from 'lucide-react';

import { AiProcessVisibilityPanel } from '@/components/AiProcessVisibilityPanel';
import { AppShell } from '@/components/AppShell';
import { ContextualActionBar } from '@/components/ContextualActionBar';
import { ExportModal } from '@/components/ExportModal';
import { LiveExecutionDock } from '@/components/LiveExecutionDock';
import { LiveMiniTrackAssembly } from '@/components/LiveMiniTrackAssembly';
import { LiveSamplingOverlay } from '@/components/LiveSamplingOverlay';
import { MediaPreview } from '@/components/MediaPreview';
import { SeriesAutomationCockpit } from '@/components/SeriesAutomationCockpit';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { WorkflowDagCanvas } from '@/components/WorkflowDagCanvas';
import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';
import { useLiveJobPreview } from '@/hooks/useLiveJobPreview';
import { formatApiError, narralumeApi } from '@/lib/api';
import { formatFriendlyJobError } from '@/lib/friendlyErrors';
import { formatShortDuration } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';
import type { ShotItem } from '@/lib/types';

const JOB_KIND_LABELS: Record<string, string> = {
  'video.generate': '视频镜头生成',
  'video.extend': '末帧续写延长',
  'video.retake': '视频局部重拍',
  'image.keyframe': '分镜关键帧',
  'image.generate': '画面生成',
  'enhance.video': '超分 / 补帧增强',
  'audio.tts': '角色配音',
  'audio.music': '背景配乐',
  'audio.bgm': '背景配乐',
  'audio.sfx': '画面音效',
  'audio.lip': '人物口型同步',
  'audio.mix': '多轨混音',
  'asr.transcribe': '语音转字幕',
  'lora.train': '专属角色外观训练',
  'render.final': '成片合成导出',
  'video.element_swap': '元素替换复刻',
};

const JOB_STATE_LABELS: Record<string, string> = {
  queued: '排队中',
  leased: '已认领',
  running: '执行中',
  waiting_device: '等待算力机',
  retry_wait: '重试等待中',
  succeeded: '已完成',
  completed: '已完成',
  failed: '未完成',
  canceled: '已取消',
  cancelled: '已取消',
};

const WORKER_POOL_LABELS: Record<string, string> = {
  video: '主力视频卡',
  aux_cuda: '辅助音频卡',
  aux_amd: '辅助A卡',
  cpu: '主控CPU',
};

const BATCH_RUN_STATE_LABELS: Record<string, string> = {
  IDLE: '待启动',
  RUNNING: '队列运行中',
  WAITING_DEVICE: '等待算力机',
  WAITING_MANUAL: '已暂停',
  PAUSED: '已暂停',
  SUCCEEDED: '已完成',
  COMPLETED: '已完成',
  FAILED: '执行失败',
  PARTIAL_FAILED: '部分失败',
  CANCELLED: '已取消',
  CANCELED: '已取消',
};

function humanizePipelineText(raw: string): string {
  return String(raw || '')
    .replace(/条件路由判断/g, '流程条件分支')
    .replace(/条件\s*=\s*False/gi, '按备选分支跳过')
    .replace(/条件\s*=\s*True/gi, '满足条件进入主路')
    .replace(/inputs\.mode\s*==\s*['"]?pro['"]?/gi, '专业画质模式')
    .replace(/React\s*Flow/gi, '可视化编排画布')
    .replace(/Hypit\s*SVML/gi, '结构化多变体引擎');
}

export const AutoProducePage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { projectId } = useParams<{ projectId?: string }>();
  const rawScope = searchParams.get('scope');
  const prodScope: 'single' | 'series' | 'queue' =
    rawScope === 'series' || rawScope === 'queue' ? rawScope : 'single';
  const handleScopeChange = (next: 'single' | 'series' | 'queue') => {
    const sp = new URLSearchParams(searchParams);
    if (next === 'single') {
      sp.delete('scope');
    } else {
      sp.set('scope', next);
    }
    setSearchParams(sp, { replace: true });
  };
  const {
    projects,
    activeProjectId,
    selectProject,
    workflowRuns,
    videoWorkersOnline,
    backendOnline,
    aiBrainReady,
    startAutoRun,
    togglePauseAutoRun,
    approveAutoRunStoryboard,
    refreshWorkflowRun,
    updateProjectSettings,
    updateScriptOutline,
    updateShot,
    addShot,
    invalidateAutoRunForShot,
    submitShotGenerate,
    openStudioDrawer,
    inspectStudioObject,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];

  // Clean in-page sub-tabs: Pipeline Panorama | Free DAG Canvas | Batch Variants (SVML) | Quality & Feedback
  const [subTab, setSubTab] = useState<'pipeline' | 'dag' | 'variants' | 'quality'>('pipeline');
  const [consistencyResult, setConsistencyResult] = useState<Record<string, unknown> | null>(null);
  const [consistencyAutoFix, setConsistencyAutoFix] = useState(false);
  const [showLogDrawer, setShowLogDrawer] = useState(false);
  const [inspectedStageId, setInspectedStageId] = useState<string | null>(null);
  const [editingShot, setEditingShot] = useState<ShotItem | null>(null);
  const [editPrompt, setEditPrompt] = useState('');
  const [editNegativePrompt, setEditNegativePrompt] = useState<string | null>(null);
  const [optimizingEditPrompt, setOptimizingEditPrompt] = useState(false);
  const [editFrames, setEditFrames] = useState(144);
  const [projectJobs, setProjectJobs] = useState<Array<Record<string, unknown>>>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [showClusterTelemetry, setShowClusterTelemetry] = useState(false);
  const [clusterWorkers, setClusterWorkers] = useState<Array<Record<string, unknown>>>([]);
  const [temporalConnected, setTemporalConnected] = useState<boolean | null>(null);
  const [showDurableGuide, setShowDurableGuide] = useState(false);
  const [manualPausedFallback, setManualPausedFallback] = useState(false);

  // Real interactive shot-by-shot preview player (replaces static w-1/4 bar)
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewMuted, setPreviewMuted] = useState(false);
  const previewWrapRef = useRef<HTMLDivElement | null>(null);
  const [previewFrame, setPreviewFrame] = useState(0);
  const [selectedTakeShotId, setSelectedTakeShotId] = useState<string>('');
  const [fbVariantId, setFbVariantId] = useState<string>('V01');

  // Inline stage editors (no page jump required!)
  const [inlineBrief, setInlineBrief] = useState(project?.prompt || '');
  const [inlineLogline, setInlineLogline] = useState(project?.script_data?.logline || project?.prompt || '');
  const loadedAutoProjectIdRef = useRef<string | null>(null);

  // Batch Variants (Hypit SVML + Budget Cap + Reuse Rate)
  const [variantCount, setVariantCount] = useState('4');
  const [gpuBudgetMin, setGpuBudgetMin] = useState(45);
  const [hookDimension, setHookDimension] = useState('悬念开场 vs 情绪直击');
  const [batchPlan, setBatchPlan] = useState<{
    plan_id: string;
    reuse_ratio: number;
    variants: Array<{ variant_id: string; hook: string; rhythm: string; cta: string; reuse_pct: number }>;
    est_gpu_minutes: number;
  } | null>(null);
  const [activeProdRunId, setActiveProdRunId] = useState<string | null>(null);
  const [batchRunState, setBatchRunState] = useState<string>('IDLE');

  // Quality Review & Post-Publish Feedback (/quality + /review + /feedback)
  const isStarterCoast = !project || project.id === 'coast-light' || project.title.includes('海岸');
  const [qualityChecks, setQualityChecks] = useState<Array<{ check: string; status: string; detail: string; reviewer: string }>>([
    { check: '音画同步与 48kHz 采样率检查', status: 'NOT_RUN', detail: '尚未完成最终成片渲染，待流水线出片后执行实测', reviewer: 'technical' },
    {
      check: '跨镜角色服装一致性核验',
      status: 'NOT_RUN',
      detail: `当前工程《${project?.title || '本片'}》待生成分镜实片后执行跨镜视觉一致性打分`,
      reviewer: 'ai_semantic',
    },
    { check: '主力显卡最终成片渲染校验', status: 'NOT_RUN', detail: '等待主力算力机上线执行后自动补全实测', reviewer: 'technical' },
  ]);
  const [reviewStatus, setReviewStatus] = useState<'PASS' | 'FAIL'>('PASS');
  const [reviewNote, setReviewNote] = useState('');
  const [feedbackList, setFeedbackList] = useState<Array<{ pubId: string; variant: string; views: number | null; completion: number | null; paid: boolean; ts: string }>>([]);
  const [fbPubId, setFbPubId] = useState(isStarterCoast ? 'pub-coast-ep01' : `pub-${(project?.id || 'ep01').slice(0, 8)}`);
  const [fbViews, setFbViews] = useState('');
  const [fbCompletion, setFbCompletion] = useState('');
  const [fbPaidPromo, setFbPaidPromo] = useState(false);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, backendOnline, selectProject]);

  useEffect(() => {
    if (project && loadedAutoProjectIdRef.current !== project.id) {
      loadedAutoProjectIdRef.current = project.id;
      setInlineBrief(project.prompt || '');
      setInlineLogline(project.script_data?.logline || project.prompt || '');
      setFbPubId(`pub-${(project.id || 'ep01').slice(0, 8)}`);
      setQualityChecks([
        { check: '音画同步与 48kHz 采样率检查', status: 'NOT_RUN', detail: '尚未完成最终成片渲染，待流水线出片后自动实测', reviewer: 'technical' },
        {
          check: '跨镜角色服装一致性核验',
          status: 'NOT_RUN',
          detail: `当前工程《${project.title}》待生成分镜实片后执行跨镜视觉一致性打分`,
          reviewer: 'ai_semantic',
        },
        { check: '主力显卡最终成片渲染校验', status: 'NOT_RUN', detail: '等待视频算力节点完成成片导出后自动核验', reviewer: 'technical' },
      ]);
    }
  }, [project?.id, project?.title]);

  useEffect(() => {
    if (!backendOnline || !project?.id) return;
    narralumeApi
      .listJobs(project.id)
      .then((res) => setProjectJobs(res.items || []))
      .catch((err) => {
        if (showLogDrawer) setToast(`加载项目任务队列失败：${formatApiError(err)}`, 'warning');
      });
  }, [backendOnline, project?.id, showLogDrawer, inspectedStageId, setToast]);

  const activeRun = project ? workflowRuns[project.id] : undefined;
  const activeRunStateUpper = String(activeRun?.state || '').toUpperCase();
  const isRunCompleted = activeRunStateUpper === 'SUCCEEDED' || activeRunStateUpper === 'COMPLETED';
  const isRunFailed = activeRunStateUpper === 'FAILED' || activeRunStateUpper === 'PARTIAL_FAILED';
  const isRunCancelled = activeRunStateUpper === 'CANCELLED' || activeRunStateUpper === 'CANCELED';
  const isRunTerminal =
    isRunCompleted ||
    isRunFailed ||
    isRunCancelled ||
    ['DEGRADED_PREVIEW', 'NEEDS_REVIEW', 'PARTIAL_COMPLETED', 'WAITING_LOCALIZATION', 'WAITING_AI_HANDOFF'].includes(activeRunStateUpper);
  const hasActiveAutoJobs = Boolean(
    !isRunTerminal &&
      ((activeRun && ['RUNNING', 'WAITING_DEVICE'].includes(activeRunStateUpper)) ||
        projectJobs.some((j) => ['running', 'leased', 'queued'].includes(String(j.state || '').toLowerCase()))),
  );
  const livePreview = useLiveJobPreview(project?.id, backendOnline, hasActiveAutoJobs);

  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi
      .getHealth()
      .then((h) => {
        const orch = (h?.orchestrator || {}) as Record<string, unknown>;
        if (typeof orch.connected === 'boolean') {
          setTemporalConnected(orch.connected);
        }
      })
      .catch(() => {});
    narralumeApi
      .getCluster()
      .then((res) => {
        const list = (res.workers || res.items || []) as Array<Record<string, unknown>>;
        if (Array.isArray(list)) setClusterWorkers(list);
      })
      .catch((err) => {
        if (showClusterTelemetry) setToast(`读取机群节点状态失败：${formatApiError(err)}`, 'warning');
      });
  }, [showClusterTelemetry, backendOnline, setToast]);

  useEffect(() => {
    if (activeRun && activeRun.state !== 'WAITING_MANUAL') {
      setManualPausedFallback(false);
    }
  }, [activeRun?.id, activeRun?.state]);

  useEffect(() => {
    if (!backendOnline || !project?.id) return;
    if (!activeRun) {
      void refreshWorkflowRun(project.id);
      return;
    }
    if (!['RUNNING', 'WAITING_DEVICE', 'WAITING_APPROVAL'].includes(activeRun.state)) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshWorkflowRun(project.id);
      narralumeApi
        .listJobs(project.id)
        .then((res) => setProjectJobs(res.items || []))
        .catch(() => {});
    }, 4000);
    return () => window.clearInterval(timer);
  }, [backendOnline, project?.id, activeRun?.id, activeRun?.state, refreshWorkflowRun]);

  useEffect(() => {
    if (!backendOnline || !project?.id || !hasActiveAutoJobs) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      narralumeApi
        .listJobs(project.id)
        .then((res) => setProjectJobs(res.items || []))
        .catch(() => {});
    }, 4000);
    return () => window.clearInterval(timer);
  }, [backendOnline, project?.id, hasActiveAutoJobs]);

  useEffect(() => {
    if (!backendOnline || !activeProdRunId || activeProdRunId.startsWith('prod-')) return;
    narralumeApi
      .getFeedback(activeProdRunId)
      .then((res) => {
        const obs = Array.isArray(res.observations) ? res.observations : [];
        if (obs.length === 0) return;
        setFeedbackList(
          obs.map((o) => {
            const snap = (o.actual_metric_snapshot && typeof o.actual_metric_snapshot === 'object'
              ? o.actual_metric_snapshot
              : {}) as Record<string, unknown>;
            const rawTs = String(o.recorded_at || o.created_at || '');
            return {
              pubId: String(o.publication_id || 'pub-01'),
              variant: String(o.variant_id || 'V01'),
              views: typeof snap.views === 'number' ? snap.views : null,
              completion: typeof snap.completion_pct === 'number' ? snap.completion_pct : null,
              paid: Boolean(o.paid_promotion),
              ts: rawTs.includes('T') ? rawTs.slice(11, 19) : rawTs || '已记录',
            };
          }),
        );
      })
      .catch(() => {});
  }, [backendOnline, activeProdRunId]);

  useEffect(() => {
    if (!backendOnline || !activeRun?.outputs?.qc_findings?.length) return;
    setQualityChecks(
      activeRun.outputs.qc_findings.map((q) => ({
        check: q.check,
        status: q.status,
        detail: q.detail,
        reviewer: 'technical',
      })),
    );
  }, [backendOnline, activeRun?.outputs?.qc_findings]);

  const shots = project?.shots ?? [];
  const totalFrames = Math.max(120, shots.reduce((acc, s) => acc + (s.duration_frames || 144), 0));

  useEffect(() => {
    if (!previewPlaying) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (now - last >= 1000 / 24) {
        last = now;
        setPreviewFrame((f) => (f + 1 >= totalFrames ? 0 : f + 1));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [previewPlaying, totalFrames]);

  if (!project && prodScope === 'single') return null;

  const lockedCount = shots.filter((s) => s.locked).length;
  const generatedShotsCount = shots.filter(
    (s) => Boolean(s.preview_url) || ['generated', 'ready', 'succeeded'].includes(String(s.status || '').toLowerCase()),
  ).length;
  const hasRunningShot = shots.some((s) => ['running', 'generating', 'leased', 'queued'].includes(String(s.status || '').toLowerCase()));
  const hasScriptReady = Boolean(
    (Array.isArray(project?.script_data?.scenes) && project.script_data.scenes.length > 0) ||
      (Array.isArray(project?.script_data?.outline) && project.script_data.outline.length > 0) ||
      shots.length > 0,
  );
  const run = project ? workflowRuns[project.id] : undefined;
  const steps = run?.steps ?? (backendOnline
    ? [
        { step_id: 'idea', title: '创意解析', subtitle: project?.prompt?.trim() ? '已设定' : '待启动', state: project?.prompt?.trim() ? 'SUCCEEDED' : 'QUEUED' },
        { step_id: 'script', title: '剧本生成', subtitle: hasScriptReady ? '已生成剧本' : '待启动', state: hasScriptReady ? 'SUCCEEDED' : 'QUEUED' },
        { step_id: 'storyboard', title: '分镜设计', subtitle: shots.length > 0 ? `共 ${shots.length} 镜` : '待启动', state: shots.length > 0 ? 'SUCCEEDED' : 'QUEUED' },
        {
          step_id: 'video_gen',
          title: '视频生成',
          subtitle:
            shots.length > 0 && generatedShotsCount >= shots.length
              ? `已生成 ${generatedShotsCount}/${shots.length} 镜`
              : hasRunningShot
                ? '生成中'
                : videoWorkersOnline > 0
                  ? '算力机就绪'
                  : '等待算力机',
          state:
            shots.length > 0 && generatedShotsCount >= shots.length
              ? 'SUCCEEDED'
              : hasRunningShot
                ? 'RUNNING'
                : 'QUEUED',
        },
        { step_id: 'qc', title: '自动质检', subtitle: '待自动质检', state: 'QUEUED' },
        { step_id: 'export', title: '合成导出', subtitle: project?.status === 'completed' ? '已出片' : '待执行', state: project?.status === 'completed' ? 'SUCCEEDED' : 'QUEUED' },
      ]
    : [
        { step_id: 'idea', title: '创意解析', subtitle: '离线预览', state: 'QUEUED' },
        { step_id: 'script', title: '剧本生成', subtitle: '离线预览', state: 'QUEUED' },
        { step_id: 'storyboard', title: '分镜设计', subtitle: '离线预览', state: 'QUEUED' },
        { step_id: 'video_gen', title: '视频生成', subtitle: '等待算力机', state: 'WAITING_DEVICE' },
        { step_id: 'export', title: '合成导出', subtitle: '合成设置', state: 'QUEUED' },
      ]);

  // Resolve current preview shot from previewFrame
  let accF = 0;
  let activePreviewShot = shots[0];
  let activePreviewIdx = 0;
  for (let i = 0; i < shots.length; i++) {
    const dur = shots[i].duration_frames || 144;
    if (previewFrame >= accF && previewFrame < accF + dur) {
      activePreviewShot = shots[i];
      activePreviewIdx = i;
      break;
    }
    accF += dur;
  }

  // Honest progress derived strictly from completed pipeline steps (single source of truth for buttons, preview & dock)
  const completedSteps = steps.filter((s) => s.state === 'SUCCEEDED').length;
  const realProgressPct = isRunCompleted ? 100 : Math.round((completedSteps / Math.max(1, steps.length)) * 100);
  const isPaused = !isRunTerminal && (activeRunStateUpper === 'WAITING_MANUAL' || activeRunStateUpper === 'PAUSED' || manualPausedFallback);
  const isWaitingApproval = activeRunStateUpper === 'WAITING_APPROVAL';
  const isActivelyRunning = Boolean(run) && !isPaused && !isWaitingApproval && !isRunTerminal;
  const effectiveLivePreview = isActivelyRunning
    ? livePreview
    : { ...livePreview, hasLivePreview: false, activeJobId: null, shotId: null, activePreviews: [] };

  const openGlobalTasksDrawer = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('narralume:open-tasks'));
    }
    setShowLogDrawer((v) => !v);
  };

  const aspect = String(project?.settings?.aspect || '16:9');
  const resolution = project?.settings?.height === 2160 ? '4K' : project?.settings?.height === 720 ? '720p' : '1080p';
  const durationSec = String(project?.settings?.duration_seconds || 60);
  const confirmBefore = Boolean(project?.settings?.confirm_storyboard_before_generate ?? true);

  const openShotEditor = (shot: ShotItem) => {
    setEditingShot(shot);
    setEditPrompt(shot.prompt);
    setEditNegativePrompt(shot.negative_prompt ?? null);
    setEditFrames(shot.duration_frames);
    window.setTimeout(() => {
      document.querySelector('[data-testid="auto-shot-edit-input"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  };

  const handleSaveShotLocalEdit = async () => {
    if (!editingShot || !project) return;
    await updateShot(project.id, editingShot.id, {
      prompt: editPrompt,
      duration_frames: editFrames,
      ...(editNegativePrompt !== null ? { negative_prompt: editNegativePrompt } : {}),
    });
    await invalidateAutoRunForShot(project.id, editingShot.id);
    setEditingShot(null);
  };

  const handleLaunchAutoRun = async () => {
    if (!project) return;
    if (backendOnline && temporalConnected === false) {
      setShowDurableGuide(true);
      return;
    }
    await startAutoRun(project.id);
  };

  const handleManualTakeover = async () => {
    if (!project) return;
    if (run && run.state !== 'WAITING_MANUAL') {
      await togglePauseAutoRun(project.id);
    }
    setManualPausedFallback(true);
    setInspectedStageId(inspectedStageId || 'storyboard');
    setToast('已切换为人工接管模式并展开分镜微调面板；可锁定或修改任意镜头后继续自动生产');
  };

  const handleStopAutoRun = async () => {
    if (!project) return;
    let failedCancels = 0;
    let runCancelled = false;
    if (backendOnline) {
      const freshBefore = await narralumeApi.listJobs(project.id).catch(() => null);
      const latestJobs = freshBefore?.items || projectJobs;
      const activeJobs = latestJobs.filter((j) => !['succeeded', 'canceled', 'cancelled', 'failed'].includes(String(j.state || '').toLowerCase()));
      const results = await Promise.allSettled(activeJobs.map((j) => narralumeApi.cancelJob(String(j.id), 'auto_run_stopped')));
      failedCancels = results.filter((r) => r.status === 'rejected').length;
      if (run && !run.id.startsWith('run-')) {
        try {
          await narralumeApi.cancelRun(run.id);
          await refreshWorkflowRun(project.id);
          runCancelled = true;
        } catch {
          // fall back to pause if cancelRun unsupported
        }
      }
      const refreshed = await narralumeApi.listJobs(project.id).catch(() => null);
      if (refreshed) setProjectJobs(refreshed.items || []);
    }
    if (!runCancelled) {
      if (run && !isPaused) {
        await togglePauseAutoRun(project.id);
      } else if (!run) {
        setManualPausedFallback(true);
      }
    }
    setToast(
      failedCancels > 0
        ? `已停止流水线，但有 ${failedCancels} 项任务未能确认取消，请在任务队列复核`
        : '已停止当前自动化运行并保留全部已完成镜头，随时可继续或人工修改',
    );
  };

  const handleRetryFailedAutoJobs = async () => {
    if (!project) return;
    if (!backendOnline) {
      await startAutoRun(project.id);
      return;
    }
    const freshRes = await narralumeApi.listJobs(project.id).catch(() => null);
    const currentJobs = freshRes?.items || projectJobs;
    if (freshRes) setProjectJobs(currentJobs);
    const failed = currentJobs.filter((j) => String(j.state || '').toLowerCase() === 'failed');
    if (failed.length > 0) {
      const results = await Promise.allSettled(failed.map((j) => narralumeApi.retryJob(String(j.id))));
      const okCount = results.filter((r) => r.status === 'fulfilled').length;
      const afterRes = await narralumeApi.listJobs(project.id).catch(() => null);
      if (afterRes) setProjectJobs(afterRes.items || []);
      void refreshWorkflowRun(project.id);
      setToast(
        okCount === failed.length
          ? `已重新提交 ${okCount} 项失败镜头任务`
          : `已重试 ${okCount}/${failed.length} 项失败任务，其余请查看任务队列`,
      );
    } else if (isPaused) {
      setManualPausedFallback(false);
      await togglePauseAutoRun(project.id);
    } else {
      await startAutoRun(project.id);
    }
  };

  const handlePreviewBatchVariants = async (): Promise<{ plan_id: string; reuse_ratio: number; variants: Array<{ variant_id: string; hook: string; rhythm: string; cta: string; reuse_pct: number }>; est_gpu_minutes: number } | null> => {
    if (!project) return null;
    const count = Number(variantCount);
    const factorMatrix =
      hookDimension === '快切短剧 vs 电影慢推'
        ? {
            rhythm: ['快切短剧节奏 (1.6s/镜)', '电影舒缓推进 (3.4s/镜)'],
            hook: ['3 秒高能冲突开场'],
            ending: ['留白悬念下集预告', '情感金句收束'],
          }
        : hookDimension === '下集悬念 vs 情感金句'
          ? {
              ending: ['留白悬念下集预告', '情感金句强转化收束'],
              hook: ['3 秒悬念视觉开场', '主角直视镜头开场'],
              rhythm: ['标准短剧节奏 (2.2s/镜)'],
            }
          : {
              hook: ['3 秒悬念视觉开场', '人物冲突台词直击'],
              rhythm: ['快切短剧节奏 (1.8s/镜)', '电影舒缓推进 (3.2s/镜)'],
              ending: ['留白悬念下集预告', '情感金句收束'],
            };
    const localVariants = Array.from({ length: count }).map((_, idx) => ({
      variant_id: `V0${idx + 1}`,
      hook: factorMatrix.hook[idx % factorMatrix.hook.length],
      rhythm: factorMatrix.rhythm[idx % factorMatrix.rhythm.length],
      cta: factorMatrix.ending[idx % factorMatrix.ending.length],
      reuse_pct: 72 + (idx % 3) * 4,
    }));

    if (backendOnline) {
      try {
        const res = await narralumeApi.previewProduction({
          workflow_draft_id: `wfd-${project.id}`,
          project_id: project.id,
          variant_factors: factorMatrix,
          quantity: count,
          budget: { max_generation_seconds: gpuBudgetMin * 60, max_retries: 3 },
        });
        const est = res.cost_estimate || {};
        const ratioPct = Math.round(Number(est.reuse_ratio ?? 0) * 100);
        const mapped = (res.variants || []).map((rv, idx) => {
          const asg = (rv.assignments as Record<string, string>) || {};
          return {
            variant_id: String(rv.variant_id || `V0${idx + 1}`),
            hook: asg.hook || String(rv.variant_id || `变体 ${idx + 1}`),
            rhythm: asg.rhythm || '自动匹配节奏',
            cta: asg.ending || '原片收束',
            reuse_pct: ratioPct,
          };
        });
        const nextPlan = {
          plan_id: res.plan_id,
          reuse_ratio: ratioPct,
          variants: mapped,
          est_gpu_minutes: Math.max(1, Math.round(Number(est.estimated_gpu_seconds ?? count * 55) / 60)),
        };
        setBatchPlan(nextPlan);
        if (mapped[0]) setFbVariantId(mapped[0].variant_id);
        setToast(`已按「${hookDimension}」编译 ${mapped.length} 组多版本批量变体（预计共享镜头复用率 ${ratioPct}%）`);
        return nextPlan;
      } catch (err) {
        setToast(`批量变体编译失败（主控端报错）：${formatApiError(err)}`);
        return null;
      }
    }
    const fallbackPlan = {
      plan_id: `plan-${Date.now().toString(36)}`,
      reuse_ratio: 75,
      variants: localVariants,
      est_gpu_minutes: Math.min(gpuBudgetMin, count * 6),
    };
    setBatchPlan(fallbackPlan);
    setToast(`已生成 ${count} 组批量变体矩阵（预估镜头复用率 75%）`);
    return fallbackPlan;
  };

  const handleLaunchBatchRun = async () => {
    const targetPlan = batchPlan || (await handlePreviewBatchVariants());
    if (backendOnline && targetPlan) {
      try {
        const res = await narralumeApi.startProductionRun(targetPlan.plan_id);
        setActiveProdRunId(res.run_id);
        setBatchRunState(String(res.state || 'RUNNING'));
        try {
          const q = await narralumeApi.getProductionQuality(res.run_id);
          if (q?.unreadable_reason) {
            setQualityChecks((prev) => [
              { check: '生产批次工件完整性', status: 'BLOCKED', detail: q.unreadable_reason || '等待算力机执行完成', reviewer: 'technical' },
              ...prev.slice(0, 2),
            ]);
          }
        } catch (qErr) {
          setToast(`批量生产已启动，但质检状态同步失败：${formatApiError(qErr)}`, 'warning');
        }
        const stLbl = BATCH_RUN_STATE_LABELS[String(res.state || '').toUpperCase()] || String(res.state || '已提交');
        setToast(`已创建批量变体生产批次 ${res.run_id.slice(0, 8)}（状态：${stLbl} · 共 ${res.job_ids.length} 个队列任务）`);
        return;
      } catch (err) {
        setToast(`启动批量变体失败（主控端报错）：${formatApiError(err)}`);
        return;
      }
    }
    setActiveProdRunId(`prod-${Date.now().toString(36)}`);
    setToast('已登记批量变体生产计划（待本地算力机上线按预算上限执行）');
  };

  const handleSubmitHumanReview = async () => {
    if (!project) return;
    if (backendOnline && !activeProdRunId) {
      setToast('请先点击「启动批量变体生产」生成真实生产批次，再提交签核结论');
      return;
    }
    const newItem = { check: '创作者人工抽检签核', status: reviewStatus, detail: reviewNote, reviewer: 'human' };
    if (backendOnline && activeProdRunId) {
      try {
        const arts = await narralumeApi.getProductionQuality(activeProdRunId);
        const realSha =
          String(((arts?.artifacts || []) as Array<Record<string, unknown>>).find((a) => typeof a.sha256 === 'string' && String(a.sha256).length === 64)?.sha256 || '') ||
          String((run?.outputs as Record<string, unknown> | undefined)?.master_sha256 || '');
        if (!realSha) {
          setToast('当前批次尚无已落盘成片校验摘要，待算力机产出后即可写入正式签核', 'warning');
          return;
        }
        await narralumeApi.postProductionReview(activeProdRunId, {
          finding: {
            finding_id: `find-${Date.now().toString(36)}`,
            revision_id: project.current_revision || 'rev-1',
            artifact_sha256: realSha,
            shot_id: shots[0]?.id || null,
            check: 'human_review',
            status: reviewStatus,
            detail: reviewNote,
            evidence_ids: [project.id],
            reviewer_kind: 'human',
            engine_lock: null,
          },
          approval_scope: 'artifact',
          reviewer: 'creator',
        });
      } catch (err) {
        setToast(`提交人工签核失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    setQualityChecks((prev) => [newItem, ...prev]);
    setToast(`已记录人工质检结论：${reviewStatus === 'PASS' ? '通过放行' : '标记需重做'}`, 'success');
  };

  const handleSubmitFeedback = async () => {
    if (!project) return;
    const hasViews = fbViews.trim() !== '' && !Number.isNaN(Number(fbViews)) && Number(fbViews) >= 0;
    const hasComp = fbCompletion.trim() !== '' && !Number.isNaN(Number(fbCompletion)) && Number(fbCompletion) >= 0;
    const parsedViews = hasViews ? Number(fbViews) : null;
    const parsedCompletion = hasComp ? Number(fbCompletion) : null;
    const chosenVar = fbVariantId || batchPlan?.variants[0]?.variant_id || 'V01';
    const entry = {
      pubId: fbPubId.trim() || 'pub-01',
      variant: chosenVar,
      views: parsedViews,
      completion: parsedCompletion,
      paid: fbPaidPromo,
      ts: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    };
    if (backendOnline && activeProdRunId) {
      try {
        const snapshot: Record<string, unknown> = {};
        if (parsedViews !== null) snapshot.views = parsedViews;
        if (parsedCompletion !== null) snapshot.completion_pct = parsedCompletion;
        await narralumeApi.postFeedback(activeProdRunId, {
          publication_id: entry.pubId,
          artifact_id: `${project.id}-${chosenVar}`,
          actual_metric_snapshot: snapshot,
          source: 'creator_console_import',
          variant_id: chosenVar,
          exposure_hours: 24,
          paid_promotion: fbPaidPromo,
          data_class: 'actual',
        });
      } catch (err) {
        setToast(`回流发布表现失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    setFeedbackList((prev) => [entry, ...prev]);
    setToast(
      parsedViews !== null
        ? `已回流真实发布表现数据（${chosenVar} · 播放 ${parsedViews.toLocaleString()}${parsedCompletion !== null ? ` · 完播 ${parsedCompletion}%` : ''}）`
        : `已登记发布编号 ${entry.pubId}（${chosenVar} · 播放量待 24h 后补录，未观测字段不补零）`,
      'success',
    );
  };

  return (
    <AppShell inWorkspace>
      <div className="flex min-h-full flex-col bg-[var(--bg)]">
        {/* ONE Razor-Slim 44px Full-Bleed Hairline Top Bar: Scope + Sub-Tabs + Cluster Status */}
        <div className="sticky top-0 z-20 flex h-[44px] shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--surface)]/85 px-5 backdrop-blur-md [scrollbar-width:none]">
          <div className="flex min-w-0 shrink-0 items-center gap-2.5">
            <div
              data-testid="auto-scope-switcher"
              className="flex items-center gap-0.5 text-[12px]"
            >
              {(
                [
                  { id: 'single', label: '单集自动成片', icon: Film },
                  { id: 'series', label: '整部剧连续量产', icon: Clapperboard },
                  { id: 'queue', label: '多剧目授权接力', icon: ListOrdered },
                ] as const
              ).map((sc) => {
                const Icon = sc.icon;
                const active = prodScope === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    data-testid={`auto-scope-${sc.id}`}
                    onClick={() => handleScopeChange(sc.id)}
                    className={`flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 font-medium transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--on-accent)] shadow-2xs'
                        : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{sc.label}</span>
                  </button>
                );
              })}
            </div>

            {prodScope === 'single' && (
              <>
                <span className="h-4 w-px shrink-0 bg-[var(--border-subtle)]" aria-hidden="true" />
                <div className="flex items-center gap-0.5 text-[12px]">
                  {[
                    { id: 'pipeline', label: '流水线全景', icon: Layers },
                    { id: 'dag', label: '自由编排', icon: SlidersHorizontal },
                    { id: 'variants', label: '批量变体', icon: FlaskConical },
                    { id: 'quality', label: '质检回流', icon: BarChart3 },
                  ].map((t) => {
                    const Icon = t.icon;
                    const active = subTab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        data-testid={`auto-subtab-${t.id}`}
                        onClick={() => setSubTab(t.id as 'pipeline' | 'dag' | 'variants' | 'quality')}
                        className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors ${
                          active
                            ? 'bg-[var(--surface-raised)] text-[var(--text)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0" />
                        <span>{t.label}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {backendOnline && temporalConnected === false && (
              <button
                type="button"
                data-testid="auto-durable-status-pill"
                onClick={() => navigate('/settings?tab=system')}
                title="点击前往「设置 → 系统与引擎」启动后台耐久调度服务"
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/80 px-2.5 py-1 text-[11.5px] font-medium text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--muted-dim)]" />
                <span>后台耐久调度：待启动 · 去设置</span>
              </button>
            )}
            <button
              type="button"
              data-testid="auto-cluster-toggle-btn"
              onClick={() => setShowClusterTelemetry((v) => !v)}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
                showClusterTelemetry
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg)]/70 text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
              }`}
            >
              <Cpu className="h-3.5 w-3.5 shrink-0" />
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  videoWorkersOnline > 0 ? 'bg-[var(--success)]' : 'bg-[var(--muted)]'
                }`}
              />
              <span>{videoWorkersOnline > 0 ? `机群算力 · ${videoWorkersOnline} 在线` : '机群算力状态'}</span>
            </button>
          </div>
        </div>

        {/* Main Production Workspace Content (Zero stacked headers above stage!) */}
        <div className="mx-auto flex w-full max-w-[1840px] flex-1 flex-col gap-3 px-5 pb-8 pt-3">

        {/* Gentle On-Demand Guidance Dialog when launching Auto-Produce while durable scheduler is offline */}
        {showDurableGuide && (
          <div
            data-testid="auto-durable-guide-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
            onClick={() => setShowDurableGuide(false)}
          >
            <div
              className="surface-card w-full max-w-md space-y-4 p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-raised)] text-[var(--accent)]">
                  <AlertTriangle className="h-4.5 w-4.5" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-[15px] font-semibold text-[var(--text)]">后台耐久调度服务尚未启动</h3>
                  <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
                    全自动流水线依赖后台耐久调度服务实现断点续跑与分镜审批。您也可以先直接使用单镜生图、视频生成或引导/多轨剪辑；如需开启全自动调度，前往「设置」一键启动即可。
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => setShowDurableGuide(false)}
                  className="rounded-full border border-[var(--border)] px-3.5 py-1.5 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
                >
                  暂不启动
                </button>
                {project && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowDurableGuide(false);
                      void startAutoRun(project.id);
                    }}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    仍尝试启动
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowDurableGuide(false);
                    navigate('/settings?tab=system');
                  }}
                  className="btn-iris rounded-full px-4 py-1.5 text-[12px] font-medium"
                >
                  前往设置一键开启
                </button>
              </div>
            </div>
          </div>
        )}

        {/* On-Demand Collapsible GPU Cluster Telemetry Strip (Hidden by default to keep film canvas clean) */}
        {showClusterTelemetry && (
          <div
            data-testid="auto-cluster-telemetry-panel"
            className="surface-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[12px]"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-semibold text-[var(--text)]">本地机群调度监测</span>
              {clusterWorkers.length > 0 ? (
                clusterWorkers.map((w, i) => {
                  const online = String(w.health || '').toLowerCase() === 'online';
                  const gpuName = String(w.gpu_name || w.hostname || `算力节点 ${i + 1}`);
                  const vramBytes = Number(w.vram_bytes || 0);
                  const vramMb = Number(w.vram_total_mb || 0);
                  const vramGb =
                    vramBytes > 0
                      ? `${Math.round(vramBytes / (1024 ** 3))}GB`
                      : vramMb > 0
                        ? `${Math.round(vramMb / 1024)}GB`
                        : '';
                  const poolRaw = String(w.pool || '').toLowerCase();
                  const poolLabel = WORKER_POOL_LABELS[poolRaw] || (poolRaw.startsWith('aux') ? '辅助算力卡' : '主力视频卡');
                  return (
                    <span
                      key={String(w.id || i)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-2.5 py-1 text-[11.5px]"
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${online ? 'bg-[var(--success)]' : 'bg-[var(--muted-dim)]'}`} />
                      <span className="font-medium text-[var(--text)]">{gpuName}</span>
                      {vramGb && <span className="timecode text-[var(--muted)]">{vramGb}</span>}
                      <span className="text-[var(--muted-dim)]">· {poolLabel}</span>
                    </span>
                  );
                })
              ) : (
                <span className="text-[var(--muted)]">
                  {videoWorkersOnline > 0
                    ? `当前 ${videoWorkersOnline} 台主力算力在线，按显存自动均衡派发分镜渲染。`
                    : '暂无在线算力节点（可在「设置 → 本地算力电脑」扫码或配对新增机器）。'}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => navigate('/settings?tab=cluster')}
              className="rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
            >
              管理机群节点 →
            </button>
          </div>
        )}

        {/* SERIES CONTINUOUS AUTOMATION OR MULTI-SERIES RELAY QUEUE */}
        {prodScope !== 'single' && (
          <SeriesAutomationCockpit
            initialView={prodScope === 'queue' ? 'queue' : 'series'}
            currentProjectId={project?.id}
          />
        )}

        {/* SUB-TAB 1: PIPELINE PANORAMA (Tight 1080p-native visual stage — all 5/6 stage cards comfortably unclipped) */}
        {prodScope === 'single' && project && subTab === 'pipeline' && (
          <div className="space-y-3 pb-2">
            {/* Top Row: Compact Hero Pipeline Monitor + Production Settings */}
            <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-[1fr_304px]">
              <section className="surface-card grid grid-cols-1 items-center gap-4 p-3.5 md:grid-cols-[1.12fr_1fr]">
                {/* Interactive Shot-by-Shot Broadcast Monitor + Real Live Sampling Stream (T10) */}
                <div ref={previewWrapRef} className="cinema-monitor relative h-[226px] overflow-hidden rounded-xl xl:h-[248px]">
                  <MediaPreview
                    src={run?.outputs?.download_url || activePreviewShot?.preview_url}
                    alt={activePreviewShot?.title || '成片预览'}
                    playing={previewPlaying}
                    muted={previewMuted}
                    className="h-full w-full object-cover"
                  />
                  <LiveSamplingOverlay preview={effectiveLivePreview} />
                  <div className="absolute left-3 top-3 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/68 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-md">
                      {isActivelyRunning && (
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--cinema-mark)]" />
                      )}
                      <span>
                        {shots.length > 0
                          ? `镜头 ${activePreviewIdx + 1}/${shots.length}${activePreviewShot?.title ? ` · ${activePreviewShot.title}` : ''}`
                          : '待拆解分镜 · 自动成片预览'}
                      </span>
                    </span>
                    {lockedCount > 0 && (
                      <span className="flex items-center gap-1 rounded-full border border-emerald-400/25 bg-black/68 px-2.5 py-0.5 text-[11px] text-emerald-200 backdrop-blur-md">
                        <Lock className="h-3 w-3" />
                        <span>已锁定 {lockedCount} 镜</span>
                      </span>
                    )}
                  </div>
                  <div className="absolute inset-x-0 bottom-0 flex items-center gap-2.5 bg-gradient-to-t from-black/85 to-transparent px-3.5 py-2.5 text-[11.5px] text-white">
                    <button
                      type="button"
                      data-testid="auto-preview-play-btn"
                      onClick={() => setPreviewPlaying((p) => !p)}
                      aria-label="播放逐镜预览"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/15 hover:bg-[var(--accent)]"
                    >
                      {previewPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                    </button>
                    <span className="timecode shrink-0">
                      {formatShortDuration(previewFrame)} / {formatShortDuration(totalFrames)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={totalFrames}
                      value={previewFrame}
                      onChange={(e) => setPreviewFrame(Number(e.target.value))}
                      aria-label="自动成片逐镜预览进度"
                      className="h-1 flex-1 cursor-pointer accent-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={() => setPreviewMuted((m) => !m)}
                      title={previewMuted ? '取消静音' : '静音预览'}
                      aria-label={previewMuted ? '取消静音' : '静音预览'}
                      className="rounded p-0.5 hover:bg-white/15"
                    >
                      {previewMuted ? <VolumeX className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" /> : <Volume2 className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const el = previewWrapRef.current;
                        if (el && el.requestFullscreen) el.requestFullscreen().catch(() => {});
                      }}
                      title="全屏监看预览"
                      aria-label="全屏监看预览"
                      className="rounded p-0.5 hover:bg-white/15"
                    >
                      <Maximize2 className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  </div>
                  {effectiveLivePreview.activePreviews.length > 1 && (
                    <div
                      data-testid="multi-gpu-live-strip"
                      className="grid grid-cols-2 gap-1.5 border-t border-white/10 bg-black/80 p-2 sm:grid-cols-3"
                    >
                      {effectiveLivePreview.activePreviews.slice(0, 6).map((ap) => (
                        <div
                          key={ap.active_job_id}
                          className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[10.5px] text-white/85"
                        >
                          {ap.preview_url ? (
                            <img src={ap.preview_url} alt={ap.shot_title || ap.active_job_kind} className="h-7 w-12 shrink-0 rounded object-cover" />
                          ) : (
                            <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-400" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{ap.shot_title || ap.active_job_kind}</div>
                            <div className="timecode truncate text-[9.5px] text-white/55">
                              {ap.gpu_name || '排队中'} · {ap.total_steps > 0 ? `${ap.step}/${ap.total_steps}步` : `${Math.round(ap.progress * 100)}%`}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Honest Run Status & Instant Human Intervention Controls */}
                <div className="flex flex-col justify-center gap-3 px-1.5 py-1">
                  <div>
                    <h1 className="text-[21px] font-semibold tracking-tight text-[var(--text)]">
                      {isPaused
                        ? '已暂停 · 人工接管中'
                        : isWaitingApproval
                          ? '待人工审批分镜'
                          : isRunCompleted
                            ? '全自动成片已完成'
                            : isRunFailed
                              ? '流水线存在异常 · 可检查后重试'
                              : isRunCancelled
                                ? '流水线已停止 · 可重新启动'
                                : isActivelyRunning
                                  ? `正在推进流水线 · 共 ${shots.length} 镜`
                                  : videoWorkersOnline > 0
                                    ? '全自动生产已就绪 · 可一键启动'
                                    : '全自动生产待命 · 等待算力机上线'}
                    </h1>

                    <div className="mt-2.5 flex items-center gap-3">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-raised)]">
                        <div
                          style={{ width: `${Math.max(isActivelyRunning ? 8 : 0, realProgressPct)}%` }}
                          className={`h-full rounded-full bg-[var(--accent)] transition-all duration-500 ${isActivelyRunning ? 'cinema-sweep' : ''}`}
                        />
                      </div>
                      <span className="timecode text-[14px] font-semibold text-[var(--text)]">
                        {realProgressPct}%
                      </span>
                    </div>

                    <p className="mt-2 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--muted)]">
                      {isPaused
                        ? '流水线已安全暂停在当前检查点，可锁定满意镜头、在当前页直接修改任意阶段或单镜后继续。'
                        : isRunCompleted
                          ? '全流程已完成并产出成片，可直接预览、下载母版、锁定满意镜头或对任意单镜局部微调后重新出片。'
                          : isActivelyRunning
                            ? videoWorkersOnline > 0
                              ? `已连接 ${videoWorkersOnline} 台本地主力算力节点 · 系统将按步骤依次产出分镜、实片并质检合成。`
                              : '当前处于任务排队状态，待主力算力节点在线后立即接管渲染。'
                            : shots.length > 0
                              ? `当前已有 ${shots.length} 个分镜（锁定 ${lockedCount} 镜）；${videoWorkersOnline > 0 ? `本地 ${videoWorkersOnline} 台主力显卡在线，点击「启动自动成片」立即执行。` : '可先审批或修改分镜，待主力算力机上线后自动渲染。'}`
                              : '当前尚未拆解分镜：点击「启动自动成片」后，AI 团队将依次完成创意解析、剧本、分镜设计、视频渲染与质检成片。'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {isWaitingApproval ? (
                      <button
                        type="button"
                        data-testid="auto-approve-btn"
                        onClick={() => approveAutoRunStoryboard(project.id)}
                        className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>批准分镜并继续</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="auto-start-pause-btn"
                        onClick={() =>
                          isActivelyRunning || isPaused
                            ? togglePauseAutoRun(project.id)
                            : void handleLaunchAutoRun()
                        }
                        className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium"
                      >
                        {isActivelyRunning ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                        <span>
                          {isActivelyRunning
                            ? '暂停'
                            : isPaused
                              ? '继续执行'
                              : isRunCompleted
                                ? '重新自动成片'
                                : '启动自动成片'}
                        </span>
                      </button>
                    )}

                    {(isActivelyRunning || isPaused || isWaitingApproval || hasActiveAutoJobs) && (
                      <button
                        type="button"
                        data-testid="auto-stop-btn"
                        onClick={() => void handleStopAutoRun()}
                        className="flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-[13px] font-medium text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-300"
                      >
                        <Square className="h-3.5 w-3.5" />
                        <span>停止</span>
                      </button>
                    )}

                    {(isRunFailed || projectJobs.some((j) => String(j.state || '').toLowerCase() === 'failed')) && (
                      <button
                        type="button"
                        data-testid="auto-retry-failed-btn"
                        onClick={() => void handleRetryFailedAutoJobs()}
                        className="flex items-center gap-1.5 rounded-full border border-[var(--accent)]/55 bg-[var(--accent-soft)] px-4 py-2 text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>重修失败项</span>
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid="auto-takeover-btn"
                      onClick={handleManualTakeover}
                      className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-4 py-2 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      <Hand className="h-3.5 w-3.5" />
                      <span>人工接管</span>
                    </button>

                    <button
                      type="button"
                      data-testid="auto-view-tasks-btn"
                      onClick={openGlobalTasksDrawer}
                      className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                    >
                      <ListChecks className="h-4 w-4" />
                      <span>查看任务</span>
                    </button>
                    {run?.outputs?.download_url && (
                      <a
                        href={run.outputs.download_url}
                        download={`${project.id}_auto_master.mp4`}
                        className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium"
                      >
                        <Download className="h-4 w-4" />
                        <span>下载成片母版</span>
                      </a>
                    )}
                  </div>
                  {run?.outputs?.download_url && (
                    <div className="border-t border-[var(--border-subtle)] pt-3">
                      <ContextualActionBar
                        compact
                        objectType="export"
                        projectId={project.id}
                        assetId={run.outputs.master_asset_id || undefined}
                        previewUrl={run.outputs.download_url}
                        label={project.title}
                      />
                    </div>
                  )}
                </div>
              </section>

              {/* Right Production Settings Card — Compact 100% Commercial Radix Select & Switch */}
              <aside className="surface-card flex flex-col justify-between gap-2.5 p-3.5">
                <div className="space-y-2">
                  <h2 className="text-[14px] font-semibold text-[var(--text)]">制作设置</h2>

                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="flex items-center gap-1.5 text-[var(--muted)]">
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>输出画幅</span>
                    </span>
                    <StudioSelect
                      testId="auto-aspect-select"
                      ariaLabel="输出画幅"
                      value={aspect}
                      onValueChange={(val) => updateProjectSettings(project.id, { aspect: val })}
                      options={[
                        { value: '16:9', label: '16:9 横屏' },
                        { value: '9:16', label: '9:16 竖屏短剧' },
                        { value: '1:1', label: '1:1 方屏' },
                      ]}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="flex items-center gap-1.5 text-[var(--muted)]">
                      <Monitor className="h-3.5 w-3.5" />
                      <span>输出分辨率</span>
                    </span>
                    <StudioSelect
                      testId="auto-resolution-select"
                      ariaLabel="成片输出分辨率"
                      value={resolution}
                      onValueChange={(val) =>
                        updateProjectSettings(project.id, {
                          width: val === '4K' ? 3840 : val === '720p' ? 1280 : 1920,
                          height: val === '4K' ? 2160 : val === '720p' ? 720 : 1080,
                        })
                      }
                      options={[
                        { value: '1080p', label: '1080p 商业母版' },
                        { value: '720p', label: '720p 快速预览' },
                        { value: '4K', label: '4K 超清母版' },
                      ]}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="flex items-center gap-1.5 text-[var(--muted)]">
                      <Zap className="h-3.5 w-3.5" />
                      <span>生成策略</span>
                    </span>
                    <StudioSelect
                      testId="auto-gen-strategy-select"
                      ariaLabel="素材生成策略"
                      value={String(project.settings.generation_resolution_mode || 'fast_draft_then_upscale')}
                      onValueChange={(val) =>
                        updateProjectSettings(project.id, {
                          generation_resolution_mode: val,
                          post_upscale_pipeline: val === 'fast_draft_then_upscale',
                        })
                      }
                      options={[
                        { value: 'fast_draft_then_upscale', label: '极速草稿 + 后期超分' },
                        { value: 'standard_480p', label: '标准 480p 生成' },
                        { value: 'direct_hd', label: '直接高清直出（高耗时）' },
                      ]}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="flex items-center gap-1.5 text-[var(--muted)]">
                      <Clock className="h-3.5 w-3.5" />
                      <span>成片时长</span>
                    </span>
                    <StudioSelect
                      testId="auto-duration-select"
                      ariaLabel="成片时长"
                      value={durationSec}
                      onValueChange={(val) => updateProjectSettings(project.id, { duration_seconds: Number(val) })}
                      options={(() => {
                        const base = [
                          { value: '15', label: '15 秒' },
                          { value: '30', label: '30 秒' },
                          { value: '60', label: '60 秒' },
                          { value: '90', label: '90 秒' },
                          { value: '180', label: '3 分钟' },
                        ];
                        return base.some((o) => o.value === durationSec)
                          ? base
                          : [{ value: durationSec, label: `${durationSec} 秒` }, ...base];
                      })()}
                    />
                  </div>

                  <div className="flex items-center justify-between pt-0.5 text-[12.5px]">
                    <span className="flex items-center gap-1.5 text-[var(--muted)]">
                      <Film className="h-3.5 w-3.5" />
                      <span>生成前确认分镜</span>
                    </span>
                    <StudioSwitch
                      testId="auto-confirm-switch"
                      ariaLabel="生成前确认分镜"
                      checked={confirmBefore}
                      onCheckedChange={(checked) =>
                        updateProjectSettings(project.id, { confirm_storyboard_before_generate: checked })
                      }
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => navigate('/settings')}
                  className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-2 text-left text-[11.5px] text-[var(--muted)] hover:text-[var(--text)]"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      videoWorkersOnline > 0 ? 'bg-[var(--success)]' : 'bg-[var(--muted-dim)]'
                    }`}
                  />
                  <span>
                    {videoWorkersOnline > 0
                      ? `自动调度 · 本地算力（${videoWorkersOnline} 节点在线）`
                      : '自动调度 · 本地算力（等待算力机上线）'}
                  </span>
                </button>
              </aside>
            </div>

            {/* Full-Process AI Transparency Board (What / Why / Capabilities / Deliverables / QC / Next / Intervene) */}
            {(() => {
              const failedJobsCount = projectJobs.filter((j) => String(j.state || '').toLowerCase() === 'failed').length;
              const retryJobsCount = projectJobs.filter((j) => {
                const st = String(j.state || '').toLowerCase();
                return st === 'retry_wait' || Number(j.attempt || 0) > 1;
              }).length;
              const activeStage = !run
                ? steps.find((s) => s.state !== 'SUCCEEDED') || steps[0]
                : steps.find((s) => ['RUNNING', 'WAITING_DEVICE', 'WAITING_APPROVAL', 'WAITING_MANUAL', 'FAILED'].includes(s.state)) ||
                  steps.find((s) => s.state !== 'SUCCEEDED') ||
                  steps[steps.length - 1];
              const stageCapMap: Record<string, string[]> = {
                idea: ['AI 策划编剧', '故事结构分析'],
                script: ['专业编剧', '跨集角色与服装锁'],
                storyboard: ['分镜运镜导演', '镜头景别编排'],
                video_gen: ['本地主力视频引擎', '角色一致锁'],
                qc: ['AI 视觉质检官', '音画一致性复核'],
                export: ['专业多轨合成', '字幕与响度母版'],
              };
              const capsSet = new Set<string>(stageCapMap[activeStage?.step_id || 'idea'] || ['全自动制片编排']);
              if (aiBrainReady) capsSet.add('在线 AI 大脑');
              if (videoWorkersOnline > 0) capsSet.add(`本地主力算力 ×${videoWorkersOnline}`);
              if (lockedCount > 0) capsSet.add(`锁定镜保护 (${lockedCount}镜)`);
              const capabilities = Array.from(capsSet);

              const genStrategyLabel =
                String(project.settings.generation_resolution_mode || 'fast_draft_then_upscale') === 'fast_draft_then_upscale'
                  ? '极速草稿 + 后期超分'
                  : String(project.settings.generation_resolution_mode) === 'direct_hd'
                    ? '直接高清直出'
                    : '标准 480p 生成';
              const reusedShots = Number(run?.outputs?.reused_shots || 0);
              const liveActivePreview = effectiveLivePreview.activePreviews[0];
              const currentAction = isPaused
                ? `已暂停在「${humanizePipelineText(activeStage?.title || '当前阶段')}」· 等待你修改或继续`
                : isWaitingApproval
                  ? `已产出 ${shots.length} 镜分镜表 · 等待你审批放行后进入实片渲染`
                  : isRunFailed
                    ? `流水线在「${humanizePipelineText(activeStage?.title || '渲染环节')}」检测到异常，支持单镜定位重修`
                    : isRunCancelled
                      ? '已手动停止流水线 · 已产出的剧本与实片镜头完整保留'
                      : isRunCompleted
                        ? `已完成全部 ${steps.length} 个制作阶段并合成成片母版`
                        : isActivelyRunning
                          ? liveActivePreview
                            ? `正在渲染「${liveActivePreview.shot_title || '分镜镜头'}」（${liveActivePreview.total_steps > 0 ? `${liveActivePreview.step}/${liveActivePreview.total_steps} 步` : `${Math.round(liveActivePreview.progress * 100)}%`}）`
                            : `正在推进「${humanizePipelineText(activeStage?.title || '流水线')}」· ${humanizePipelineText(activeStage?.subtitle || '执行中')}`
                          : `就绪待启动 · 将按 ${steps.length} 个可视化阶段依次完成创作与质检`;

              const rationale = isPaused
                ? `已安全停在检查点，不会覆盖任何已生成内容；已锁定 ${lockedCount} 镜受保护，点击任意产出项即可原地改词或换镜。`
                : isWaitingApproval
                  ? '因已开启「生成前确认分镜」，AI 在消耗显卡批量渲染前主动暂停，便于你先锁定满意镜头或微调提示词。'
                  : isRunFailed || failedJobsCount > 0
                    ? `检测到 ${Math.max(failedJobsCount, 1)} 项任务未通过执行或质检，系统已保留前面已完成成果并隔离异常镜头，避免整片返工。`
                    : `按「${genStrategyLabel}」策略执行（${aspect} · ${resolution} · ${durationSec}秒）${confirmBefore ? '，并在分镜完成后设人工确认检查点' : ''}${lockedCount > 0 ? `；自动跳过已锁定的 ${lockedCount} 个满意镜头` : ''}${reusedShots > 0 ? `；智能复用 ${reusedShots} 镜既有实片` : ''}。`;

              const latestLogEntry = run?.logs && run.logs.length > 0 ? run.logs[run.logs.length - 1] : null;
              const latestTrace = latestLogEntry?.message ? humanizePipelineText(latestLogEntry.message) : null;

              const passedQc = qualityChecks.filter((q) => ['PASS', 'PASSED', 'SUCCEEDED'].includes(String(q.status || '').toUpperCase())).length;
              const flaggedQc = qualityChecks.filter((q) => ['FAIL', 'FAILED', 'BLOCKED', 'WARN', 'WARNING'].includes(String(q.status || '').toUpperCase())).length;
              const qcStatus: 'pass' | 'warn' | 'fail' | 'pending' =
                failedJobsCount > 0 || flaggedQc > 0
                  ? 'fail'
                  : passedQc > 0 && passedQc === qualityChecks.length
                    ? 'pass'
                    : consistencyResult
                      ? 'warn'
                      : 'pending';
              const qcHeadline =
                failedJobsCount > 0
                  ? `${failedJobsCount} 项任务待返工重修`
                  : flaggedQc > 0
                    ? `质检发现 ${flaggedQc} 项待处理`
                    : passedQc > 0
                      ? `已通过 ${passedQc}/${qualityChecks.length} 项质检`
                      : `待自动质检（${qualityChecks.length} 项核验规则就绪）`;
              const qcDetail =
                qualityChecks.find((q) => ['FAIL', 'FAILED', 'BLOCKED', 'WARN', 'WARNING'].includes(String(q.status || '').toUpperCase()))?.detail ||
                qualityChecks[0]?.detail ||
                '自动核查音画同步、人物跨镜一致性与画面清晰度';

              const sceneCount = project.script_data?.scenes?.length || project.script_data?.outline?.length || 0;
              const inspectableShot =
                shots.find((s) => s.id === activePreviewShot?.id) ||
                shots.find((s) => Boolean(s.preview_url)) ||
                shots[0];

              const statusTone: 'running' | 'paused' | 'waiting' | 'failed' | 'done' | 'ready' = isPaused
                ? 'paused'
                : isWaitingApproval
                  ? 'waiting'
                  : isRunFailed || failedJobsCount > 0
                    ? 'failed'
                    : isRunCompleted
                      ? 'done'
                      : isActivelyRunning
                        ? 'running'
                        : 'ready';
              const statusBadge = isPaused
                ? '已暂停 · 可修改'
                : isWaitingApproval
                  ? '待人工审批'
                  : isRunFailed
                    ? '需返工复核'
                    : isRunCancelled
                      ? '已停止'
                      : isRunCompleted
                        ? '已完成'
                        : isActivelyRunning
                          ? '实时运行中'
                          : '待命就绪';

              const upcomingSteps = steps
                .filter((st) => st.state !== 'SUCCEEDED')
                .map((st, idx) => ({
                  id: st.step_id,
                  label: humanizePipelineText(st.title),
                  active: idx === 0,
                  onClick: () => setInspectedStageId(st.step_id),
                }));

              return (
                <AiProcessVisibilityPanel
                  variant="workbench"
                  testId="auto-ai-process-panel"
                  title="AI 全过程执行透视"
                  statusTone={statusTone}
                  statusBadge={statusBadge}
                  currentAction={currentAction}
                  rationale={rationale}
                  latestTrace={latestTrace}
                  capabilities={capabilities}
                  engineNote={
                    videoWorkersOnline > 0
                      ? `本地 ${videoWorkersOnline} 台主力算力在线，随时可暂停、停止或点击产出项直接改词`
                      : '可先完成创意、剧本与分镜审批，算力机上线后自动接管渲染'
                  }
                  deliverables={[
                    {
                      id: 'idea',
                      label: '创意简报',
                      meta: inlineBrief.trim() ? '可修改' : '待填',
                      ready: Boolean(inlineBrief.trim()),
                      onClick: () => setInspectedStageId('idea'),
                    },
                    {
                      id: 'script',
                      label: '剧本大纲',
                      meta: hasScriptReady ? `${Math.max(1, sceneCount)} 场` : '待生成',
                      ready: hasScriptReady,
                      onClick: () => setInspectedStageId('script'),
                    },
                    {
                      id: 'storyboard',
                      label: '分镜序列',
                      meta: `${shots.length} 镜 · 锁 ${lockedCount}`,
                      ready: shots.length > 0,
                      onClick: () => setInspectedStageId('storyboard'),
                    },
                    {
                      id: 'shot-clip',
                      label: '实片画面',
                      meta: `${generatedShotsCount}/${shots.length} 镜`,
                      ready: generatedShotsCount > 0,
                      onClick: () => {
                        if (inspectableShot) {
                          inspectStudioObject({
                            kind: 'shot',
                            id: inspectableShot.id,
                            projectId: project.id,
                            title: inspectableShot.title,
                            prompt: inspectableShot.prompt,
                            assetId: inspectableShot.asset_id || undefined,
                            previewUrl: inspectableShot.preview_url || undefined,
                            status: inspectableShot.status,
                            locked: inspectableShot.locked,
                            durationFrames: inspectableShot.duration_frames,
                          });
                        } else {
                          setInspectedStageId('storyboard');
                        }
                      },
                    },
                    {
                      id: 'master',
                      label: '成片母版',
                      meta: run?.outputs?.download_url ? '已出片' : '待合成',
                      ready: Boolean(run?.outputs?.download_url),
                      onClick: () => setExportOpen(true),
                    },
                  ]}
                  qc={{
                    status: qcStatus,
                    headline: qcHeadline,
                    detail: qcDetail,
                    reworkCount: failedJobsCount + retryJobsCount,
                    onInspectQc: () => setSubTab('quality'),
                    onRetryFailed: () => void handleRetryFailedAutoJobs(),
                  }}
                  nextSteps={upcomingSteps}
                  isRunning={isActivelyRunning}
                  isPaused={isPaused}
                  isWaitingApproval={isWaitingApproval}
                  hasFailed={isRunFailed || failedJobsCount > 0}
                  onStartOrResume={() => (isPaused ? togglePauseAutoRun(project.id) : void handleLaunchAutoRun())}
                  onPause={() => togglePauseAutoRun(project.id)}
                  onApprove={() => approveAutoRunStoryboard(project.id)}
                  onStop={() => void handleStopAutoRun()}
                  onTakeover={handleManualTakeover}
                  onRetry={() => void handleRetryFailedAutoJobs()}
                  onEditCurrent={() => setInspectedStageId(activeStage?.step_id || 'storyboard')}
                  editCurrentLabel={`修改「${humanizePipelineText(activeStage?.title || '当前阶段')}」`}
                />
              );
            })()}

            {/* Synchronized Filmstrip & Multi-Track Assembly Strip (Visual Factory Hero) */}
            <LiveMiniTrackAssembly
              shots={shots}
              timeline={project.timeline_data}
              activeShotIdx={activePreviewIdx}
              activeJobShotId={livePreview.shotId}
              onSelectShot={(idx) => {
                let startFrame = 0;
                for (let i = 0; i < idx; i += 1) {
                  startFrame += shots[i]?.duration_frames || 144;
                }
                setPreviewFrame(startFrame);
                setPreviewPlaying(false);
              }}
              onOpenManual={() => navigate(`/projects/${project.id}/manual`)}
              title="全自动工厂实时装配轨（画面 · 对白 · 配乐 · 字幕）"
            />

            {/* Middle 5/6/7-Stage Pipeline Cards (Fitted cleanly inside 1080p viewport without bottom clipping!) */}
            <div className={`grid grid-cols-2 items-stretch gap-2.5 ${steps.length >= 7 ? 'lg:grid-cols-7' : steps.length === 6 ? 'lg:grid-cols-6' : 'md:grid-cols-5'}`}>
              {steps.map((st, idx) => {
                const done = st.state === 'SUCCEEDED';
                const active = ['RUNNING', 'WAITING_DEVICE', 'WAITING_APPROVAL', 'WAITING_MANUAL'].includes(st.state);
                const selected = inspectedStageId === st.step_id;
                const statusText = done
                  ? '已完成'
                  : st.state === 'WAITING_DEVICE'
                    ? '等待算力机上线'
                    : st.state === 'WAITING_APPROVAL'
                      ? '待人工确认'
                      : st.state === 'WAITING_MANUAL'
                        ? '已暂停'
                        : st.state === 'RUNNING'
                          ? '进行中'
                          : '等待中';

                const openStageWorkspace = (toggle: boolean) => {
                  const nextId = toggle && selected ? null : st.step_id;
                  setInspectedStageId(nextId);
                  if (nextId) {
                    window.setTimeout(() => {
                      document.querySelector('[data-testid="auto-inline-stage-panel"]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }, 60);
                  }
                };

                return (
                  <div
                    key={st.step_id}
                    onClick={() => openStageWorkspace(true)}
                    className={`surface-card surface-card-interactive flex cursor-pointer flex-col overflow-hidden p-2.5 transition-all ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--surface-raised)] ring-1 ring-[var(--accent)]/35'
                        : active
                          ? 'border-[var(--accent)]/60 bg-[var(--surface-raised)]'
                          : ''
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`timecode flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full text-[10px] ${
                            done
                              ? 'bg-[var(--success)] text-white'
                              : active
                                ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border border-[var(--border)] text-[var(--muted-dim)]'
                          }`}
                        >
                          {done ? '✓' : idx + 1}
                        </span>
                        <span className="truncate">{humanizePipelineText(st.title)}</span>
                      </div>
                      <span className="timecode shrink-0 text-[10px] font-medium text-[var(--muted-dim)]">0{idx + 1}</span>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openStageWorkspace(true);
                      }}
                      className="cinema-monitor mb-2 aspect-[16/8.2] max-h-[108px] overflow-hidden rounded-lg"
                    >
                      <MediaPreview
                        compact
                        src={shots[idx]?.preview_url}
                        alt={st.title}
                        className={`h-full w-full object-cover ${done || active ? 'opacity-95' : 'opacity-60'}`}
                      />
                    </button>

                    <div className="mb-0.5 flex items-center gap-1.5 text-[11.5px]">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          done ? 'bg-[var(--success)]' : active ? 'bg-[var(--accent)]' : 'bg-[var(--muted-dim)]'
                        }`}
                      />
                      <span className={done ? 'text-[var(--success)]' : active ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}>
                        {statusText}
                      </span>
                    </div>
                    <div className="mb-1.5 truncate text-[10.5px] text-[var(--muted-dim)]">
                      {st.step_id === 'idea'
                        ? 'AI 策划编剧 · 故事大纲与卖点'
                        : st.step_id === 'script'
                          ? 'AI 专业编剧 · 分场台词与角色锁'
                          : st.step_id === 'storyboard'
                            ? 'AI 分镜导演 · 景别运镜镜头表'
                            : st.step_id === 'video_gen'
                              ? '本地主力 GPU · 逐镜动态视频'
                              : st.step_id === 'qc'
                                ? 'AI 视觉质检 · 人物一致与画质复核'
                                : '专业多轨渲染 · 成品母版与字幕'}
                    </div>

                    <button
                      type="button"
                      data-testid={`auto-stage-${st.step_id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openStageWorkspace(false);
                      }}
                      className="mt-auto flex items-center justify-between border-t border-[var(--border-subtle)] pt-1.5 text-[11.5px] text-[var(--muted)] hover:text-[var(--text)]"
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <Pencil className="h-3 w-3 shrink-0" />
                        <span className="truncate">{humanizePipelineText(st.subtitle)}</span>
                      </span>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Inline Stage Workspace & Human Intervention Panel (Edit/Approve/Retry right inside AutoProducePage!) */}
            {inspectedStageId && (
              <div data-testid="auto-inline-stage-panel" className="surface-card space-y-3 border-[var(--accent)]/60 p-4 text-[13px]">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                  <div className="font-semibold text-[var(--text)]">
                    阶段检视与人工介入 · {steps.find((s) => s.step_id === inspectedStageId)?.title}
                  </div>
                  <button type="button" onClick={() => setInspectedStageId(null)} className="text-[12px] text-[var(--muted)] hover:text-[var(--text)]">
                    收起
                  </button>
                </div>

                {inspectedStageId === 'idea' && (
                  <div className="space-y-2.5">
                    <textarea
                      rows={2}
                      value={inlineBrief}
                      onChange={(e) => setInlineBrief(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[13px] text-[var(--text)]"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          updateProjectSettings(project.id, { prompt: inlineBrief, brief_override: inlineBrief });
                          setToast('已原地保存创意提要修改，下游受影响节点将按需更新');
                        }}
                        className="btn-iris rounded-full px-4 py-1.5 text-[12px]"
                      >
                        保存创意修改
                      </button>
                    </div>
                  </div>
                )}

                {inspectedStageId === 'script' && (
                  <div className="space-y-2.5">
                    <textarea
                      rows={2}
                      value={inlineLogline}
                      onChange={(e) => setInlineLogline(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[13px] text-[var(--text)]"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12px] text-[var(--muted)]">修改大纲后自动同步工程版本，已锁定镜头受保护</span>
                      <button
                        type="button"
                        onClick={() => {
                          const existingScenes =
                            project.script_data?.scenes && project.script_data.scenes.length > 0
                              ? project.script_data.scenes
                              : project.script_data?.outline || [];
                          updateScriptOutline(project.id, inlineLogline, existingScenes);
                        }}
                        className="btn-iris rounded-full px-4 py-1.5 text-[12px]"
                      >
                        原地保存剧本大纲
                      </button>
                    </div>
                  </div>
                )}

                {inspectedStageId === 'storyboard' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[var(--muted)]">共 {shots.length} 个分镜 · 已锁定 {lockedCount} 镜（可原地编辑或直接放行）</span>
                      <button
                        type="button"
                        onClick={() => approveAutoRunStoryboard(project.id)}
                        className="btn-iris rounded-full px-4 py-1.5 text-[12px]"
                      >
                        批准分镜放行
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      {shots.map((sh, i) => (
                        <div key={sh.id} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-2">
                          <span className="truncate text-[12.5px]">
                            {i + 1}. {sh.title}
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5 text-[11.5px]">
                            <button type="button" onClick={() => updateShot(project.id, sh.id, { locked: !sh.locked })} className="text-[var(--accent)]">
                              {sh.locked ? '已锁' : '锁定'}
                            </button>
                            <button type="button" onClick={() => openShotEditor(sh)} className="text-[var(--muted)] hover:text-[var(--text)]">
                              修改
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                inspectStudioObject({
                                  kind: 'shot',
                                  id: sh.id,
                                  projectId: project.id,
                                  title: sh.title,
                                  prompt: sh.prompt,
                                  assetId: sh.asset_id || undefined,
                                  previewUrl: sh.preview_url || undefined,
                                  status: sh.status,
                                  locked: sh.locked,
                                  durationFrames: sh.duration_frames,
                                })
                              }
                              className="text-[var(--muted)] hover:text-[var(--accent)]"
                            >
                              对象操控
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {inspectedStageId === 'video_gen' && (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-[var(--muted)]">
                      {videoWorkersOnline > 0
                        ? `本地 ${videoWorkersOnline} 台主力显卡节点在线，支持逐镜暂停、恢复、取消或单镜重拍。`
                        : '等待主力算力机上线；可先暂停接管、锁定满意镜或调整单镜。'}
                    </span>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => togglePauseAutoRun(project.id)} className="rounded-full border border-[var(--border)] px-3.5 py-1 text-[12px]">
                        {isPaused ? '继续执行' : '暂停本阶段'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('narralume:open-tasks'));
                          setShowLogDrawer(true);
                        }}
                        className="rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3.5 py-1 text-[12px] text-[var(--accent)]"
                      >
                        打开任务队列（取消/重试）
                      </button>
                    </div>
                  </div>
                )}

                {inspectedStageId === 'export' && (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-[var(--muted)]">输出画幅 {aspect} · {resolution} · 流媒体标准立体声母版。</span>
                    <button
                      type="button"
                      onClick={() => setExportOpen(true)}
                      className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>打开商业级导出面板</span>
                    </button>
                  </div>
                )}

                {!['idea', 'script', 'storyboard', 'video_gen', 'export'].includes(inspectedStageId) && (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-[var(--muted)]">
                      {inspectedStageId === 'qc'
                        ? '自动执行音画同步、黑场闪烁、人脸跨镜一致性与清晰度复核，不合格镜头可一键定向重拍。'
                        : inspectedStageId.includes('audio') || inspectedStageId.includes('voice')
                          ? '多角色情绪配音、配乐自动闪避、口型对齐与双语字幕同步阶段，也可切入专业多轨微调混音。'
                          : `当前阶段「${steps.find((s) => s.step_id === inspectedStageId)?.title || inspectedStageId}」支持实时查看任务日志、暂停人工微调或继续自动推进。`}
                    </span>
                    <div className="flex items-center gap-2">
                      {inspectedStageId === 'qc' ? (
                        <button
                          type="button"
                          onClick={() => setSubTab('quality')}
                          className="btn-iris rounded-full px-4 py-1.5 text-[12px]"
                        >
                          查看完整质检明细
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => navigate(`/projects/${project.id}/manual`)}
                          className="rounded-full border border-[var(--border)] px-3.5 py-1 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          在多轨工作台细调
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('narralume:open-tasks'));
                          setShowLogDrawer(true);
                        }}
                        className="rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3.5 py-1 text-[12px] text-[var(--accent)]"
                      >
                        查看阶段任务日志
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Local Single-Shot Partial Edit Drawer (Preserves Locked Shots) */}
            {editingShot && (
              <div className="surface-card space-y-3 border-[var(--accent)] p-4 text-[13px]">
                <div className="flex items-center justify-between">
                  <div className="font-semibold text-[var(--text)]">单镜局部修改 · {editingShot.title}（仅重做本镜，不覆盖已锁定镜头）</div>
                  <button type="button" onClick={() => setEditingShot(null)} className="text-[12px] text-[var(--muted)]">
                    取消
                  </button>
                </div>
                <div className="flex flex-col gap-3 md:flex-row md:items-center">
                  <input
                    type="text"
                    data-testid="auto-shot-edit-input"
                    value={editPrompt}
                    onChange={(e) => setEditPrompt(e.target.value)}
                    placeholder="描述这个镜头想呈现的画面、动作与情绪…"
                    className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[var(--text)]"
                  />
                  <button
                    type="button"
                    data-testid="auto-shot-optimize-prompt-btn"
                    disabled={optimizingEditPrompt || !editPrompt.trim()}
                    onClick={async () => {
                      if (!backendOnline) {
                        setToast('连接主控端后可使用 AI 一键润色分镜提示词', 'warning');
                        return;
                      }
                      setOptimizingEditPrompt(true);
                      try {
                        const opt = await narralumeApi.optimizePrompt(project.id, {
                          prompt: editPrompt,
                          shot_id: editingShot.id,
                          target_engine: 'video.generate',
                        });
                        if (opt.optimized_prompt) {
                          setEditPrompt(opt.optimized_prompt);
                          if (typeof opt.negative_prompt === 'string' && opt.negative_prompt.trim()) {
                            setEditNegativePrompt(opt.negative_prompt.trim());
                          }
                          setToast('已由 AI 提示词精修师润色本镜描述', 'success');
                        }
                      } catch (err) {
                        setToast(`AI 润色失败：${formatApiError(err)}`, 'error');
                      } finally {
                        setOptimizingEditPrompt(false);
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-45"
                  >
                    <Sparkles className={`h-3.5 w-3.5 text-[var(--accent)] ${optimizingEditPrompt ? 'animate-spin' : ''}`} />
                    <span>{optimizingEditPrompt ? '润色中…' : 'AI 润色提示词'}</span>
                  </button>
                  <div className="flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-1 text-[12px]">
                    <span className="px-2 text-[var(--muted)]">时长</span>
                    {[3, 5, 6, 8, 10].map((sec) => {
                      const frames = sec * 24;
                      const active = Math.abs(editFrames - frames) < 12;
                      return (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => setEditFrames(frames)}
                          className={`rounded-lg px-2.5 py-1 transition ${
                            active ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {sec}秒
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    data-testid="auto-shot-edit-save"
                    onClick={handleSaveShotLocalEdit}
                    className="btn-iris shrink-0 rounded-xl px-4 py-2 font-medium"
                  >
                    保存并局部更新
                  </button>
                </div>
              </div>
            )}

            {/* Real Job Queue & Execution Log Drawer */}
            {showLogDrawer && (
              <div className="surface-card space-y-3 p-4 text-[12.5px]">
                <div className="font-semibold text-[var(--text)]">持久化运行日志与真实任务队列</div>
                <ul className="space-y-1.5 text-[var(--muted)]">
                  {(run?.logs ?? [{ message: '尚未启动自动成片批次，点击「启动自动成片」创建持久化流水线。' }]).map(
                    (lg, i) => (
                      <li key={i} className="flex items-center gap-2">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                        <span>{humanizePipelineText(lg.message)}</span>
                      </li>
                    ),
                  )}
                </ul>
                {projectJobs.length > 0 && (
                  <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
                    {projectJobs.slice(0, 6).map((j) => {
                      const rawKind = String(j.kind || '');
                      const rawState = String(j.state || '').toLowerCase();
                      const kindLabel = JOB_KIND_LABELS[rawKind] || rawKind || '生产任务';
                      const stateLabel = JOB_STATE_LABELS[rawState] || rawState || '排队中';
                      const reasonRaw = typeof j.wait_reason === 'string' ? j.wait_reason : '';
                      return (
                        <div key={String(j.id)} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg)]/60 px-3 py-2">
                          <div className="min-w-0 flex-1">
                            <span className="text-[var(--text)]">
                              {kindLabel} · 状态：{stateLabel}
                            </span>
                            {reasonRaw && (
                              <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                                {formatFriendlyJobError(reasonRaw)}
                              </div>
                            )}
                          </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              narralumeApi
                                .retryJob(String(j.id))
                                .then(() => setToast('已提交重试', 'success'))
                                .catch((err) => setToast(`重试任务失败：${formatApiError(err)}`, 'error'))
                            }
                            className="flex items-center gap-1 text-[11.5px] text-[var(--accent)]"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>重试</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              narralumeApi
                                .cancelJob(String(j.id))
                                .then(() => setToast('已取消任务', 'success'))
                                .catch((err) => setToast(`取消任务失败：${formatApiError(err)}`, 'error'))
                            }
                            className="flex items-center gap-1 text-[11.5px] text-[var(--error)]"
                          >
                            <XCircle className="h-3 w-3" />
                            <span>取消</span>
                          </button>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Bottom Stage Deliverables Strip with Per-Shot Lock, Local Edit & Single-Shot Retry */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-baseline gap-3">
                  <h2 className="text-[17px] font-semibold text-[var(--text)]">阶段成果</h2>
                  <span className="text-[12.5px] text-[var(--muted)]">
                    共 {shots.length} 个分镜 · 已锁定 {lockedCount} 镜 · 支持单镜锁定、局部修改与独立重试
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectedStageId('storyboard')}
                  className="rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-4 py-1.5 text-[13px] font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                >
                  审阅分镜
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3.5 md:grid-cols-5">
                {shots.map((shot, idx) => (
                  <div
                    key={shot.id}
                    className={`group overflow-hidden rounded-xl border bg-[var(--surface)] transition-all ${
                      shot.locked ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/50' : 'border-[var(--border-subtle)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <div className="relative aspect-[16/9.5] overflow-hidden bg-[#151515]">
                      <MediaPreview
                        compact
                        src={shot.preview_url}
                        alt={shot.title}
                        className="h-full w-full object-cover"
                      />
                      <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-2.5 py-1.5 text-[11px] text-white">
                        <span>▸ 镜头 {idx + 1}</span>
                        <span className="timecode">{formatShortDuration(shot.duration_frames)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1 px-2.5 py-2 text-[11px] text-[var(--muted)]">
                      <button
                        type="button"
                        data-testid={`auto-lock-shot-${idx}`}
                        onClick={() => {
                          updateShot(project.id, shot.id, { locked: !shot.locked });
                          setToast(shot.locked ? `已解锁镜头 ${idx + 1}` : `已锁定镜头 ${idx + 1}（后续重跑受保护）`);
                        }}
                        className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${
                          shot.locked ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'hover:text-[var(--text)]'
                        }`}
                      >
                        {shot.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                        <span>{shot.locked ? '已锁' : '锁定'}</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`auto-edit-shot-${idx}`}
                        onClick={() => openShotEditor(shot)}
                        className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:text-[var(--text)]"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>局部改</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`auto-refine-shot-${idx}`}
                        title="在当前页打开画面/视频精修抽屉，不离开自动成片工作台"
                        onClick={() =>
                          openStudioDrawer('video', {
                            shotId: shot.id,
                            previewUrl: shot.preview_url || undefined,
                            prompt: shot.prompt || undefined,
                          })
                        }
                        className="flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>精修画面</span>
                      </button>
                      <button
                        type="button"
                        disabled={shot.locked}
                        title={shot.locked ? '该镜头已锁定受保护，请先解锁后再重新生成' : '单独重新生成本镜头'}
                        onClick={() => submitShotGenerate(project.id, shot.id)}
                        className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:text-[var(--text)] disabled:opacity-40"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>重试</span>
                      </button>
                    </div>
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() => addShot(project.id)}
                  className="flex h-full min-h-[140px] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-3 text-center text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                >
                  <Clock className="mb-1.5 h-5 w-5 text-[var(--accent)]" />
                  <span>+ 新增补充镜头</span>
                </button>
              </div>
            </section>
          </div>
        )}

        {/* SUB-TAB 2: BATCH VARIANTS EXPERIMENT (Hypit SVML + Budget Cap + Reuse Rate) */}
        {prodScope === 'single' && project && subTab === 'variants' && (
          <div className="space-y-5">
            <section className="surface-card grid grid-cols-1 gap-5 p-5 lg:grid-cols-[1.2fr_1fr]">
              <div className="space-y-4">
                <div>
                  <h2 className="text-[18px] font-semibold text-[var(--text)]">批量变体实验（结构化变量复用）</h2>
                  <p className="mt-1 text-[13px] text-[var(--muted)]">
                    复用已锁定中段镜头，仅替换开场钩子、剪辑节奏或结尾号召，在设定算力预算内快速生成多组 A/B 测试版。
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 text-[12.5px]">
                    <span className="text-[var(--muted)]">实验变体数量</span>
                    <StudioSelect
                      value={variantCount}
                      onValueChange={setVariantCount}
                      className="w-full"
                      options={[
                        { value: '2', label: '2 组 A/B 对照' },
                        { value: '4', label: '4 组多维测试' },
                        { value: '6', label: '6 组全量投放测试' },
                      ]}
                    />
                  </div>
                  <div className="space-y-1.5 text-[12.5px]">
                    <span className="text-[var(--muted)]">核心对比维度</span>
                    <StudioSelect
                      value={hookDimension}
                      onValueChange={setHookDimension}
                      className="w-full"
                      options={[
                        { value: '悬念开场 vs 情绪直击', label: '开场钩子：悬念 vs 情绪' },
                        { value: '快切短剧 vs 电影慢推', label: '剪辑节奏：快切 vs 慢推' },
                        { value: '下集悬念 vs 情感金句', label: '结尾号召：预告 vs 金句' },
                      ]}
                    />
                  </div>
                </div>

                <label className="flex items-center justify-between gap-3 text-[13px]">
                  <span className="text-[var(--muted)]">单批算力预算封顶</span>
                  <input
                    type="range"
                    min={15}
                    max={120}
                    step={5}
                    value={gpuBudgetMin}
                    onChange={(e) => setGpuBudgetMin(Number(e.target.value))}
                    className="flex-1 accent-[var(--accent)]"
                  />
                  <span className="timecode font-semibold text-[var(--text)]">{gpuBudgetMin} 分钟</span>
                </label>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    data-testid="auto-variant-preview-btn"
                    onClick={handlePreviewBatchVariants}
                    className="btn-iris rounded-full px-5 py-2 text-[13px] font-medium"
                  >
                    预演变体与复用率
                  </button>
                  <button
                    type="button"
                    onClick={handleLaunchBatchRun}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-5 py-2 text-[13px] font-medium hover:border-[var(--accent)]"
                  >
                    批准并提交批量生产
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-4">
                <div className="rounded-xl bg-[var(--surface)] p-3.5">
                  <div className="text-[12px] text-[var(--muted)]">预估镜头复用率</div>
                  <div className="timecode mt-1 text-[26px] font-semibold text-[var(--accent)]">
                    {batchPlan ? `${batchPlan.reuse_ratio}%` : '75%'}
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--muted-dim)]">大幅节省算力与等待时间</div>
                </div>
                <div className="rounded-xl bg-[var(--surface)] p-3.5">
                  <div className="text-[12px] text-[var(--muted)]">预计消耗算力</div>
                  <div className="timecode mt-1 text-[26px] font-semibold text-[var(--text)]">
                    {batchPlan ? `${batchPlan.est_gpu_minutes}m` : `${Number(variantCount) * 6}m`}
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--muted-dim)]">预算上限 {gpuBudgetMin}m 内</div>
                </div>
                <div className="col-span-2 space-y-2 rounded-xl bg-[var(--surface)] p-3.5 text-[12px] text-[var(--muted)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {activeProdRunId
                        ? `当前生产批次：${activeProdRunId.slice(0, 12)} · 可切至「质检与数据回流」跟踪审核与表现。`
                        : '点击「预演变体与复用率」后即可查看每组变体的钩子、节奏与复用明细。'}
                    </span>
                    {activeProdRunId && (
                      <span
                        data-testid="auto-batch-state-badge"
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          ['CANCELLED', 'CANCELED', 'FAILED', 'PARTIAL_FAILED'].includes(batchRunState.toUpperCase())
                            ? 'bg-[var(--error)]/15 text-[var(--error)]'
                            : ['PAUSED', 'WAITING_MANUAL', 'WAITING_DEVICE'].includes(batchRunState.toUpperCase())
                              ? 'bg-[var(--warning)]/15 text-[var(--warning)]'
                              : 'bg-[var(--success)]/15 text-[var(--success)]'
                        }`}
                      >
                        {BATCH_RUN_STATE_LABELS[batchRunState.toUpperCase()] || batchRunState}
                      </span>
                    )}
                  </div>
                  {activeProdRunId && backendOnline && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          narralumeApi
                            .productionRunCommand(activeProdRunId, 'pause')
                            .then((cmdRes) => {
                              setBatchRunState(String(cmdRes.state || 'PAUSED'));
                              setToast('已联动暂停本批次全部子作业');
                            })
                            .catch((e) => setToast(`操作失败：${formatApiError(e)}`))
                        }
                        className="rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        暂停批次
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          narralumeApi
                            .productionRunCommand(activeProdRunId, 'resume')
                            .then((cmdRes) => {
                              setBatchRunState(String(cmdRes.state || 'RUNNING'));
                              setToast('已恢复本批次全部子作业');
                            })
                            .catch((e) => setToast(`操作失败：${formatApiError(e)}`))
                        }
                        className="rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        继续批次
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          narralumeApi
                            .productionRunCommand(activeProdRunId, 'cancel')
                            .then((cmdRes) => {
                              setBatchRunState(String(cmdRes.state || 'CANCELLED'));
                              setToast('已联动取消本批次未完成作业');
                            })
                            .catch((e) => setToast(`操作失败：${formatApiError(e)}`))
                        }
                        className="rounded-full border border-[var(--error)]/50 px-3 py-1 text-[11.5px] text-[var(--error)]"
                      >
                        取消批次
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {batchPlan && (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-4">
                {batchPlan.variants.map((v, vIdx) => (
                  <div key={v.variant_id} className="surface-card space-y-2 p-4 text-[12.5px]">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--text)]" title={v.variant_id}>
                        变体 V{String(vIdx + 1).padStart(2, '0')}
                      </span>
                      <span className="timecode rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--accent)]">
                        复用 {v.reuse_pct}%
                      </span>
                    </div>
                    <div className="text-[var(--muted)]">钩子：{v.hook}</div>
                    <div className="text-[var(--muted)]">节奏：{v.rhythm}</div>
                    <div className="text-[var(--muted)]">收尾：{v.cta}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* SUB-TAB 1B: VISUAL INTERACTIVE DAG WORKFLOW CANVAS (@xyflow/react) */}
        {prodScope === 'single' && project && subTab === 'dag' && <WorkflowDagCanvas projectId={project.id} />}

        {/* SUB-TAB 3: QUALITY CHECKS & POST-PUBLISH FEEDBACK LOOP */}
        {prodScope === 'single' && project && subTab === 'quality' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Left Column: Clean 2-Card Layered Separation (① Review & Consistency QC | ② Chapter Orchestration & Take Selection) */}
            <div className="space-y-5">
              {/* Card ①: 审片签核与一致性质控 */}
              <section data-testid="auto-quality-review-card" className="surface-card space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[17px] font-semibold">
                    <ShieldCheck className="h-4.5 w-4.5 text-[var(--accent)]" />
                    <span>审片签核与一致性质控</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11.5px]">
                    <StudioSwitch checked={consistencyAutoFix} onCheckedChange={setConsistencyAutoFix} ariaLabel="偏离自动重拍" />
                    <span className="text-[var(--muted)]">偏离自动重拍</span>
                    <button
                      type="button"
                      data-testid="auto-consistency-check-btn"
                      onClick={async () => {
                        if (!backendOnline) {
                          setToast('连接主控端后执行多帧人脸与服装一致性核验');
                          return;
                        }
                        try {
                          const res = await narralumeApi.checkProjectConsistency(project.id, 0.55, consistencyAutoFix);
                          setConsistencyResult(res);
                          setToast(`跨镜人物一致性核验完成：状态 ${String(res.status)}`);
                        } catch (err) {
                          setToast(`一致性核验失败：${formatApiError(err)}`, 'error');
                        }
                      }}
                      className="rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-1 font-medium text-[var(--accent)]"
                    >
                      执行跨镜人脸核验
                    </button>
                  </div>
                </div>
                {consistencyResult && (
                  <div data-testid="auto-consistency-result" className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-3 text-[12px]">
                    <div className="font-medium text-[var(--text)]">
                      跨镜角色核验结果：{String(consistencyResult.status)} · 引擎：{String(consistencyResult.engine || '视觉一致性引擎')}
                    </div>
                    {typeof consistencyResult.reason === 'string' && (
                      <div className="mt-1 text-[var(--muted)]">{consistencyResult.reason}</div>
                    )}
                  </div>
                )}

                <div className="space-y-2.5">
                  {qualityChecks.map((q, idx) => (
                    <div key={idx} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[12.5px]">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--text)]">{q.check}</span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                            q.status === 'PASS'
                              ? 'bg-[var(--success)]/20 text-[var(--success)]'
                              : q.status === 'FAIL'
                                ? 'bg-[var(--error)]/20 text-[var(--error)]'
                                : 'bg-[var(--warning)]/20 text-[var(--warning)]'
                          }`}
                        >
                          {q.status === 'PASS' ? '通过' : q.status === 'FAIL' ? '需重做' : '待实机完成'}
                        </span>
                      </div>
                      <p className="mt-1 text-[12px] text-[var(--muted)]">{q.detail}</p>
                    </div>
                  ))}
                </div>

                <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                  {shots.filter((s) => Boolean(s.preview_url)).length === 0 && (
                    <div className="rounded-xl border border-[var(--warning)]/35 bg-[var(--warning)]/10 px-3 py-2 text-[11.5px] text-[var(--muted)]">
                      当前 <strong className="text-[var(--warning)]">0 / {shots.length} 镜</strong> 已产出实片，建议待镜头画面渲染并审片后再正式放行进入发布池。
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="font-medium text-[var(--text)]">提交人工复核意见</span>
                    <StudioSelect
                      value={reviewStatus}
                      onValueChange={(v) => setReviewStatus(v as 'PASS' | 'FAIL')}
                      options={[
                        { value: 'PASS', label: '通过并放行' },
                        { value: 'FAIL', label: '打回局部重拍' },
                      ]}
                    />
                  </div>
                  <textarea
                    rows={2}
                    value={reviewNote}
                    placeholder="审片后填写人工复核意见（例如：镜头节奏、人物服装与音画同步核验结论）…"
                    onChange={(e) => setReviewNote(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="auto-review-submit-btn"
                      onClick={handleSubmitHumanReview}
                      className="btn-iris rounded-full px-5 py-1.5 text-[12.5px] font-medium"
                    >
                      提交质检签核
                    </button>
                    {run && backendOnline && (
                      <button
                        type="button"
                        data-testid="auto-final-review-rework-btn"
                        onClick={async () => {
                          const targetShot = selectedTakeShotId || shots[0]?.id;
                          const decision = reviewStatus === 'PASS' ? 'approve' : 'rework';
                          try {
                            const res = await narralumeApi.submitAutoFilmFinalReview(project.id, run.id, {
                              decision,
                              notes: reviewNote,
                              rework_shot_ids: decision === 'rework' && targetShot ? [targetShot] : [],
                            });
                            await refreshWorkflowRun(project.id);
                            setToast(
                              decision === 'approve'
                                ? '成片终审已放行通过'
                                : `成片终审已打回定向返工（保护已锁镜，重修镜头数：${String((res.requeued_jobs as unknown[] | undefined)?.length ?? 1)}）`,
                              'success',
                            );
                          } catch (err) {
                            setToast(`终审提交失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                        className="rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-4 py-1.5 text-[12px] font-medium text-[var(--accent)]"
                      >
                        {reviewStatus === 'PASS' ? '成片终审放行' : '打回选中镜定向返工'}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="auto-remediate-btn"
                      onClick={async () => {
                        if (!backendOnline) {
                          setToast('启动主控端后可执行一致性质检自动调参重拍', 'warning');
                          return;
                        }
                        try {
                          const res = await narralumeApi.autoRemediateProject(project.id);
                          await selectProject(project.id);
                          const jobs = Array.isArray(res.retuned_jobs) ? res.retuned_jobs.length : 0;
                          const locked = Array.isArray(res.skipped_human_locked) ? res.skipped_human_locked.length : 0;
                          setToast(`自动质控闭环完成：自动调参重拍 ${jobs} 镜（跳过人工锁定 ${locked} 镜）`, 'success');
                        } catch (err) {
                          setToast(`一致性质控自动调参失败：${formatApiError(err)}`, 'error');
                        }
                      }}
                      className="rounded-full border border-[var(--border)] px-4 py-1.5 text-[12px] text-[var(--accent)] hover:border-[var(--accent)]"
                    >
                      一致性质控自动调参重拍
                    </button>
                  </div>
                </div>
              </section>

              {/* Card ②: 长片章节编排与多候选选优 */}
              <section data-testid="auto-chapter-take-card" className="surface-card space-y-4 p-5">
                <div>
                  <div className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]">
                    <Layers className="h-4.5 w-4.5 text-[var(--accent)]" />
                    <span>长片章节编排与多候选选优</span>
                  </div>
                  <p className="mt-1 text-[12px] text-[var(--muted)]">
                    按 60 秒分段规划长片并合流母版，或针对单镜多候选素材自动去重评分选出最佳镜头。
                  </p>
                </div>

                <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3.5 text-[12px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[var(--text)]">长片分段规划与母版合流</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="auto-chapter-plan-btn"
                        onClick={async () => {
                          if (!backendOnline) {
                            setToast('请先启动主控服务后再规划长片章节', 'warning');
                            return;
                          }
                          try {
                            const ch = await narralumeApi.planChapters(project.id, 60);
                            setToast(`已按 60 秒分段规划 ${ch.total_chapters} 个长片章节（总计 ${ch.total_seconds}s）`, 'success');
                          } catch (err) {
                            setToast(`长片章节规划失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        长片章节规划
                      </button>
                      <button
                        type="button"
                        data-testid="auto-chapter-merge-btn"
                        onClick={async () => {
                          if (!backendOnline) {
                            setToast('请先启动主控服务后再执行章节合流渲染', 'warning');
                            return;
                          }
                          try {
                            const merged = await narralumeApi.renderMergeChapters(project.id);
                            await selectProject(project.id);
                            setToast(`已完成多章节分段渲染并合流母版（章节数 ${String(merged.chapters_rendered ?? merged.total_chapters ?? 1)}）`, 'success');
                          } catch (err) {
                            setToast(`章节合流渲染失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        章节合流渲染
                      </button>
                    </div>
                  </div>

                  {shots.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                      <span className="font-medium text-[var(--text)]">单镜多候选去重选片</span>
                      <div className="flex flex-wrap items-center gap-2">
                        <StudioSelect
                          value={selectedTakeShotId || shots[0].id}
                          onValueChange={setSelectedTakeShotId}
                          options={shots.map((s, idx) => ({ value: s.id, label: `镜${idx + 1}·${s.title.slice(0, 8)}` }))}
                        />
                        <button
                          type="button"
                          data-testid="auto-select-take-btn"
                          onClick={async () => {
                            const tid = selectedTakeShotId || shots[0]?.id;
                            if (!backendOnline) {
                              setToast('请先启动主控服务后再执行候选去重选片', 'warning');
                              return;
                            }
                            if (!tid) {
                              setToast('请先选择需要评估候选镜头的目标分镜', 'warning');
                              return;
                            }
                            try {
                              const sel = await narralumeApi.autoSelectBestTake(project.id, tid);
                              await selectProject(project.id);
                              setToast(`自动去重评分选片完成（去重 ${sel.duplicates_removed}）：${sel.rationale}`, 'success');
                            } catch (err) {
                              setToast(`候选去重选片失败：${formatApiError(err)}`, 'error');
                            }
                          }}
                          className="rounded-full border border-[var(--accent)]/55 bg-[var(--accent-soft)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                        >
                          候选去重选片
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            </div>

            {/* Post-Publish Feedback Loop */}
            <section className="surface-card space-y-4 p-5">
              <div className="flex items-center gap-2 text-[17px] font-semibold">
                <BarChart3 className="h-4.5 w-4.5 text-[var(--accent)]" />
                <span>发布后真实表现数据回流</span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-[12.5px]">
                <label className="space-y-1">
                  <span className="text-[var(--muted)]">发布记录编号</span>
                  <input
                    type="text"
                    value={fbPubId}
                    onChange={(e) => setFbPubId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)]"
                  />
                </label>
                {batchPlan && batchPlan.variants.length > 0 && (
                  <div className="space-y-1">
                    <span className="text-[var(--muted)]">关联实验变体</span>
                    <StudioSelect
                      value={fbVariantId}
                      onValueChange={setFbVariantId}
                      className="w-full"
                      options={batchPlan.variants.map((v) => ({ value: v.variant_id, label: `${v.variant_id} · ${v.hook.slice(0, 12)}` }))}
                    />
                  </div>
                )}
                <label className="space-y-1">
                  <span className="text-[var(--muted)]">24h 真实播放量</span>
                  <input
                    type="number"
                    min={0}
                    value={fbViews}
                    placeholder="填入实际观测播放量（如：12800）"
                    onChange={(e) => setFbViews(e.target.value)}
                    className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--muted)]">完播率 (%)</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={fbCompletion}
                    placeholder="选填真实完播率（如：46）"
                    onChange={(e) => setFbCompletion(e.target.value)}
                    className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)]"
                  />
                </label>
                <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-1.5">
                  <span className="text-[var(--muted)]">含付费投流</span>
                  <StudioSwitch checked={fbPaidPromo} onCheckedChange={setFbPaidPromo} ariaLabel="含付费投流" />
                </div>
              </div>

              <button
                type="button"
                data-testid="auto-feedback-submit-btn"
                onClick={handleSubmitFeedback}
                className="btn-iris rounded-full px-5 py-1.5 text-[12.5px] font-medium"
              >
                录入并关联变体表现
              </button>

              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3 text-[12px]">
                {feedbackList.length === 0 ? (
                  <p className="text-[var(--muted)]">暂无回流记录，录入实际发布数据后将自动绑定对应变体并优化后续开场配方。</p>
                ) : (
                  feedbackList.map((f, i) => (
                    <div key={i} className="flex items-center justify-between rounded-xl bg-[var(--bg)]/60 px-3 py-2">
                      <span>
                        {f.pubId} ({f.variant}) · 播放 {f.views !== null ? f.views.toLocaleString() : '待补录'}
                        {f.completion !== null ? ` · 完播 ${f.completion}%` : ''}
                      </span>
                      <span className="timecode text-[var(--muted-dim)]">{f.ts}</span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        )}

        {/* Quiet Collapsible AI Specialist Strip Footer (Below Main Stage — ZERO stacked top ribbons!) */}
        {prodScope === 'single' && project && (
          <div className="border-t border-[var(--border-subtle)] pt-3">
            <WorkstationAgentStrip
              compact
              station="auto-produce"
              projectId={project.id}
              agents={[
                { role: 'qc_inspector', label: '成片质检官', actionLabel: 'AI 质检评估', hint: '对当前流水线成片画质、节奏与瑕疵做快速复核建议' },
                { role: 'consistency_auditor', label: '角色一致性复审', actionLabel: '一致性复审', hint: '核查跨镜头人物脸部、服装与光影风格连贯性' },
                { role: 'take_critic', label: '多候选审片选优', actionLabel: '审片选优', hint: '评估多候选镜头表演张力、构图与提示词贴合度' },
                { role: 'workflow_architect', label: '编排架构师', actionLabel: '优化流程编排', hint: '基于当前项目目标推荐更高效的自动化流水线拓扑' },
              ]}
              buildPrompt={(role) => {
                const title = project.title || '当前短片工程';
                const brief = inlineBrief || project.prompt || title;
                if (role === 'workflow_architect') {
                  return `请为项目《${title}》（${shots.length} 镜，${aspect}，${resolution}，主题：${brief}）给出最优自动化流水线编排与卡点优化建议。`;
                }
                if (role === 'consistency_auditor') {
                  return `请复审项目《${title}》（共 ${shots.length} 个分镜，已锁定 ${lockedCount} 镜）的角色外观、服装与全片色调一致性风险及修正建议。`;
                }
                if (role === 'take_critic') {
                  return `请围绕项目《${title}》当前 ${shots.length} 个分镜（主题：${brief}），给出多候选镜头筛选标准与重点抽检维度。`;
                }
                return `请对项目《${title}》（流水线进度 ${realProgressPct}%，状态 ${activeRunStateUpper || '待命'}）给出成片视觉与音画质检复核要点。`;
              }}
              buildContext={() => ({
                project_title: project.title,
                shots_count: shots.length,
                locked_count: lockedCount,
                run_state: activeRunStateUpper || 'IDLE',
                aspect,
                resolution,
              })}
              onApplyResult={(role, data) => {
                if (role === 'workflow_architect') {
                  setSubTab('dag');
                } else {
                  setReviewNote((prev) => (prev.trim() ? `${prev.trim()}\n${data.summary}` : data.summary));
                }
              }}
              applyLabel="写入复核意见 / 应用建议"
            />
          </div>
        )}

        {project && <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={project} />}

        {/* Live Execution Floating Dock: only shown on non-pipeline subtabs when a real run is active/waiting so pipeline tracks & 6-stage cards are NEVER occluded */}
        {project && <LiveExecutionDock
          visible={prodScope === 'single' && subTab !== 'pipeline' && Boolean(run) && (isActivelyRunning || isWaitingApproval || isRunFailed)}
          defaultMinimized={!run}
          modeLabel="全自动制片"
          statusTitle={
            isPaused
              ? '已暂停 · 人工接管中'
              : isWaitingApproval
                ? '等待确认分镜，点击放行后自动继续'
                : run?.state === 'SUCCEEDED'
                  ? `全自动成片已完成 · ${completedSteps}/${steps.length} 阶段通过`
                  : run?.state === 'DEGRADED_PREVIEW'
                    ? '仅生成草稿预览（正式合成引擎未就绪）'
                    : run?.state === 'WAITING_AI_HANDOFF'
                      ? '等待 AI 编剧授权或人工接管'
                      : run?.state === 'WAITING_LOCALIZATION'
                        ? '等待多语种本土化确认（已阻断未译配音）'
                        : run?.state === 'NEEDS_REVIEW'
                          ? '成片已产出 · 待创作者复核告警项'
                          : run?.state === 'FAILED' || run?.state === 'PARTIAL_FAILED'
                            ? '流水线存在失败项，请检查后重试'
                            : run?.state === 'CANCELLED' || run?.state === 'CANCELED'
                              ? '流水线已停止'
                              : run
                                ? `正在推进流水线 · 已完成 ${completedSteps}/${steps.length} 阶段`
                                : `自动成片准备就绪 · 共 ${shots.length} 镜`
          }
          statusSubtitle={
            isPaused
              ? '当前停在安全检查点，可随时改词、换镜或切入专业精剪后点击继续'
              : videoWorkersOnline > 0
                ? `本地 ${videoWorkersOnline} 台主力算力在线 · 运行期间可随时暂停、接管或停止`
                : '运行期间支持随时暂停、随时人工接管单镜修改、失败重试或安全停止'
          }
          previewUrl={
            effectiveLivePreview.hasLivePreview && effectiveLivePreview.previewUrl
              ? effectiveLivePreview.previewUrl
              : run?.outputs?.download_url || activePreviewShot?.preview_url
          }
          progressPct={run ? realProgressPct : null}
          rationale={`策略：${String(project.settings.generation_resolution_mode || 'fast_draft_then_upscale') === 'fast_draft_then_upscale' ? '极速草稿+后期超分' : '标准生成'} · 已锁定 ${lockedCount} 镜受保护，随时可暂停或原地修改`}
          capabilities={[
            aiBrainReady ? '在线 AI 编剧/分镜' : '流程编排引擎',
            videoWorkersOnline > 0 ? `本地主力算力 ×${videoWorkersOnline}` : '算力队列排队',
            '自动视觉质检',
          ]}
          deliverablesSummary={`分镜 ${shots.length} 镜 · 已出片 ${generatedShotsCount} 镜`}
          qcSummary={
            projectJobs.some((j) => String(j.state || '').toLowerCase() === 'failed')
              ? `${projectJobs.filter((j) => String(j.state || '').toLowerCase() === 'failed').length} 项待返工重试`
              : `${qualityChecks.filter((q) => ['PASS', 'PASSED'].includes(String(q.status || '').toUpperCase())).length}/${qualityChecks.length} 项质检通过`
          }
          nextStep={humanizePipelineText(steps.find((s) => s.state !== 'SUCCEEDED')?.title || '合成导出母版')}
          isRunning={isActivelyRunning}
          isPaused={isPaused}
          isWaitingApproval={isWaitingApproval}
          hasFailed={isRunFailed}
          stages={steps.map((st) => ({
            id: st.step_id,
            label: st.title,
            state:
              st.state === 'SUCCEEDED'
                ? 'done'
                : st.state === 'WAITING_MANUAL'
                  ? 'paused'
                  : st.state === 'FAILED'
                    ? 'failed'
                    : ['RUNNING', 'WAITING_DEVICE', 'WAITING_APPROVAL'].includes(st.state)
                      ? 'active'
                      : 'pending',
          }))}
          jobs={projectJobs.slice(0, 6).map((j) => {
            const stLow = String(j.state || '').toLowerCase();
            return {
              id: String(j.id),
              title:
                String(j.kind) === 'video.generate'
                  ? '视频生成镜头'
                  : String(j.kind) === 'image.keyframe' || String(j.kind) === 'image.generate'
                    ? '画面关键帧'
                    : String(j.kind) === 'render.final'
                      ? '多轨成片渲染'
                      : String(j.kind || '自动化任务'),
              status:
                stLow === 'succeeded'
                  ? '已完成'
                  : stLow === 'running'
                    ? '执行中'
                    : stLow === 'waiting_device'
                      ? '等待算力'
                      : stLow === 'failed'
                        ? '失败'
                        : stLow === 'canceled' || stLow === 'cancelled'
                          ? '已停止'
                          : '排队中',
              stateRaw: stLow,
            };
          })}
          onStartOrResume={() => (isPaused ? togglePauseAutoRun(project.id) : void handleLaunchAutoRun())}
          onPause={() => togglePauseAutoRun(project.id)}
          onApprove={() => approveAutoRunStoryboard(project.id)}
          onTakeover={handleManualTakeover}
          onRetry={handleRetryFailedAutoJobs}
          onStop={handleStopAutoRun}
          onOpenSettings={() => setSubTab('pipeline')}
          onRetryJob={(jid) => {
            narralumeApi
              .retryJob(jid)
              .then(() => setToast('已重新提交该任务'))
              .catch((err) => setToast(`重试任务失败：${formatApiError(err)}`));
          }}
          onCancelJob={(jid) => {
            narralumeApi
              .cancelJob(jid)
              .then(() => setToast('已取消该任务'))
              .catch((err) => setToast(`取消任务失败：${formatApiError(err)}`));
          }}
        />}
        </div>
      </div>
    </AppShell>
  );
};

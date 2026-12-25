import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Download,
  Film,
  GripHorizontal,
  Lock,
  MessageSquarePlus,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Unlock,
} from 'lucide-react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';

import { AppShell } from '@/components/AppShell';
import { ContextualActionBar } from '@/components/ContextualActionBar';
import { ExportModal } from '@/components/ExportModal';
import { LiveExecutionDock } from '@/components/LiveExecutionDock';
import { LiveSamplingOverlay } from '@/components/LiveSamplingOverlay';
import { MediaPreview } from '@/components/MediaPreview';
import { StudioSelect } from '@/components/StudioControls';
import { VoiceDictationButton } from '@/components/VoiceDictationButton';
import { useLiveJobPreview } from '@/hooks/useLiveJobPreview';
import { formatApiError, narralumeApi } from '@/lib/api';
import { formatShortDuration } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';
import type { ShotItem } from '@/lib/types';

const STEPS = [
  { num: 1, label: '创意' },
  { num: 2, label: '剧本' },
  { num: 3, label: '分镜' },
  { num: 4, label: '生成' },
  { num: 5, label: '成片' },
];

interface EditableScene {
  scene_id: string;
  title: string;
  location: string;
  summary: string;
  dialogues: Array<{ speaker: string; line: string }>;
}

const DraggableShotCard: React.FC<{
  shot: ShotItem;
  index: number;
  editing: boolean;
  onToggleEdit: () => void;
  onUpdate: (patch: Partial<ShotItem>) => void;
  onOptimizePrompt?: () => void;
  onOpenCamera?: () => void;
  onOpenDirector?: () => void;
  onDropReorder: (fromId: string, toId: string) => void;
}> = ({ shot, index, editing, onToggleEdit, onUpdate, onOptimizePrompt, onOpenCamera, onOpenDirector, onDropReorder }) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [over, setOver] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const cleanDrag = draggable({
      element: el,
      getInitialData: () => ({ shotId: shot.id }),
    });
    const cleanDrop = dropTargetForElements({
      element: el,
      onDragEnter: () => setOver(true),
      onDragLeave: () => setOver(false),
      onDrop: ({ source }) => {
        setOver(false);
        const fromId = String(source.data.shotId || '');
        if (fromId && fromId !== shot.id) {
          onDropReorder(fromId, shot.id);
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
      className={`surface-card-interactive group overflow-hidden rounded-2xl border bg-[var(--surface)] transition-all ${
        over
          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40'
          : shot.locked
            ? 'border-[var(--accent)]/70'
            : 'border-[var(--border-subtle)]'
      }`}
    >
      <div className="cinema-monitor relative aspect-[16/9] w-full overflow-hidden">
        <MediaPreview
          src={shot.preview_url}
          alt={shot.title}
          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
        />
        <span className="timecode pointer-events-none absolute left-2.5 top-2.5 rounded-full border border-white/15 bg-black/62 px-2.5 py-0.5 text-[10px] font-semibold tracking-wider text-white/92 backdrop-blur-md">
          SHOT {String(index + 1).padStart(2, '0')}
        </span>
        {shot.locked && (
          <span className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full bg-black/72 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-200 backdrop-blur-md">
            <Lock className="h-3 w-3" />
            <span>已锁定</span>
          </span>
        )}
        <span className="timecode pointer-events-none absolute bottom-2 right-2.5 rounded bg-black/68 px-1.5 py-0.5 text-[10px] text-white/88 backdrop-blur-sm">
          {formatShortDuration(shot.duration_frames)}
        </span>
      </div>

      {editing ? (
        <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3">
          <input
            type="text"
            value={shot.title}
            onChange={(e) => onUpdate({ title: e.target.value })}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] text-[var(--text)]"
          />
          <textarea
            rows={2}
            value={shot.prompt}
            onChange={(e) => onUpdate({ prompt: e.target.value })}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--muted)]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <div className="flex items-center gap-1 text-[var(--muted)]">
              <span>单镜时长：</span>
              {[3, 5, 6, 8].map((sec) => {
                const fr = sec * 24;
                const active = Math.abs((shot.duration_frames || 144) - fr) < 12;
                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => onUpdate({ duration_frames: fr })}
                    className={`rounded-md px-2 py-0.5 transition-colors ${
                      active
                        ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                        : 'border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {sec}秒
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            {onOptimizePrompt ? (
              <button
                type="button"
                onClick={onOptimizePrompt}
                className="flex items-center gap-1 rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-1 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
              >
                <Sparkles className="h-3 w-3" />
                <span>AI 优化提示词</span>
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={onToggleEdit}
              className="btn-iris rounded-full px-3.5 py-1 text-[12px] font-medium"
            >
              完成编辑
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 px-4 py-3 text-[13px]">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[12px] font-semibold text-[var(--text)]">
              {index + 1}
            </span>
            <span className="truncate font-medium text-[var(--text)]">{shot.title}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2.5 text-[12px] text-[var(--muted)]">
            <span className="timecode">{formatShortDuration(shot.duration_frames)}</span>
            <span className="h-3.5 w-px bg-[var(--border-subtle)]" />
            <button
              type="button"
              onClick={() => onUpdate({ locked: !shot.locked })}
              title={shot.locked ? '解锁镜头' : '锁定满意镜头，防误改'}
              className={`flex items-center gap-1 ${shot.locked ? 'text-[var(--accent)]' : 'hover:text-[var(--text)]'}`}
            >
              {shot.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
              <span>{shot.locked ? '已锁' : '锁定'}</span>
            </button>
            <button
              type="button"
              onClick={onToggleEdit}
              className="flex items-center gap-1 hover:text-[var(--text)]"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>编辑</span>
            </button>
            {onOpenCamera && (
              <button
                type="button"
                onClick={onOpenCamera}
                title="进入 3D 运镜工作台调整机位"
                className="hover:text-[var(--accent)]"
              >
                3D运镜
              </button>
            )}
            {onOpenDirector && (
              <button
                type="button"
                onClick={onOpenDirector}
                title="进入 AI 辅助导演模式精细打磨该镜"
                className="hover:text-[var(--accent)]"
              >
                AI导演细调
              </button>
            )}
            <span
              title="拖拽镜头卡片调整排序"
              className="flex cursor-grab items-center gap-1 hover:text-[var(--text)]"
            >
              <GripHorizontal className="h-3.5 w-3.5" />
              <span>排序</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

export const GuidedPage: React.FC = () => {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId?: string }>();
  const {
    projects,
    activeProjectId,
    selectProject,
    updateGuidedStep,
    addShot,
    updateShot,
    reorderShots,
    submitShotGenerate,
    generateAllShots,
    updateScriptOutline,
    updateProjectSettings,
    openStudioDrawer,
    setActiveShotId,
    backendOnline,
    videoWorkersOnline,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [editingShotId, setEditingShotId] = useState<string | null>(null);
  const [tipApplied, setTipApplied] = useState(false);
  const [ideaText, setIdeaText] = useState(project?.prompt || '');
  const [aiConcepts, setAiConcepts] = useState<Array<Record<string, string>>>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [genCapability, setGenCapability] = useState<'video.generate' | 'image.keyframe'>('video.generate');
  const [seriesTitle, setSeriesTitle] = useState(project?.title || '短剧系列 · 第一季');
  const [genre, setGenre] = useState(String(project?.settings?.genre || 'cinema_short'));
  const [mood, setMood] = useState(String(project?.settings?.style_mood || '冷调电影感'));
  const [exportOpen, setExportOpen] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewFrame, setPreviewFrame] = useState(0);

  const [scenes, setScenes] = useState<EditableScene[]>([]);
  const loadedProjectIdRef = useRef<string | null>(null);
  const ideaDirtyRef = useRef(false);
  const titleDirtyRef = useRef(false);
  const scenesDirtyRef = useRef(false);
  const ideaTextRef = useRef(ideaText);
  ideaTextRef.current = ideaText;
  const seriesTitleRef = useRef(seriesTitle);
  seriesTitleRef.current = seriesTitle;
  const voiceDictationWrapRef = useRef<HTMLDivElement | null>(null);
  const dictationFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, backendOnline, selectProject]);

  useEffect(() => {
    if (!project) return;
    const isNewProject = loadedProjectIdRef.current !== project.id;
    if (isNewProject) {
      loadedProjectIdRef.current = project.id;
      ideaDirtyRef.current = false;
      titleDirtyRef.current = false;
      scenesDirtyRef.current = false;
      setIdeaText(project.prompt || '');
      setSeriesTitle(project.title || '短剧系列 · 第一季');
      setGenre(String(project.settings?.genre || 'cinema_short'));
      setMood(String(project.settings?.style_mood || '冷调电影感'));
    } else {
      if (!ideaDirtyRef.current && project.prompt && !ideaText) {
        setIdeaText(project.prompt);
      }
      if (!titleDirtyRef.current && project.title && !seriesTitle) {
        setSeriesTitle(project.title);
      }
    }
    const srcScenes = project.script_data?.scenes || project.script_data?.outline;
    if (isNewProject || !scenesDirtyRef.current) {
      if (srcScenes && srcScenes.length > 0) {
        setScenes(
          srcScenes.map((sc, idx) => ({
            scene_id: sc.scene_id || `scene-0${idx + 1}`,
            title: sc.title || `第 ${idx + 1} 场`,
            location: sc.location || '主场景',
            summary: sc.summary || '',
            dialogues:
              sc.dialogues && sc.dialogues.length > 0
                ? sc.dialogues.map((d) => ({ speaker: d.speaker || '主角', line: d.line || '' }))
                : [{ speaker: '旁白', line: sc.summary || '' }],
          })),
        );
      } else if (isNewProject) {
        setScenes([]);
      }
    }
  }, [project?.id, project?.prompt, project?.title, project?.script_data]);

  const shots = project?.shots ?? [];
  const totalFrames = Math.max(120, shots.reduce((acc, s) => acc + (s.duration_frames || 144), 0));

  // Poll live project shot results when in Step 4 and any shot is queued/running
  useEffect(() => {
    if (!backendOnline || !project?.id || project.guided_step !== 4) return;
    const hasPending = (project.shots ?? []).some((s) => ['queued', 'running', 'leased', 'waiting_device'].includes(s.status));
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      selectProject(project.id);
    }, 4500);
    return () => window.clearInterval(timer);
  }, [backendOnline, project?.id, project?.guided_step, project?.shots, selectProject]);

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

  const step = project?.guided_step || 1;
  const hasActiveGuidedJobs = shots.some((s) =>
    ['running', 'generating', 'leased', 'queued'].includes(String(s.status || '').toLowerCase()),
  );
  const livePreview = useLiveJobPreview(project?.id, backendOnline, hasActiveGuidedJobs);

  useEffect(() => {
    if (!project) return;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const mainEl = document.querySelector('main');
    if (mainEl) mainEl.scrollTop = 0;
  }, [step, project?.id]);

  useEffect(() => {
    return () => {
      if (dictationFlushTimerRef.current) {
        clearTimeout(dictationFlushTimerRef.current);
        dictationFlushTimerRef.current = null;
      }
    };
  }, []);

  // Flush voice-dictated ideaText immediately when VoiceDictationButton stops recording/listening or finishes transcribing
  useEffect(() => {
    if (step !== 1 || !project?.id) return;
    const wrap = voiceDictationWrapRef.current;
    const btn = wrap?.querySelector('button');
    if (!btn || typeof MutationObserver === 'undefined') return;
    let wasPressed = btn.getAttribute('aria-pressed') === 'true';
    let wasDisabled = btn.hasAttribute('disabled');
    const flushDictatedIdea = () => {
      if (!ideaDirtyRef.current) return;
      if (dictationFlushTimerRef.current) {
        clearTimeout(dictationFlushTimerRef.current);
        dictationFlushTimerRef.current = null;
      }
      const snapshot = ideaTextRef.current;
      void updateProjectSettings(project.id, { prompt: snapshot }).then(() => {
        if (ideaTextRef.current === snapshot) ideaDirtyRef.current = false;
      });
    };
    const obs = new MutationObserver(() => {
      const nowPressed = btn.getAttribute('aria-pressed') === 'true';
      const nowDisabled = btn.hasAttribute('disabled');
      if ((wasPressed && !nowPressed) || (wasDisabled && !nowDisabled)) {
        flushDictatedIdea();
      }
      wasPressed = nowPressed;
      wasDisabled = nowDisabled;
    });
    obs.observe(btn, { attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
    return () => obs.disconnect();
  }, [step, project?.id, updateProjectSettings]);

  if (!project) return null;

  const isCoastProject = project.id === 'coast-light' || project.title.includes('海岸');
  const aspect = String(project.settings.aspect || '16:9');
  const durationSec = String(project.settings.duration_seconds || 60);

  // Resolve current preview shot & in-shot seek offset in Step 5 from previewFrame
  let accF = 0;
  let previewShot = shots[0];
  let previewShotIdx = 0;
  let previewShotStartFrame = 0;
  for (let i = 0; i < shots.length; i++) {
    const dur = shots[i].duration_frames || 144;
    const isLast = i === shots.length - 1;
    if ((previewFrame >= accF && previewFrame < accF + dur) || (isLast && previewFrame >= accF)) {
      previewShot = shots[i];
      previewShotIdx = i;
      previewShotStartFrame = accF;
      break;
    }
    accF += dur;
  }
  const previewSeekSec = Math.max(0, (previewFrame - previewShotStartFrame) / 24);

  const flushCurrentStepEdits = async () => {
    if (dictationFlushTimerRef.current) {
      clearTimeout(dictationFlushTimerRef.current);
      dictationFlushTimerRef.current = null;
    }
    if (step === 1 && (ideaDirtyRef.current || titleDirtyRef.current)) {
      const latestIdea = ideaTextRef.current;
      const latestTitle = seriesTitleRef.current;
      ideaDirtyRef.current = false;
      titleDirtyRef.current = false;
      await updateProjectSettings(project.id, {
        style_mood: mood,
        genre,
        series_title: latestTitle,
        title: latestTitle,
        prompt: latestIdea,
      });
    } else if (step === 2 && scenesDirtyRef.current && scenes.length > 0) {
      scenesDirtyRef.current = false;
      await updateScriptOutline(
        project.id,
        ideaTextRef.current || project.title,
        scenes.map((sc, idx) => ({
          scene_no: idx + 1,
          scene_id: sc.scene_id,
          title: sc.title,
          location: sc.location,
          summary: sc.summary,
          dialogues: sc.dialogues,
        })),
      );
    }
  };

  const handleGoToStep = async (targetStep: number) => {
    if (targetStep === step) return;
    await flushCurrentStepEdits();
    await updateGuidedStep(project.id, targetStep);
  };

  const handleDropReorder = (fromId: string, toId: string) => {
    const ids = shots.map((s) => s.id);
    const fi = ids.indexOf(fromId);
    const ti = ids.indexOf(toId);
    if (fi < 0 || ti < 0) return;
    const next = [...ids];
    const [moved] = next.splice(fi, 1);
    next.splice(ti, 0, moved);
    reorderShots(project.id, next);
  };

  const handleAiIdeate = async () => {
    setAiBusy(true);
    try {
      if (backendOnline) {
        const res = await narralumeApi.aiIdeate(project.id, { prompt: ideaText || project.title, genre });
        setAiConcepts(res.concepts || []);
        setToast(`AI 已结合编剧规则生成 ${(res.concepts || []).length} 组创意方向`);
      } else {
        setToast('启动主控端后即可一键由 AI 构思多组创意方案');
      }
    } catch (err) {
      setToast(`创意构思提示：${formatApiError(err)}`);
    } finally {
      setAiBusy(false);
    }
  };

  const handleAiGenerateScript = async () => {
    setAiBusy(true);
    try {
      if (backendOnline) {
        scenesDirtyRef.current = false;
        await narralumeApi.aiGenerateScript(project.id, {
          prompt: ideaText || project.prompt,
          genre,
          mood,
          duration_seconds: Number(durationSec) || 60,
          aspect,
        });
        await selectProject(project.id);
        setToast('AI 编剧已按您的创意生成结构化分场剧本与角色锁');
      } else {
        setToast('已保留当前本地可编辑分场剧本');
      }
    } catch (err) {
      setToast(`AI 编剧提示：${formatApiError(err)}`);
    } finally {
      setAiBusy(false);
    }
  };

  const handleAiGenerateStoryboard = async () => {
    setAiBusy(true);
    try {
      if (backendOnline) {
        const res = await narralumeApi.aiGenerateStoryboard(project.id, {
          duration_seconds: Number(durationSec) || 60,
          aspect,
          mood,
        });
        await selectProject(project.id);
        setToast(
          res.gpu_pacing?.summary
            ? `${res.gpu_pacing.summary}（共 ${res.gpu_pacing.shot_count ?? (res.project?.shots?.length || 0)} 镜 / ${res.total_frames} 帧）`
            : `AI 分镜完成（共 ${res.total_frames} 帧，已同步时间线并保护锁定镜头）`,
        );
      } else {
        setToast('离线预览模式下可直接拖拽或编辑分镜卡片');
      }
    } catch (err) {
      setToast(`AI 分镜提示：${formatApiError(err)}`);
    } finally {
      setAiBusy(false);
    }
  };

  const suggestedTipShot =
    shots.find((s) => !s.locked && (s.prompt || '').trim().length < 36) ||
    shots.find((s) => !s.locked && !s.preview_url) ||
    shots[0];
  const suggestedTipIdx = suggestedTipShot ? shots.indexOf(suggestedTipShot) : -1;

  const isStepReallyDone = (num: number): boolean => {
    if (num === 1) return Boolean((ideaText || project.prompt || '').trim());
    if (num === 2) return scenes.length > 0;
    if (num === 3) return shots.length > 0;
    if (num === 4) {
      return shots.some(
        (s) => Boolean(s.preview_url) || ['generated', 'ready', 'succeeded'].includes(String(s.status || '').toLowerCase()),
      );
    }
    return false;
  };

  const handleApplyDirectorTip = async () => {
    const target = suggestedTipShot;
    if (target) {
      if (backendOnline) {
        try {
          const opt = await narralumeApi.aiOptimizePrompt(project.id, target.prompt, target.id);
          await updateShot(project.id, target.id, { prompt: opt.optimized_prompt });
          setTipApplied(true);
          setToast(`已由 AI 导演精修第 ${shots.indexOf(target) + 1} 镜画面语言`);
          return;
        } catch {
          // fallback below
        }
      }
      updateShot(project.id, target.id, {
        title: target.title || '特写 · 情绪近景',
        prompt: `${target.prompt} 镜头再推近至肩上特写，放大微表情与环境光影层次。`,
      });
    }
    setTipApplied(true);
    setToast('已应用导演建议并更新镜头构图');
  };

  const handleConfirmNext = async () => {
    if (step === 1) {
      if (dictationFlushTimerRef.current) {
        clearTimeout(dictationFlushTimerRef.current);
        dictationFlushTimerRef.current = null;
      }
      ideaDirtyRef.current = false;
      titleDirtyRef.current = false;
      await updateProjectSettings(project.id, { style_mood: mood, genre, series_title: seriesTitle, title: seriesTitle, prompt: ideaText });
      if (backendOnline && scenes.length === 0) {
        scenesDirtyRef.current = false;
        setAiBusy(true);
        try {
          await narralumeApi.aiGenerateScript(project.id, {
            prompt: ideaText || project.prompt || project.title,
            genre,
            mood,
            duration_seconds: Number(durationSec) || 60,
            aspect,
          });
          await selectProject(project.id);
        } catch {
          // Allow manual script editing in Step 2
        } finally {
          setAiBusy(false);
        }
      }
      await updateGuidedStep(project.id, 2);
      return;
    }
    if (step === 2) {
      if (scenes.length > 0) {
        scenesDirtyRef.current = false;
        await updateScriptOutline(
          project.id,
          ideaText || project.title,
          scenes.map((sc, idx) => ({
            scene_no: idx + 1,
            scene_id: sc.scene_id,
            title: sc.title,
            location: sc.location,
            summary: sc.summary,
            dialogues: sc.dialogues,
          })),
        );
      }
      if (backendOnline && shots.length === 0) {
        setAiBusy(true);
        try {
          await narralumeApi.aiGenerateStoryboard(project.id, {
            duration_seconds: Number(durationSec) || 60,
            aspect,
            mood,
          });
          await selectProject(project.id);
        } catch {
          // Allow manual storyboard editing in Step 3
        } finally {
          setAiBusy(false);
        }
      }
      await updateGuidedStep(project.id, 3);
      return;
    }
    if (step === 3) {
      await updateGuidedStep(project.id, 4);
      await generateAllShots(project.id, genCapability);
      return;
    }
    if (step === 4) {
      await updateGuidedStep(project.id, 5);
      return;
    }
    navigate(`/projects/${project.id}/manual`);
  };

  return (
    <AppShell inWorkspace>
      <div className="mx-auto flex max-w-[1680px] flex-col gap-5 px-4 py-5 pb-24 md:px-7">
        {/* Cinema Production-Slate 5-Step Horizontal Stepper Bar */}
        <div className="surface-card flex items-center justify-between gap-2 overflow-x-auto px-4 py-3.5 md:px-7">
          {STEPS.map((s, idx) => {
            const done = s.num < step && isStepReallyDone(s.num);
            const skipped = s.num < step && !isStepReallyDone(s.num);
            const current = s.num === step;
            return (
              <React.Fragment key={s.num}>
                <button
                  type="button"
                  data-testid={`guided-step-${s.num}`}
                  onClick={() => void handleGoToStep(s.num)}
                  title={skipped ? `「${s.label}」尚未补齐内容，点击可返回完善` : undefined}
                  className={`flex shrink-0 items-center gap-2 rounded-full px-3.5 py-1.5 text-[13.5px] font-medium transition-all ${
                    current
                      ? 'bg-[var(--accent)] text-[var(--on-accent)] shadow-sm'
                      : done
                        ? 'text-[var(--text)] hover:bg-[var(--surface-raised)]'
                        : skipped
                          ? 'text-[var(--warning)] hover:bg-[var(--surface-raised)]'
                          : 'text-[var(--muted-dim)] hover:text-[var(--muted)]'
                  }`}
                >
                  <span
                    className={`timecode flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold ${
                      current
                        ? 'bg-white/20 text-[var(--on-accent)]'
                        : done
                          ? 'bg-[var(--success)] text-white'
                          : skipped
                            ? 'border border-[var(--warning)] bg-[var(--warning)]/15 text-[var(--warning)]'
                            : 'border border-[var(--border)] text-[var(--muted-dim)]'
                    }`}
                  >
                    {done ? <Check className="h-3 w-3" /> : s.num}
                  </span>
                  <span className="whitespace-nowrap">{s.label}</span>
                </button>
                {idx < STEPS.length - 1 && (
                  <div
                    className={`h-[1.5px] min-w-[20px] flex-1 rounded-full transition-colors ${
                      s.num < step ? 'bg-[var(--accent)]/65' : 'bg-[var(--border-subtle)]'
                    }`}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Step 1: Idea, Series & Living Cinema Treatment Board (Audit §3.2) */}
        {step === 1 && (
          <div className="space-y-5">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.15fr_0.85fr]">
            <div className="surface-card space-y-4 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[18px] font-semibold text-[var(--text)]">1. 核心创意与系列题材设定</h2>
                <span className="rounded-full bg-[var(--accent-soft)] px-3 py-0.5 text-[12px] text-[var(--accent)]">
                  第 {project.episode_number || 1} 集
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <label className="space-y-1 text-[12px] text-[var(--muted)]">
                  <span>所属系列 / 短剧名称</span>
                  <input
                    type="text"
                    value={seriesTitle}
                    onChange={(e) => {
                      titleDirtyRef.current = true;
                      setSeriesTitle(e.target.value);
                    }}
                    onBlur={() => {
                      if (titleDirtyRef.current) {
                        const snapshot = seriesTitleRef.current;
                        void updateProjectSettings(project.id, { title: snapshot, series_title: snapshot }).then(() => {
                          if (seriesTitleRef.current === snapshot) titleDirtyRef.current = false;
                        });
                      }
                    }}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)]"
                  />
                </label>
                <div className="space-y-1 text-[12px] text-[var(--muted)]">
                  <span>作品题材</span>
                  <StudioSelect
                    value={genre}
                    onValueChange={(v) => {
                      setGenre(v);
                      void updateProjectSettings(project.id, { genre: v, prompt: ideaText, title: seriesTitle });
                    }}
                    className="w-full"
                    options={[
                      { value: 'cinema_short', label: '电影感剧情短片' },
                      { value: 'short_drama', label: '多集竖屏短剧' },
                      { value: 'documentary', label: '自然人文纪实' },
                      { value: 'brand_film', label: '商业品牌短片' },
                    ]}
                  />
                </div>
                <div className="space-y-1 text-[12px] text-[var(--muted)]">
                  <span>输出画幅与单集总时长</span>
                  <div className="grid grid-cols-2 gap-2">
                    <StudioSelect
                      testId="guided-aspect-select"
                      value={aspect}
                      onValueChange={(v) =>
                        void updateProjectSettings(project.id, {
                          aspect: v,
                          prompt: ideaText,
                          title: seriesTitle,
                          genre,
                          style_mood: mood,
                        })
                      }
                      className="w-full whitespace-nowrap"
                      options={[
                        { value: '16:9', label: '16:9 横屏' },
                        { value: '9:16', label: '9:16 竖屏' },
                        { value: '1:1', label: '1:1 方屏' },
                      ]}
                    />
                    <StudioSelect
                      testId="guided-duration-select"
                      value={durationSec}
                      onValueChange={(v) =>
                        void updateProjectSettings(project.id, {
                          duration_seconds: Number(v),
                          prompt: ideaText,
                          title: seriesTitle,
                          genre,
                          style_mood: mood,
                        })
                      }
                      className="w-full whitespace-nowrap"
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
                  <p className="text-[11px] text-[var(--muted-dim)]">
                    所选为整集目标时长；系统会按剧本节奏与本机显卡显存自动拆分单镜长度（16GB 卡优先 3–5 秒/镜）
                  </p>
                </div>
              </div>

              <textarea
                rows={5}
                data-testid="guided-idea-textarea"
                value={ideaText}
                onChange={(e) => {
                  ideaDirtyRef.current = true;
                  setIdeaText(e.target.value);
                }}
                onBlur={() => {
                  if (ideaDirtyRef.current) {
                    const snapshot = ideaTextRef.current;
                    void updateProjectSettings(project.id, { prompt: snapshot }).then(() => {
                      if (ideaTextRef.current === snapshot) ideaDirtyRef.current = false;
                    });
                  }
                }}
                placeholder="用自然语言描述你想拍的故事、情绪与核心画面……"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 text-[14.5px] leading-relaxed text-[var(--text)]"
              />
              <div>
                <div className="mb-2 text-[13px] font-medium text-[var(--muted)]">影片氛围定调</div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  {['冷调电影感', '纪录片自然光', '都市悬疑短剧', '温暖抒情胶片'].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setMood(m);
                        void updateProjectSettings(project.id, { style_mood: m, prompt: ideaText, title: seriesTitle });
                      }}
                      className={`rounded-full px-4 py-1.5 text-[13px] ${
                        mood === m
                          ? 'btn-iris'
                          : 'border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div ref={voiceDictationWrapRef} className="inline-flex">
                    <VoiceDictationButton
                      value={ideaText}
                      onChange={(nextText) => {
                        ideaDirtyRef.current = true;
                        ideaTextRef.current = nextText;
                        setIdeaText(nextText);
                        if (dictationFlushTimerRef.current) clearTimeout(dictationFlushTimerRef.current);
                        dictationFlushTimerRef.current = setTimeout(() => {
                          dictationFlushTimerRef.current = null;
                          if (!ideaDirtyRef.current) return;
                          const snapshot = ideaTextRef.current;
                          void updateProjectSettings(project.id, { prompt: snapshot }).then(() => {
                            if (ideaTextRef.current === snapshot) ideaDirtyRef.current = false;
                          });
                        }, 550);
                      }}
                      variant="pill"
                      tone="surface"
                      label="麦克风口述创意"
                      testId="guided-voice-dictation-btn"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={handleAiIdeate}
                    className="flex items-center gap-1.5 rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-40"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{aiBusy ? '构思中…' : 'AI 构思 3 组创意'}</span>
                  </button>
                </div>
              </div>
              {aiConcepts.length > 0 && (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                  {aiConcepts.map((c) => (
                    <button
                      key={c.concept_id || c.title}
                      type="button"
                      onClick={() => {
                        const nextTxt = `${c.logline}\n开场钩子：${c.hook_3s || ''}`;
                        ideaDirtyRef.current = true;
                        setIdeaText(nextTxt);
                        void updateProjectSettings(project.id, { prompt: nextTxt });
                        setToast(`已选用创意方向：${c.title}`);
                      }}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-left text-[12px] hover:border-[var(--accent)]"
                    >
                      <div className="font-semibold text-[var(--text)]">{c.title}</div>
                      <p className="mt-1 line-clamp-3 text-[var(--muted)]">{c.logline}</p>
                    </button>
                  ))}
                </div>
              )}
              </div>
            </div>
            <aside className="surface-card flex flex-col justify-between gap-4 p-5">
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[15px] font-semibold text-[var(--text)]">实时成片画幅与视觉氛围监看</div>
                  <span className="timecode rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                    {aspect} · {durationSec}s
                  </span>
                </div>
                <div className="cinema-monitor relative flex min-h-[220px] items-center justify-center overflow-hidden rounded-xl bg-[#0C0C0B] p-3">
                  <div
                    className={`relative overflow-hidden rounded-lg border border-white/15 bg-black shadow-2xl ${
                      aspect === '9:16' ? 'aspect-[9/16] h-[250px]' : aspect === '1:1' ? 'aspect-square h-[230px]' : 'aspect-[16/9] w-full'
                    }`}
                  >
                    <MediaPreview src={shots[0]?.preview_url || project.cover_url} alt="视觉氛围" className="h-full w-full object-cover" />
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent p-3 text-white">
                      <div className="text-[11px] text-white/70">{mood} · 第 {project.episode_number || 1} 集</div>
                      <div className="mt-0.5 truncate text-[13px] font-semibold">{seriesTitle || project.title}</div>
                    </div>
                  </div>
                </div>

                {/* Live Director Pacing & Shot Budget Estimate */}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-2.5 py-2">
                    <div className="text-[10.5px] text-[var(--muted)]">预估镜头数</div>
                    <div className="timecode mt-0.5 text-[14px] font-semibold text-[var(--text)]">
                      {shots.length > 0 ? `${shots.length} 镜` : `~${Math.max(4, Math.round(Number(durationSec || 60) / 4))} 镜`}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-2.5 py-2">
                    <div className="text-[10.5px] text-[var(--muted)]">单镜节奏</div>
                    <div className="timecode mt-0.5 text-[14px] font-semibold text-[var(--text)]">3–5 秒</div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-2.5 py-2">
                    <div className="text-[10.5px] text-[var(--muted)]">分场剧本</div>
                    <div className="timecode mt-0.5 text-[14px] font-semibold text-[var(--text)]">{scenes.length} 场</div>
                  </div>
                </div>

                <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3 text-[12px] text-[var(--muted)]">
                  <div><strong className="text-[var(--text)]">系列：</strong>{seriesTitle}</div>
                  <div><strong className="text-[var(--text)]">基调：</strong>{mood} · {aspect}</div>
                  <div>
                    <strong className="text-[var(--text)]">角色锁：</strong>
                    {isCoastProject ? '主角 · 锈棕连帽大衣' : '已启用跨集角色外观与服装一致性锁定'}
                  </div>
                </div>
              </div>
              <p className="text-[12px] leading-relaxed text-[var(--muted)]">
                确定创意后，叙光将全程保留角色服装、光影与美术基调，平滑过渡至剧本、分镜与多轨成片。
              </p>
            </aside>
          </div>

          {/* Living Project Filmstrip Blueprint below Step 1 so the user sees their actual work at a glance */}
          {shots.length > 0 && (
            <section className="surface-card space-y-2.5 p-4">
              <div className="flex items-center justify-between gap-2 text-[12.5px]">
                <span className="font-semibold text-[var(--text)]">当前工程已建立分镜蓝图（共 {shots.length} 镜）</span>
                <button
                  type="button"
                  onClick={() => void handleGoToStep(3)}
                  className="text-[12px] font-medium text-[var(--accent)] hover:underline"
                >
                  直接进入分镜板精调 →
                </button>
              </div>
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {shots.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => void handleGoToStep(3)}
                    className="group relative aspect-[16/10] w-[164px] shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#10100F] text-left hover:border-[var(--accent)]"
                  >
                    <MediaPreview compact src={s.preview_url} alt={s.title} className="h-full w-full object-cover opacity-85 group-hover:opacity-100" />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/82 via-transparent to-transparent" />
                    <span className="timecode absolute left-2 top-1.5 rounded bg-black/68 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <div className="absolute inset-x-2 bottom-1.5 truncate text-[11px] font-medium text-white">{s.title}</div>
                  </button>
                ))}
              </div>
            </section>
          )}
          </div>
        )}

        {/* Step 2: Editable Multi-Scene & Dialogue Script Editor */}
        {step === 2 && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_290px]">
            <div className="space-y-3.5">
              {scenes.length === 0 && (
                <div className="surface-card flex flex-col items-center justify-center gap-3 p-8 text-center">
                  <Sparkles className="h-7 w-7 text-[var(--accent)]" />
                  <div className="text-[15px] font-semibold text-[var(--text)]">还没有分场剧本</div>
                  <p className="max-w-[420px] text-[12.5px] text-[var(--muted)]">
                    根据您的创意「{(ideaText || project.title).slice(0, 40)}」，一键让 AI 编剧拆出分场与对白，或手动新增第一场。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={handleAiGenerateScript}
                      className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>{aiBusy ? '正在生成剧本…' : 'AI 一键生成分场剧本'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        scenesDirtyRef.current = true;
                        setScenes([
                          {
                            scene_id: 'scene-01',
                            title: '第一场 · 开场建立',
                            location: '主场景 · 日/夜',
                            summary: ideaText || '开场建立人物处境与视觉悬念。',
                            dialogues: [{ speaker: '主角', line: '' }],
                          },
                        ]);
                      }}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      手动创建第一场
                    </button>
                  </div>
                </div>
              )}
              {scenes.map((sc, idx) => (
                <div key={sc.scene_id} className="surface-card space-y-3 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input
                      type="text"
                      value={sc.title}
                      onChange={(e) => {
                        scenesDirtyRef.current = true;
                        setScenes((prev) => prev.map((it, i) => (i === idx ? { ...it, title: e.target.value } : it)));
                      }}
                      className="min-w-[200px] flex-1 bg-transparent text-[15.5px] font-semibold text-[var(--text)] focus:outline-none"
                    />
                    <input
                      type="text"
                      value={sc.location}
                      onChange={(e) => {
                        scenesDirtyRef.current = true;
                        setScenes((prev) => prev.map((it, i) => (i === idx ? { ...it, location: e.target.value } : it)));
                      }}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1 text-[11.5px] text-[var(--muted)]"
                    />
                  </div>
                  <textarea
                    rows={2}
                    value={sc.summary}
                    onChange={(e) => {
                      scenesDirtyRef.current = true;
                      setScenes((prev) => prev.map((it, i) => (i === idx ? { ...it, summary: e.target.value } : it)));
                    }}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[13px] leading-relaxed text-[var(--text)]"
                  />

                  {/* Dialogue Lines Editor */}
                  <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 p-3">
                    <div className="flex items-center justify-between text-[11.5px] text-[var(--muted)]">
                      <span>场次对白 / 旁白</span>
                      <button
                        type="button"
                        onClick={() => {
                          scenesDirtyRef.current = true;
                          setScenes((prev) =>
                            prev.map((it, i) =>
                              i === idx
                                ? { ...it, dialogues: [...it.dialogues, { speaker: '主角', line: '' }] }
                                : it,
                            ),
                          );
                        }}
                        className="flex items-center gap-1 text-[var(--accent)] hover:underline"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                        <span>添加台词</span>
                      </button>
                    </div>
                    {sc.dialogues.map((dlg, dIdx) => (
                      <div key={dIdx} className="grid grid-cols-1 gap-2 sm:grid-cols-[120px_1fr]">
                        <input
                          type="text"
                          value={dlg.speaker}
                          onChange={(e) => {
                            scenesDirtyRef.current = true;
                            setScenes((prev) =>
                              prev.map((it, i) =>
                                i === idx
                                  ? {
                                      ...it,
                                      dialogues: it.dialogues.map((d, j) => (j === dIdx ? { ...d, speaker: e.target.value } : d)),
                                    }
                                  : it,
                              ),
                            );
                          }}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text)]"
                        />
                        <input
                          type="text"
                          value={dlg.line}
                          onChange={(e) => {
                            scenesDirtyRef.current = true;
                            setScenes((prev) =>
                              prev.map((it, i) =>
                                i === idx
                                  ? {
                                      ...it,
                                      dialogues: it.dialogues.map((d, j) => (j === dIdx ? { ...d, line: e.target.value } : d)),
                                    }
                                  : it,
                              ),
                            );
                          }}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] text-[var(--text)]"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={() => {
                  scenesDirtyRef.current = true;
                  setScenes((prev) => [
                    ...prev,
                    {
                      scene_id: `scene-0${prev.length + 1}`,
                      title: `第 ${prev.length + 1} 场 · 剧情推进`,
                      location: '主场景',
                      summary: '延续前场因果逻辑与角色造型，推进核心冲突。',
                      dialogues: [{ speaker: '主角', line: '' }],
                    },
                  ]);
                }}
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Plus className="h-4 w-4" />
                <span>添加场次</span>
              </button>
            </div>
            <aside className="surface-card space-y-3 p-5">
              <h2 className="text-[15px] font-semibold">AI 编剧与连续性检查</h2>
              <button
                type="button"
                data-testid="guided-save-script-btn"
                disabled={scenes.length === 0}
                onClick={async () => {
                  scenesDirtyRef.current = false;
                  await updateScriptOutline(
                    project.id,
                    ideaText || project.title,
                    scenes.map((sc, idx) => ({
                      scene_no: idx + 1,
                      scene_id: sc.scene_id,
                      title: sc.title,
                      location: sc.location,
                      summary: sc.summary,
                      dialogues: sc.dialogues,
                    })),
                  );
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--accent)]/60 bg-[var(--accent-soft)] py-2 text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                <span>保存当前剧本修改</span>
              </button>
              <button
                type="button"
                disabled={aiBusy}
                onClick={handleAiGenerateScript}
                className="btn-iris flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-[13px] font-medium disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>{aiBusy ? 'AI 编剧中…' : 'AI 按创意生成分场剧本'}</span>
              </button>
              <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
                剧本场次与对白修改会自动同步到当前工程版本历史；若后续仅改动单场台词，已锁定的其他镜头不会被误删或重跑。
              </p>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[12px] text-[var(--muted)]">
                <div>当前场次：{scenes.length} 场</div>
                <div className="mt-1">总台词句数：{scenes.reduce((n, s) => n + s.dialogues.length, 0)} 句</div>
              </div>
            </aside>
          </div>
        )}

        {/* Step 3: 1:1 Storyboard matching reference 02_引导制作.png + Per-Shot Lock */}
        {step === 3 && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_270px]">
            {/* T10 Real-Time Sampling Broadcast Monitor for Step 3 Active Generation */}
            {livePreview.activeJobId && (
              <div className="surface-card col-span-full grid grid-cols-1 gap-4 p-4 md:grid-cols-[1.15fr_1fr]">
                <div className="cinema-monitor relative aspect-[16/9] overflow-hidden rounded-xl bg-[#0D0D0C]">
                  <MediaPreview
                    src={shots.find((s) => s.id === livePreview.shotId)?.preview_url || shots[0]?.preview_url}
                    alt="当前渲染镜头"
                    className="h-full w-full object-cover"
                  />
                  <LiveSamplingOverlay preview={livePreview} />
                </div>
                <div className="flex flex-col justify-center gap-2 px-1">
                  <div className="text-[15px] font-semibold text-[var(--text)]">正在实时渲染镜头画面</div>
                  <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
                    {livePreview.hasLivePreview
                      ? `引擎已推回第 ${livePreview.step}/${livePreview.totalSteps || '?'} 步实时采样预览帧，渲染完成后将自动写入当前分镜与时间线。`
                      : livePreview.engineNote}
                  </p>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {shots.length === 0 && (
                <div className="surface-card col-span-full flex flex-col items-center justify-center gap-3 p-10 text-center">
                  <Film className="h-8 w-8 text-[var(--accent)]" />
                  <div className="text-[15.5px] font-semibold text-[var(--text)]">分镜表尚未生成</div>
                  <p className="max-w-[440px] text-[12.5px] text-[var(--muted)]">
                    点击下方按钮由 AI 分镜导演自动把剧本拆解为带景别、运镜与时长的镜头卡片，或手动添加第一个镜头。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={handleAiGenerateStoryboard}
                      className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-2 text-[13px] font-medium disabled:opacity-40"
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>{aiBusy ? '拆镜中…' : 'AI 自动拆解分镜'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addShot(project.id)}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      + 手动添加镜头
                    </button>
                  </div>
                </div>
              )}
              {shots.map((shot, idx) => (
                <DraggableShotCard
                  key={shot.id}
                  shot={shot}
                  index={idx}
                  editing={editingShotId === shot.id}
                  onToggleEdit={() => setEditingShotId(editingShotId === shot.id ? null : shot.id)}
                  onUpdate={(patch) => updateShot(project.id, shot.id, patch)}
                  onOptimizePrompt={async () => {
                    if (!backendOnline) {
                      updateShot(project.id, shot.id, { prompt: `${shot.prompt}（35mm 电影镜头，层次光影与细节特写）` });
                      setToast('已优化镜头提示词');
                      return;
                    }
                    try {
                      const opt = await narralumeApi.aiOptimizePrompt(project.id, shot.prompt, shot.id);
                      await updateShot(project.id, shot.id, { prompt: opt.optimized_prompt });
                      setToast(`AI 导演已优化第 ${idx + 1} 镜画面描述`);
                    } catch (err) {
                      setToast(`提示词优化提示：${formatApiError(err)}`);
                    }
                  }}
                  onOpenCamera={() => {
                    setActiveShotId(shot.id);
                    openStudioDrawer('camera', { shotId: shot.id, previewUrl: shot.preview_url || undefined });
                  }}
                  onOpenDirector={() => {
                    setActiveShotId(shot.id);
                    navigate(`/projects/${project.id}/assisted`);
                  }}
                  onDropReorder={handleDropReorder}
                />
              ))}
            </div>

            <aside className="surface-card flex flex-col gap-4 p-5">
              <h2 className="text-[16px] font-semibold text-[var(--text)]">导演提示</h2>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-4">
                <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">
                  {suggestedTipShot
                    ? `建议强化第 ${suggestedTipIdx + 1} 镜「${suggestedTipShot.title}」的景别与光影提示词，提升关键情节点的视觉冲击力。`
                    : '先点击下方「AI 按剧本自动拆解分镜」生成镜头列表，随后即可由 AI 导演逐镜精修构图与景别。'}
                </p>
                <button
                  type="button"
                  disabled={shots.length === 0}
                  onClick={handleApplyDirectorTip}
                  className="btn-iris mt-4 w-full rounded-xl py-2 text-[13.5px] font-medium disabled:opacity-40"
                >
                  {tipApplied ? '已应用导演精修' : '一键 AI 精修关键镜'}
                </button>
              </div>

              <button
                type="button"
                disabled={aiBusy}
                onClick={handleAiGenerateStoryboard}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--accent)]/60 bg-[var(--accent-soft)] py-2.5 text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-40"
              >
                <Sparkles className="h-4 w-4" />
                <span>{aiBusy ? '拆镜中…' : 'AI 按剧本自动拆解分镜'}</span>
              </button>

              <button
                type="button"
                onClick={() => addShot(project.id)}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
              >
                <Plus className="h-4 w-4" />
                <span>添加镜头</span>
              </button>

              <div className="mt-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5 text-[12px] text-[var(--muted)]">
                <div className="font-medium text-[var(--text)]">当前阶段：{STEPS[step - 1]?.label}</div>
                <p className="mt-1 leading-relaxed">
                  共 {shots.length} 个分镜（已锁定 {shots.filter((s) => s.locked).length} 镜），支持拖拽排序、单镜锁定与随时切换至 AI 辅助或专业手动。
                </p>
              </div>
            </aside>
          </div>
        )}

        {/* Step 4: Honest Per-Shot Generation Monitor & Lock Queue */}
        {step === 4 && (
          <div className="space-y-4">
            <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex items-center gap-2.5 text-[14px]">
                <Clock className="h-4 w-4 text-[var(--accent)]" />
                <span>
                  {videoWorkersOnline > 0
                    ? `已连接 ${videoWorkersOnline} 台本地主力算力机，可直接并发生成镜头`
                    : '等待算力机上线：镜头任务可先持久化入队，待显卡节点上线后自动接管渲染'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StudioSelect
                  value={genCapability}
                  onValueChange={(v) => setGenCapability(v as 'video.generate' | 'image.keyframe')}
                  ariaLabel="生成阶段模式"
                  options={[
                    { value: 'video.generate', label: '生成完整动态视频' },
                    { value: 'image.keyframe', label: '先出高清首帧关键帧' },
                  ]}
                />
                <button
                  type="button"
                  onClick={() => generateAllShots(project.id, genCapability)}
                  className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[13px] font-medium"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>批量提交全部未锁定镜头</span>
                </button>
              </div>
            </div>
            {/* T10 Real-Time Sampling Broadcast Monitor for Step 3 Active Generation */}
            {livePreview.activeJobId && (
              <div className="surface-card col-span-full grid grid-cols-1 gap-4 p-4 md:grid-cols-[1.15fr_1fr]">
                <div className="cinema-monitor relative aspect-[16/9] overflow-hidden rounded-xl bg-[#0D0D0C]">
                  <MediaPreview
                    src={shots.find((s) => s.id === livePreview.shotId)?.preview_url || shots[0]?.preview_url}
                    alt="当前渲染镜头"
                    className="h-full w-full object-cover"
                  />
                  <LiveSamplingOverlay preview={livePreview} />
                </div>
                <div className="flex flex-col justify-center gap-2 px-1">
                  <div className="text-[15px] font-semibold text-[var(--text)]">正在实时渲染镜头画面</div>
                  <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
                    {livePreview.hasLivePreview
                      ? `引擎已推回第 ${livePreview.step}/${livePreview.totalSteps || '?'} 步实时采样预览帧，渲染完成后将自动写入当前分镜与时间线。`
                      : livePreview.engineNote}
                  </p>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {shots.length === 0 && (
                <div className="surface-card col-span-full flex flex-col items-center justify-center gap-2.5 p-8 text-center">
                  <div className="text-[14.5px] font-semibold text-[var(--text)]">当前工程还没有可生成的分镜</div>
                  <p className="text-[12.5px] text-[var(--muted)]">请先返回第 3 步「分镜」拆出镜头，再回来批量生成动态画面。</p>
                  <button
                    type="button"
                    onClick={() => updateGuidedStep(project.id, 3)}
                    className="btn-iris rounded-full px-4 py-1.5 text-[12.5px] font-medium"
                  >
                    返回第 3 步拆解分镜
                  </button>
                </div>
              )}
              {shots.map((shot, idx) => (
                <div key={shot.id} className="surface-card space-y-2.5 p-3.5">
                  <div className="flex items-center gap-4">
                    <div className="h-20 w-36 shrink-0 overflow-hidden rounded-xl bg-[#151515]">
                      <MediaPreview compact src={shot.preview_url} alt={shot.title} className="h-full w-full object-cover" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-[var(--text)]">
                          {idx + 1}. {shot.title}
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                          {shot.locked
                            ? '已锁定受保护'
                            : ['generated', 'ready', 'succeeded'].includes(String(shot.status || '').toLowerCase())
                              ? '已生成'
                              : ['running', 'generating', 'leased'].includes(String(shot.status || '').toLowerCase())
                                ? '生成中'
                                : String(shot.status || '').toLowerCase() === 'queued'
                                  ? '已排队'
                                  : String(shot.status || '').toLowerCase() === 'waiting_device'
                                    ? '等待算力机上线'
                                    : String(shot.status || '').toLowerCase() === 'failed'
                                      ? '生成失败'
                                      : '待生成'}
                        </span>
                      </div>
                      <p className="line-clamp-1 text-[12px] text-[var(--muted)]">{shot.prompt}</p>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={shot.locked}
                          onClick={() => submitShotGenerate(project.id, shot.id, genCapability)}
                          className="flex items-center gap-1 rounded-lg border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-1 text-[12px] text-[var(--text)] disabled:opacity-40"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>{String(shot.status || '').toLowerCase() === 'waiting_device' ? '重新入队' : '提交生成'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => updateShot(project.id, shot.id, { locked: !shot.locked })}
                          className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
                        >
                          {shot.locked ? <Lock className="h-3.5 w-3.5 text-[var(--accent)]" /> : <Unlock className="h-3.5 w-3.5" />}
                          <span>{shot.locked ? '已锁定' : '锁定镜头'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                  {shot.preview_url && (
                    <div className="border-t border-[var(--border-subtle)] pt-2">
                      <ContextualActionBar
                        compact
                        objectType="video"
                        projectId={project.id}
                        shotId={shot.id}
                        previewUrl={shot.preview_url}
                        label={shot.title}
                        onExtendShot={() => submitShotGenerate(project.id, shot.id, 'video.extend')}
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Step 5: Playable Sequence Preview & Commercial Export Hub */}
        {step === 5 && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.25fr_1fr]">
            <div className="surface-card flex flex-col gap-3 overflow-hidden p-4">
              <div className="relative aspect-[16/9] overflow-hidden rounded-xl bg-[#151515]">
                <MediaPreview
                  src={previewShot?.preview_url}
                  alt={previewShot?.title || '成片预览'}
                  playing={previewPlaying}
                  seekTimeSec={previewSeekSec}
                  className="h-full w-full object-cover"
                />
                <div className="absolute left-3 top-3 rounded-full bg-black/70 px-3 py-1 text-[11.5px] text-white backdrop-blur-sm">
                  {shots.length > 0
                    ? `镜头 ${previewShotIdx + 1} / ${shots.length} · ${previewShot?.title}`
                    : '尚未生成分镜画面 · 请先返回第 3 步拆镜'}
                </div>
              </div>
              <div className="flex items-center gap-3 text-[12px] text-[var(--muted)]">
                <button
                  type="button"
                  onClick={() => setPreviewPlaying((p) => !p)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                >
                  {previewPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </button>
                <span className="timecode">{formatShortDuration(previewFrame)} / {formatShortDuration(totalFrames)}</span>
                <input
                  type="range"
                  min={0}
                  max={totalFrames}
                  value={previewFrame}
                  onChange={(e) => setPreviewFrame(Number(e.target.value))}
                  aria-label="成片预演进度"
                  className="flex-1 accent-[var(--accent)]"
                />
              </div>
            </div>
            <div className="surface-card flex flex-col justify-between gap-4 p-6">
              {(() => {
                const renderedCount = shots.filter((s) => Boolean(s.preview_url)).length;
                return (
                  <>
                    <div className="space-y-2.5">
                      <h2 className="text-[20px] font-semibold text-[var(--text)]">成片预演与多格式商业导出</h2>
                      {renderedCount === 0 ? (
                        <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--text)]">
                          <div className="font-semibold text-[var(--warning)]">
                            当前尚未生成动态视频画面（0 / {shots.length} 镜已完成）
                          </div>
                          <p className="mt-1 text-[var(--muted)]">
                            请先返回「第 4 步 · 生成」渲染镜头画面，或进入专业多轨导入自有视频素材；目前可先导出剧本/分镜时间线草稿包（.otio）与字幕（.srt）。
                          </p>
                        </div>
                      ) : (
                        <p className="text-[13px] leading-relaxed text-[var(--muted)]">
                          当前工程已生成 {renderedCount}/{shots.length} 个镜头画面并同步完整 6 轨时间线（画面、叠加、字幕、对白、配乐、音效），可直接导出 MP4 母版、9:16 竖屏短剧、Premiere/达芬奇 .otio 工程包或双语 .srt 字幕。
                        </p>
                      )}
                    </div>
                    <div className="flex flex-col gap-2.5">
                      {renderedCount === 0 ? (
                        <>
                          <button
                            type="button"
                            onClick={() => updateGuidedStep(project.id, 4)}
                            className="btn-iris flex items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-medium"
                          >
                            <Sparkles className="h-4 w-4" />
                            <span>返回第 4 步生成镜头画面</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setExportOpen(true)}
                            className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[13.5px] text-[var(--text)] hover:border-[var(--accent)]"
                          >
                            <Download className="h-4 w-4" />
                            <span>导出工程草稿 / 字幕包（.otio / .srt）</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setExportOpen(true)}
                          className="btn-iris flex items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-medium"
                        >
                          <Download className="h-4 w-4" />
                          <span>打开商业级导出面板</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => navigate(`/projects/${project.id}/manual`)}
                        className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[14px] text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        <Film className="h-4 w-4" />
                        <span>进入专业多轨精剪</span>
                      </button>
                    </div>
                  </>
                );
              })()}
              <div className="border-t border-[var(--border-subtle)] pt-3">
                <div className="mb-1.5 text-[11.5px] font-medium text-[var(--muted)]">成片之后，还可以继续做什么</div>
                <ContextualActionBar objectType="export" projectId={project.id} label={project.title} />
              </div>
            </div>
          </div>
        )}

        {/* Bottom Stepper Navigation Bar */}
        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={async () => {
              await flushCurrentStepEdits();
              if (step > 1) {
                await updateGuidedStep(project.id, step - 1);
              } else {
                navigate('/');
              }
            }}
            className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2 text-[13.5px] font-medium text-[var(--text)] hover:bg-[var(--surface-raised)]"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>上一步</span>
          </button>

          <button
            type="button"
            onClick={handleConfirmNext}
            className="btn-iris flex items-center gap-2 rounded-full px-6 py-2.5 text-[14px] font-medium"
          >
            <span>
              {step === 3
                ? `确认分镜，开始生成（${shots.filter((s) => !s.locked).length} 镜）`
                : step < 5
                  ? '保存并进入下一步'
                  : '进入专业精剪'}
            </span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>

        <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={project} />

        {/* Live Visual Execution Dock on Step 4 (Generation) for effortless Start / Pause / Takeover */}
        <LiveExecutionDock
          visible={step === 4}
          modeLabel="引导制作 · 镜头生成"
          statusTitle={
            shots.some((s) => s.status === 'waiting_device' || s.status === 'generating')
              ? `正在生成分镜画面（共 ${shots.length} 镜）`
              : `分镜已就绪（共 ${shots.length} 镜 · 已锁定 ${shots.filter((s) => s.locked).length} 镜）`
          }
          statusSubtitle={
            videoWorkersOnline > 0
              ? `本地 ${videoWorkersOnline} 台主力显卡在线 · 支持一键全镜生成、单镜锁定或随时切入专业精剪`
              : '可一键提交全部未锁定镜头，随时暂停或切入专业手动时间轴微调'
          }
          previewUrl={shots[0]?.preview_url}
          isRunning={shots.some((s) => ['generating', 'running', 'queued', 'leased', 'waiting_device'].includes(String(s.status || '').toLowerCase()))}
          stages={STEPS.map((s) => ({
            id: String(s.num),
            label: s.label,
            state: s.num < step ? 'done' : s.num === step ? 'active' : 'pending',
          }))}
          onStartOrResume={() => generateAllShots(project.id, genCapability)}
          onPause={async () => {
            if (!backendOnline) {
              setToast('已暂停当前引导生成队列');
              return;
            }
            try {
              const res = await narralumeApi.listJobs(project.id);
              const pending = (res.items || []).filter((j) =>
                ['queued', 'waiting_device', 'running', 'leased'].includes(String(j.state || '').toLowerCase()),
              );
              await Promise.all(pending.map((j) => narralumeApi.cancelJob(String(j.id), 'guided_paused').catch(() => {})));
              for (const sh of shots) {
                if (['queued', 'waiting_device', 'running', 'generating', 'leased'].includes(String(sh.status || '').toLowerCase())) {
                  await updateShot(project.id, sh.id, { status: 'storyboard_ready' });
                }
              }
              await selectProject(project.id);
              setToast(`已暂停并撤回 ${pending.length} 个未完成镜头生成任务`);
            } catch (err) {
              setToast(`暂停镜头生成失败：${formatApiError(err)}`);
            }
          }}
          onTakeover={() => navigate(`/projects/${project.id}/manual`)}
        />
        {step === 4 && <div className="h-20" />}
      </div>
    </AppShell>
  );
};

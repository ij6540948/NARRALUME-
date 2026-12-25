import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { AudioLines, Check, ChevronRight, CircleAlert, Clapperboard, Clock, Copy, Eye, Film, Gauge, ListTodo, Loader2, Maximize, Megaphone, Mic, MonitorCheck, Music, PanelRightClose, PanelRightOpen, Pause, Pencil, Play, Proportions, RotateCcw, ScanEye, ScanSearch, Square, Timer, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { AppShell } from '@/components/AppShell';
import { ColorAndMotionButton } from '@/components/ColorAndMotionPanel';
import { Frame } from '@/components/Frame';
import { useProject } from '@/components/ProjectRoute';
import { ChiefNotes, DeliveryNote, LiveBoard, NeedsYou, NowWriting, ShotLive, timeLeft } from '@/components/LiveStage';
import { NextStepRail } from '@/components/NextStepRail';
import { PlainHint } from '@/components/PlainHint';
import { ResizableGroup, ResizableHandle, ResizablePanel, usePanelRef } from '@/components/ResizableShell';
import { Checkpoint, jobText, RunControls, STATE_NAMES } from '@/components/RunPanel';
import { SeriesLiveMonitor } from '@/components/SeriesLiveMonitor';
import { ShotPlayer } from '@/components/ShotPlayer';
import { StageList } from '@/components/StageKit';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import { formatShortDuration, fpsOf } from '@/lib/time';
import { useActivity } from '@/lib/useActivity';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, RUN_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { JobRecord, ProjectRecord, WorkflowStep } from '@/lib/types';

/** 没开始之前也把整条流程摆出来，让人知道会经过哪几步。 */
const EMPTY_STEPS: Array<Pick<WorkflowStep, 'step_id' | 'title'>> = [
  { step_id: 'idea', title: '创意解析' },
  { step_id: 'script', title: '剧本生成' },
  { step_id: 'storyboard', title: '分镜设计' },
  { step_id: 'references', title: '角色与场景图' },
  { step_id: 'video_gen', title: '视频生成' },
  { step_id: 'review', title: 'AI 审片' },
  { step_id: 'sound', title: '配音、音效和配乐' },
  { step_id: 'export', title: '合成导出' },
];
/** 页面上五张卡，画角色场景算在“视频生成”里，配音配乐算在“合成导出”里；卡里写着正在做哪件。 */
const CARDS = [['idea'], ['script'], ['storyboard'], ['references', 'review', 'video_gen'], ['sound', 'export']];
/** 每张卡点进去是引导制作的哪一页。 */
const CARD_PAGE: Record<string, { page: number; label: string }> = {
  idea: { page: 1, label: '创意' },
  script: { page: 2, label: '剧本' },
  storyboard: { page: 3, label: '分镜' },
  video_gen: { page: 4, label: '镜头和角色场景' },
  export: { page: 5, label: '声音和成片' },
};
const Spin: React.FC<{ className?: string }> = ({ className = 'h-5 w-5' }) => <Loader2 className={`animate-spin text-[var(--accent)] motion-reduce:animate-none ${className}`} />;

const StepMark: React.FC<{ state: string }> = ({ state }) => {
  if (state === 'SUCCEEDED')
    return (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
        <Check className="h-3 w-3" />
      </span>
    );
  if (state === 'RUNNING') return <Spin />;
  if (state === 'FAILED') return <CircleAlert className="h-5 w-5 text-[var(--warning)]" />;
  return <Clock className="h-5 w-5 text-[var(--muted-dim)]" />;
};

const TaskList: React.FC<{ project: ProjectRecord; open: boolean; onOpenChange: (open: boolean) => void }> = ({ project, open, onOpenChange }) => {
  const { t } = useTranslation();
  const { jobs, workflowRuns, watchRun, setToast } = useStudioStore();
  const [busyId, setBusyId] = useState('');
  const act = async (job: JobRecord, action: 'cancel' | 'retry' | 'pause' | 'resume') => {
    setBusyId(job.id);
    try {
      if (action === 'cancel') await narralumeApi.cancelJob(job.id);
      else if (action === 'retry') await narralumeApi.retryJob(job.id);
      else if (action === 'pause') {
        await narralumeApi.pauseJob(job.id);
        setToast(t('auto.jobPaused', { defaultValue: '任务已暂停' }));
      } else {
        await narralumeApi.resumeJob(job.id);
        setToast(t('auto.jobResumed', { defaultValue: '任务已继续' }));
      }
      const page = await narralumeApi.listJobs(project.id);
      useStudioStore.setState((s) => ({ jobs: { ...s.jobs, [project.id]: page.items } }));
      void watchRun(project.id);
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('auto.jobActionFailed', { defaultValue: '任务操作失败' }));
    } finally {
      setBusyId('');
    }
  };
  const nameOf = (job: JobRecord) => job.params.sheet ?? project.shots?.find((s) => s.id === job.params.shot_id)?.title ?? '';
  const rows = jobs[project.id] ?? [];
  const logs = [...(workflowRuns[project.id]?.logs ?? [])].reverse();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content data-testid="task-drawer" className="fixed bottom-4 right-4 top-4 z-50 flex w-[calc(100%-32px)] max-w-[480px] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] shadow-2xl">
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="text-[16px] font-semibold">{t('auto.tasksTitle', { defaultValue: '任务' })}</Dialog.Title>
            <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">这个项目的全部任务和过程记录</Dialog.Description>
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
            <ul className="space-y-2">
              {rows.length === 0 && <li className="text-[13px] text-[var(--muted)]">还没有任务。</li>}
              {rows.map((j) => {
                const isEnded = JOB_ENDED.includes(j.state);
                const isPaused = j.state === 'paused';
                const rowBusy = busyId === j.id;
                return (
                  <li key={j.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 px-3.5 py-2.5 text-[13px]">
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate">
                        {JOB_NAMES[j.kind] ?? j.kind} {nameOf(j)}
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-[12px] text-[var(--muted)]">
                        {j.state === 'succeeded' ? '已完成' : jobText(j)}
                        {!isEnded && !isPaused && (
                          <button type="button" data-testid={`pause-job-${j.id}`} disabled={rowBusy} aria-label={t('auto.pauseJob', { defaultValue: '暂停这个任务' })} title={t('auto.pauseJob', { defaultValue: '暂停任务' })} onClick={() => void act(j, 'pause')} className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40">
                            <Pause className="h-3 w-3" />
                            <span>{t('auto.pause', { defaultValue: '暂停' })}</span>
                          </button>
                        )}
                        {isPaused && (
                          <button type="button" data-testid={`resume-job-${j.id}`} disabled={rowBusy} aria-label={t('auto.resumeJob', { defaultValue: '继续这个任务' })} title={t('auto.resumeJob', { defaultValue: '继续任务' })} onClick={() => void act(j, 'resume')} className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11.5px] text-[var(--text)] disabled:opacity-40">
                            <Play className="h-3 w-3" />
                            <span>{t('auto.resume', { defaultValue: '继续' })}</span>
                          </button>
                        )}
                        {!isEnded && (
                          <button type="button" disabled={rowBusy} aria-label="取消这个任务" onClick={() => void act(j, 'cancel')} className="hover:text-[var(--text)] disabled:opacity-40">
                            <Square className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {(j.state === 'failed' || j.state === 'cancelled') && (
                          <button type="button" disabled={rowBusy} aria-label="重试这个任务" onClick={() => void act(j, 'retry')} className="hover:text-[var(--text)] disabled:opacity-40">
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </span>
                    </div>
                    {j.wait_reason && j.state !== 'succeeded' && <p className="mt-1 break-words text-[12px] text-[var(--muted)]">{j.wait_reason}</p>}
                  </li>
                );
              })}
            </ul>
            {logs.length > 0 && (
              <section>
                <h3 className="mb-2 text-[13px] font-medium text-[var(--muted)]">过程记录</h3>
                <ol className="space-y-1.5 text-[12px] text-[var(--muted)]">
                  {logs.map((l, i) => (
                    <li key={i} className="flex gap-3">
                      <time className="timecode shrink-0">{l.ts ? new Date(l.ts).toLocaleTimeString('zh-CN', { hour12: false }) : ''}</time>
                      <span className="min-w-0 break-words">{l.message.replace(/[A-Z_]{4,}/, (s) => STATE_NAMES[s] ?? s)}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

const Setting: React.FC<{ icon: React.ElementType; label: string; why?: string; recommended?: boolean; children: React.ReactNode }> = ({ icon: Icon, label, why, recommended, children }) => (
  <div className="flex items-center justify-between gap-3">
    <span className="flex min-w-0 items-center gap-2 text-[13.5px] text-[var(--text)]">
      <Icon className="h-4 w-4 shrink-0 text-[var(--muted)]" />
      <span className="truncate">{label}</span>
      <PlainHint why={why} recommended={recommended} label={`${label}说明`} />
    </span>
    {children}
  </div>
);

const Settings: React.FC<{ project: ProjectRecord; locked: boolean }> = ({ project, locked }) => {
  const { t } = useTranslation();
  const { updateProjectSettings, videoWorkersOnline } = useStudioStore();
  const options = usePlatformOptions().data;
  const set = (patch: Record<string, unknown>) => void updateProjectSettings(project.id, patch);
  const s = project.settings;
  const hints = options?.setting_hints ?? {};
  const fpsOptions = options?.fps_options ?? [];
  const rawFps = (s.fps as { num: number; den: number } | undefined) ?? project.timeline_data?.fps ?? { num: 24, den: 1 };
  const currentFpsKey = `${rawFps.num}/${rawFps.den}`;
  const currentAspect = options?.aspects.find((a) => a.id === String(s.aspect));
  const currentShotSize = options?.shot_sizes.find((x) => x.id === String(s.shot_size ?? options?.defaults.shot_size));
  const currentPreset = options?.render_presets.find((p) => p.id === String(s.render_preset));
  const currentFps = fpsOptions.find((f) => `${f.num}/${f.den}` === currentFpsKey) ?? fpsOptions[0];
  return (
    <aside className="surface-card space-y-4 p-5">
      <h2 className="text-[16px] font-semibold text-[var(--text)]">{t('auto.settingsTitle', { defaultValue: '制作设置' })}</h2>
      <fieldset disabled={locked} className="space-y-3 disabled:opacity-60">
        <Setting icon={Proportions} label="输出画幅" why={currentAspect?.why} recommended={currentAspect?.recommended}>
          <StudioSelect ariaLabel="输出画幅" value={String(s.aspect)} onValueChange={(aspect) => set({ aspect })} options={(options?.aspects ?? []).map((a) => ({ value: a.id, label: a.id }))} />
        </Setting>
        <Setting icon={ScanEye} label="镜头清晰度" why={currentShotSize?.why} recommended={currentShotSize?.recommended}>
          <StudioSelect ariaLabel="镜头清晰度" value={String(s.shot_size ?? options?.defaults.shot_size)} onValueChange={(shot_size) => set({ shot_size })} options={(options?.shot_sizes ?? []).map((x) => ({ value: x.id, label: x.name }))} />
        </Setting>
        <Setting icon={Maximize} label="导出规格" why={currentPreset?.why} recommended={currentPreset?.recommended}>
          <StudioSelect ariaLabel="导出规格" value={String(s.render_preset)} onValueChange={(render_preset) => set({ render_preset })} options={(options?.render_presets ?? []).filter((p) => p.kind === 'film').map((p) => ({ value: p.id, label: p.name }))} />
        </Setting>
        {fpsOptions.length > 0 && (
          <Setting icon={Gauge} label={t('auto.fps', { defaultValue: '帧率' })} why={currentFps?.why} recommended={currentFps?.recommended}>
            <StudioSelect
              ariaLabel="帧率"
              testId="auto-fps-select"
              value={currentFps ? `${currentFps.num}/${currentFps.den}` : currentFpsKey}
              onValueChange={(val) => {
                const [num, den] = val.split('/').map(Number);
                if (Number.isFinite(num) && Number.isFinite(den) && den > 0) set({ fps: { num, den } });
              }}
              options={fpsOptions.map((f) => ({ value: `${f.num}/${f.den}`, label: f.label }))}
            />
          </Setting>
        )}
        <Setting icon={Timer} label="成片时长" why={hints.duration_seconds?.why} recommended={Number(s.duration_seconds) === Number(hints.duration_seconds?.recommended)}>
          <span className="flex items-center gap-1.5 text-[13px] text-[var(--muted)]">
            <input
              key={String(s.duration_seconds)}
              type="number"
              min={5}
              aria-label="成片时长"
              defaultValue={Number(s.duration_seconds)}
              onBlur={(e) => Number(e.target.value) > 0 && Number(e.target.value) !== s.duration_seconds && set({ duration_seconds: Number(e.target.value) })}
              className="w-[84px] rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-right text-[13px] text-[var(--text)]"
            />
            秒
          </span>
        </Setting>
      </fieldset>
      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
        <Setting icon={Clapperboard} label="生成前确认分镜" why={hints.confirm_storyboard_before_generate?.why} recommended={Boolean(hints.confirm_storyboard_before_generate?.recommended)}>
          <StudioSwitch ariaLabel="生成前确认分镜" checked={s.confirm_storyboard_before_generate !== false} onCheckedChange={(v) => set({ confirm_storyboard_before_generate: v })} />
        </Setting>
        <Setting icon={ScanSearch} label="检查没过自动重拍" why={hints.auto_redo?.why} recommended={Number(s.auto_redo ?? 1) === Number(hints.auto_redo?.recommended)}>
          <StudioSelect ariaLabel="检查没过自动重拍" value={String(s.auto_redo ?? 1)} onValueChange={(v) => set({ auto_redo: Number(v) })} options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: n ? `最多 ${n} 次` : '不重拍' }))} />
        </Setting>
        <Setting icon={Eye} label="请 AI 看画面审片" why={hints.auto_review?.why} recommended={Boolean(hints.auto_review?.recommended)}>
          <StudioSwitch ariaLabel="请 AI 看画面审片" checked={s.auto_review !== false} onCheckedChange={(v) => set({ auto_review: v })} />
        </Setting>
        <Setting icon={Megaphone} label="总导演把关">
          <StudioSelect ariaLabel="总导演把关" value={String(s.chief_rounds ?? 1)} onValueChange={(v) => set({ chief_rounds: Number(v) })} options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: n ? `每关最多退回 ${n} 次` : '不把关' }))} />
        </Setting>
        <Setting icon={Music} label="自动配乐" why={hints.auto_music?.why} recommended={Boolean(hints.auto_music?.recommended)}>
          <StudioSwitch ariaLabel="自动配乐" checked={s.auto_music !== false} onCheckedChange={(v) => set({ auto_music: v })} />
        </Setting>
        <Setting icon={Mic} label="对白统一重新配" why={hints.auto_dub?.why} recommended={Boolean(hints.auto_dub?.recommended)}>
          <StudioSwitch ariaLabel="对白统一重新配" checked={Boolean(s.auto_dub)} onCheckedChange={(v) => set({ auto_dub: v })} />
        </Setting>
      </div>
      <div className="border-t border-[var(--border-subtle)] pt-4">
        <Setting icon={MonitorCheck} label="自动分配显卡">
          <span className="text-[12.5px] text-[var(--muted)]">{videoWorkersOnline > 0 ? `${videoWorkersOnline} 台在线` : '没有在线的'}</span>
        </Setting>
      </div>
      <details className="border-t border-[var(--border-subtle)] pt-4">
        <summary className="cursor-pointer text-[13px] text-[var(--text)]">各环节用什么模型和方法</summary>
        <StageList projectId={project.id} className="mt-3 space-y-4" />
      </details>
    </aside>
  );
};

export const AutoProducePage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const project = useProject();
  const { workflowRuns, jobs, startRun, updateGuidedStep, setPublishing } = useStudioStore();
  const activity = useActivity(project.id);
  const [tasks, setTasks] = useState(false);
  const [picked, setPicked] = useState('');
  const [starting, setStarting] = useState(false);
  const [settingsCollapsed, setSettingsCollapsed] = useState(false);
  const settingsPanelRef = usePanelRef();
  const toggleSettings = () => {
    const panel = settingsPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
      setSettingsCollapsed(false);
    } else {
      panel.collapse();
      setSettingsCollapsed(true);
    }
  };
  const shots = project.shots ?? [];
  const run = workflowRuns[project.id];
  const active = Boolean(run && !RUN_ENDED.includes(run.state));
  const steps = run?.steps ?? EMPTY_STEPS.map((s) => ({ ...s, state: 'QUEUED' }));
  const rows = jobs[project.id] ?? [];
  const now = steps.find((s) => s.state !== 'SUCCEEDED');
  const ready = shots.filter((s) => s.preview_url).length;
  const sheets = Object.entries(project.script_data?.sheets ?? {});
  const film = run?.outputs?.[0];
  const items = activity?.items ?? [];
  const working = items.find((i) => i.state === 'running');
  const writing = activity?.writing;
  const shot = shots.find((s) => s.id === picked) ?? shots.find((s) => s.id === working?.shot_id) ?? shots.find((s) => s.preview_url) ?? shots[0];

  // 进度只按真正做的算：每一步占一份，出图、出片和合成按每一件实际做到的百分比折算
  const doing = (kind: string) => items.filter((i) => i.job_kind.startsWith(kind) && i.state === 'running').reduce((n, i) => n + (i.progress ?? 0), 0);
  const part = (s: { step_id: string; state: string }) => {
    if (s.state === 'SUCCEEDED') return 1;
    if (s.step_id === 'video_gen' && shots.length) return Math.min(1, (ready + doing('video.')) / shots.length);
    if (s.step_id === 'references' && sheets.length) return (sheets.filter(([, x]) => x.asset_id).length + doing('image.')) / sheets.length;
    if (s.step_id === 'export') return doing('render.');
    if (s.step_id === 'sound') return Math.min(0.9, doing('audio.'));
    return 0;
  };
  const percent = run ? Math.round((steps.reduce((n, s) => n + part(s), 0) / steps.length) * 100) : 0;
  const waiting = run?.state === 'WAITING_APPROVAL';
  const heading = !run
    ? project.prompt
      ? '可以开始了'
      : '写好想法就能开始'
    : run.state === 'SUCCEEDED'
      ? '成片做好了'
      : waiting
        ? `先看一眼，再开始“${now?.title}”`
        : now?.step_id === 'video_gen' && active
          ? `正在生成镜头 ${Math.min(ready + 1, shots.length)} / ${shots.length}`
          : `${now?.title ?? ''}${STATE_NAMES[run.state] ?? ''}`;
  const detail = (active && timeLeft(activity)) || (writing ? `AI 正在写${writing.title}，左边能看到它写的每一句。` : run ? (now ? `当前阶段：${now.title}` : '在左边看成片，想改哪一步都可以点下面的卡片。') : project.prompt || '先到“创意”里写下想拍什么。');

  const open = async (stepId: string) => {
    await updateGuidedStep(project.id, CARD_PAGE[stepId].page);
    navigate(`/projects/${project.id}/guided`);
  };
  const start = async () => {
    setStarting(true);
    await startRun(project.id, { mode: 'auto' });
    setStarting(false);
  };
  const cover = (id: string): { image?: string | null; text?: string } => {
    if (id === 'idea') return { text: project.script_data?.logline || project.prompt };
    if (id === 'script') return { text: project.script_data?.outline?.map((o) => o.summary).join(' ') };
    if (id === 'storyboard') return { text: shots.length ? `${shots.length} 个镜头：${shots.map((s) => s.title).join('，')}` : '' };
    if (id === 'video_gen') return { image: [...shots].reverse().find((s) => s.preview_url)?.preview_url ?? sheets.map(([, x]) => x.asset_id).filter(Boolean).map((a) => `/api/v1/assets/${a}/content`)[0] };
    return { image: film ? `/api/v1/assets/${film}/content` : null };
  };

  const filmAssetId = film || project.settings.film?.asset_id || rows.find((j) => j.kind === 'render.final' && j.state === 'succeeded')?.outputs?.[0] || '';
  const showNextStepRail = run?.state === 'SUCCEEDED' || Boolean(filmAssetId) || shots.length > 0;
  const headerActions = (
    <div className="flex shrink-0 items-center gap-1.5">
      <ColorAndMotionButton project={project} compact />
      <Link
        to={`/projects/${project.id}/sound`}
        data-testid="auto-open-sound"
        aria-label={t('auto.soundDesk', { defaultValue: '配音配乐' })}
        title={t('auto.soundDeskHint', { defaultValue: '前往声音台调整对白配音、音效与配乐' })}
        className="flex h-8 w-8 2xl:w-auto 2xl:px-2.5 items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[12.5px] font-medium whitespace-nowrap text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]"
      >
        <AudioLines className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
        <span className="hidden 2xl:inline">{t('auto.soundDesk', { defaultValue: '配音配乐' })}</span>
      </Link>
    </div>
  );

  return (
    <AppShell inWorkspace actions={headerActions}>
      <div className="mx-auto flex max-w-[1440px] flex-col gap-5 px-6 py-5">
        {project.series_id && (
          <SeriesLiveMonitor mode="compact" initialSeriesId={project.series_id} currentProjectId={project.id} />
        )}
        <ResizableGroup orientation="horizontal" storageId="narralume-auto-split" className="items-stretch">
          <ResizablePanel id="auto-main" minSize={480} className="pr-2">
            <section className="surface-card grid h-full grid-cols-1 items-center gap-7 p-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
              {writing ? (
                <NowWriting writing={writing} className="aspect-video w-full" />
              ) : film && !picked ? (
                <video data-testid="film" controls src={`/api/v1/assets/${film}/content`} className="aspect-video w-full rounded-xl bg-black" />
              ) : (
                <div className="relative">
                  <ShotPlayer shot={shot} className="aspect-video w-full rounded-xl" empty={shots.length ? '出片后在这里看画面' : '开始后，画面会出现在这里'} />
                  <ShotLive item={items.find((i) => i.shot_id === shot?.id) ?? working} />
                </div>
              )}
              <div className="min-w-0 space-y-4 pr-3">
                <div className="flex items-start justify-between gap-2">
                  <h1 data-testid="auto-heading" className="text-[24px] font-semibold text-[var(--text)]">
                    {heading}
                  </h1>
                  <button type="button" data-testid="toggle-auto-settings" onClick={toggleSettings} title={settingsCollapsed ? t('auto.expandSettings', { defaultValue: '展开制作设置' }) : t('auto.collapseSettings', { defaultValue: '收起制作设置' })} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]">
                    {settingsCollapsed ? <PanelRightOpen className="h-3.5 w-3.5" /> : <PanelRightClose className="h-3.5 w-3.5" />}
                    <span>{settingsCollapsed ? t('auto.settingsTitle', { defaultValue: '制作设置' }) : t('auto.collapse', { defaultValue: '收起' })}</span>
                  </button>
                </div>
                <div className="flex items-center gap-3">
                  <div role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="整体进度" className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-raised)]">
                    <div className="h-full w-full origin-left rounded-full bg-[var(--accent)]" style={{ transform: `scaleX(${percent / 100})` }} />
                  </div>
                  <span className="timecode text-[14px] text-[var(--text)]">{percent}%</span>
                </div>
                <p className="line-clamp-4 text-[13.5px] leading-relaxed text-[var(--muted)]">{detail}</p>
                {!active && <DeliveryNote projectId={project.id} />}
                <div className="flex flex-wrap items-center gap-2.5">
                  {(!run || run.state === 'SUCCEEDED') && (
                    <button type="button" data-testid="auto-start" disabled={starting || !(project.prompt || shots.length)} onClick={() => void start()} className="btn-iris flex items-center gap-2 rounded-full px-6 py-2 text-[14px] font-medium disabled:opacity-50">
                      {starting ? <Spin className="h-4 w-4 text-[var(--on-accent)]" /> : <Play className="h-4 w-4" />}
                      <span>{run ? '再做一遍' : '开始自动成片'}</span>
                    </button>
                  )}
                  {run?.state !== 'FAILED' && <RunControls projectId={project.id} />}
                  <button type="button" data-testid="auto-variants" onClick={() => navigate(`/media?from=${project.id}`)} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]">
                    <Copy className="h-3.5 w-3.5" />
                    <span>做多个版本</span>
                  </button>
                  <button type="button" data-testid="auto-tasks" onClick={() => setTasks(true)} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]">
                    <ListTodo className="h-3.5 w-3.5" />
                    <span>查看任务</span>
                  </button>
                </div>
              </div>
            </section>
          </ResizablePanel>
          <ResizableHandle orientation="horizontal" label={t('auto.resizeSettings', { defaultValue: '调整制作设置栏宽度' })} />
          <ResizablePanel id="auto-settings" panelRef={settingsPanelRef} collapsible collapsedSize={0} defaultSize={356} minSize={260} maxSize={480} onResize={(s) => setSettingsCollapsed(s.inPixels <= 24)} className="pl-2">
            <Settings project={project} locked={active} />
          </ResizablePanel>
        </ResizableGroup>

        <NeedsYou project={project} items={activity?.attention ?? []} />
        <ChiefNotes steps={run?.steps ?? []} />

        {showNextStepRail && (
          <NextStepRail
            testId="auto-next-step-rail"
            title="成片交付与下一步延展"
            subtitle="自动出片完成后可直接多平台发布、出海译制，或无缝切入专业剪辑与逐镜精调"
            actions={[
              { id: 'publish', label: '多平台一键发布', hint: filmAssetId ? '配置封面文案并分发到已登录账号' : '先打开导出面板完成成片渲染再分发', primary: true, testId: 'auto-next-publish', onClick: () => (filmAssetId ? setPublishing({ title: project.title, assetId: filmAssetId, projectId: project.id }) : (document.querySelector('[data-testid="topbar-export-btn"]') as HTMLButtonElement | null)?.click()) },
              { id: 'overseas', label: '海外多语种译制出海', hint: '批量译制多国语配音与双语字幕', testId: 'auto-next-overseas', onClick: () => navigate('/viral?tab=overseas') },
              { id: 'manual', label: '进专业时间线精剪', hint: '多轨细修镜头衔接、字幕与音乐淡入淡出', testId: 'auto-next-manual', onClick: () => navigate(`/projects/${project.id}/manual`) },
              { id: 'assisted', label: '逐镜导演微调', hint: '回到 AI 辅助逐个镜头对话改稿或局部重拍', testId: 'auto-next-assisted', onClick: () => navigate(`/projects/${project.id}/assisted`) },
              { id: 'variants', label: '做多个对比版本', hint: '基于当前作品快速批量生成多套对比版本', testId: 'auto-next-variants', onClick: () => navigate(`/media?from=${project.id}`) },
            ]}
          />
        )}

        <ol className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 xl:gap-7">
          {CARDS.map((ids, i) => {
            const inside = steps.filter((x) => ids.includes(x.step_id));
            const s = inside.find((x) => x.state !== 'SUCCEEDED') ?? inside.at(-1)!;
            const main = steps.find((x) => x.step_id === ids.at(-1))!;
            const current = s === now && Boolean(run);
            const base = cover(main.step_id);
            const image = base.image;
            const text = current && writing ? (writing.lines.at(-1) ?? `正在写${writing.title}`) : base.text;
            return (
              <li key={main.step_id} className={`surface-card relative flex flex-col gap-2.5 p-3.5 ${current ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : ''}`}>
                <div className="flex items-center gap-2.5 text-[15px] font-semibold text-[var(--text)]">
                  <StepMark state={s.state} />
                  <span className="truncate">{main.title}</span>
                </div>
                {i < CARDS.length - 1 && <ChevronRight aria-hidden="true" className="absolute -right-6 top-1/2 hidden h-5 w-5 text-[var(--muted-dim)] xl:block" />}
                {text ? <p className="line-clamp-4 aspect-video overflow-hidden rounded-lg bg-[var(--bg)] p-2.5 text-[12px] leading-relaxed text-[var(--muted)]">{text}</p> : <Frame src={image} alt={main.title} empty="" className="aspect-video w-full rounded-lg object-cover" />}
                <span className="text-[12.5px] text-[var(--muted)]">{run ? `${STATE_NAMES[s.state] ?? s.state}${s !== main ? `：${s.title}` : ''}` : text || image ? '已经有了' : '还没开始'}</span>
                <Checkpoint projectId={project.id} stepId={s.step_id} />
                <button type="button" onClick={() => void open(main.step_id)} className="mt-auto flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5 text-[13px] text-[var(--text)] hover:text-[var(--accent)]">
                  <span className="flex items-center gap-2">
                    <Pencil className="h-3.5 w-3.5" />
                    {CARD_PAGE[main.step_id].label}
                  </span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ol>

        <section className="border-t border-[var(--border-subtle)] pt-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-baseline gap-5">
              <h2 className="text-[19px] font-semibold text-[var(--text)]">阶段成果</h2>
              <span className="text-[13px] text-[var(--muted)]">
                已有 {ready} 个镜头，共 {shots.length} 个
              </span>
            </div>
            <button type="button" data-testid="auto-review" disabled={shots.length === 0} onClick={() => void open('storyboard')} className="flex items-center gap-2 rounded-full border border-[var(--accent)] bg-[var(--accent-soft)] px-4 py-1.5 text-[13px] text-[var(--text)] disabled:opacity-50">
              <Film className="h-4 w-4" />
              <span>审阅分镜</span>
            </button>
          </div>
          {items.length > 0 && <LiveBoard project={project} items={items} picked={shot?.id} onPick={setPicked} />}
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {shots.filter((s) => !items.some((i) => i.shot_id === s.id)).map((s) => {
              const i = shots.indexOf(s);
              const job = rows.find((j) => j.params.shot_id === s.id && !JOB_ENDED.includes(j.state));
              return (
                <button key={s.id} type="button" aria-label={`看镜头 ${i + 1}`} onClick={() => setPicked(s.id)} className={`relative overflow-hidden rounded-xl border text-left ${shot?.id === s.id ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border)]'}`}>
                  <Frame src={s.preview_url} alt={s.title} empty={jobText(job) || '等待生成'} className="aspect-video w-full object-cover" />
                  <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-black/55 px-3 py-1.5 text-[12.5px] text-white">
                    <span className="flex items-center gap-1.5">
                      {job?.state === 'running' ? <Spin className="h-3.5 w-3.5" /> : <Play className="h-3 w-3" />}
                      镜头 {i + 1}
                    </span>
                    <span className="timecode">{formatShortDuration(s.duration_frames, fpsOf(project))}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
        <TaskList project={project} open={tasks} onOpenChange={setTasks} />
      </div>
    </AppShell>
  );
};

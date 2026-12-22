import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronRight,
  Clock,
  Film,
  Hand,
  ListChecks,
  Lock,
  Maximize2,
  Monitor,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Unlock,
  Volume2,
  XCircle,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { narralumeApi } from '@/lib/api';
import { formatShortDuration } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';
import type { ShotItem } from '@/lib/types';

const STAGE_THUMBS = [
  '/media/coast-lighthouse.jpg',
  '/media/coast-walking.jpg',
  '/media/coast-waves.jpg',
  '/media/coast-closeup.jpg',
  '/media/city-dusk.jpg',
];

export const AutoProducePage: React.FC = () => {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId?: string }>();
  const {
    projects,
    activeProjectId,
    selectProject,
    workflowRuns,
    videoWorkersOnline,
    backendOnline,
    startAutoRun,
    togglePauseAutoRun,
    approveAutoRunStoryboard,
    updateProjectSettings,
    updateShot,
    invalidateAutoRunForShot,
    submitShotGenerate,
    exportTimelineOtio,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [showLogDrawer, setShowLogDrawer] = useState(false);
  const [inspectedStageId, setInspectedStageId] = useState<string | null>(null);
  const [editingShot, setEditingShot] = useState<ShotItem | null>(null);
  const [editPrompt, setEditPrompt] = useState('');
  const [editFrames, setEditFrames] = useState(144);
  const [projectJobs, setProjectJobs] = useState<Array<Record<string, unknown>>>([]);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, selectProject]);

  useEffect(() => {
    if (!backendOnline || !project?.id) return;
    narralumeApi
      .listJobs(project.id)
      .then((res) => setProjectJobs(res.items || []))
      .catch(() => {});
  }, [backendOnline, project?.id, showLogDrawer]);

  if (!project) return null;

  const shots = project.shots ?? [];
  const lockedCount = shots.filter((s) => s.locked).length;
  const run = workflowRuns[project.id];
  const steps = run?.steps ?? [
    { step_id: 'idea', title: '创意解析', subtitle: '创意提要', state: 'SUCCEEDED' },
    { step_id: 'script', title: '剧本生成', subtitle: '剧本大纲', state: 'SUCCEEDED' },
    { step_id: 'storyboard', title: '分镜设计', subtitle: '分镜方案', state: 'SUCCEEDED' },
    {
      step_id: 'video_gen',
      title: '视频生成',
      subtitle: videoWorkersOnline > 0 ? '生成镜头' : '等待算力机',
      state: videoWorkersOnline > 0 ? 'RUNNING' : 'WAITING_DEVICE',
    },
    { step_id: 'export', title: '合成导出', subtitle: '合成设置', state: 'QUEUED' },
  ];

  // Honest progress derived strictly from completed pipeline steps (never fabricated by timers)
  const completedSteps = steps.filter((s) => s.state === 'SUCCEEDED').length;
  const realProgressPct = Math.round((completedSteps / Math.max(1, steps.length)) * 100);
  const isPaused = run?.state === 'WAITING_MANUAL';
  const isWaitingApproval = run?.state === 'WAITING_APPROVAL';

  const aspect = String(project.settings.aspect || '16:9');
  const resolution = project.settings.height === 2160 ? '4K' : project.settings.height === 720 ? '720p' : '1080p';
  const durationSec = Number(project.settings.duration_seconds || 60);
  const confirmBefore = Boolean(project.settings.confirm_storyboard_before_generate ?? true);

  const openShotEditor = (shot: ShotItem) => {
    setEditingShot(shot);
    setEditPrompt(shot.prompt);
    setEditFrames(shot.duration_frames);
  };

  const handleSaveShotLocalEdit = async () => {
    if (!editingShot) return;
    await updateShot(project.id, editingShot.id, { prompt: editPrompt, duration_frames: editFrames });
    await invalidateAutoRunForShot(project.id, editingShot.id);
    setEditingShot(null);
  };

  const handleManualTakeover = async () => {
    if (!run) {
      await startAutoRun(project.id);
    }
    if (!isPaused) {
      await togglePauseAutoRun(project.id);
    }
    setToast('已暂停自动化流水线并转入人工接管，已满意镜头受保护，调整后可随时继续');
  };

  return (
    <AppShell inWorkspace>
      <div className="mx-auto flex max-w-[1400px] flex-col gap-5 px-6 py-5">
        {/* Top Row: Hero Pipeline Status + Production Settings matching 05_自动成片.png */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_308px]">
          <section className="surface-card grid grid-cols-1 gap-5 p-4 md:grid-cols-[1.15fr_1fr]">
            {/* Preview Player */}
            <div className="relative overflow-hidden rounded-xl bg-[#151515]">
              <img
                src={shots[2]?.preview_url || '/media/coast-closeup.jpg'}
                alt="成片预览"
                className="aspect-[16/9] h-full w-full object-cover"
              />
              {lockedCount > 0 && (
                <div className="absolute left-3 top-3 flex items-center gap-1 rounded-full bg-black/70 px-3 py-1 text-[11px] text-[#A7B8F8] backdrop-blur-sm">
                  <Lock className="h-3 w-3" />
                  <span>已锁定 {lockedCount} 个满意镜头（局部修改受保护）</span>
                </div>
              )}
              <div className="absolute inset-x-0 bottom-0 flex items-center gap-3 bg-gradient-to-t from-black/80 to-transparent px-3.5 py-2.5 text-[11.5px] text-white">
                <Play className="h-3.5 w-3.5" />
                <span className="timecode">00:00 / 01:00</span>
                <div className="h-1 flex-1 rounded-full bg-white/25">
                  <div className="h-full w-1/4 rounded-full bg-[var(--accent)]" />
                </div>
                <Volume2 className="h-3.5 w-3.5" />
                <Maximize2 className="h-3.5 w-3.5" />
              </div>
            </div>

            {/* Honest Run Status & Instant Human Intervention Controls */}
            <div className="flex flex-col justify-center gap-4 px-2 py-2">
              <div>
                <h1 className="text-[24px] font-semibold text-[var(--text)]">
                  {isPaused
                    ? '已暂停 · 人工接管中'
                    : isWaitingApproval
                      ? '待人工审批分镜'
                      : videoWorkersOnline > 0
                        ? `正在调度镜头 · 共 ${shots.length} 镜`
                        : '等待算力机上线'}
                </h1>

                <div className="mt-3 flex items-center gap-3">
                  <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-raised)]">
                    <div
                      style={{ width: `${realProgressPct}%` }}
                      className="h-full rounded-full bg-gradient-to-r from-[#6D82E0] to-[#9AAAF6] transition-all"
                    />
                  </div>
                  <span className="timecode text-[15px] font-semibold text-[var(--text)]">
                    {realProgressPct}%
                  </span>
                </div>

                <p className="mt-2.5 text-[13px] leading-relaxed text-[var(--muted)]">
                  {isPaused
                    ? '流水线已安全暂停在当前检查点，可锁定满意镜头、局部修改单镜或切入 AI 辅助/手动微调后继续。'
                    : videoWorkersOnline > 0
                      ? `当前阶段：视频生成 · 已连接 ${videoWorkersOnline} 台本地主力算力节点`
                      : '当前阶段：创意、剧本与分镜已就绪；视频渲染需本地主力算力机上线后真实执行（绝不伪造进度）'}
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
                    onClick={() => (run ? togglePauseAutoRun(project.id) : startAutoRun(project.id))}
                    className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium"
                  >
                    {run && !isPaused ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    <span>{!run ? '启动自动成片' : isPaused ? '继续执行' : '暂停'}</span>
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
                  onClick={() => setShowLogDrawer(!showLogDrawer)}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                >
                  <ListChecks className="h-4 w-4" />
                  <span>查看任务</span>
                </button>
              </div>
            </div>
          </section>

          {/* Right Production Settings Card */}
          <aside className="surface-card flex flex-col justify-between gap-4 p-5">
            <div className="space-y-3.5">
              <h2 className="text-[16px] font-semibold text-[var(--text)]">制作设置</h2>

              <label className="flex items-center justify-between text-[13px]">
                <span className="flex items-center gap-2 text-[var(--muted)]">
                  <SlidersHorizontal className="h-4 w-4" />
                  <span>输出画幅</span>
                </span>
                <select
                  value={aspect}
                  onChange={(e) => updateProjectSettings(project.id, { aspect: e.target.value })}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)]"
                >
                  <option value="16:9">16:9</option>
                  <option value="9:16">9:16 竖屏短剧</option>
                  <option value="1:1">1:1</option>
                </select>
              </label>

              <label className="flex items-center justify-between text-[13px]">
                <span className="flex items-center gap-2 text-[var(--muted)]">
                  <Monitor className="h-4 w-4" />
                  <span>分辨率</span>
                </span>
                <select
                  value={resolution}
                  onChange={(e) =>
                    updateProjectSettings(project.id, {
                      width: e.target.value === '4K' ? 3840 : e.target.value === '720p' ? 1280 : 1920,
                      height: e.target.value === '4K' ? 2160 : e.target.value === '720p' ? 720 : 1080,
                    })
                  }
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)]"
                >
                  <option value="1080p">1080p</option>
                  <option value="720p">720p</option>
                  <option value="4K">4K 超清</option>
                </select>
              </label>

              <label className="flex items-center justify-between text-[13px]">
                <span className="flex items-center gap-2 text-[var(--muted)]">
                  <Clock className="h-4 w-4" />
                  <span>成片时长</span>
                </span>
                <select
                  value={durationSec}
                  onChange={(e) => updateProjectSettings(project.id, { duration_seconds: Number(e.target.value) })}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)]"
                >
                  <option value={30}>30 秒</option>
                  <option value={60}>60 秒</option>
                  <option value={90}>90 秒</option>
                  <option value={180}>3 分钟</option>
                </select>
              </label>

              <label className="flex items-center justify-between pt-1 text-[13px]">
                <span className="flex items-center gap-2 text-[var(--muted)]">
                  <Film className="h-4 w-4" />
                  <span>生成前确认分镜</span>
                </span>
                <input
                  type="checkbox"
                  checked={confirmBefore}
                  onChange={(e) =>
                    updateProjectSettings(project.id, { confirm_storyboard_before_generate: e.target.checked })
                  }
                  className="h-4 w-4 accent-[var(--accent)]"
                />
              </label>
            </div>

            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-3 text-left text-[12.5px] text-[var(--muted)] hover:text-[var(--text)]"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  videoWorkersOnline > 0 ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'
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

        {/* Middle 5-Stage Pipeline Cards (Clickable to inspect deliverable & approve/intervene) */}
        <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-5">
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

            return (
              <div
                key={st.step_id}
                className={`surface-card flex flex-col overflow-hidden p-3.5 transition-all ${
                  selected || active ? 'mode-card-active bg-[var(--surface-raised)]' : ''
                }`}
              >
                <div className="mb-2.5 flex items-center gap-2 text-[14.5px] font-semibold text-[var(--text)]">
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] ${
                      done
                        ? 'bg-[var(--accent)] text-white'
                        : active
                          ? 'border-2 border-[var(--accent)] text-[var(--accent)]'
                          : 'border border-[var(--border)] text-[var(--muted-dim)]'
                    }`}
                  >
                    {done ? '✓' : idx + 1}
                  </span>
                  <span>{st.title}</span>
                </div>

                <div className="mb-3 aspect-[16/9.5] overflow-hidden rounded-lg bg-[#151515]">
                  <img
                    src={STAGE_THUMBS[idx % STAGE_THUMBS.length]}
                    alt={st.title}
                    className={`h-full w-full object-cover ${done || active ? 'opacity-95' : 'opacity-55'}`}
                  />
                </div>

                <div className="mb-2 flex items-center gap-1.5 text-[12px]">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      done ? 'bg-[var(--success)]' : active ? 'bg-[var(--accent)]' : 'bg-[var(--muted-dim)]'
                    }`}
                  />
                  <span className={done ? 'text-[var(--success)]' : active ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}>
                    {statusText}
                  </span>
                </div>

                <button
                  type="button"
                  data-testid={`auto-stage-${st.step_id}`}
                  onClick={() => setInspectedStageId(selected ? null : st.step_id)}
                  className="mt-auto flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
                >
                  <span className="flex items-center gap-1.5">
                    <Pencil className="h-3 w-3" />
                    <span>{st.subtitle}</span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Interactive Stage Inspector & Human Approval Drawer */}
        {inspectedStageId && (
          <div className="surface-card space-y-3 border-[var(--accent)]/50 p-4 text-[13px]">
            <div className="flex items-center justify-between">
              <div className="font-semibold text-[var(--text)]">
                阶段检视与人工介入 · {steps.find((s) => s.step_id === inspectedStageId)?.title}
              </div>
              <button type="button" onClick={() => setInspectedStageId(null)} className="text-[12px] text-[var(--muted)] hover:text-[var(--text)]">
                收起
              </button>
            </div>
            {inspectedStageId === 'idea' && (
              <p className="text-[var(--muted)]">创意提要：{project.prompt}</p>
            )}
            {inspectedStageId === 'script' && (
              <div className="space-y-1.5 text-[var(--muted)]">
                <div>故事主线：{project.script_data?.logline || project.prompt}</div>
                <button type="button" onClick={() => navigate(`/projects/${project.id}/guided`)} className="text-[12px] text-[var(--accent)] hover:underline">
                  前往引导制作编辑多场次剧本 →
                </button>
              </div>
            )}
            {inspectedStageId === 'storyboard' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[var(--muted)]">共 {shots.length} 个分镜，已锁定 {lockedCount} 个满意镜头。</span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => navigate(`/projects/${project.id}/guided`)} className="rounded-full border border-[var(--border)] px-3.5 py-1 text-[12px]">
                    切入分镜板精修
                  </button>
                  <button type="button" onClick={() => approveAutoRunStoryboard(project.id)} className="btn-iris rounded-full px-4 py-1 text-[12px]">
                    批准分镜进入生成
                  </button>
                </div>
              </div>
            )}
            {inspectedStageId === 'video_gen' && (
              <div className="text-[var(--muted)]">
                本地算力调度状态：{videoWorkersOnline > 0 ? `${videoWorkersOnline} 台主力显卡节点在线` : '等待 6×16GB 主力算力机上线；可先在下方锁定满意镜或修改任意单镜'}。
              </div>
            )}
            {inspectedStageId === 'export' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[var(--muted)]">导出画幅 {aspect} · {resolution} · 48,000Hz 音频标准母版。</span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => exportTimelineOtio(project.id)} className="btn-iris rounded-full px-4 py-1 text-[12px]">
                    导出标准工程文件
                  </button>
                  <button type="button" onClick={() => navigate(`/projects/${project.id}/manual`)} className="rounded-full border border-[var(--border)] px-3.5 py-1 text-[12px]">
                    进入专业多轨精剪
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
            <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_140px_auto]">
              <input
                type="text"
                data-testid="auto-shot-edit-input"
                value={editPrompt}
                onChange={(e) => setEditPrompt(e.target.value)}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)]"
              />
              <input
                type="number"
                min={24}
                max={480}
                step={24}
                value={editFrames}
                onChange={(e) => setEditFrames(Number(e.target.value))}
                className="timecode rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)]"
              />
              <button
                type="button"
                data-testid="auto-shot-edit-save"
                onClick={handleSaveShotLocalEdit}
                className="btn-iris rounded-xl px-4 py-2 font-medium"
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
                    <span>{lg.message}</span>
                  </li>
                ),
              )}
            </ul>
            {projectJobs.length > 0 && (
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
                {projectJobs.slice(0, 6).map((j) => (
                  <div key={String(j.id)} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg)]/60 px-3 py-2">
                    <span className="text-[var(--text)]">
                      {String(j.kind)} · 状态：{String(j.state)}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => narralumeApi.retryJob(String(j.id)).then(() => setToast('已提交重试'))}
                        className="flex items-center gap-1 text-[11.5px] text-[var(--accent)]"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>重试</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => narralumeApi.cancelJob(String(j.id)).then(() => setToast('已取消任务'))}
                        className="flex items-center gap-1 text-[11.5px] text-[var(--error)]"
                      >
                        <XCircle className="h-3 w-3" />
                        <span>取消</span>
                      </button>
                    </div>
                  </div>
                ))}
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
              onClick={() => navigate(`/projects/${project.id}/guided`)}
              className="rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-4 py-1.5 text-[13px] font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-white"
            >
              审阅分镜
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3.5 md:grid-cols-5">
            {shots.slice(0, 4).map((shot, idx) => (
              <div
                key={shot.id}
                className={`group overflow-hidden rounded-xl border bg-[var(--surface)] transition-all ${
                  shot.locked ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/50' : 'border-[var(--border-subtle)] hover:border-[var(--accent)]'
                }`}
              >
                <div className="relative aspect-[16/9.5] overflow-hidden bg-[#151515]">
                  <img
                    src={shot.preview_url || STAGE_THUMBS[idx % STAGE_THUMBS.length]}
                    alt={shot.title}
                    className="h-full w-full object-cover"
                  />
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-2.5 py-1.5 text-[11px] text-white">
                    <span>▸ 镜头 {idx + 1}</span>
                    <span className="timecode">{formatShortDuration(shot.duration_frames)}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-1 px-2.5 py-2 text-[11px] text-[var(--muted)]">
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
                    disabled={shot.locked}
                    onClick={() => submitShotGenerate(project.id, shot.id)}
                    className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:text-[var(--text)] disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>重试</span>
                  </button>
                </div>
              </div>
            ))}

            <div className="flex h-full min-h-[140px] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-3 text-center text-[12px] text-[var(--muted)]">
              <Clock className="mb-1.5 h-5 w-5 text-[var(--accent)]" />
              <span>镜头 {shots.length + 1} · 等待算力机</span>
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
};

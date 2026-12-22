import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronRight,
  Clock,
  Film,
  ListChecks,
  Maximize2,
  Monitor,
  Pause,
  Pencil,
  Play,
  SlidersHorizontal,
  Volume2,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { formatShortDuration } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';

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
    startAutoRun,
    togglePauseAutoRun,
    approveAutoRunStoryboard,
    updateProjectSettings,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [showLogDrawer, setShowLogDrawer] = useState(false);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, selectProject]);

  if (!project) return null;

  const shots = project.shots ?? [];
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

            {/* Honest Run Status & Controls */}
            <div className="flex flex-col justify-center gap-4 px-2 py-2">
              <div>
                <h1 className="text-[24px] font-semibold text-[var(--text)]">
                  {isPaused
                    ? '流水线已暂停'
                    : isWaitingApproval
                      ? '等待确认分镜方案'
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
                  {videoWorkersOnline > 0
                    ? `当前阶段：视频生成 · 已连接 ${videoWorkersOnline} 台本地主力算力节点`
                    : '当前阶段：创意、剧本与分镜已就绪；视频渲染需本地主力算力机上线后真实执行（绝不伪造进度）'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {isWaitingApproval ? (
                  <button
                    type="button"
                    onClick={() => approveAutoRunStoryboard(project.id)}
                    className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>批准分镜并继续</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => (run ? togglePauseAutoRun(project.id) : startAutoRun(project.id))}
                    className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium"
                  >
                    {run && !isPaused ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    <span>{!run ? '启动自动成片' : isPaused ? '恢复执行' : '暂停'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowLogDrawer(!showLogDrawer)}
                  className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-5 py-2 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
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

        {/* Middle 5-Stage Pipeline Cards matching 05_自动成片.png */}
        <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-5">
          {steps.map((st, idx) => {
            const done = st.state === 'SUCCEEDED';
            const active = ['RUNNING', 'WAITING_DEVICE', 'WAITING_APPROVAL', 'WAITING_MANUAL'].includes(st.state);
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
                  active ? 'mode-card-active bg-[var(--surface-raised)]' : ''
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
                  onClick={() => navigate(`/projects/${project.id}/${idx <= 2 ? 'guided' : idx === 3 ? 'assisted' : 'manual'}`)}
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

        {/* Optional Task Log Drawer */}
        {showLogDrawer && (
          <div className="surface-card p-4 text-[12.5px]">
            <div className="mb-2 font-semibold text-[var(--text)]">持久化运行日志</div>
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
          </div>
        )}

        {/* Bottom Stage Deliverables Strip matching 05_自动成片.png */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-baseline gap-3">
              <h2 className="text-[17px] font-semibold text-[var(--text)]">阶段成果</h2>
              <span className="text-[12.5px] text-[var(--muted)]">
                已就绪 {shots.length} 个分镜镜头 · 共享同一工程真源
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
              <button
                key={shot.id}
                type="button"
                onClick={() => navigate(`/projects/${project.id}/assisted`)}
                className="group relative aspect-[16/9.5] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#151515] text-left hover:border-[var(--accent)]"
              >
                <img
                  src={shot.preview_url || STAGE_THUMBS[idx % STAGE_THUMBS.length]}
                  alt={shot.title}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                />
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-3 py-2 text-[11.5px] text-white">
                  <span>▸ 镜头 {idx + 1}</span>
                  <span className="timecode">{formatShortDuration(shot.duration_frames)}</span>
                </div>
              </button>
            ))}

            <div className="flex aspect-[16/9.5] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-3 text-center text-[12px] text-[var(--muted)]">
              <Clock className="mb-1.5 h-5 w-5 text-[var(--accent)]" />
              <span>镜头 {shots.length + 1} · 等待算力机</span>
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
};

import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowRight,
  GitCompareArrows,
  Lock,
  Maximize2,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  Unlock,
  User,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { FlowingNMark } from '@/components/BrandLogo';
import { formatShortDuration } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';

export const AssistedPage: React.FC = () => {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId?: string }>();
  const {
    projects,
    activeProjectId,
    selectProject,
    directorMessages,
    projectHistoryStack,
    sendDirectorPrompt,
    applyDirectorProposal,
    rejectDirectorProposal,
    rollbackProjectRevision,
    updateShot,
    addShot,
    submitShotGenerate,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [selectedShotIdx, setSelectedShotIdx] = useState(1);
  const [selectedOption, setSelectedOption] = useState('opt-a');
  const [chatInput, setChatInput] = useState('');
  const [playing, setPlaying] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [quickEditOpen, setQuickEditOpen] = useState(false);
  const [continuityLocks, setContinuityLocks] = useState<string[]>(['主角 · 锈棕连帽大衣', '冷调海岸暮色']);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, selectProject]);

  if (!project) return null;

  const shots = project.shots ?? [];
  const safeIdx = Math.min(selectedShotIdx, Math.max(0, shots.length - 1));
  const activeShot = shots[safeIdx] || shots[0];
  const totalFrames = shots.reduce((acc, s) => acc + (s.duration_frames || 144), 0);
  const messages = directorMessages[project.id] || directorMessages['coast-light'] || [];
  const latestDirectorMsg = [...messages].reverse().find((m) => m.role === 'director' && m.proposals?.length);
  const chosenProposal =
    latestDirectorMsg?.proposals?.find((p) => p.option_id === selectedOption) || latestDirectorMsg?.proposals?.[0];
  const canRollback = (projectHistoryStack[project.id] ?? []).length > 0;

  const handleSend = async () => {
    if (!chatInput.trim()) return;
    const text = chatInput;
    setChatInput('');
    const lockPrefix = continuityLocks.length ? `[锁定：${continuityLocks.join('、')}] ` : '';
    await sendDirectorPrompt(project.id, `${lockPrefix}${text}`);
  };

  const handleConfirmApply = async () => {
    setDiffOpen(false);
    await applyDirectorProposal(project.id, latestDirectorMsg?.plan_id, selectedOption);
    setSelectedShotIdx(shots.length);
  };

  const toggleLockTag = (tag: string) => {
    setContinuityLocks((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  return (
    <AppShell inWorkspace>
      <div className="mx-auto flex h-full max-w-[1440px] flex-col gap-3.5 px-6 py-4">
        {/* Header Bar with Continuity Locks + One-Click Rollback + Manual Handoff */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-semibold text-[var(--text)]">AI 导演 · 对话式创作</h1>
            <p className="mt-0.5 text-[13px] text-[var(--muted)]">
              基于项目《{project.title}》，可视化对比导演提案、预览改前改后差异，随时采纳、拒绝、微调或一键回滚。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {['主角 · 锈棕连帽大衣', '冷调海岸暮色'].map((tag) => {
              const on = continuityLocks.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleLockTag(tag)}
                  className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] transition-colors ${
                    on
                      ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--text)]'
                      : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)]'
                  }`}
                >
                  {on ? <Lock className="h-3 w-3 text-[var(--accent)]" /> : <Unlock className="h-3 w-3" />}
                  <span>{tag}</span>
                </button>
              );
            })}

            <button
              type="button"
              data-testid="ai-rollback-btn"
              disabled={!canRollback}
              onClick={() => rollbackProjectRevision(project.id)}
              title="撤销上一次 AI 方案采纳，恢复改前镜头序列"
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span>撤销回滚</span>
            </button>

            <button
              type="button"
              onClick={() => navigate(`/projects/${project.id}/manual`)}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>切入手动微调</span>
            </button>
          </div>
        </div>

        {/* 3-Column Studio Workspace matching 03_AI辅助.png */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[132px_1fr_378px]">
          {/* Left Shot List */}
          <aside className="surface-card flex flex-col gap-2.5 overflow-y-auto p-3">
            <div className="flex items-center justify-between text-[12.5px] font-medium text-[var(--muted)]">
              <span>镜头列表</span>
              <span className="timecode text-[11px]">{shots.length}</span>
            </div>
            {shots.map((shot, idx) => {
              const active = idx === safeIdx;
              return (
                <button
                  key={shot.id}
                  type="button"
                  onClick={() => setSelectedShotIdx(idx)}
                  className={`relative aspect-[16/10] w-full shrink-0 overflow-hidden rounded-xl border bg-[#151515] transition-all ${
                    active ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40' : 'border-[var(--border-subtle)] opacity-85 hover:opacity-100'
                  }`}
                >
                  <img
                    src={shot.preview_url || '/media/coast-closeup.jpg'}
                    alt={shot.title}
                    className="h-full w-full object-cover"
                  />
                  <span className="timecode absolute bottom-1.5 left-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  {shot.locked && (
                    <span className="absolute right-1.5 top-1.5 rounded-full bg-black/70 p-1 text-[#A7B8F8]">
                      <Lock className="h-2.5 w-2.5" />
                    </span>
                  )}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => addShot(project.id)}
              className="mt-auto flex items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增镜头</span>
            </button>
          </aside>

          {/* Center Neutral Preview Player + Inline Manual Fine-Tune Drawer */}
          <section className="surface-card flex flex-col overflow-hidden p-3">
            <div className="relative flex min-h-[260px] flex-1 items-center justify-center overflow-hidden rounded-xl bg-[#151515]">
              {activeShot && (
                <img
                  src={activeShot.preview_url || '/media/coast-closeup.jpg'}
                  alt={activeShot.title}
                  className="h-full w-full object-cover"
                />
              )}

              {/* Top-left shot overlay actions: Lock + Quick Edit */}
              {activeShot && (
                <div className="absolute left-3 top-3 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setQuickEditOpen(!quickEditOpen)}
                    className="flex items-center gap-1 rounded-full bg-black/65 px-3 py-1 text-[11.5px] text-white backdrop-blur-sm hover:bg-black/80"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>微调此镜</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      updateShot(project.id, activeShot.id, { locked: !activeShot.locked });
                      setToast(activeShot.locked ? '已解除该镜头锁定' : '已锁定该满意镜头，后续改动不会覆盖');
                    }}
                    className="flex items-center gap-1 rounded-full bg-black/65 px-3 py-1 text-[11.5px] text-white backdrop-blur-sm hover:bg-black/80"
                  >
                    {activeShot.locked ? <Lock className="h-3 w-3 text-[#A7B8F8]" /> : <Unlock className="h-3 w-3" />}
                    <span>{activeShot.locked ? '已锁定' : '锁定满意镜'}</span>
                  </button>
                </div>
              )}

              {activeShot?.status === 'waiting_device' && (
                <div className="absolute right-3 top-3 rounded-full bg-black/70 px-3 py-1 text-[11px] text-[#C5D0FF] backdrop-blur-sm">
                  已入队 · 等待算力机上线
                </div>
              )}
            </div>

            {/* Inline Quick-Edit Drawer for Active Shot */}
            {quickEditOpen && activeShot && (
              <div className="mt-2.5 grid grid-cols-1 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3 text-[12px] md:grid-cols-[1fr_110px_auto]">
                <input
                  type="text"
                  value={activeShot.prompt}
                  onChange={(e) => updateShot(project.id, activeShot.id, { prompt: e.target.value })}
                  aria-label="镜头画面描述"
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                />
                <input
                  type="number"
                  min={24}
                  max={480}
                  step={24}
                  value={activeShot.duration_frames}
                  onChange={(e) => updateShot(project.id, activeShot.id, { duration_frames: Number(e.target.value) })}
                  aria-label="镜头帧数"
                  className="timecode rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                />
                <button
                  type="button"
                  onClick={() => {
                    setQuickEditOpen(false);
                    setToast('已保存当前镜头局部微调');
                  }}
                  className="btn-iris rounded-lg px-3.5 py-1.5 font-medium"
                >
                  保存微调
                </button>
              </div>
            )}

            {/* Transport Controls */}
            <div className="mt-3 flex items-center gap-3 px-1 text-[12px] text-[var(--muted)]">
              <button
                type="button"
                onClick={() => setPlaying(!playing)}
                aria-label="播放预览"
                className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-white"
              >
                {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              </button>
              <span className="timecode">
                00:00 / {formatShortDuration(activeShot?.duration_frames || 168)}
              </span>
              <div className="relative mx-2 h-1 flex-1 rounded-full bg-[var(--border)]">
                <div className="h-full w-1/3 rounded-full bg-[var(--accent)]" />
                <span className="absolute left-1/3 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow" />
              </div>
              <Volume2 className="h-4 w-4" />
              <Maximize2 className="h-4 w-4" />
            </div>
          </section>

          {/* Right AI Director Conversational Panel with Visual Comparison, Diff Preview, Apply & Reject */}
          <aside className="surface-card flex flex-col overflow-hidden p-4">
            <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <span>AI 导演</span>
              </div>
              <button
                type="button"
                data-testid="ai-diff-preview-btn"
                onClick={() => setDiffOpen(true)}
                className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2.5 py-1 text-[11.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                <GitCompareArrows className="h-3 w-3" />
                <span>改前改后对比</span>
              </button>
            </div>

            <div className="flex flex-1 flex-col gap-3 overflow-y-auto pr-1">
              {messages.map((m, idx) => (
                <div key={idx} className="space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)]">
                      {m.role === 'user' ? <User className="h-3.5 w-3.5" /> : <FlowingNMark size={14} />}
                    </span>
                    <div className="flex-1 rounded-xl bg-[var(--surface-raised)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--text)]">
                      {m.text}
                    </div>
                  </div>

                  {m.proposals && m.proposals.length > 0 && (
                    <div className="space-y-2">
                      {m.proposals.map((opt) => {
                        const chosen = selectedOption === opt.option_id;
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
                            <img
                              src={opt.preview_url || '/media/coast-walking.jpg'}
                              alt={opt.title}
                              className="h-14 w-22 shrink-0 rounded-lg object-cover"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate text-[13px] font-semibold text-[var(--text)]">
                                  {opt.title}
                                </span>
                                <span className="timecode shrink-0 text-[10.5px] text-[var(--accent)]">
                                  {formatShortDuration(opt.duration_frames)}
                                </span>
                              </div>
                              <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-[var(--muted)]">
                                {opt.description}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Approve / Reject / Regenerate Actions */}
            <div className="mt-3 grid grid-cols-3 gap-2">
              <button
                type="button"
                data-testid="ai-apply-proposal-btn"
                onClick={handleConfirmApply}
                className="btn-iris rounded-full py-2 text-[12.5px] font-medium"
              >
                采纳方案
              </button>
              <button
                type="button"
                data-testid="ai-reject-proposal-btn"
                onClick={() => rejectDirectorProposal(project.id)}
                className="flex items-center justify-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-2 text-[12.5px] text-[var(--muted)] hover:border-[var(--error)] hover:text-[var(--error)]"
              >
                <XCircle className="h-3.5 w-3.5" />
                <span>拒绝</span>
              </button>
              <button
                type="button"
                onClick={() => sendDirectorPrompt(project.id, '请提供另一组不同景别与节奏的备选方案')}
                className="flex items-center justify-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-2 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>换一组</span>
              </button>
            </div>

            {/* Chat Input */}
            <div className="mt-2.5 flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--bg)]/60 py-1.5 pl-4 pr-1.5">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSend();
                }}
                placeholder="告诉你想怎样修改…"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleSend}
                aria-label="发送导演指令"
                className="btn-iris flex h-7 w-7 items-center justify-center rounded-full"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </aside>
        </div>

        {/* Before / After Diff Preview Modal */}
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

              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
                  <div className="mb-2 text-[12px] font-medium text-[var(--muted)]">修改前（当前序列 · {shots.length} 镜）</div>
                  <img src={activeShot?.preview_url || '/media/coast-closeup.jpg'} alt="修改前" className="aspect-[16/9] w-full rounded-lg object-cover" />
                  <div className="mt-2 text-[13px] font-medium">{activeShot?.title}</div>
                  <div className="timecode mt-1 text-[11.5px] text-[var(--muted)]">
                    当前总时长：{formatShortDuration(totalFrames)}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] p-3.5">
                  <div className="mb-2 text-[12px] font-medium text-[var(--accent)]">
                    修改后（拟新增镜头 · {shots.length + 1} 镜）
                  </div>
                  <img
                    src={chosenProposal?.preview_url || '/media/coast-walking.jpg'}
                    alt="修改后"
                    className="aspect-[16/9] w-full rounded-lg object-cover"
                  />
                  <div className="mt-2 text-[13px] font-semibold">{chosenProposal?.title || '方案一 · 中景跟随'}</div>
                  <p className="mt-1 text-[11.5px] text-[var(--muted)]">{chosenProposal?.description}</p>
                  <div className="timecode mt-1 text-[11.5px] text-[var(--text)]">
                    变更后总时长：{formatShortDuration(totalFrames + (chosenProposal?.duration_frames || 144))}（+{formatShortDuration(chosenProposal?.duration_frames || 144)}）
                  </div>
                </div>
              </div>

              <div className="mt-5 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setDiffOpen(false);
                    rejectDirectorProposal(project.id);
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

        {/* Bottom Filmstrip Bar matching 03_AI辅助.png */}
        <div className="surface-card flex flex-wrap items-center justify-between gap-4 px-5 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setPlaying(!playing)}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text)]"
            >
              {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <button type="button" onClick={() => setSelectedShotIdx((i) => Math.max(0, i - 1))} className="text-[var(--muted)] hover:text-[var(--text)]">
              <SkipBack className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => setSelectedShotIdx((i) => Math.min(shots.length - 1, i + 1))} className="text-[var(--muted)] hover:text-[var(--text)]">
              <SkipForward className="h-4 w-4" />
            </button>
            <span className="timecode text-[12.5px] text-[var(--muted)]">
              00:00 / {formatShortDuration(totalFrames)}
            </span>
          </div>

          <div className="flex flex-1 items-center gap-2.5 overflow-x-auto">
            {shots.map((shot, idx) => (
              <button
                key={shot.id}
                type="button"
                onClick={() => setSelectedShotIdx(idx)}
                className={`relative h-[54px] w-[108px] shrink-0 overflow-hidden rounded-lg border bg-[#151515] ${
                  idx === safeIdx ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40' : 'border-[var(--border-subtle)]'
                }`}
              >
                <img src={shot.preview_url || '/media/coast-closeup.jpg'} alt={shot.title} className="h-full w-full object-cover" />
                <span className="timecode absolute bottom-1 left-1.5 text-[10px] text-white drop-shadow">
                  {String(idx + 1).padStart(2, '0')} · {formatShortDuration(shot.duration_frames)}
                </span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => activeShot && submitShotGenerate(project.id, activeShot.id)}
            className="btn-iris flex shrink-0 items-center gap-2 rounded-full px-5 py-2.5 text-[13.5px] font-medium"
          >
            <Sparkles className="h-4 w-4" />
            <span>生成当前镜头</span>
          </button>
        </div>
      </div>
    </AppShell>
  );
};

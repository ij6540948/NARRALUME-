import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  ArrowRight,
  Maximize2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  User,
  Volume2,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { FlowingNMark } from '@/components/BrandLogo';
import { formatShortDuration } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';

export const AssistedPage: React.FC = () => {
  const { projectId } = useParams<{ projectId?: string }>();
  const {
    projects,
    activeProjectId,
    selectProject,
    directorMessages,
    sendDirectorPrompt,
    applyDirectorProposal,
    addShot,
    submitShotGenerate,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [selectedShotIdx, setSelectedShotIdx] = useState(1);
  const [selectedOption, setSelectedOption] = useState('opt-a');
  const [chatInput, setChatInput] = useState('');
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, selectProject]);

  if (!project) return null;

  const shots = project.shots ?? [];
  const activeShot = shots[selectedShotIdx] || shots[0];
  const totalFrames = shots.reduce((acc, s) => acc + (s.duration_frames || 144), 0);
  const messages = directorMessages[project.id] || directorMessages['coast-light'] || [];
  const latestDirectorMsg = [...messages].reverse().find((m) => m.role === 'director' && m.proposals?.length);

  const handleSend = async () => {
    if (!chatInput.trim()) return;
    const text = chatInput;
    setChatInput('');
    await sendDirectorPrompt(project.id, text);
  };

  return (
    <AppShell inWorkspace>
      <div className="mx-auto flex h-full max-w-[1440px] flex-col gap-4 px-6 py-4">
        {/* Header Title */}
        <div>
          <h1 className="text-[22px] font-semibold text-[var(--text)]">AI 导演 · 对话式创作</h1>
          <p className="mt-1 text-[13px] text-[var(--muted)]">
            基于项目《{project.title}》，与 AI 导演协作，延续故事并生成下一镜头。
          </p>
        </div>

        {/* 3-Column Studio Workspace matching 03_AI辅助.png */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[126px_1fr_360px]">
          {/* Left Shot List */}
          <aside className="surface-card flex flex-col gap-2.5 overflow-y-auto p-3">
            <div className="text-[12.5px] font-medium text-[var(--muted)]">镜头列表</div>
            {shots.map((shot, idx) => {
              const active = idx === selectedShotIdx;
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

          {/* Center Neutral Preview Player */}
          <section className="surface-card flex flex-col overflow-hidden p-3">
            <div className="relative flex min-h-[280px] flex-1 items-center justify-center overflow-hidden rounded-xl bg-[#151515]">
              {activeShot && (
                <img
                  src={activeShot.preview_url || '/media/coast-closeup.jpg'}
                  alt={activeShot.title}
                  className="h-full w-full object-cover"
                />
              )}
              {activeShot?.status === 'waiting_device' && (
                <div className="absolute right-3 top-3 rounded-full bg-black/70 px-3 py-1 text-[11px] text-[#C5D0FF] backdrop-blur-sm">
                  已入队 · 等待算力机上线
                </div>
              )}
            </div>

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

          {/* Right AI Director Conversational Panel */}
          <aside className="surface-card flex flex-col overflow-hidden p-4">
            <div className="mb-3 flex items-center gap-2 border-b border-[var(--border-subtle)] pb-2.5 text-[15px] font-semibold text-[var(--text)]">
              <Sparkles className="h-4 w-4 text-[var(--accent)]" />
              <span>AI 导演</span>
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
                              <div className="truncate text-[13px] font-semibold text-[var(--text)]">
                                {opt.title}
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

            {/* Approve Proposal Actions */}
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => applyDirectorProposal(project.id, latestDirectorMsg?.plan_id, selectedOption)}
                className="btn-iris rounded-full py-2 text-[13px] font-medium"
              >
                采用方案
              </button>
              <button
                type="button"
                onClick={() => sendDirectorPrompt(project.id, '请提供另一组不同景别与节奏的备选方案')}
                className="flex items-center justify-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>再试一次</span>
              </button>
            </div>

            {/* Chat Input */}
            <div className="mt-3 flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--bg)]/60 py-1.5 pl-4 pr-1.5">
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
            <button
              type="button"
              onClick={() => setSelectedShotIdx((i) => Math.max(0, i - 1))}
              className="text-[var(--muted)] hover:text-[var(--text)]"
            >
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setSelectedShotIdx((i) => Math.min(shots.length - 1, i + 1))}
              className="text-[var(--muted)] hover:text-[var(--text)]"
            >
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
                  idx === selectedShotIdx ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40' : 'border-[var(--border-subtle)]'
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

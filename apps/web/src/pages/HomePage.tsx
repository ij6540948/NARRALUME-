import React, { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, FileText, MoreHorizontal, Paperclip, Plus, X } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { Frame } from '@/components/Frame';
import { OpticalModeArt } from '@/components/OpticalModeIcons';
import { narralumeApi } from '@/lib/api';
import { editedAgo, useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

const ENTRY_CARDS: Array<{ mode: CreationMode; title: string; subtitle: string }> = [
  { mode: 'guided', title: '引导制作', subtitle: '按步骤推进，从想法到成片' },
  { mode: 'assisted', title: 'AI 辅助', subtitle: '智能拓展创意，提供创作方案' },
  { mode: 'manual', title: '专业手动', subtitle: '自由编辑，精准掌控细节' },
  { mode: 'auto', title: '自动成片', subtitle: '一键整合素材，快速生成完整影片' },
];

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const { projects, createProjectFromPrompt, selectProject, setToast, theme } = useStudioStore();
  const [prompt, setPrompt] = useState('');
  const [selectedMode, setSelectedMode] = useState<CreationMode>('guided');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const mediaRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);

  const filteredProjects = projects.filter((p) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return p.title.toLowerCase().includes(q) || (p.prompt || '').toLowerCase().includes(q);
  });

  const recentShowcase = filteredProjects.slice(0, 3);

  const handleStart = async () => {
    if (busy) return;
    if (!prompt.trim() && files.length === 0) {
      setToast('先写一句想法，或者添加素材、文档');
      promptRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const proj = await createProjectFromPrompt(prompt, selectedMode);
      if (!proj) return;
      for (const file of files) {
        await narralumeApi.uploadAssetFile(file, proj.id).catch((err) => setToast(`${file.name} 没有传上去：${err.message}`));
      }
      navigate(`/projects/${proj.id}/${selectedMode}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDocument = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const { text } = await narralumeApi.readDocument(file);
      setPrompt((cur) => [cur.trim(), text.trim()].filter(Boolean).join('\n\n'));
    } catch (err) {
      setToast(err instanceof Error ? err.message : '文档没有读出来');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenProject = async (projectId: string, mode: CreationMode) => {
    await selectProject(projectId);
    navigate(`/projects/${projectId}/${mode || 'guided'}`);
  };

  return (
    <AppShell searchValue={search} onSearchChange={setSearch}>
      <div className="relative min-h-full">
        {/* Subtle atmospheric coastal hero backdrop matching reference 01_创作首页.png */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[220px] overflow-hidden"
        >
          <img
            src="/media/coast-lighthouse.jpg"
            alt=""
            className={`h-full w-full object-cover object-center transition-opacity ${
              theme === 'dark' ? 'opacity-28' : 'opacity-10'
            }`}
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                theme === 'dark'
                  ? 'linear-gradient(180deg, rgba(23,24,27,0.18) 0%, rgba(23,24,27,0.72) 55%, #17181B 100%)'
                  : 'linear-gradient(180deg, rgba(242,244,248,0.35) 0%, rgba(242,244,248,0.82) 60%, #F2F4F8 100%)',
            }}
          />
        </div>

        <div className="relative mx-auto max-w-[1280px] px-8 pb-10 pt-8">
          {/* Hero Prompt Composer */}
          <h1 className="mb-4 text-[30px] font-semibold tracking-tight text-[var(--text)]">
            你想创作什么？
          </h1>

          <div className="surface-card mb-6 overflow-hidden bg-[var(--glass-bg)] p-5 shadow-[var(--shadow-card)] backdrop-blur-md">
            <textarea
              ref={promptRef}
              data-testid="home-prompt-input"
              rows={Math.min(8, Math.max(2, prompt.split('\n').length))}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  handleStart();
                }
              }}
              placeholder="写下你的想法，一句话就够；剧本、资料也可以直接贴进来……"
              className="w-full resize-none bg-transparent text-[16px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none"
            />
            <input ref={mediaRef} type="file" hidden multiple accept="video/*,image/*,audio/*" data-testid="home-media-input" onChange={(e) => { setFiles((cur) => [...cur, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
            <input ref={docRef} type="file" hidden accept=".txt,.md,.docx,.pdf,.pptx,.html" data-testid="home-doc-input" onChange={(e) => { void handleDocument(e.target.files?.[0]); e.target.value = ''; }} />
            {files.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-2 text-[12px]">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] py-1 pl-3 pr-1.5">
                    <span className="max-w-[220px] truncate">{f.name}</span>
                    <button type="button" aria-label={`去掉 ${f.name}`} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} className="rounded-full p-0.5 text-[var(--muted)] hover:text-[var(--text)]">
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5">
              <div className="flex items-center gap-4 text-[13px] text-[var(--muted)]">
                <button
                  type="button"
                  onClick={() => mediaRef.current?.click()}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <Paperclip className="h-4 w-4" />
                  <span>添加素材</span>
                </button>
                <span className="h-3.5 w-px bg-[var(--border)]" />
                <button
                  type="button"
                  onClick={() => docRef.current?.click()}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <FileText className="h-4 w-4" />
                  <span>添加文档</span>
                </button>
              </div>

              <button
                type="button"
                data-testid="home-start-button"
                disabled={busy}
                onClick={handleStart}
                className="btn-iris flex items-center gap-2 rounded-full px-6 py-2 text-[14px] font-medium"
              >
                <span>{busy ? '正在创建…' : '开始创作'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* 4 Optical-Glass Entry Cards */}
          <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {ENTRY_CARDS.map((card) => {
              const active = selectedMode === card.mode;
              return (
                <button
                  key={card.mode}
                  type="button"
                  onClick={() => setSelectedMode(card.mode)}
                  onDoubleClick={() => {
                    setSelectedMode(card.mode);
                    navigate(`/${card.mode}`);
                  }}
                  className={`surface-card group flex flex-col items-center justify-center px-5 py-6 text-center transition-all hover:bg-[var(--surface-raised)] ${
                    active ? 'mode-card-active bg-[var(--surface-raised)]' : ''
                  }`}
                >
                  <OpticalModeArt
                    mode={card.mode}
                    className="mb-3 h-[84px] w-[124px] transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                  <div className="text-[16px] font-semibold text-[var(--text)]">{card.title}</div>
                  <div className="mt-1.5 text-[12px] leading-relaxed text-[var(--muted)]">
                    {card.subtitle}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Recent Projects Grid */}
          <div className="mb-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <h2 className="text-[18px] font-semibold text-[var(--text)]">最近项目</h2>
              <span className="hidden h-px w-48 bg-[var(--border-subtle)] sm:inline-block" />
            </div>
            <button
              type="button"
              onClick={() => promptRef.current?.focus()}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建项目</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            {recentShowcase.length === 0 && (
              <p className="col-span-full rounded-2xl border border-dashed border-[var(--border)] px-6 py-10 text-center text-[13.5px] text-[var(--muted)]">
                {search.trim() ? '没有找到匹配的项目。' : '还没有项目。在上面写下想法，点“开始创作”，第一部作品就会出现在这里。'}
              </p>
            )}
            {recentShowcase.map((proj) => {
              const completed = proj.status === 'completed';
              return (
                <div
                  key={proj.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleOpenProject(proj.id, proj.active_mode || 'guided')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleOpenProject(proj.id, proj.active_mode || 'guided');
                  }}
                  className="group relative aspect-[16/9.4] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[#151515] text-left shadow-[var(--shadow-card)] transition-transform hover:-translate-y-0.5 hover:border-[var(--accent)]"
                >
                  <Frame
                    src={proj.cover_url}
                    alt={proj.title}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/82 via-black/25 to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 flex items-end justify-between p-4">
                    <div>
                      <div className="text-[17px] font-semibold text-[#F2F4F8]">{proj.title}</div>
                      <div className="mt-1.5 flex items-center gap-2 text-[12px] text-[#B7BDC8]">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                            completed
                              ? 'bg-[#65A983]/25 text-[#9EE3BA]'
                              : 'bg-[#8295E8]/25 text-[#C5D0FF]'
                          }`}
                        >
                          {completed ? '已完成' : '进行中'}
                        </span>
                        <span>·</span>
                        <span>{editedAgo(proj.updated_at)}</span>
                      </div>
                    </div>
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/35 text-[#F2F4F8]/80">
                      <MoreHorizontal className="h-4 w-4" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </AppShell>
  );
};

import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, FileText, MoreHorizontal, Paperclip, Plus } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { OpticalModeArt } from '@/components/OpticalModeIcons';
import { useStudioStore } from '@/store/useStudioStore';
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

  const filteredProjects = projects.filter((p) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return p.title.toLowerCase().includes(q) || (p.prompt || '').toLowerCase().includes(q);
  });

  const recentShowcase = search.trim()
    ? filteredProjects.slice(0, 3)
    : filteredProjects.reduce<typeof filteredProjects>((acc, item) => {
        if (acc.length < 3 && !acc.some((x) => x.title === item.title)) {
          acc.push(item);
        }
        return acc;
      }, []);

  const handleStart = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const proj = await createProjectFromPrompt(
        prompt || '一位女孩在海岸寻找失落的灯塔',
        selectedMode,
      );
      navigate(`/projects/${proj.id}/${selectedMode}`);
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
        {/* Subtle atmospheric hero backdrop matching reference 01_创作首页.png */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[220px] overflow-hidden"
        >
          <div
            style={{
              background:
                theme === 'dark'
                  ? 'radial-gradient(ellipse 80% 100% at 50% 0%, rgba(130,149,232,0.22) 0%, rgba(23,24,27,0.85) 65%, #17181B 100%)'
                  : 'radial-gradient(ellipse 80% 100% at 50% 0%, rgba(130,149,232,0.18) 0%, rgba(242,244,248,0.92) 70%, #F2F4F8 100%)',
            }}
            className="h-full w-full"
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
              data-testid="home-prompt-input"
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  handleStart();
                }
              }}
              placeholder="一位女孩在海岸寻找失落的灯塔……"
              className="w-full resize-none bg-transparent text-[16px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none"
            />
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5">
              <div className="flex items-center gap-4 text-[13px] text-[var(--muted)]">
                <button
                  type="button"
                  onClick={() => navigate('/media')}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <Paperclip className="h-4 w-4" />
                  <span>添加素材</span>
                </button>
                <span className="h-3.5 w-px bg-[var(--border)]" />
                <button
                  type="button"
                  onClick={() => setToast('已支持导入分集剧本、大纲或参考链接文档')}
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
                    navigate(`/projects/${projects[0]?.id || 'coast-light'}/${card.mode}`);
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
              onClick={handleStart}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建项目</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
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
                  <MediaPreview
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
                        <span>{proj.updated_at || '刚刚编辑'}</span>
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

import React, { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  Camera,
  Cpu,
  FileText,
  Film,
  Globe2,
  Image as ImageIcon,
  Paperclip,
  Play,
  Plus,
  Radar,
  Sparkles,
  SplitSquareHorizontal,
  Workflow,
} from 'lucide-react';

import { AmbientCinemaBackdrop } from '@/components/AmbientCinemaBackdrop';
import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

const ENTRY_CARDS: Array<{
  mode: CreationMode;
  title: string;
  subtitle: string;
  image: string;
}> = [
  {
    mode: 'guided',
    title: '引导制作',
    subtitle: '分步向导，从一句话到成片',
    image: '/studio-art/mode-guided.jpg',
  },
  {
    mode: 'assisted',
    title: 'AI 辅助导演',
    subtitle: '对话协作，逐镜把控构图与表演',
    image: '/studio-art/mode-assisted.jpg',
  },
  {
    mode: 'manual',
    title: '专业多轨精剪',
    subtitle: '时间线剪辑、调色、配音与字幕',
    image: '/studio-art/mode-manual.jpg',
  },
  {
    mode: 'auto',
    title: '全自动成片',
    subtitle: '节点画布编排，一键批量交付',
    image: '/studio-art/mode-auto.jpg',
  },
];

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const { projects, createProjectFromPrompt, selectProject, setToast, backendOnline, videoWorkersOnline } = useStudioStore();
  const [prompt, setPrompt] = useState('');
  const [selectedMode, setSelectedMode] = useState<CreationMode>('guided');
  const [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const scriptInputRef = useRef<HTMLInputElement | null>(null);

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

  const openGlobalStudio = (tab: 'image' | 'video' | 'camera') => {
    window.dispatchEvent(new CustomEvent('narralume:open-studio', { detail: { tab } }));
  };

  const quickTools = [
    { label: 'AI 绘图与改图', icon: ImageIcon, run: () => openGlobalStudio('image') },
    { label: 'AI 视频生成', icon: Film, run: () => openGlobalStudio('video') },
    { label: '3D 导演运镜', icon: Camera, run: () => openGlobalStudio('camera') },
    { label: '参考资产包', icon: Sparkles, run: () => navigate('/media?tab=packs') },
    { label: '热点趋势雷达', icon: Radar, run: () => navigate('/media?tab=radar') },
    { label: '爆款逐镜拆解', icon: SplitSquareHorizontal, run: () => navigate('/media?tab=breakdown') },
    { label: '跨市场量产', icon: Globe2, run: () => navigate('/media?tab=adapt') },
    { label: '工作流画布', icon: Workflow, run: () => navigate(`/projects/${projects[0]?.id || 'coast-light'}/auto`) },
    { label: '30 岗位 AI 团队', icon: Bot, run: () => navigate('/settings?tab=ai') },
    { label: '模型与算力池', icon: Cpu, run: () => navigate('/settings?tab=cluster') },
  ];

  const handleStart = async (overrideMode?: CreationMode) => {
    if (busy) return;
    const targetMode = overrideMode || selectedMode;
    setBusy(true);
    try {
      const fullPrompt = `${prompt.trim() || '一位女孩在海岸寻找失落的灯塔'}${aspect === '9:16' ? '（9:16 竖屏）' : ''}`;
      const proj = await createProjectFromPrompt(fullPrompt, targetMode);
      navigate(`/projects/${proj.id}/${targetMode}`);
    } finally {
      setBusy(false);
    }
  };

  const handleScriptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setPrompt(text.trim().slice(0, 1200));
      setToast(`已载入文档《${file.name}》内容至创作框`);
    } catch {
      setToast('文档读取失败，请确认使用 UTF-8 文本格式');
    } finally {
      e.target.value = '';
    }
  };

  const handleOpenProject = async (projectId: string, mode: CreationMode) => {
    await selectProject(projectId);
    navigate(`/projects/${projectId}/${mode || 'guided'}`);
  };

  return (
    <AppShell searchValue={search} onSearchChange={setSearch}>
      <div className="relative min-h-full">
        {/* Soft living window-louver & cinema shadow motion backdrop */}
        <AmbientCinemaBackdrop variant="hero" />

        <div className="relative mx-auto max-w-[1260px] px-7 pb-14 pt-6">
          {/* Flagship Widescreen Cinema Hero Stage (Runway / Sora / 即梦 blockbuster impact) */}
          <section className="relative mb-8 overflow-hidden rounded-[22px] bg-[#111110] shadow-[var(--shadow-float)]">
            {/* Full-bleed anamorphic cinema frame with subtle slow breathing drift */}
            <img
              src="/studio-art/hero-cinema-stage.jpg"
              alt=""
              aria-hidden="true"
              className="cinema-hero-pan absolute inset-0 h-full w-full object-cover object-center opacity-92"
            />
            {/* Refined cinema scrim for luminous editorial typography & readability */}
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-t from-black/78 via-black/32 to-black/22"
            />

            <div className="relative z-10 flex min-h-[340px] flex-col justify-between p-7 md:min-h-[372px] md:p-9">
              {/* Top subtle live status pill */}
              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-2 rounded-full border border-white/18 bg-black/32 px-3 py-1 text-[11.5px] font-medium tracking-wide text-white/90 backdrop-blur-md">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      backendOnline && videoWorkersOnline > 0 ? 'bg-emerald-400' : 'bg-amber-300'
                    }`}
                  />
                  <span>
                    {backendOnline
                      ? videoWorkersOnline > 0
                        ? `叙光制片引擎在线 · ${videoWorkersOnline} 台 GPU 算力就绪`
                        : '叙光主控服务在线'
                      : '本地预览模式'}
                  </span>
                </span>

                <button
                  type="button"
                  onClick={() => openGlobalStudio('video')}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/22 bg-white/12 px-3.5 py-1.5 text-[12px] font-medium text-white backdrop-blur-md transition hover:bg-white/22"
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>直接生成一段视频</span>
                </button>
              </div>

              {/* Center-Bottom Editorial Headline + Floating Frosted Cinema Composer */}
              <div className="mx-auto mt-6 w-full max-w-[860px]">
                <h1 className="mb-4 text-center text-[30px] font-semibold tracking-tight text-white drop-shadow-xs md:text-[36px]">
                  把脑海中的画面，拍成真正的电影
                </h1>

                <div className="overflow-hidden rounded-2xl border border-white/22 bg-[var(--glass-bg)] p-4 shadow-2xl backdrop-blur-xl">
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
                    placeholder="描述你想拍的故事、镜头画面或商业短片（例如：清晨薄雾中，女孩沿着黑礁海岸走向亮起微光的旧灯塔……）"
                    className="w-full resize-none bg-transparent text-[15px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none"
                  />
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
                      <div className="flex items-center rounded-lg bg-[var(--surface-raised)] p-0.5">
                        {(['16:9', '9:16'] as const).map((ratio) => (
                          <button
                            key={ratio}
                            type="button"
                            onClick={() => setAspect(ratio)}
                            className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                              aspect === ratio
                                ? 'bg-[var(--surface)] text-[var(--text)] shadow-xs'
                                : 'text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {ratio === '16:9' ? '16:9 宽屏' : '9:16 竖屏'}
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        onClick={() => navigate('/media?tab=assets')}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                        <span>选用素材</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => scriptInputRef.current?.click()}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>导入剧本</span>
                      </button>
                      <input
                        ref={scriptInputRef}
                        type="file"
                        accept=".txt,.md,.srt,.json"
                        onChange={handleScriptFile}
                        className="hidden"
                      />
                    </div>

                    <button
                      type="button"
                      data-testid="home-start-button"
                      disabled={busy}
                      onClick={() => handleStart()}
                      className="btn-iris flex items-center gap-2 whitespace-nowrap rounded-full px-6 py-2 text-[13.5px] font-medium"
                    >
                      <span>{busy ? '正在创建…' : '开始创作'}</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* 4 Full-Bleed Cinema Photography Mode Cards (Zero SaaS boxes, pure editorial impact) */}
          <section className="mb-7">
            <div className="mb-3.5 flex items-baseline justify-between">
              <h2 className="text-[16px] font-semibold tracking-tight text-[var(--text)]">选择创作方式</h2>
              <span className="text-[12px] text-[var(--muted)]">同一工程随时无缝切换，保留全部镜头与进度</span>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {ENTRY_CARDS.map((card) => {
                const active = selectedMode === card.mode;
                return (
                  <div
                    key={card.mode}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedMode(card.mode)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setSelectedMode(card.mode);
                    }}
                    className={`group relative aspect-[16/10.5] cursor-pointer overflow-hidden rounded-2xl bg-[#111110] text-left transition-all duration-300 hover:-translate-y-1 ${
                      active
                        ? 'ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg)] shadow-xl'
                        : 'shadow-[var(--shadow-card)] hover:shadow-xl'
                    }`}
                  >
                    <img
                      src={card.image}
                      alt={card.title}
                      className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.06]"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/82 via-black/26 to-black/8 transition-opacity group-hover:from-black/88" />

                    {/* Top active dot */}
                    <div className="absolute right-3.5 top-3.5 flex items-center gap-1.5">
                      {active && (
                        <span className="rounded-full bg-white/92 px-2.5 py-0.5 text-[10.5px] font-semibold text-[#141413] shadow-xs">
                          当前默认
                        </span>
                      )}
                    </div>

                    {/* Bottom editorial title + 1-click direct enter pill */}
                    <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-4">
                      <div className="min-w-0">
                        <div className="text-[17px] font-semibold tracking-tight text-white">{card.title}</div>
                        <div className="mt-0.5 text-[12px] leading-snug text-white/78">{card.subtitle}</div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedMode(card.mode);
                          navigate(`/projects/${projects[0]?.id || 'coast-light'}/${card.mode}`);
                        }}
                        title={`直接进入${card.title}`}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/18 text-white backdrop-blur-md transition-all group-hover:bg-white group-hover:text-[#141413]"
                      >
                        <ArrowUpRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Clean Frameless Horizontal Studio Tool Ribbon (Everything visible in 1 glance, zero box clutter) */}
          <section className="mb-9">
            <div className="flex flex-wrap items-center gap-2">
              {quickTools.map((tool) => {
                const Icon = tool.icon;
                return (
                  <button
                    key={tool.label}
                    type="button"
                    onClick={tool.run}
                    className="group flex items-center gap-2 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--text)] shadow-2xs transition-all hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                  >
                    <Icon className="h-3.5 w-3.5 text-[var(--muted)] transition-colors group-hover:text-[var(--on-accent)]" />
                    <span>{tool.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Recent Projects Cinema Gallery */}
          <section>
            <div className="mb-4 flex items-center justify-between gap-4">
              <div className="flex items-baseline gap-3">
                <h2 className="text-[16px] font-semibold tracking-tight text-[var(--text)]">最近项目</h2>
                <button
                  type="button"
                  onClick={() => navigate('/projects')}
                  className="text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)]"
                >
                  全部 {projects.length} 个 →
                </button>
              </div>
              <button
                type="button"
                onClick={() => handleStart()}
                className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)]"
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
                    data-testid="recent-project-card"
                    tabIndex={0}
                    onClick={() => handleOpenProject(proj.id, proj.active_mode || 'guided')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleOpenProject(proj.id, proj.active_mode || 'guided');
                    }}
                    className="group relative aspect-[16/9.4] cursor-pointer overflow-hidden rounded-2xl bg-[var(--preview)] text-left shadow-[var(--shadow-card)] transition-all duration-300 hover:-translate-y-0.5 hover:shadow-xl"
                  >
                    <MediaPreview
                      src={proj.cover_url}
                      alt={proj.title}
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/84 via-black/22 to-transparent" />
                    <div className="absolute inset-x-0 bottom-0 flex items-end justify-between p-4">
                      <div className="min-w-0 pr-2">
                        <div className="truncate text-[16px] font-semibold text-white">{proj.title}</div>
                        <div className="mt-1 flex items-center gap-2 text-[11.5px] text-white/75">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                              completed
                                ? 'bg-emerald-500/25 text-emerald-200'
                                : 'bg-white/18 text-white/90'
                            }`}
                          >
                            {completed ? '已完成' : '制作中'}
                          </span>
                          <span>·</span>
                          <span>{proj.updated_at || '刚刚编辑'}</span>
                        </div>
                      </div>
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/16 text-white backdrop-blur-md transition-all group-hover:bg-white group-hover:text-[#141413]">
                        <ArrowUpRight className="h-4 w-4" />
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
};

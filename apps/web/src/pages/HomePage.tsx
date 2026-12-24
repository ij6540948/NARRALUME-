import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUp,
  ArrowUpRight,
  AtSign,
  Bot,
  Camera,
  ChevronDown,
  Clapperboard,
  FileText,
  Film,
  Globe2,
  Image as ImageIcon,
  Layers,
  Paperclip,
  Play,
  Plus,
  Radar,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  X,
} from 'lucide-react';

import { AmbientCinemaBackdrop } from '@/components/AmbientCinemaBackdrop';
import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

interface RefPackBrief {
  id: string;
  name: string;
  pack_type: string;
}

const MODE_OPTIONS: Array<{
  mode: CreationMode;
  title: string;
  short: string;
  subtitle: string;
  image: string;
}> = [
  {
    mode: 'guided',
    title: '引导制作',
    short: '引导向导',
    subtitle: '分步向导，一句话到成片',
    image: '/studio-art/mode-guided.jpg',
  },
  {
    mode: 'assisted',
    title: 'AI 辅助导演',
    short: 'AI 导演',
    subtitle: '对话协作，逐镜精控构图',
    image: '/studio-art/mode-assisted.jpg',
  },
  {
    mode: 'manual',
    title: '专业多轨精剪',
    short: '多轨精剪',
    subtitle: '多轨剪辑、调色与配音',
    image: '/studio-art/mode-manual.jpg',
  },
  {
    mode: 'auto',
    title: '全自动成片',
    short: '全自动批量',
    subtitle: '节点编排，一键批量交付',
    image: '/studio-art/mode-auto.jpg',
  },
];

const ASPECT_OPTIONS: Array<{ value: '16:9' | '9:16' | '1:1'; label: string; hint: string }> = [
  { value: '16:9', label: '16:9 宽屏', hint: '电影 · YouTube' },
  { value: '9:16', label: '9:16 竖屏', hint: '短剧 · 抖音' },
  { value: '1:1', label: '1:1 方屏', hint: '社媒 · 商业' },
];

const DURATION_OPTIONS = [15, 30, 60, 180] as const;

const PACING_OPTIONS: Array<{ id: 'cinematic' | 'short_drama' | 'commercial'; label: string }> = [
  { id: 'cinematic', label: '电影叙事' },
  { id: 'short_drama', label: '强钩子短剧' },
  { id: 'commercial', label: '商业广告片' },
];

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const { projects, createProjectFromPrompt, selectProject, setToast, bootstrapping, backendOnline, videoWorkersOnline } = useStudioStore();
  const [prompt, setPrompt] = useState('');
  const [selectedMode, setSelectedMode] = useState<CreationMode>('guided');
  const [aspect, setAspect] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [durationS, setDurationS] = useState<number>(60);
  const [pacing, setPacing] = useState<'cinematic' | 'short_drama' | 'commercial'>('cinematic');
  const [paramsOpen, setParamsOpen] = useState(false);
  const [refsOpen, setRefsOpen] = useState(false);
  const [refPacks, setRefPacks] = useState<RefPackBrief[]>([]);
  const [attachedFramePreview, setAttachedFramePreview] = useState<string | null>(null);
  const [attachedFrameName, setAttachedFrameName] = useState<string>('');
  const [attachedFrameFile, setAttachedFrameFile] = useState<File | null>(null);
  const [projectFilter, setProjectFilter] = useState<'all' | 'in_progress' | 'completed'>('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const scriptInputRef = useRef<HTMLInputElement | null>(null);
  const frameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!paramsOpen && !refsOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setParamsOpen(false);
        setRefsOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [paramsOpen, refsOpen]);

  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi
      .listReferencePacks()
      .then((res) => {
        const items = (res.items || []) as Array<Record<string, unknown>>;
        setRefPacks(
          items.slice(0, 8).map((x) => ({
            id: String(x.id || ''),
            name: String(x.name || '未命名参考包'),
            pack_type: String(x.pack_type || 'character'),
          })),
        );
      })
      .catch(() => {});
  }, [backendOnline]);

  const filteredProjects = projects.filter((p) => {
    if (projectFilter === 'completed' && p.status !== 'completed') return false;
    if (projectFilter === 'in_progress' && p.status === 'completed') return false;
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return p.title.toLowerCase().includes(q) || (p.prompt || '').toLowerCase().includes(q);
  });

  const recentShowcase = search.trim()
    ? filteredProjects.slice(0, 6)
    : filteredProjects.reduce<typeof filteredProjects>((acc, item) => {
        if (acc.length < 6 && !acc.some((x) => x.title === item.title)) {
          acc.push(item);
        }
        return acc;
      }, []);

  const openGlobalStudio = (tab: 'image' | 'video' | 'camera') => {
    window.dispatchEvent(new CustomEvent('narralume:open-studio', { detail: { tab } }));
  };

  // Dreamina / Kling 8-tile precision frosted capability dock anchored to the cinema stage
  const capabilityBento = [
    { label: 'AI 绘图改图', desc: '多图参考 · 局部重绘', icon: ImageIcon, run: () => openGlobalStudio('image') },
    { label: 'AI 视频生成', desc: '首尾帧 · 音画同出', icon: Film, run: () => openGlobalStudio('video') },
    { label: '3D 导演运镜', desc: '16 项机位与布光', icon: Camera, run: () => openGlobalStudio('camera') },
    { label: '参考资产包', desc: '@ 锁脸锁景防穿帮', icon: Sparkles, run: () => navigate('/media?tab=packs') },
    { label: '热点雷达', desc: '全球爆款趋势追踪', icon: Radar, run: () => navigate('/media?tab=radar') },
    { label: '逐镜拆解', desc: '双片拉片提炼节奏', icon: SplitSquareHorizontal, run: () => navigate('/media?tab=breakdown') },
    { label: '跨市场量产', desc: '多语本土化复用', icon: Globe2, run: () => navigate('/media?tab=adapt') },
    { label: 'AI 团队与算力', desc: '30 岗位 · 多卡池', icon: Bot, run: () => navigate('/settings?tab=ai') },
  ];

  const handleStart = async (overrideMode?: CreationMode) => {
    if (busy) return;
    const targetMode = overrideMode || selectedMode;
    setBusy(true);
    try {
      const basePrompt = prompt.trim() || '一位女孩在海岸寻找失落的灯塔';
      const pacingHint = pacing === 'short_drama' ? '（强钩子短剧节奏）' : pacing === 'commercial' ? '（商业广告质感）' : '';
      const proj = await createProjectFromPrompt(`${basePrompt}${pacingHint}`, targetMode, {
        aspect,
        duration_seconds: durationS,
      });
      if (attachedFrameFile && backendOnline) {
        try {
          const uploaded = await narralumeApi.uploadAssetFile(attachedFrameFile, proj.id);
          if (uploaded?.id) {
            await narralumeApi.setProjectCover(proj.id, String(uploaded.id)).catch(() => {});
          }
        } catch {
          // non-blocking
        }
      }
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
      setToast(`已载入文档《${file.name}》至创作台`);
    } catch {
      setToast('文档读取失败，请确认使用 UTF-8 文本格式');
    } finally {
      e.target.value = '';
    }
  };

  const handleFrameFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const localUrl = URL.createObjectURL(file);
    setAttachedFramePreview(localUrl);
    setAttachedFrameName(file.name);
    setAttachedFrameFile(file);
    setToast(`已载入参考画面《${file.name}》，点击开始创作时将自动绑定到新工程`);
    e.target.value = '';
  };

  const handleOpenProject = async (projectId: string, mode: CreationMode) => {
    await selectProject(projectId);
    navigate(`/projects/${projectId}/${mode || 'guided'}`);
  };

  const activeModeMeta = MODE_OPTIONS.find((m) => m.mode === selectedMode) || MODE_OPTIONS[0];
  const pacingLabel = PACING_OPTIONS.find((p) => p.id === pacing)?.label || '电影叙事';

  return (
    <AppShell searchValue={search} onSearchChange={setSearch}>
      <div className="relative min-h-full">
        {/* Soft architectural window-louver & dappled cinema shadow play */}
        <AmbientCinemaBackdrop variant="hero" />

        <div className="relative mx-auto max-w-[1440px] px-5 pb-14 pt-4 md:px-7">
          {/* Flagship Full-Bleed Cinema Hero Stage + Floating Glass Composer + Docked Capability Bento */}
          <section className="relative mb-6 overflow-hidden rounded-[24px] bg-[#0F0F0E] shadow-[var(--shadow-float)] ring-1 ring-black/10 dark:ring-white/10">
            {/* Full-bleed anamorphic cinema still with calibrated subtle breathing drift */}
            <img
              src="/studio-art/hero-cinema-stage.jpg"
              alt=""
              aria-hidden="true"
              className="cinema-hero-pan absolute inset-0 h-full w-full object-cover object-center opacity-90"
            />
            {/* Multi-stop cinema darkroom vignette preserving atmospheric highlights while guaranteeing razor typography contrast */}
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-b from-black/50 via-black/38 to-black/88"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(0,0,0,0.08)_0%,rgba(0,0,0,0.52)_100%)]"
            />

            <div className="relative z-10 flex min-h-[452px] flex-col justify-between">
              {/* Top Minimal Telemetry + Instant Direct Creation Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-5 md:px-8">
                <div className="inline-flex items-center gap-2 rounded-full border border-white/16 bg-black/38 px-3 py-1 text-[11.5px] font-medium tracking-wide text-white/90 backdrop-blur-md">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      backendOnline && videoWorkersOnline > 0 ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]' : 'bg-amber-300'
                    }`}
                  />
                  <span>
                    {bootstrapping
                      ? '正在连接叙光引擎…'
                      : backendOnline
                        ? videoWorkersOnline > 0
                          ? `叙光引擎在线 · ${videoWorkersOnline} 台 GPU 算力就绪`
                          : '叙光主控服务在线'
                        : '本地创作预览'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openGlobalStudio('image')}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/16 bg-black/32 px-3 py-1.5 text-[12px] font-medium text-white/90 backdrop-blur-md transition hover:border-white/35 hover:bg-white/15"
                  >
                    <ImageIcon className="h-3.5 w-3.5" />
                    <span>直接生图</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openGlobalStudio('video')}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/18 bg-white/14 px-3.5 py-1.5 text-[12px] font-medium text-white backdrop-blur-md transition hover:bg-white/24"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    <span>直接生视频</span>
                  </button>
                </div>
              </div>

              {/* Center Editorial Headline + Kling / Luma Flagship Floating Charcoal Glass Composer */}
              <div className="mx-auto w-full max-w-[900px] px-6 py-7 md:px-8">
                <div className="mb-5 text-center">
                  <h1 className="text-[30px] font-semibold tracking-tight text-white drop-shadow-sm md:text-[38px]">
                    把脑海里的光影，拍成一部电影
                  </h1>
                  <p className="mt-1.5 text-[13px] tracking-wide text-white/70">
                    全流程影视制片创作台 · 一句话生成剧本、分镜、多轨成片，随时人工介入精调
                  </p>
                </div>

                {/* Floating Glass Composer Card */}
                <div className="relative rounded-[22px] border border-white/18 bg-[#121211]/82 p-3.5 text-white shadow-[0_24px_64px_-12px_rgba(0,0,0,0.82)] backdrop-blur-2xl transition-colors focus-within:border-white/36">
                  {/* Top Bar Inside Composer: Instant Mode Pills */}
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
                    <div className="flex flex-wrap items-center gap-1">
                      {MODE_OPTIONS.map((opt) => {
                        const active = selectedMode === opt.mode;
                        return (
                          <button
                            key={opt.mode}
                            type="button"
                            onClick={() => setSelectedMode(opt.mode)}
                            className={`rounded-full px-3 py-1 text-[12px] font-medium transition-all ${
                              active
                                ? 'bg-white text-[#121211] shadow-xs'
                                : 'text-white/68 hover:bg-white/10 hover:text-white'
                            }`}
                          >
                            {opt.short}
                          </button>
                        );
                      })}
                    </div>
                    <span className="hidden text-[11.5px] text-white/50 sm:inline">{activeModeMeta.subtitle}</span>
                  </div>

                  {/* Middle Row: Kling-style First Frame / Reference Slot + Borderless Expansive Prompt Input */}
                  <div className="flex items-start gap-3">
                    <button
                      type="button"
                      onClick={() => frameInputRef.current?.click()}
                      title="上传首帧参考图或气氛图"
                      className="group relative flex h-[66px] w-[88px] shrink-0 flex-col items-center justify-center overflow-hidden rounded-xl border border-dashed border-white/24 bg-white/[0.04] text-white/65 transition hover:border-white/50 hover:bg-white/[0.09] hover:text-white"
                    >
                      {attachedFramePreview ? (
                        <>
                          <img src={attachedFramePreview} alt={attachedFrameName} className="h-full w-full object-cover" />
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              setAttachedFramePreview(null);
                              setAttachedFrameName('');
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.stopPropagation();
                                setAttachedFramePreview(null);
                                setAttachedFrameName('');
                              }
                            }}
                            title="移除参考图"
                            className="absolute right-1 top-1 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-black/75 text-white hover:bg-black"
                          >
                            <X className="h-3 w-3" />
                          </span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-4 w-4 transition-transform group-hover:scale-110" />
                          <span className="mt-1 text-[10.5px] font-medium">首帧参考</span>
                        </>
                      )}
                    </button>
                    <input
                      ref={frameInputRef}
                      type="file"
                      accept="image/*,video/*"
                      onChange={handleFrameFile}
                      className="hidden"
                    />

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
                      className="composer-input min-h-[66px] flex-1 resize-none bg-transparent py-0.5 text-[15px] leading-relaxed text-white placeholder:text-white/42"
                    />
                  </div>

                  {/* Bottom Toolbar Inside Composer: Reference Shortcuts + Kling Consolidated Parameter Pill + Signature Submit CTA */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 border-t border-white/10 pt-2.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-white/74">
                      {/* @ Reference Pack Popover */}
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => {
                            setRefsOpen((v) => !v);
                            setParamsOpen(false);
                          }}
                          className={`relative z-40 flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 transition ${
                            refsOpen ? 'bg-white/18 text-white' : 'hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          <AtSign className="h-3.5 w-3.5" />
                          <span>锁定角色/场景</span>
                        </button>
                        {refsOpen && (
                          <>
                            <div className="fixed inset-0 z-30" onClick={() => setRefsOpen(false)} />
                            <div className="absolute bottom-10 left-0 z-40 w-[264px] rounded-2xl border border-white/16 bg-[#181817]/96 p-3 text-left text-white shadow-2xl backdrop-blur-xl">
                              <div className="mb-2 flex items-center justify-between text-[11.5px] font-semibold text-white/85">
                                <span>插入 @ 参考资产包</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRefsOpen(false);
                                    navigate('/media?tab=packs');
                                  }}
                                  className="text-[11px] font-normal text-white/65 hover:text-white"
                                >
                                  管理 →
                                </button>
                              </div>
                              {refPacks.length === 0 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRefsOpen(false);
                                    navigate('/media?tab=packs');
                                  }}
                                  className="w-full rounded-xl border border-dashed border-white/20 px-3 py-2.5 text-center text-[11.5px] text-white/70 hover:border-white/40 hover:text-white"
                                >
                                  暂无参考包 · 点击新建人物 / 场景参考包
                                </button>
                              ) : (
                                <div className="max-h-44 space-y-1 overflow-y-auto">
                                  {refPacks.map((pk) => (
                                    <button
                                      key={pk.id}
                                      type="button"
                                      onClick={() => {
                                        setPrompt((prev) => `${prev.trim()} @[${pk.name}] `.trimStart());
                                        setRefsOpen(false);
                                      }}
                                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-white/85 hover:bg-white/12"
                                    >
                                      <span className="truncate">@{pk.name}</span>
                                      <span className="text-[10.5px] text-white/45">{pk.pack_type}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => navigate('/media?tab=assets')}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 transition hover:bg-white/10 hover:text-white"
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                        <span>选用素材</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => scriptInputRef.current?.click()}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 transition hover:bg-white/10 hover:text-white"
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

                    <div className="flex items-center gap-2">
                      {/* Consolidated Kling-Style Parameter Summary Pill + Multi-Section Popover */}
                      <div className="relative">
                        <button
                          type="button"
                          data-testid="home-params-pill"
                          onClick={() => {
                            setParamsOpen((v) => !v);
                            setRefsOpen(false);
                          }}
                          className={`relative z-40 flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-[12px] font-medium transition ${
                            paramsOpen
                              ? 'border-white/40 bg-white/18 text-white'
                              : 'border-white/14 bg-white/[0.07] text-white/85 hover:border-white/28 hover:bg-white/12'
                          }`}
                        >
                          <SlidersHorizontal className="h-3 w-3 opacity-80" />
                          <span className="timecode">{aspect}</span>
                          <span className="opacity-40">·</span>
                          <span className="timecode">{durationS}s</span>
                          <span className="hidden opacity-40 sm:inline">·</span>
                          <span className="hidden sm:inline">{pacingLabel}</span>
                          <ChevronDown className="h-3 w-3 opacity-70" />
                        </button>

                        {paramsOpen && (
                          <>
                            <div className="fixed inset-0 z-30" onClick={() => setParamsOpen(false)} />
                            <div
                              data-testid="home-params-popover"
                              className="absolute bottom-11 right-0 z-40 w-[360px] space-y-3.5 rounded-2xl border border-white/16 bg-[#171716]/96 p-4 text-left text-white shadow-2xl backdrop-blur-2xl"
                            >
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-semibold tracking-wide text-white/60">成片画幅</div>
                                <div className="grid grid-cols-3 gap-1.5">
                                  {ASPECT_OPTIONS.map((opt) => (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      onClick={() => setAspect(opt.value)}
                                      className={`rounded-xl border px-2.5 py-2 text-left transition ${
                                        aspect === opt.value
                                          ? 'border-white bg-white text-[#121211]'
                                          : 'border-white/12 bg-white/[0.04] text-white/80 hover:border-white/28'
                                      }`}
                                    >
                                      <div className="text-[12px] font-semibold">{opt.label}</div>
                                      <div className={`mt-0.5 truncate text-[10px] ${aspect === opt.value ? 'text-[#121211]/70' : 'text-white/45'}`}>
                                        {opt.hint}
                                      </div>
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="space-y-1.5">
                                <div className="text-[11px] font-semibold tracking-wide text-white/60">目标成片时长</div>
                                <div className="grid grid-cols-4 gap-1.5">
                                  {DURATION_OPTIONS.map((sec) => (
                                    <button
                                      key={sec}
                                      type="button"
                                      onClick={() => setDurationS(sec)}
                                      className={`timecode rounded-lg border py-1.5 text-[12px] font-medium transition ${
                                        durationS === sec
                                          ? 'border-white bg-white text-[#121211]'
                                          : 'border-white/12 bg-white/[0.04] text-white/80 hover:border-white/28'
                                      }`}
                                    >
                                      {sec >= 60 ? `${sec / 60} 分钟` : `${sec} 秒`}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="space-y-1.5">
                                <div className="text-[11px] font-semibold tracking-wide text-white/60">叙事与剪辑节奏</div>
                                <div className="grid grid-cols-3 gap-1.5">
                                  {PACING_OPTIONS.map((pOpt) => (
                                    <button
                                      key={pOpt.id}
                                      type="button"
                                      onClick={() => setPacing(pOpt.id)}
                                      className={`rounded-lg border py-1.5 text-[11.5px] font-medium transition ${
                                        pacing === pOpt.id
                                          ? 'border-white bg-white text-[#121211]'
                                          : 'border-white/12 bg-white/[0.04] text-white/80 hover:border-white/28'
                                      }`}
                                    >
                                      {pOpt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          </>
                        )}
                      </div>

                      {/* Signature Single-Accent Commercial CTA */}
                      <button
                        type="button"
                        data-testid="home-start-button"
                        disabled={busy}
                        onClick={() => handleStart()}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-5 py-1.5 text-[13px] font-semibold text-[#111110] shadow-md transition hover:bg-[#EFECE5] active:scale-[0.98] disabled:opacity-60"
                      >
                        <span>{busy ? '正在创建…' : '开始创作'}</span>
                        <ArrowUp className="h-3.5 w-3.5 stroke-[2.4]" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Dreamina / 即梦-Style Translucent Frosted Capability Bento Strip Pinned Seamlessly to Hero Base */}
              <div className="grid grid-cols-2 divide-x divide-y divide-white/10 border-t border-white/12 bg-black/48 backdrop-blur-xl sm:grid-cols-4 lg:grid-cols-8 lg:divide-y-0">
                {capabilityBento.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.label}
                      type="button"
                      onClick={item.run}
                      className="group flex flex-col justify-between px-3.5 py-3 text-left transition-colors hover:bg-white/10"
                    >
                      <div className="flex items-center justify-between text-white/75 group-hover:text-white">
                        <Icon className="h-4 w-4" />
                        <ArrowUpRight className="h-3.5 w-3.5 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-80" />
                      </div>
                      <div className="mt-2.5">
                        <div className="truncate text-[12.5px] font-semibold text-white">{item.label}</div>
                        <div className="mt-0.5 truncate text-[10.5px] text-white/58">{item.desc}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Compact 4-Mode Visual Strip (Architectural Slim Horizontal Row, Zero Tall Card Clutter) */}
          <section className="mb-8">
            <div className="mb-2.5 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Clapperboard className="h-4 w-4 text-[var(--muted)]" />
                <h2 className="text-[14.5px] font-semibold tracking-tight text-[var(--text)]">四大制片工作台</h2>
              </div>
              <span className="text-[11.5px] text-[var(--muted)]">同一工程随时无缝切换，实时保留全部分镜与进度</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {MODE_OPTIONS.map((card) => {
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
                    className={`group flex h-[84px] cursor-pointer items-center gap-3 overflow-hidden rounded-2xl border bg-[var(--surface)] p-2 pr-3.5 text-left transition-all duration-200 hover:-translate-y-0.5 ${
                      active
                        ? 'border-[var(--accent)] shadow-[var(--shadow-card)] ring-1 ring-[var(--accent)]/25'
                        : 'border-[var(--border-subtle)] hover:border-[var(--border)] hover:shadow-[var(--shadow-card)]'
                    }`}
                  >
                    <div className="relative h-full w-[94px] shrink-0 overflow-hidden rounded-xl bg-[#121211]">
                      <img
                        src={card.image}
                        alt={card.title}
                        className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[14px] font-semibold text-[var(--text)]">{card.title}</span>
                        {active && (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" title="当前选中模式" />
                        )}
                      </div>
                      <div className="mt-0.5 line-clamp-1 text-[11.5px] text-[var(--muted)]">{card.subtitle}</div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedMode(card.mode);
                        navigate(`/projects/${projects[0]?.id || 'coast-light'}/${card.mode}`);
                      }}
                      title={`直接进入${card.title}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] text-[var(--text)] transition-all group-hover:border-[var(--accent)] group-hover:bg-[var(--accent)] group-hover:text-[var(--on-accent)]"
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Edge-to-Edge Cinema Project Gallery */}
          <section>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-[16px] font-semibold tracking-tight text-[var(--text)]">最近项目</h2>
                <div className="flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[11.5px]">
                  {(
                    [
                      { id: 'all', label: `全部 ${projects.length}` },
                      { id: 'in_progress', label: '制作中' },
                      { id: 'completed', label: '已完成' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setProjectFilter(f.id)}
                      className={`rounded-full px-3 py-1 font-medium transition-colors ${
                        projectFilter === f.id
                          ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/projects')}
                  className="text-[12px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)]"
                >
                  管理全部工程 →
                </button>
              </div>
              <button
                type="button"
                onClick={() => handleStart()}
                className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建项目</span>
              </button>
            </div>

            {recentShowcase.length === 0 ? (
              <div className="surface-card flex flex-col items-center justify-center gap-2 py-12 text-center">
                <Layers className="h-6 w-6 text-[var(--muted)]" />
                <div className="text-[14px] font-medium text-[var(--text)]">当前筛选条件下暂无匹配项目</div>
                <button
                  type="button"
                  onClick={() => {
                    setProjectFilter('all');
                    setSearch('');
                  }}
                  className="mt-1 rounded-full border border-[var(--border)] px-4 py-1.5 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
                >
                  查看全部项目
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {recentShowcase.map((proj) => {
                  const completed = proj.status === 'completed';
                  const shotCount = (proj.shots || []).length;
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
                      className="group relative aspect-[16/9.2] cursor-pointer overflow-hidden rounded-2xl bg-[var(--preview)] text-left shadow-[var(--shadow-card)] ring-1 ring-black/8 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-xl dark:ring-white/10"
                    >
                      <MediaPreview
                        src={proj.cover_url}
                        alt={proj.title}
                        className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/86 via-black/20 to-black/10 transition-opacity group-hover:from-black/92" />

                      {/* Top Floating Mode Jump Pills on Hover */}
                      <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium backdrop-blur-md ${
                            completed
                              ? 'bg-emerald-500/25 text-emerald-100'
                              : 'bg-black/48 text-white/90'
                          }`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${completed ? 'bg-emerald-400' : 'bg-white/80'}`} />
                          <span>{completed ? '已完成' : '制作中'}</span>
                        </span>
                        <div className="flex items-center gap-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleOpenProject(proj.id, 'assisted');
                            }}
                            className="rounded-full bg-black/62 px-2.5 py-1 text-[10.5px] font-medium text-white backdrop-blur-md hover:bg-white hover:text-[#111110]"
                          >
                            导演
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleOpenProject(proj.id, 'manual');
                            }}
                            className="rounded-full bg-black/62 px-2.5 py-1 text-[10.5px] font-medium text-white backdrop-blur-md hover:bg-white hover:text-[#111110]"
                          >
                            精剪
                          </button>
                        </div>
                      </div>

                      {/* Bottom Editorial Caption */}
                      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between p-4">
                        <div className="min-w-0 pr-2">
                          <div className="truncate text-[15.5px] font-semibold text-white">{proj.title}</div>
                          <div className="mt-1 flex items-center gap-2 text-[11.5px] text-white/70">
                            <span>{shotCount > 0 ? `${shotCount} 个镜头` : '空白工程'}</span>
                            <span>·</span>
                            <span className="timecode">{String(proj.settings?.aspect || '16:9')}</span>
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
            )}
          </section>
        </div>
      </div>
    </AppShell>
  );
};

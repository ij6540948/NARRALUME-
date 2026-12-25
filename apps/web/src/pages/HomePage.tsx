import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowUp,
  ArrowUpRight,
  AtSign,
  Bot,
  Camera,
  ChevronDown,
  Cpu,
  FileText,
  Film,
  Globe2,
  Grip,
  Image as ImageIcon,
  Layers,
  Monitor,
  Paperclip,
  Play,
  Plus,
  Radar,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  SplitSquareHorizontal,
  X,
} from 'lucide-react';

import { AmbientCinemaBackdrop } from '@/components/AmbientCinemaBackdrop';
import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { VoiceDictationButton } from '@/components/VoiceDictationButton';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

interface RefPackBrief {
  id: string;
  name: string;
  pack_type: string;
}

const HERO_REELS = [
  {
    id: 'lighthouse',
    index: '01',
    title: '海岸尽头的光',
    meta: '35MM ANAMORPHIC · 24FPS · 悬疑剧情',
    image: '/studio-art/hero-cinema-stage.jpg',
    samplePrompt: '暮色黑礁海岸，穿深炭色风衣的女孩走向海雾中亮起光束的旧灯塔，冷调电影光影与宽银幕慢推镜头',
  },
  {
    id: 'soundstage',
    index: '02',
    title: '光影建筑影棚',
    meta: 'STUDIO DOLLY · 2.39:1 · 品牌大片',
    image: '/studio-art/hero-cinema-stage-2.jpg',
    samplePrompt: '极简清水混凝土美术馆中庭，午后天窗斜射出锐利光束，电影轨道车缓缓平推掠过光影长廊，高级商业品牌质感',
  },
  {
    id: 'rainstreet',
    index: '03',
    title: '雨夜电车街角',
    meta: 'KODAK 500T · NOIR · 短剧开场',
    image: '/studio-art/hero-cinema-stage-3.jpg',
    samplePrompt: '雨夜老电车窗内向外望去，湿润柏油街角倒映着暖色路灯，一名撑伞神秘人快步穿过十字路口，3秒强钩子悬疑开场',
  },
] as const;

const MODE_OPTIONS: Array<{
  mode: CreationMode;
  tag: string;
  title: string;
  short: string;
  subtitle: string;
  image: string;
}> = [
  {
    mode: 'guided',
    tag: '01 · 轻松上手',
    title: '引导制作',
    short: '引导向导',
    subtitle: '创意、剧本、分镜到成片 5 步走完',
    image: '/studio-art/mode-guided.jpg',
  },
  {
    mode: 'assisted',
    tag: '02 · 导演协同',
    title: 'AI 辅助导演',
    short: 'AI 导演',
    subtitle: '边聊边拍，多 Take 对比与随时回滚',
    image: '/studio-art/mode-assisted.jpg',
  },
  {
    mode: 'manual',
    tag: '03 · 专业精剪',
    title: '专业多轨精剪',
    short: '多轨精剪',
    subtitle: '时间线精修、电影调色、配音与字幕',
    image: '/studio-art/mode-manual.jpg',
  },
  {
    mode: 'auto',
    tag: '04 · 批量工厂',
    title: '全自动成片',
    short: '全自动批量',
    subtitle: '可视化流水线，随时暂停人工接管',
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

type StudioPillarId = 'workspaces' | 'creation' | 'global' | 'cluster';

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const { projects, createProjectFromPrompt, selectProject, setToast, bootstrapping, backendOnline, videoWorkersOnline } = useStudioStore();
  const [heroIdx, setHeroIdx] = useState(0);
  const [activePillar, setActivePillar] = useState<StudioPillarId>('workspaces');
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

  // Calibrated slow showreel crossfade across 3 bespoke anamorphic cinema stills
  useEffect(() => {
    const timer = window.setInterval(() => {
      setHeroIdx((prev) => (prev + 1) % HERO_REELS.length);
    }, 9500);
    return () => window.clearInterval(timer);
  }, []);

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

  const openFullAtlas = () => {
    window.dispatchEvent(new CustomEvent('narralume:open-atlas'));
  };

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

  // Interactive 4-Pillar Studio Explorer (keeps screen serene with 4 bold cards, while exposing ALL 16+ capabilities in 1 click)
  const PILLAR_TABS: Array<{ id: StudioPillarId; index: string; label: string; desc: string }> = [
    { id: 'workspaces', index: '01', label: '制片工作台', desc: '同一工程 4 种创作模式随时无缝切换，实时保留全部分镜与修改记录' },
    { id: 'creation', index: '02', label: 'AI 视觉与运镜', desc: '单镜出图、首尾帧视频、16 项虚拟影棚运镜与跨镜角色锁定' },
    { id: 'global', index: '03', label: '爆款出海与监察', desc: '全球热点发现、双片逐镜拆解、跨市场多语量产与全网播放增速监察' },
    { id: 'cluster', index: '04', label: 'AI 团队与算力', desc: '30 岗位专家分工、三家多账号自动轮切、多卡 GPU 集群与局域网多端遥控' },
  ];

  const PILLAR_CARDS: Record<
    Exclude<StudioPillarId, 'workspaces'>,
    Array<{ tag: string; title: string; subtitle: string; icon: React.ComponentType<{ className?: string }>; image: string; run: () => void }>
  > = {
    creation: [
      {
        tag: 'IMAGE STUDIO',
        title: 'AI 绘图与局部改图',
        subtitle: '多图参考合成、服装换装、构图重绘与高清精修',
        icon: ImageIcon,
        image: '/studio-art/hero-cinema-stage-2.jpg',
        run: () => openGlobalStudio('image'),
      },
      {
        tag: 'VIDEO ENGINE',
        title: 'AI 视频生成与重拍',
        subtitle: '首尾帧精准衔接、自然语言指令局部重拍与音画同出',
        icon: Film,
        image: '/studio-art/hero-cinema-stage.jpg',
        run: () => openGlobalStudio('video'),
      },
      {
        tag: '3D STAGE',
        title: '3D 虚拟导演运镜',
        subtitle: '16 项电影推拉摇移升降机位、焦段景深与影棚布光',
        icon: Camera,
        image: '/studio-art/mode-assisted.jpg',
        run: () => openGlobalStudio('camera'),
      },
      {
        tag: 'CONSISTENCY',
        title: '参考资产包与素材库',
        subtitle: '@ 锁定人物长相、服装道具与全片视觉画风防穿帮',
        icon: Sparkles,
        image: '/studio-art/mode-guided.jpg',
        run: () => navigate('/media?tab=packs'),
      },
    ],
    global: [
      {
        tag: 'TREND RADAR',
        title: '全球热点趋势雷达',
        subtitle: '追踪欧美日韩与国内爆款题材热度，一键提炼高完播选题',
        icon: Radar,
        image: '/studio-art/hero-cinema-stage-3.jpg',
        run: () => navigate('/media?tab=radar'),
      },
      {
        tag: 'BREAKDOWN',
        title: '双片逐镜拉片拆解',
        subtitle: '拆解黄金 3 秒钩子、镜头节奏与视听公式，快速复刻爆款结构',
        icon: SplitSquareHorizontal,
        image: '/studio-art/mode-manual.jpg',
        run: () => navigate('/media?tab=breakdown'),
      },
      {
        tag: 'GLOBAL SCALE',
        title: '跨市场多语批量量产',
        subtitle: '本土化剧本改写与共享镜头母版，低成本多国多语同步分发',
        icon: Globe2,
        image: '/studio-art/mode-auto.jpg',
        run: () => navigate('/media?tab=adapt'),
      },
      {
        tag: 'LIVE MONITOR',
        title: '全网浏览量监察与副屏大屏',
        subtitle: '监测 YouTube / 抖音 / TikTok 播放增速与完播率，支持独立副屏',
        icon: Activity,
        image: '/studio-art/hero-cinema-stage-2.jpg',
        run: () => navigate('/media?tab=monitor'),
      },
    ],
    cluster: [
      {
        tag: '30 SPECIALISTS',
        title: '30 岗位 AI 专家团队',
        subtitle: '总导演、分镜师、剪辑师、质检员全自动协同与多账号满额秒切',
        icon: Bot,
        image: '/studio-art/mode-assisted.jpg',
        run: () => navigate('/settings?tab=ai'),
      },
      {
        tag: 'OPEN MODELS',
        title: '开放模型目录与热插拔',
        subtitle: '视频、图像、口型、配音、超分全能力槽位自由切换，永不锁死',
        icon: Layers,
        image: '/studio-art/mode-guided.jpg',
        run: () => navigate('/settings?tab=models'),
      },
      {
        tag: 'GPU CLUSTER',
        title: '多卡算力集群与副屏监控',
        subtitle: '实时监控本机与局域网多台算力机显存、队列与渲染吞吐',
        icon: Cpu,
        image: '/studio-art/mode-auto.jpg',
        run: () => navigate('/wall'),
      },
      {
        tag: 'LAN CONTROL',
        title: '局域网多端遥控（iPad / 手机）',
        subtitle: '同一局域网任意手机、平板、副屏电脑直开工作台协同与传素材',
        icon: Smartphone,
        image: '/studio-art/hero-cinema-stage.jpg',
        run: () => navigate('/settings?tab=cluster'),
      },
    ],
  };

  const activeModeMeta = MODE_OPTIONS.find((m) => m.mode === selectedMode) || MODE_OPTIONS[0];
  const activeReel = HERO_REELS[heroIdx] || HERO_REELS[0];
  const activePillarMeta = PILLAR_TABS.find((t) => t.id === activePillar) || PILLAR_TABS[0];
  const pacingLabel = PACING_OPTIONS.find((p) => p.id === pacing)?.label || '电影叙事';

  return (
    <AppShell searchValue={search} onSearchChange={setSearch}>
      <div className="relative min-h-full">
        {/* ========================================================================
            FULL-BLEED BLOCKBUSTER CINEMA OPENING STAGE (Edge-to-Edge Viewport Impact)
            Zero left sidebar wall · Zero top button clutter · Pure theater presence
           ======================================================================== */}
        <section className="relative flex min-h-[78vh] w-full flex-col justify-between overflow-hidden bg-[#0A0A09] pt-[66px] sm:min-h-[82vh]">
          {/* Crossfading 3-Reel Anamorphic Cinema Stills with Slow Ken Burns Breath */}
          {HERO_REELS.map((reel, idx) => (
            <img
              key={reel.id}
              src={reel.image}
              alt=""
              aria-hidden="true"
              className={`cinema-hero-pan absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-1000 ${
                idx === heroIdx ? 'opacity-92' : 'opacity-0'
              }`}
            />
          ))}

          {/* Calibrated 35mm Film Grain + Multi-Stop Theater Vignette */}
          <div aria-hidden="true" className="cinema-grain pointer-events-none absolute inset-0" />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/62 via-black/22 to-black/92"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(0,0,0,0.02)_0%,rgba(0,0,0,0.58)_100%)]"
          />

          {/* Top Quiet Cinema Telemetry Whisper Bar (No loud button rows) */}
          <div className="relative z-10 mx-auto flex w-full max-w-[1440px] items-center justify-between gap-4 px-5 pt-3 md:px-10">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/14 bg-black/38 px-3 py-1 text-[11px] font-medium tracking-wide text-white/88 backdrop-blur-md">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  backendOnline && videoWorkersOnline > 0
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                    : 'bg-amber-300'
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

            <div className="hidden items-center gap-1.5 text-[11px] tracking-[0.16em] text-white/62 uppercase sm:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--cinema-mark)]" />
              <span>{activeReel.meta}</span>
            </div>
          </div>

          {/* Center-Lower Editorial Cinema Headline + Iconic Floating Darkroom Glass Composer */}
          <div className="relative z-10 mx-auto flex w-full max-w-[920px] flex-1 flex-col items-center justify-center px-4 pb-8 pt-10 md:px-8">
            <div className="mb-7 text-center">
              <h1 className="text-[32px] font-semibold tracking-tight text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.55)] sm:text-[42px] md:text-[50px]">
                把脑海里的光影，拍成一部电影
              </h1>
              <p className="mx-auto mt-3 max-w-[600px] text-[13.5px] tracking-wide text-white/76 md:text-[14.5px]">
                一句话直出剧本、分镜、配音与电影级多轨成片 · 全程可视化并随时人工接管精调
              </p>
            </div>

            {/* Iconic Floating Darkroom Glass Director Composer */}
            <div className="relative w-full rounded-[24px] border border-white/20 bg-[#0E0E0D]/80 p-3.5 text-white shadow-[0_32px_90px_-14px_rgba(0,0,0,0.92)] backdrop-blur-2xl transition-all focus-within:border-white/44 focus-within:bg-[#0E0E0D]/90">
              {/* Top Mode Whisper Bar */}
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
                <span className="hidden text-[11.5px] text-white/54 sm:inline">{activeModeMeta.subtitle}</span>
              </div>

              {/* First Frame Reference Slot + Borderless Cinema Prompt Canvas */}
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => frameInputRef.current?.click()}
                  title="上传首帧参考图或气氛图"
                  className="group relative flex h-[70px] w-[96px] shrink-0 flex-col items-center justify-center overflow-hidden rounded-xl border border-dashed border-white/24 bg-white/[0.045] text-white/68 transition hover:border-white/55 hover:bg-white/[0.1] hover:text-white"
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
                          setAttachedFrameFile(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.stopPropagation();
                            setAttachedFramePreview(null);
                            setAttachedFrameName('');
                            setAttachedFrameFile(null);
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
                  className="composer-input min-h-[70px] flex-1 resize-none bg-transparent py-0.5 text-[15px] leading-relaxed text-white placeholder:text-white/44"
                />
              </div>

              {/* Bottom Whisper Controls + Consolidated Visual Spec Pill + Primary CTA */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 border-t border-white/10 pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-white/76">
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
                        <div className="absolute bottom-10 left-0 z-40 w-[264px] rounded-2xl border border-white/16 bg-[#171716]/96 p-3 text-left text-white shadow-2xl backdrop-blur-xl">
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
                                    setPrompt((prev) => `${prev.trim()} @[${pk.name}](${pk.id}) `.trimStart());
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
                  <VoiceDictationButton
                    value={prompt}
                    onChange={setPrompt}
                    variant="pill"
                    tone="dark"
                    label="语音口述"
                    testId="home-voice-dictation-btn"
                  />
                  <input
                    ref={scriptInputRef}
                    type="file"
                    accept=".txt,.md,.srt,.json"
                    onChange={handleScriptFile}
                    className="hidden"
                  />
                </div>

                <div className="flex items-center gap-2">
                  {/* Consolidated Commercial Spec Pill + Visual Selector Popover */}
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
                          ? 'border-white/45 bg-white/18 text-white'
                          : 'border-white/16 bg-white/[0.08] text-white/88 hover:border-white/32 hover:bg-white/14'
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
                          className="absolute bottom-11 right-0 z-40 w-[min(360px,calc(100vw-32px))] space-y-3.5 rounded-2xl border border-white/16 bg-[#161615]/96 p-4 text-left text-white shadow-2xl backdrop-blur-2xl"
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

                  <button
                    type="button"
                    data-testid="home-start-button"
                    disabled={busy}
                    onClick={() => handleStart()}
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-5 py-1.5 text-[13px] font-semibold text-[#111110] shadow-lg transition hover:bg-[#EFECE5] active:scale-[0.98] disabled:opacity-60"
                  >
                    <span>{busy ? '正在创建…' : '开始创作'}</span>
                    <ArrowUp className="h-3.5 w-3.5 stroke-[2.4]" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Cinema Footer Whisper Bar: Interactive Reel Switcher (Left) + Airy Direct Creation Triggers (Right) */}
          <div className="relative z-10 mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-3 px-5 pb-6 md:px-10">
            <div className="flex flex-wrap items-center gap-1.5">
              {HERO_REELS.map((reel, idx) => (
                <button
                  key={reel.id}
                  type="button"
                  onClick={() => {
                    setHeroIdx(idx);
                    setPrompt(reel.samplePrompt);
                  }}
                  title="点击切换电影背景并填入该导演试拍灵感"
                  className={`flex items-center gap-2 rounded-full border px-3 py-1 text-[11.5px] backdrop-blur-md transition-all ${
                    idx === heroIdx
                      ? 'border-white/35 bg-white/16 font-medium text-white'
                      : 'border-white/10 bg-black/32 text-white/62 hover:border-white/28 hover:text-white'
                  }`}
                >
                  <span className="timecode text-[10px] opacity-75">{reel.index}</span>
                  <span>{reel.title}</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <button
                type="button"
                onClick={() => openGlobalStudio('image')}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/14 bg-black/36 px-3.5 py-1.5 text-white/85 backdrop-blur-md transition hover:border-white/38 hover:bg-white/14 hover:text-white"
              >
                <ImageIcon className="h-3.5 w-3.5" />
                <span>直接生图</span>
              </button>
              <button
                type="button"
                onClick={() => openGlobalStudio('video')}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/14 bg-black/36 px-3.5 py-1.5 text-white/85 backdrop-blur-md transition hover:border-white/38 hover:bg-white/14 hover:text-white"
              >
                <Play className="h-3 w-3 fill-current" />
                <span>直接生视频</span>
              </button>
              <button
                type="button"
                onClick={() => openGlobalStudio('camera')}
                className="hidden items-center gap-1.5 rounded-full border border-white/14 bg-black/36 px-3.5 py-1.5 text-white/85 backdrop-blur-md transition hover:border-white/38 hover:bg-white/14 hover:text-white sm:inline-flex"
              >
                <Camera className="h-3.5 w-3.5" />
                <span>3D 运镜</span>
              </button>
              <button
                type="button"
                onClick={openFullAtlas}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/24 bg-white/12 px-3.5 py-1.5 font-medium text-white backdrop-blur-md transition hover:bg-white/22"
              >
                <Grip className="h-3.5 w-3.5" />
                <span>全部 20 项工坊</span>
              </button>
            </div>
          </div>
        </section>

        {/* ========================================================================
            GALLERY BELOW THE FOLD — LIVING ARCHITECTURAL SHADOW-PLAY BACKDROP
           ======================================================================== */}
        <div className="relative overflow-hidden">
          <AmbientCinemaBackdrop variant="hero" />

          <div className="relative z-10 mx-auto max-w-[1440px] px-5 pb-20 pt-12 md:px-10">
            {/* Section 1: Interactive 4-Pillar Studio Explorer (Serene 4-Card Showcase, ALL Capabilities 1 Click Away) */}
            <section className="mb-14">
              <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
                <div className="flex flex-wrap items-center gap-6">
                  {PILLAR_TABS.map((tab) => {
                    const isAct = activePillar === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActivePillar(tab.id)}
                        className={`relative pb-1 text-left transition-colors ${
                          isAct ? 'text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span className="timecode mr-1.5 text-[11px] opacity-60">{tab.index}</span>
                        <span className={`text-[16px] tracking-tight ${isAct ? 'font-semibold' : 'font-medium'}`}>
                          {tab.label}
                        </span>
                        {isAct && (
                          <span className="absolute inset-x-0 -bottom-[17px] h-[2px] rounded-full bg-[var(--accent)]" />
                        )}
                      </button>
                    );
                  })}
                </div>
                <span className="text-[12px] text-[var(--muted)]">{activePillarMeta.desc}</span>
              </div>

              {activePillar === 'workspaces' ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
                        className={`group relative flex aspect-[16/9.6] cursor-pointer flex-col justify-between overflow-hidden rounded-[22px] bg-[#0F0F0E] p-4 text-left shadow-[var(--shadow-card)] transition-all duration-300 hover:-translate-y-1 hover:shadow-[var(--shadow-card-hover)] ${
                          active
                            ? 'ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg)]'
                            : 'ring-1 ring-black/10 dark:ring-white/10'
                        }`}
                      >
                        <img
                          src={card.image}
                          alt={card.title}
                          className="absolute inset-0 h-full w-full object-cover transition-transform duration-700 group-hover:scale-[1.06]"
                        />
                        <div
                          aria-hidden="true"
                          className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-black/18 transition-opacity group-hover:from-black/94"
                        />

                        <div className="relative z-10 flex items-center justify-between gap-2">
                          <span className="timecode rounded-full border border-white/16 bg-black/48 px-2.5 py-0.5 text-[10px] font-medium tracking-wider text-white/85 backdrop-blur-md">
                            {card.tag}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedMode(card.mode);
                              navigate(`/projects/${projects[0]?.id || 'coast-light'}/${card.mode}`);
                            }}
                            title={`直接进入${card.title}`}
                            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/22 bg-black/45 text-white backdrop-blur-md transition-all group-hover:border-white group-hover:bg-white group-hover:text-[#111110]"
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="relative z-10">
                          <div className="flex items-center gap-2">
                            <span className="text-[16.5px] font-semibold tracking-tight text-white">{card.title}</span>
                            {active && (
                              <span className="rounded-full bg-white px-2 py-0.5 text-[9.5px] font-semibold text-[#111110]">
                                默认
                              </span>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-1 text-[12px] text-white/74">{card.subtitle}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {PILLAR_CARDS[activePillar].map((item) => {
                    const PIcon = item.icon;
                    return (
                      <button
                        key={item.title}
                        type="button"
                        onClick={item.run}
                        className="group relative flex aspect-[16/9.6] cursor-pointer flex-col justify-between overflow-hidden rounded-[22px] bg-[#0F0F0E] p-4 text-left shadow-[var(--shadow-card)] ring-1 ring-black/10 transition-all duration-300 hover:-translate-y-1 hover:shadow-[var(--shadow-card-hover)] dark:ring-white/10"
                      >
                        <img
                          src={item.image}
                          alt={item.title}
                          className="absolute inset-0 h-full w-full object-cover opacity-75 transition-transform duration-700 group-hover:scale-[1.06] group-hover:opacity-90"
                        />
                        <div
                          aria-hidden="true"
                          className="absolute inset-0 bg-gradient-to-t from-black/92 via-black/48 to-black/26"
                        />

                        <div className="relative z-10 flex items-center justify-between">
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/16 bg-black/48 px-2.5 py-0.5 text-[10px] font-medium tracking-wider text-white/85 backdrop-blur-md">
                            <PIcon className="h-3 w-3" />
                            <span>{item.tag}</span>
                          </span>
                          <span className="flex h-7 w-7 items-center justify-center rounded-full border border-white/22 bg-black/45 text-white backdrop-blur-md transition-all group-hover:border-white group-hover:bg-white group-hover:text-[#111110]">
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </span>
                        </div>

                        <div className="relative z-10">
                          <div className="text-[16.5px] font-semibold tracking-tight text-white">{item.title}</div>
                          <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-white/75">{item.subtitle}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Section 2: Edge-to-Edge Widescreen Cinema Project Gallery */}
            <section>
              <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div>
                    <div className="eyebrow-label">RECENT PRODUCTIONS</div>
                    <h2 className="mt-0.5 text-[20px] font-semibold tracking-tight text-[var(--text)]">最近项目</h2>
                  </div>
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

                <div className="flex items-center gap-2">
                  <div className="relative hidden sm:block">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="搜索项目或剧情关键词…"
                      className="w-[210px] rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] py-1.5 pl-8.5 pr-3.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('/wall')}
                    className="hidden items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] lg:flex"
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    <span>副屏监看大屏</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStart()}
                    className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>新建项目</span>
                  </button>
                </div>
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
                        className="group relative aspect-[16/9.2] cursor-pointer overflow-hidden rounded-[22px] bg-[var(--preview)] text-left shadow-[var(--shadow-card)] ring-1 ring-black/10 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[var(--shadow-card-hover)] dark:ring-white/10"
                      >
                        <MediaPreview
                          src={proj.cover_url}
                          alt={proj.title}
                          className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-[1.05]"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/88 via-black/18 to-black/14 transition-opacity group-hover:from-black/94" />

                        {/* Top Status & Quick Mode Jump Pills */}
                        <div className="absolute inset-x-3.5 top-3.5 flex items-center justify-between gap-2">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium backdrop-blur-md ${
                              completed
                                ? 'bg-emerald-500/28 text-emerald-100'
                                : 'bg-black/52 text-white/92'
                            }`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${completed ? 'bg-emerald-400' : 'bg-white/85'}`} />
                            <span>{completed ? '已完成' : '制作中'}</span>
                          </span>
                          <div className="flex items-center gap-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleOpenProject(proj.id, 'assisted');
                              }}
                              className="rounded-full bg-black/68 px-2.5 py-1 text-[10.5px] font-medium text-white backdrop-blur-md transition hover:bg-white hover:text-[#111110]"
                            >
                              导演
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleOpenProject(proj.id, 'manual');
                              }}
                              className="rounded-full bg-black/68 px-2.5 py-1 text-[10.5px] font-medium text-white backdrop-blur-md transition hover:bg-white hover:text-[#111110]"
                            >
                              精剪
                            </button>
                          </div>
                        </div>

                        {/* Bottom Editorial Caption */}
                        <div className="absolute inset-x-0 bottom-0 flex items-end justify-between p-4">
                          <div className="min-w-0 pr-2">
                            <div className="truncate text-[16px] font-semibold tracking-tight text-white">{proj.title}</div>
                            <div className="mt-1 flex items-center gap-2 text-[11.5px] text-white/72">
                              <span>{shotCount > 0 ? `${shotCount} 个镜头` : '空白工程'}</span>
                              <span>·</span>
                              <span className="timecode">{String(proj.settings?.aspect || '16:9')}</span>
                              <span>·</span>
                              <span>{proj.updated_at || '刚刚编辑'}</span>
                            </div>
                          </div>
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/18 bg-white/14 text-white backdrop-blur-md transition-all group-hover:border-white group-hover:bg-white group-hover:text-[#141413]">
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
      </div>
    </AppShell>
  );
};

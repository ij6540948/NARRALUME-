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
  Mic,
  Monitor,
  Paperclip,
  Play,
  Plus,
  Radar,
  Scissors,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  SplitSquareHorizontal,
  UserSquare2,
  Wand2,
  X,
} from 'lucide-react';

import { AmbientCinemaBackdrop } from '@/components/AmbientCinemaBackdrop';
import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { formatFriendlyAssetName } from '@/components/VisualAssetPicker';
import { VoiceDictationButton } from '@/components/VoiceDictationButton';
import { formatApiError, narralumeApi } from '@/lib/api';
import { tUi } from '@/lib/i18n';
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
  bestFor: string;
  intentChip: string;
  image: string;
}> = [
  {
    mode: 'guided',
    tag: '01 · 新手首选',
    title: '引导制作',
    short: '引导制作',
    subtitle: '从想法、剧本、分镜到成片 5 步手把手带你完成',
    bestFor: '适合第一次用、只有模糊想法，不想研究参数与剪辑时',
    intentChip: '我从零开始，希望系统一步步带我做完',
    image: '/studio-art/mode-guided.jpg',
  },
  {
    mode: 'assisted',
    tag: '02 · 人机共创',
    title: 'AI 辅助导演',
    short: 'AI 辅助导演',
    subtitle: '边聊边拍，多版对比、换装微调与差异预览回滚',
    bestFor: '适合已有画面想法，想边口述边把控每镜构图与表演',
    intentChip: '我有想法，想和 AI 导演边聊边微调每镜',
    image: '/studio-art/mode-assisted.jpg',
  },
  {
    mode: 'manual',
    tag: '03 · 精细掌控',
    title: '专业多轨精剪',
    short: '专业多轨精剪',
    subtitle: '六轨时间线、LUT 调色、关键帧、配音字幕与 AI 单镜精修',
    bestFor: '适合已有本地视频/音频素材，或需要逐帧精剪调色混音',
    intentChip: '我已有素材，或想自己精细剪辑与调色混音',
    image: '/studio-art/mode-manual.jpg',
  },
  {
    mode: 'auto',
    tag: '04 · 规模量产',
    title: '全自动生产',
    short: '全自动生产',
    subtitle: '透明可视化流水线与批量变体，随时暂停人工接管',
    bestFor: '适合批量产出多版本 A/B 测试片、多语种出海与夜间排产',
    intentChip: '我给目标，希望 AI 自动批量排产并随时接管',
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

const SHORT_QUICK_TASK_TITLES: Record<string, string> = {
  'qt-image-outfit': '生图与局部改图',
  'qt-video-retake': '视频生成与精修',
  'qt-video-enhance': '4K 超分与补帧',
  'qt-voice-lipsync': '配音与口型同步',
  'qt-camera-3d': '3D 导演运镜',
  'qt-character-pack': '角色锁脸参考包',
  'qt-viral-localize': '爆款拆解与出海',
  'qt-pro-timeline': '多轨精剪与导出',
  'qt-publish-monitor': '全网播放量监察',
};

type StudioPillarId = 'workspaces' | 'creation' | 'global' | 'cluster';

function formatShortUpdatedAt(raw?: string): string {
  if (!raw) return '刚刚编辑';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw.slice(0, 16).replace('T', ' ');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const {
    projects,
    activeProjectId,
    createProjectFromPrompt,
    cloneStarterRecipe,
    selectProject,
    openStudioDrawer,
    openCopilot,
    uxMap,
    liveAvailability,
    locale,
    setToast,
    bootstrapping,
    backendOnline,
    videoWorkersOnline,
  } = useStudioStore();
  const [heroIdx, setHeroIdx] = useState(0);
  const [activePillar, setActivePillar] = useState<StudioPillarId>('workspaces');
  const [prompt, setPrompt] = useState('');
  const [selectedMode, setSelectedMode] = useState<CreationMode>('guided');
  const [aspect, setAspect] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [durationS, setDurationS] = useState<number>(60);
  const [pacing, setPacing] = useState<'cinematic' | 'short_drama' | 'commercial'>('cinematic');
  const [paramsOpen, setParamsOpen] = useState(false);
  const [refsOpen, setRefsOpen] = useState(false);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [vaultAssets, setVaultAssets] = useState<Array<{ id: string; name: string; mime: string; thumb?: string }>>([]);
  const [selectedVaultAssetId, setSelectedVaultAssetId] = useState<string | null>(null);
  const [refPacks, setRefPacks] = useState<RefPackBrief[]>([]);
  const [attachedFramePreview, setAttachedFramePreview] = useState<string | null>(null);
  const [attachedFrameName, setAttachedFrameName] = useState<string>('');
  const [attachedFrameFile, setAttachedFrameFile] = useState<File | null>(null);
  const [attachedMediaKind, setAttachedMediaKind] = useState<'image' | 'video' | 'audio' | null>(null);
  const [uploadingAttached, setUploadingAttached] = useState(false);
  const [cloningRecipeId, setCloningRecipeId] = useState<string | null>(null);
  const [projectFilter, setProjectFilter] = useState<'all' | 'in_progress' | 'completed'>('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [optimizingPrompt, setOptimizingPrompt] = useState(false);
  const [promptBeforeOptimize, setPromptBeforeOptimize] = useState<string | null>(null);
  const scriptInputRef = useRef<HTMLInputElement | null>(null);
  const frameInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);

  // Calibrated slow showreel crossfade across 3 bespoke anamorphic cinema stills
  useEffect(() => {
    const timer = window.setInterval(() => {
      setHeroIdx((prev) => (prev + 1) % HERO_REELS.length);
    }, 9500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!paramsOpen && !refsOpen && !assetsOpen) return;
    const closeAll = () => {
      setParamsOpen(false);
      setRefsOpen(false);
      setAssetsOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAll();
    };
    const onDown = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) closeAll();
    };
    window.addEventListener('keydown', onEsc);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('mousedown', onDown);
    };
  }, [paramsOpen, refsOpen, assetsOpen]);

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
    narralumeApi
      .listAssets()
      .then((res) => {
        const items = (res.items || []) as Array<Record<string, unknown>>;
        setVaultAssets(
          items
            .filter((a) => Boolean(a.content_url))
            .slice(0, 12)
            .map((a) => ({
              id: String(a.id || ''),
              name: formatFriendlyAssetName({ original_name: String(a.original_name || ''), mime: String(a.mime || ''), id: String(a.id || '') }),
              mime: String(a.mime || ''),
              thumb: typeof a.thumb_url === 'string' ? a.thumb_url : typeof a.content_url === 'string' && String(a.mime || '').startsWith('image/') ? a.content_url : undefined,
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

  const openGlobalStudio = (tab: 'image' | 'video' | 'audio' | 'camera', ctx?: { assetId?: string; previewUrl?: string; prompt?: string; subMode?: string }) => {
    openStudioDrawer(tab, ctx || (prompt.trim() ? { prompt: prompt.trim() } : null));
  };
  const targetPid = activeProjectId || projects[0]?.id || 'workspace-default';

  const ensureAttachedAssetId = async (): Promise<string | undefined> => {
    if (selectedVaultAssetId) return selectedVaultAssetId;
    if (!attachedFrameFile) return undefined;
    if (!backendOnline) {
      setToast('主控端未连接，启动主控服务后即可自动上传本地素材');
      return undefined;
    }
    setUploadingAttached(true);
    try {
      const targetProjectId = activeProjectId || projects[0]?.id || undefined;
      const uploaded = await narralumeApi.uploadAssetFile(attachedFrameFile, targetProjectId);
      const newId = uploaded?.id ? String(uploaded.id) : undefined;
      if (newId) {
        setSelectedVaultAssetId(newId);
        return newId;
      }
      return undefined;
    } catch (err) {
      setToast(`本地素材上传失败：${formatApiError(err)}`, 'error');
      return undefined;
    } finally {
      setUploadingAttached(false);
    }
  };

  const openStudioWithAttached = async (
    tab: 'image' | 'video' | 'audio' | 'camera',
    extra?: { subMode?: string },
  ) => {
    if (uploadingAttached) return;
    let assetId = selectedVaultAssetId || undefined;
    if (!assetId && attachedFrameFile) {
      assetId = await ensureAttachedAssetId();
      if (!assetId) return;
    }
    openGlobalStudio(tab, {
      assetId,
      previewUrl: assetId ? `/api/v1/assets/${assetId}/content` : attachedFramePreview || undefined,
      prompt: prompt.trim() || undefined,
      ...extra,
    });
  };

  const openBreakdownWithAttached = async () => {
    if (uploadingAttached) return;
    let assetId = selectedVaultAssetId || undefined;
    if (!assetId && attachedFrameFile) {
      assetId = await ensureAttachedAssetId();
      if (!assetId) return;
    }
    navigate(`/viral?view=breakdown${assetId ? `&assetId=${encodeURIComponent(assetId)}` : ''}`);
  };

  const openFullAtlas = () => {
    window.dispatchEvent(new CustomEvent('narralume:open-atlas'));
  };

  const handleCloneRecipe = async (recipeId: string, recMode?: CreationMode) => {
    if (cloningRecipeId) return;
    setCloningRecipeId(recipeId);
    try {
      const created = await cloneStarterRecipe(recipeId, recMode);
      navigate(`/projects/${created.id}/${recMode || created.active_mode || 'guided'}`);
    } catch (err) {
      setToast(`复制教学样板失败：${formatApiError(err)}`, 'error');
    } finally {
      setCloningRecipeId(null);
    }
  };

  const handleStart = async (overrideMode?: CreationMode) => {
    if (busy) return;
    const targetMode = overrideMode || selectedMode;
    setBusy(true);
    try {
      const basePrompt = prompt.trim() || '我的新电影感短片工程';
      const pacingHint = pacing === 'short_drama' ? '（强钩子短剧节奏）' : pacing === 'commercial' ? '（商业广告质感）' : '';
      const proj = await createProjectFromPrompt(`${basePrompt}${pacingHint}`, targetMode, {
        aspect,
        duration_seconds: durationS,
      });
      if (selectedVaultAssetId && backendOnline) {
        try {
          await narralumeApi.setProjectCover(proj.id, selectedVaultAssetId);
        } catch (coverErr) {
          setToast(`项目已创建，但设置封面失败：${formatApiError(coverErr)}`, 'warning');
        }
        if (attachedMediaKind === 'video') {
          useStudioStore.getState().appendClipToTrack(proj.id, 'V1', {
            asset_id: selectedVaultAssetId,
            label: attachedFrameName || '上传视频',
            duration_frames: 120,
            preview_url: `/api/v1/assets/${selectedVaultAssetId}/content`,
          });
        }
      } else if (attachedFrameFile && backendOnline) {
        try {
          const uploaded = await narralumeApi.uploadAssetFile(attachedFrameFile, proj.id);
          if (uploaded?.id) {
            const uploadedId = String(uploaded.id);
            setSelectedVaultAssetId(uploadedId);
            try {
              await narralumeApi.setProjectCover(proj.id, uploadedId);
            } catch (coverErr) {
              setToast(`参考文件已上传，但设为项目封面失败：${formatApiError(coverErr)}`, 'warning');
            }
            if (attachedMediaKind === 'video') {
              useStudioStore.getState().appendClipToTrack(proj.id, 'V1', {
                asset_id: uploadedId,
                label: attachedFrameName || '上传视频',
                duration_frames: 120,
                preview_url: `/api/v1/assets/${uploadedId}/content`,
              });
            }
          } else {
            setToast('项目已创建，但参考文件未能完成入库，请在工作台素材库重试上传', 'warning');
          }
        } catch (uploadErr) {
          setToast(`项目已创建，但参考文件上传失败：${formatApiError(uploadErr)}`, 'warning');
        }
      }
      navigate(`/projects/${proj.id}/${targetMode}`);
    } catch (err) {
      setToast(`创建项目失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleScriptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const baseTitle = file.name.replace(/\.[^.]+$/, '') || '导入剧本';
    const isBinaryDoc = /\.(docx|pdf|fdx|epub)$/i.test(file.name);
    setBusy(true);
    try {
      if (backendOnline) {
        const createdSeries = await narralumeApi.createSeries({
          title: baseTitle,
          logline: `从文档《${file.name}》完整导入`,
          genre: pacing === 'short_drama' ? 'short_drama' : 'drama',
        });
        const seriesId = String(createdSeries.id || '');
        if (!seriesId) {
          throw new Error('创建剧集系列失败');
        }
        const fd = new FormData();
        fd.append('file', file);
        fd.append('create_episode_projects', 'true');
        fd.append('preserve_original_verbatim', 'true');
        const ingested = await narralumeApi.ingestSeriesScript(seriesId, fd);
        const createdEps = Array.isArray(ingested.episodes_created_or_updated)
          ? (ingested.episodes_created_or_updated as Array<Record<string, unknown>>)
          : [];
        const epCount = Number(ingested.episode_count || createdEps.length || 0);
        const firstProjectId = createdEps[0]?.project_id ? String(createdEps[0].project_id) : '';
        await useStudioStore.getState().bootstrap();
        if (firstProjectId) {
          await selectProject(firstProjectId);
          setToast(`已通过文档解析引擎完整导入《${file.name}》（共 ${Math.max(1, epCount)} 集），直接进入剧本工作台`);
          navigate(`/projects/${firstProjectId}/${epCount > 1 ? 'auto' : 'guided'}`);
        } else {
          setToast(`已完整解析《${file.name}》（${epCount} 集）`);
        }
      } else {
        if (isBinaryDoc) {
          setToast('主控端离线时无法解析 Word/PDF/FDX/EPUB 文档，请启动主控服务后再导入');
          return;
        }
        const text = (await file.text()).trim();
        if (!text) {
          setToast('导入剧本文本为空');
          return;
        }
        const blocks = text
          .split(/\r?\n\s*\r?\n+/)
          .map((b) => b.trim())
          .filter(Boolean);
        const parsedScenes = (blocks.length >= 2 ? blocks : text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)).map((chunk, i) => ({
          scene_id: `sc-${String(i + 1).padStart(2, '0')}`,
          title: `第 ${i + 1} 场 · ${chunk.split(/\r?\n/)[0]}`,
          summary: chunk,
        }));
        setPrompt(text);
        setToast(`离线预览模式已完整载入剧本《${file.name}》（共 ${parsedScenes.length} 个完整场次）`);
      }
    } catch (err) {
      setToast(`剧本导入失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleFrameFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const localUrl = URL.createObjectURL(file);
    const kind: 'image' | 'video' | 'audio' = file.type.startsWith('video/')
      ? 'video'
      : file.type.startsWith('audio/')
        ? 'audio'
        : 'image';
    setAttachedFramePreview(localUrl);
    setAttachedFrameName(file.name);
    setAttachedFrameFile(file);
    setAttachedMediaKind(kind);
    setSelectedVaultAssetId(null);
    setToast(
      kind === 'video'
        ? `已载入视频《${file.name}》，可直接进多轨剪辑、逐镜拆解或局部精修`
        : kind === 'audio'
          ? `已载入音频《${file.name}》，可直接转字幕、降噪或驱动口型同步`
          : `已载入参考图《${file.name}》，可直接图生视频、局部改图换装或立项`,
    );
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
        run: () => navigate('/viral?view=radar'),
      },
      {
        tag: 'BREAKDOWN',
        title: '双片逐镜拉片拆解',
        subtitle: '拆解黄金 3 秒钩子、镜头节奏与视听公式，快速复刻爆款结构',
        icon: SplitSquareHorizontal,
        image: '/studio-art/mode-manual.jpg',
        run: () => navigate('/viral?view=breakdown'),
      },
      {
        tag: 'GLOBAL SCALE',
        title: '跨市场多语批量量产',
        subtitle: '本土化剧本改写与共享镜头母版，低成本多国多语同步分发',
        icon: Globe2,
        image: '/studio-art/mode-auto.jpg',
        run: () => navigate('/viral?view=adapt'),
      },
      {
        tag: 'LIVE MONITOR',
        title: '全网浏览量监察与副屏大屏',
        subtitle: '监测 YouTube / 抖音 / TikTok 播放增速与完播率，支持独立副屏',
        icon: Activity,
        image: '/studio-art/hero-cinema-stage-2.jpg',
        run: () => navigate('/viral?view=monitor'),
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
        <section className="relative flex min-h-[78vh] w-full flex-col justify-between overflow-x-clip bg-[#0A0A09] pt-[66px] sm:min-h-[82vh]">
          {/* Crossfading 3-Reel Anamorphic Cinema Stills with Slow Ken Burns Breath (clipped inside own wrapper so composer popovers NEVER clip!) */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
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
          </div>

          {/* Top Quiet Cinema Telemetry Whisper Bar (Clickable to inspect live local capability readiness) */}
          <div className="relative z-10 mx-auto flex w-full max-w-[1440px] items-center justify-between gap-4 px-5 pt-3 md:px-10 2xl:max-w-[1720px]">
            <button
              type="button"
              onClick={() => openCopilot('')}
              title="点击查看本机实时可用能力、GPU 算力与 AI 引导助手"
              className="inline-flex items-center gap-2 rounded-full border border-white/14 bg-black/38 px-3 py-1 text-[11px] font-medium tracking-wide text-white/88 backdrop-blur-md transition hover:border-white/35 hover:bg-black/55"
            >
              <span
                title={
                  backendOnline && videoWorkersOnline > 0
                    ? `叙光主控与 ${videoWorkersOnline} 台本地算力机已在线就绪`
                    : backendOnline
                      ? '叙光主控服务已在线（未连入视频算力机时仍可编剧、分镜、剪辑与配音）'
                      : '当前处于本地预览模式，启动主控服务后解锁全部算力能力'
                }
                className={`h-1.5 w-1.5 rounded-full ${
                  backendOnline && videoWorkersOnline > 0
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                    : backendOnline
                      ? 'bg-sky-300'
                      : 'bg-white/55'
                }`}
              />
              <span>
                {bootstrapping
                  ? '正在连接叙光引擎…'
                  : backendOnline
                    ? videoWorkersOnline > 0
                      ? `叙光引擎在线 · ${videoWorkersOnline} 台 GPU 算力就绪 · 点击查看全部能力`
                      : '叙光主控服务在线 · 点击查看可用能力'
                    : '本地创作预览'}
              </span>
            </button>

            <div className="hidden items-center gap-1.5 text-[11px] tracking-[0.16em] text-white/62 uppercase sm:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--cinema-mark)]" />
              <span>{activeReel.meta}</span>
            </div>
          </div>

          {/* Center-Lower Editorial Cinema Headline + Iconic Floating Darkroom Glass Composer */}
          <div className="relative z-30 mx-auto flex w-full max-w-[960px] flex-1 flex-col items-center justify-center px-4 pb-6 pt-8 md:px-8 xl:max-w-[1080px] 2xl:max-w-[1180px]">
            <div className="mb-7 text-center">
              <h1 className="text-[32px] font-semibold tracking-tight text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.55)] sm:text-[42px] md:text-[50px]">
                {tUi(locale, 'hero_headline')}
              </h1>
              <p className="mx-auto mt-3 max-w-[600px] text-[13.5px] tracking-wide text-white/76 md:text-[14.5px]">
                {tUi(locale, 'hero_subtitle')}
              </p>
            </div>

            {/* Iconic Floating Darkroom Glass Director Composer */}
            <div ref={composerRef} className="relative z-30 w-full rounded-[24px] border border-white/20 bg-[#0E0E0D]/80 p-3.5 text-white shadow-[0_32px_90px_-14px_rgba(0,0,0,0.92)] backdrop-blur-2xl transition-all focus-within:border-white/44 focus-within:bg-[#0E0E0D]/90">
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
                        {tUi(locale, `mode_${opt.mode}`)}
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
                  {attachedFramePreview || selectedVaultAssetId ? (
                    <>
                      {attachedMediaKind === 'image' && attachedFramePreview ? (
                        <img src={attachedFramePreview} alt={attachedFrameName} className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5 text-center text-white/85">
                          <Film className="h-4 w-4 text-white/90" />
                          <span className="line-clamp-1 text-[10px]">
                            {attachedMediaKind === 'audio' ? '已选音频' : '已选视频'}
                          </span>
                        </div>
                      )}
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          setAttachedFramePreview(null);
                          setAttachedFrameName('');
                          setAttachedFrameFile(null);
                          setSelectedVaultAssetId(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.stopPropagation();
                            setAttachedFramePreview(null);
                            setAttachedFrameName('');
                            setAttachedFrameFile(null);
                            setSelectedVaultAssetId(null);
                          }
                        }}
                        title="移除参考素材"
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
                  accept="image/*,video/*,audio/*"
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
                  placeholder={tUi(locale, 'composer_placeholder')}
                  className="composer-input min-h-[70px] flex-1 resize-none bg-transparent py-0.5 text-[15px] leading-relaxed text-white placeholder:text-white/44"
                />
              </div>

              {/* Smart Media-Attached Contextual Bar (Zero Dead-End Upload!) */}
              {(attachedFramePreview || selectedVaultAssetId) && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-xl border border-white/14 bg-white/[0.06] px-3 py-1.5 text-[11px] text-white/85">
                  <span className="text-white/60">
                    {uploadingAttached ? `正在上传《${attachedFrameName || '素材'}》…` : `已载入《${attachedFrameName || '素材'}》· 你可以直接：`}
                  </span>
                  {attachedMediaKind === 'video' ? (
                    <>
                      <button type="button" disabled={uploadingAttached || busy} onClick={() => void handleStart('manual')} className="rounded-full bg-white/16 px-2.5 py-0.5 hover:bg-white/28 disabled:opacity-50">
                        直接进多轨精剪
                      </button>
                      <button
                        type="button"
                        data-testid="home-attached-video-enhance-btn"
                        disabled={uploadingAttached}
                        onClick={() => void openStudioWithAttached('video', { subMode: 'video_enhance' })}
                        className="rounded-full bg-white/16 px-2.5 py-0.5 hover:bg-white/28 disabled:opacity-50"
                      >
                        4K 超分 / 60fps 补帧
                      </button>
                      <button type="button" disabled={uploadingAttached} onClick={() => void openStudioWithAttached('video', { subMode: 'video_edit' })} className="rounded-full bg-white/16 px-2.5 py-0.5 hover:bg-white/28 disabled:opacity-50">
                        视频局部去物/精修
                      </button>
                      <button type="button" disabled={uploadingAttached} onClick={() => void openBreakdownWithAttached()} className="rounded-full bg-white/16 px-2.5 py-0.5 hover:bg-white/28 disabled:opacity-50">
                        爆款逐镜拆解
                      </button>
                    </>
                  ) : attachedMediaKind === 'audio' ? (
                    <>
                      <button type="button" disabled={uploadingAttached} onClick={() => void openStudioWithAttached('audio', { subMode: 'audio_clean' })} className="rounded-full bg-white/16 px-2.5 py-0.5 hover:bg-white/28 disabled:opacity-50">
                        自动转字幕 / 降噪
                      </button>
                      <button type="button" disabled={uploadingAttached} onClick={() => void openStudioWithAttached('audio', { subMode: 'audio_lipsync' })} className="rounded-full bg-white/16 px-2.5 py-0.5 hover:bg-white/28 disabled:opacity-50">
                        驱动人物口型同步
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" disabled={uploadingAttached} onClick={() => void openStudioWithAttached('video')} className="rounded-full bg-white/16 px-2.5 py-0.5 hover:bg-white/28 disabled:opacity-50">
                        直接图生视频
                      </button>
                      <button type="button" disabled={uploadingAttached} onClick={() => void openStudioWithAttached('image', { subMode: 'image_edit' })} className="rounded-full bg-white/16 px-2.5 py-0.5 hover:bg-white/28 disabled:opacity-50">
                        局部改图 / 换装
                      </button>
                    </>
                  )}
                </div>
              )}

              {/* Bottom Whisper Controls + Consolidated Visual Spec Pill + Primary CTA */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 border-t border-white/10 pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-white/76">
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setRefsOpen((v) => !v);
                        setAssetsOpen(false);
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
                      <div className="absolute left-0 top-full z-50 mt-2 w-[264px] rounded-2xl border border-white/16 bg-[#171716]/98 p-3 text-left text-white shadow-2xl backdrop-blur-xl">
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
                    )}
                  </div>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setAssetsOpen((v) => !v);
                        setRefsOpen(false);
                        setParamsOpen(false);
                      }}
                      className={`relative z-40 flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 transition ${
                        assetsOpen ? 'bg-white/18 text-white' : 'hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <Paperclip className="h-3.5 w-3.5" />
                      <span>选用素材</span>
                    </button>
                    {assetsOpen && (
                      <div className="absolute left-0 top-full z-50 mt-2 w-[290px] rounded-2xl border border-white/16 bg-[#171716]/98 p-3 text-left text-white shadow-2xl backdrop-blur-xl">
                          <div className="mb-2 flex items-center justify-between text-[11.5px] font-semibold text-white/85">
                            <span>从素材库直接引用（不离开当前输入）</span>
                            <button
                              type="button"
                              onClick={() => {
                                setAssetsOpen(false);
                                navigate('/media?tab=assets');
                              }}
                              className="text-[11px] font-normal text-white/65 hover:text-white"
                            >
                              素材库 →
                            </button>
                          </div>
                          {vaultAssets.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                setAssetsOpen(false);
                                frameInputRef.current?.click();
                              }}
                              className="w-full rounded-xl border border-dashed border-white/20 px-3 py-3 text-center text-[11.5px] text-white/70 hover:border-white/40 hover:text-white"
                            >
                              暂无已入库素材 · 点击立刻从本地上传图片/视频/音频
                            </button>
                          ) : (
                            <div className="max-h-48 space-y-1 overflow-y-auto">
                              {vaultAssets.map((a) => (
                                <button
                                  key={a.id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedVaultAssetId(a.id);
                                    setAttachedFrameName(a.name);
                                    setAttachedFramePreview(a.thumb || null);
                                    setAttachedFrameFile(null);
                                    setAttachedMediaKind(a.mime.startsWith('video/') ? 'video' : a.mime.startsWith('audio/') ? 'audio' : 'image');
                                    setAssetsOpen(false);
                                    setToast(`已绑定素材《${a.name}》到当前创作台`);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[12px] text-white/85 hover:bg-white/12"
                                >
                                  {a.thumb ? (
                                    <img src={a.thumb} alt={a.name} className="h-7 w-10 rounded object-cover" />
                                  ) : (
                                    <span className="flex h-7 w-10 items-center justify-center rounded bg-white/10 text-[10px]">
                                      {a.mime.startsWith('video/') ? '视频' : a.mime.startsWith('audio/') ? '音频' : '素材'}
                                    </span>
                                  )}
                                  <span className="min-w-0 flex-1 truncate">{a.name}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                    )}
                  </div>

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
                    accept=".txt,.md,.srt,.json,.docx,.pdf,.fountain,.fdx,.epub"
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
                        setAssetsOpen(false);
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
                      <div
                        data-testid="home-params-popover"
                        className="absolute right-0 top-full z-50 mt-2 w-[min(360px,calc(100vw-32px))] space-y-3.5 rounded-2xl border border-white/16 bg-[#161615]/98 p-4 text-left text-white shadow-2xl backdrop-blur-2xl"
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
                    )}
                  </div>

                  <button
                    type="button"
                    data-testid="home-optimize-prompt-btn"
                    disabled={optimizingPrompt || busy}
                    title={prompt.trim() ? '由「提示词精修师」按电影语言扩写与润色当前创意提示词' : '请先输入简短想法或剧情梗概，再点击 AI 优化提示词'}
                    onClick={async () => {
                      const raw = prompt.trim();
                      if (!raw) {
                        setToast('请先输入一句简单想法，再使用 AI 优化提示词', 'warning');
                        return;
                      }
                      if (!backendOnline) {
                        setToast('主控端离线，暂无法调用 AI 提示词优化器', 'warning');
                        return;
                      }
                      setOptimizingPrompt(true);
                      try {
                        const res = await narralumeApi.workstationAssistAgent({
                          role: 'prompt_engineer',
                          station: 'home_composer',
                          prompt: `请把下面这句创作想法润色成更具体、有画面感与节奏张力的影视创作提示词（画幅 ${aspect}、目标时长 ${durationS} 秒、节奏 ${pacing}）：\n${raw}`,
                          context: { aspect, duration_seconds: durationS, pacing },
                        });
                        const sd = (res.structured_data || {}) as Record<string, unknown>;
                        const candidate =
                          (typeof sd.optimized_prompt === 'string' && sd.optimized_prompt.trim()) ||
                          (res.suggestions && res.suggestions[0]) ||
                          res.summary ||
                          '';
                        if (candidate) {
                          setPromptBeforeOptimize(raw);
                          setPrompt(candidate);
                          setToast(
                            res.mode === 'live_llm'
                              ? `已由【${res.agent_title} · ${res.model}】润色提示词`
                              : `已生成基础优化提示词（未接在线 AI · 可随时点「撤回原文」或到设置接入三方订阅）`,
                            res.mode === 'live_llm' ? 'success' : 'info',
                          );
                        }
                      } catch (err) {
                        setToast(`AI 优化提示词失败：${formatApiError(err)}`, 'error');
                      } finally {
                        setOptimizingPrompt(false);
                      }
                    }}
                    className="flex items-center gap-1 whitespace-nowrap rounded-full border border-white/18 bg-white/[0.08] px-3 py-1.5 text-[12px] font-medium text-white/90 transition hover:bg-white/[0.16] disabled:opacity-50"
                  >
                    <Sparkles className={`h-3.5 w-3.5 ${optimizingPrompt ? 'animate-spin' : ''}`} />
                    <span>{optimizingPrompt ? '润色中…' : 'AI 优化提示词'}</span>
                  </button>

                  {promptBeforeOptimize && (
                    <button
                      type="button"
                      data-testid="home-undo-optimize-btn"
                      onClick={() => {
                        setPrompt(promptBeforeOptimize);
                        setPromptBeforeOptimize(null);
                        setToast('已恢复优化前的原始提示词', 'info');
                      }}
                      className="whitespace-nowrap rounded-full border border-white/14 bg-white/[0.05] px-2.5 py-1.5 text-[11.5px] text-white/75 transition hover:bg-white/[0.12] hover:text-white"
                    >
                      撤回原文
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="home-start-button"
                    disabled={busy}
                    onClick={() => handleStart()}
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-5 py-1.5 text-[13px] font-semibold text-[#111110] shadow-lg transition hover:bg-[#EFECE5] active:scale-[0.98] disabled:opacity-60"
                  >
                    <span>{busy ? (locale === 'en' ? 'Creating…' : '正在创建…') : tUi(locale, 'start_create')}</span>
                    <ArrowUp className="h-3.5 w-3.5 stroke-[2.4]" />
                  </button>
                </div>
              </div>
            </div>
            {/* Above-the-Fold Active Film Quick-Resume Strip (Audit §3.1: instant return to ongoing production on 1080p/2K/4K) */}
            {projects.length > 0 && !projects[0].id.startsWith('blank-') && (
              <div
                data-testid="home-continue-strip"
                className="relative z-10 mt-4 flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/14 bg-black/48 px-4 py-2.5 text-white backdrop-blur-xl"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="h-10 w-16 shrink-0 overflow-hidden rounded-lg border border-white/15 bg-[#121211]">
                    <MediaPreview compact src={projects[0].cover_url || projects[0].shots?.[0]?.preview_url} alt={projects[0].title} className="h-full w-full object-cover" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-white/14 px-2 py-0.5 text-[10px] font-medium text-white/85">{tUi(locale, 'continue_editing')}</span>
                      <span className="truncate text-[13px] font-semibold text-white">{projects[0].title}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-white/60">
                      {(projects[0].shots || []).length} 个分镜 · {projects[0].settings?.aspect || '16:9'} · 同一工程四模式随时切换
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                  {(
                    [
                      ['guided', tUi(locale, 'mode_guided')],
                      ['assisted', tUi(locale, 'mode_assisted')],
                      ['manual', tUi(locale, 'mode_manual')],
                      ['auto', tUi(locale, 'mode_auto')],
                    ] as const
                  ).map(([slug, lbl]) => (
                    <button
                      key={slug}
                      type="button"
                      onClick={() => {
                        void selectProject(projects[0].id);
                        navigate(`/projects/${projects[0].id}/${slug}`);
                      }}
                      className={`rounded-full px-3 py-1 font-medium transition ${
                        (projects[0].active_mode || 'guided') === slug
                          ? 'bg-white text-[#111110]'
                          : 'border border-white/16 bg-white/[0.06] text-white/85 hover:border-white/40 hover:bg-white/15'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Cinema Footer Whisper Bar: Interactive Reel Switcher (Left) + Airy Direct Creation Triggers (Right) */}
          <div className="relative z-10 mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-3 px-5 pb-6 md:px-10 2xl:max-w-[1720px]">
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
                onClick={() => openGlobalStudio('audio')}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/14 bg-black/36 px-3.5 py-1.5 text-white/85 backdrop-blur-md transition hover:border-white/38 hover:bg-white/14 hover:text-white"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>配音·克隆·口型</span>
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
                onClick={() => openCopilot('')}
                className="hidden items-center gap-1.5 rounded-full border border-white/14 bg-black/36 px-3.5 py-1.5 text-white/85 backdrop-blur-md transition hover:border-white/38 hover:bg-white/14 hover:text-white md:inline-flex"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>AI 引导助手</span>
              </button>
              <button
                type="button"
                onClick={openFullAtlas}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/24 bg-white/12 px-3.5 py-1.5 font-medium text-white backdrop-blur-md transition hover:bg-white/22"
              >
                <Grip className="h-3.5 w-3.5" />
                <span>全部工坊</span>
              </button>
            </div>
          </div>
        </section>

        {/* ========================================================================
            GALLERY BELOW THE FOLD — LIVING ARCHITECTURAL SHADOW-PLAY BACKDROP
           ======================================================================== */}
        <div className="relative overflow-hidden">
          <AmbientCinemaBackdrop variant="hero" />

          <div className="relative z-10 mx-auto max-w-[1440px] px-5 pb-20 pt-12 md:px-10 2xl:max-w-[1720px]">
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
                <div className="space-y-4">
                  {/* 3-Second Plain-Language Mode Recommender Bar */}
                  <div
                    data-testid="home-mode-recommender"
                    className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)]/80 px-4 py-2.5 text-[12px]"
                  >
                    <span className="font-semibold text-[var(--text)]">不知道选哪种模式？按你的想法一键匹配：</span>
                    {MODE_OPTIONS.map((opt) => (
                      <button
                        key={`intent-${opt.mode}`}
                        type="button"
                        onClick={() => {
                          setSelectedMode(opt.mode);
                          setToast(`已为你推荐「${opt.title}」：${opt.bestFor}`);
                        }}
                        className={`rounded-full border px-3 py-1 transition ${
                          selectedMode === opt.mode
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)] font-medium'
                            : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                        }`}
                      >
                        {opt.intentChip}
                      </button>
                    ))}
                  </div>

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
                        className={`group relative flex aspect-[16/10.5] cursor-pointer flex-col justify-between overflow-hidden rounded-[22px] bg-[#0F0F0E] p-4 text-left shadow-[var(--shadow-card)] transition-all duration-300 hover:-translate-y-1 hover:shadow-[var(--shadow-card-hover)] ${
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
                          className="absolute inset-0 bg-gradient-to-t from-black/94 via-black/42 to-black/18 transition-opacity group-hover:from-black/96"
                        />

                        <div className="relative z-10 flex items-center justify-between gap-2">
                          <span className="timecode rounded-full border border-white/16 bg-black/48 px-2.5 py-0.5 text-[10px] font-medium tracking-wider text-white/85 backdrop-blur-md">
                            {card.tag}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleStart(card.mode);
                            }}
                            title={`以「${card.title}」新建并开始`}
                            className="inline-flex items-center gap-1 rounded-full border border-white/25 bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-md transition-all group-hover:border-white group-hover:bg-white group-hover:text-[#111110]"
                          >
                            <span>{tUi(locale, 'start_now')}</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        </div>

                        <div className="relative z-10">
                          <div className="flex items-center gap-2">
                            <span className="text-[16.5px] font-semibold tracking-tight text-white">{tUi(locale, `mode_${card.mode}`)}</span>
                            {active && (
                              <span className="rounded-full bg-white px-2 py-0.5 text-[9.5px] font-semibold text-[#111110]">
                                {tUi(locale, 'recommended_badge')}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-1 text-[12px] text-white/82">{card.subtitle}</p>
                          <p className="mt-0.5 line-clamp-1 text-[10.5px] text-white/60">{card.bestFor}</p>
                        </div>
                      </div>
                    );
                  })}
                  </div>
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

            {/* Section 1B: Standalone Single-Task Quick Launcher + Editable Starter Recipes */}
            <section className="mb-14 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1.45fr]">
              {/* Left: Standalone Quick-Task Strip (Zero-Project Friction) */}
              <div data-testid="home-standalone-tasks" className="surface-card flex flex-col justify-between p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="eyebrow-label">STANDALONE STUDIO TOOLS</div>
                      <h2 className="mt-0.5 text-[17px] font-semibold text-[var(--text)]">
                        只想做一件事？无需建完整工程
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => openCopilot('')}
                      className="rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      帮我找功能 →
                    </button>
                  </div>
                  <p className="mt-1 text-[12px] text-[var(--muted)]">
                    直达改图换装、视频去物超分、声音克隆与口型同步、爆款拆解或直接剪辑本地视频。
                  </p>
                  <div className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {(
                      (uxMap?.standalone_quick_tasks as Array<{
                        id: string;
                        title: string;
                        subtitle: string;
                        action_type: string;
                        drawer_tab?: 'image' | 'video' | 'audio' | 'camera';
                        drawer_sub_mode?: string;
                        route?: string;
                        mode?: CreationMode;
                        availability_key: string;
                      }> | undefined) || [
                        { id: 'qt-image-outfit', title: '生图与局部改图', subtitle: '涂抹重绘、服装换装、扩图超分', action_type: 'drawer', drawer_tab: 'image' as const, availability_key: 'image_generation' },
                        { id: 'qt-video-retake', title: '视频生成与精修', subtitle: '首尾帧、去物换字、动作迁移', action_type: 'drawer', drawer_tab: 'video' as const, availability_key: 'video_generation' },
                        { id: 'qt-video-enhance', title: '4K 超分与补帧', subtitle: '直传模糊/低帧率视频变高清流畅', action_type: 'drawer', drawer_tab: 'video' as const, drawer_sub_mode: 'video_enhance', availability_key: 'video_enhance' },
                        { id: 'qt-voice-lipsync', title: '配音与口型同步', subtitle: '情绪配音、克隆音色、口型与字幕', action_type: 'drawer', drawer_tab: 'audio' as const, availability_key: 'audio_studio' },
                        { id: 'qt-camera-3d', title: '3D 导演运镜', subtitle: '拖拽机位、推拉摇移环绕动态预演', action_type: 'drawer', drawer_tab: 'camera' as const, availability_key: 'always_ready' },
                        { id: 'qt-character-pack', title: '角色锁脸参考包', subtitle: '跨作品保持人物、服装与场景一致', action_type: 'route', route: '/media?tab=packs', availability_key: 'lora_or_ref_pack' },
                        { id: 'qt-viral-localize', title: '爆款拆解与出海', subtitle: '逐镜拉片、本土化改编、批量变体', action_type: 'route', route: '/viral?view=breakdown', availability_key: 'always_ready' },
                      ]
                    )
                      .slice(0, 8)
                      .map((qt) => {
                        const av = liveAvailability[qt.availability_key];
                        const isReady = av ? av.ready : true;
                        const displayTitle = SHORT_QUICK_TASK_TITLES[qt.id] || qt.title;
                        const dotTitle = av
                          ? `${isReady ? '当前就绪' : '需先配置或连接算力'}：${av.label}${av.detail ? `（${av.detail}）` : ''}`
                          : isReady
                            ? '当前功能已就绪，点击即可直接使用'
                            : '当前功能需先连接算力或完成相关配置';
                        return (
                          <button
                            key={qt.id}
                            type="button"
                            onClick={() => {
                              if (qt.action_type === 'drawer' && qt.drawer_tab) {
                                openGlobalStudio(qt.drawer_tab, qt.drawer_sub_mode ? { subMode: qt.drawer_sub_mode } : undefined);
                              } else if (qt.action_type === 'route' && qt.route) {
                                navigate(qt.route);
                              } else if (qt.action_type === 'mode' && qt.mode) {
                                void handleStart(qt.mode);
                              }
                            }}
                            title={`${displayTitle} · ${av?.detail || qt.subtitle}`}
                            className="group flex items-start justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3 text-left transition hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                                <span
                                  title={dotTitle}
                                  aria-label={dotTitle}
                                  className={`h-2 w-2 shrink-0 rounded-full ${isReady ? 'bg-[var(--success)]' : 'bg-[var(--muted-dim)]'}`}
                                />
                                <span className="truncate">{displayTitle}</span>
                              </div>
                              <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--muted)]">{qt.subtitle}</div>
                            </div>
                            <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted)] group-hover:text-[var(--text)]" />
                          </button>
                        );
                      })}
                  </div>

                  {/* Wave 4 Novice High-Frequency Single-Task Quick Tools Row */}
                  <div
                    data-testid="home-quick-tools-row"
                    className="mt-3.5 border-t border-[var(--border-subtle)] pt-3"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-semibold text-[var(--text)]">高频单点快用工具</span>
                      <span className="text-[10.5px] text-[var(--muted)]">一键直达 · 零参数门槛</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="home-quick-tool-rough-cut"
                        onClick={() => navigate(`/projects/${targetPid}/manual?tool=rough_cut`)}
                        title="自动剔除停顿气口与废镜头，快速拼出可继续精剪的粗剪时间线"
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/75 px-3 py-1 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                      >
                        <Scissors className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>智能粗剪</span>
                      </button>
                      <button
                        type="button"
                        data-testid="home-quick-tool-transcript"
                        onClick={() => navigate(`/projects/${targetPid}/manual?tool=transcript`)}
                        title="像改文档一样删掉多余台词，对应视频片段与字幕同步剪掉"
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/75 px-3 py-1 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                      >
                        <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>按文字剪视频</span>
                      </button>
                      <button
                        type="button"
                        data-testid="home-quick-tool-long-to-shorts"
                        onClick={() => navigate('/viral?view=shorts')}
                        title="把长视频或直播回放自动切成多条 9:16 竖屏高光短视频"
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/75 px-3 py-1 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                      >
                        <SplitSquareHorizontal className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>长视频切短</span>
                      </button>
                      <button
                        type="button"
                        data-testid="home-quick-tool-digital-human"
                        onClick={() => openGlobalStudio('video', { subMode: 'digital_human' })}
                        title="1 张授权正面照片 + 口播文案或音频，生成自然对口型数字人口播视频"
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/75 px-3 py-1 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                      >
                        <UserSquare2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>数字人口播</span>
                      </button>
                      <button
                        type="button"
                        data-testid="home-quick-tool-layer-decompose"
                        onClick={() => openGlobalStudio('image', { subMode: 'image_layers' })}
                        title="把一张图片拆成人物、主体、文字、背景等独立透明 PNG 图层并支持拖拽拼装"
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/75 px-3 py-1 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                      >
                        <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>图片拆图层</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right: Safe Editable Starter Scenario Recipes (Honest Templates, Zero Fake Media!) */}
              <div data-testid="home-starter-recipes" className="surface-card flex flex-col justify-between p-5">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="eyebrow-label">INTERACTIVE STARTER RECIPES</div>
                      <h2 className="mt-0.5 text-[17px] font-semibold text-[var(--text)]">
                        先看叙光能做成什么 · 复制可编辑教学样板亲手体验
                      </h2>
                    </div>
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[10.5px] text-[var(--muted)]">
                      安全复制 · 不覆盖原模板 · 绝不伪造已渲染成片
                    </span>
                  </div>
                  <div className="mt-3.5 grid grid-cols-1 gap-3 md:grid-cols-3">
                    {(
                      (uxMap?.starter_recipes as Array<{
                        id: string;
                        badge: string;
                        title: string;
                        summary: string;
                        recommended_mode: CreationMode;
                        demonstrates: string[];
                      }> | undefined) || [
                        {
                          id: 'recipe-short-drama',
                          badge: '新手样板 · 悬疑短剧',
                          title: '30 秒电影感悬疑短片（4 镜）',
                          summary: '含完整分场剧本、4 镜电影运镜与双语对白，体验全流程创作。',
                          recommended_mode: 'guided' as CreationMode,
                          demonstrates: ['剧本分场', '角色锁脸', '3D 运镜', '多轨字幕'],
                        },
                        {
                          id: 'recipe-product-ad',
                          badge: '商业广告 · 9:16 竖屏',
                          title: '精品商业带货短片（3 镜）',
                          summary: '演示商品锁外观、AI 导演多版对比与双画幅交付。',
                          recommended_mode: 'assisted' as CreationMode,
                          demonstrates: ['商品锁定', '多版对比', '品牌标题', '双画幅导出'],
                        },
                        {
                          id: 'recipe-overseas-batch',
                          badge: '出海量产 · 多语变体',
                          title: '中/英/日多市场批量变体样板',
                          summary: '演示共享中段镜头省算力与多语本土化门禁量产。',
                          recommended_mode: 'auto' as CreationMode,
                          demonstrates: ['可视流水线', '算力复用', '多语门禁', '播放监测'],
                        },
                      ]
                    ).map((rec) => (
                      <div
                        key={rec.id}
                        className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5 transition hover:border-[var(--accent)]"
                      >
                        <div>
                          <span className="inline-block rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10px] font-medium text-[var(--muted)]">
                            {rec.badge}
                          </span>
                          <h3 className="mt-2 text-[13.5px] font-semibold leading-snug text-[var(--text)]">
                            {rec.title}
                          </h3>
                          <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--muted)]">
                            {rec.summary}
                          </p>
                          <div className="mt-2.5 flex flex-wrap gap-1">
                            {(rec.demonstrates || []).map((tag) => (
                              <span
                                key={tag}
                                className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--muted)]"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={cloningRecipeId === rec.id}
                          data-testid={`clone-recipe-${rec.id}`}
                          onClick={() => void handleCloneRecipe(rec.id, rec.recommended_mode)}
                          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] py-1.5 text-[12px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-50"
                        >
                          <Wand2 className="h-3.5 w-3.5" />
                          <span>{cloningRecipeId === rec.id ? '正在复制样板…' : '安全复制并体验'}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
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
                          compact={!proj.cover_url}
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
                              <span>{formatShortUpdatedAt(proj.updated_at)}</span>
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

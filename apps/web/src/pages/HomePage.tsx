import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clapperboard,
  FileText,
  Film,
  Flame,
  Image as ImageIcon,
  Layers,
  Paperclip,
  Plus,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  UserCheck,
  UserSquare2,
  X,
  Zap,
} from 'lucide-react';

import { AmbientCinemaBackdrop } from '@/components/AmbientCinemaBackdrop';
import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { VoiceDictationButton } from '@/components/VoiceDictationButton';
import { formatApiError, narralumeApi } from '@/lib/api';
import { isBackendProjectId, useStudioStore } from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

type HomeIntentId = 'create' | 'viral' | 'edit';
type AppCategoryFilter = 'all' | 'studio' | 'tool';

const INTENT_TABS: Array<{
  id: HomeIntentId;
  label: string;
  enLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  placeholder: string;
  enPlaceholder: string;
  cta: string;
  enCta: string;
}> = [
  {
    id: 'create',
    label: '一句话拍成片',
    enLabel: 'Prompt to Film',
    icon: Clapperboard,
    placeholder: '描述你想拍的故事、画面或商业短片，例如：暮色黑礁海岸，穿风衣的女孩走向海雾中的灯塔……',
    enPlaceholder: 'Describe your story, shot, or commercial film in one sentence...',
    cta: '开始创作',
    enCta: 'Start Creating',
  },
  {
    id: 'viral',
    label: '照着爆款做改编',
    enLabel: 'Remake Viral Hit',
    icon: Flame,
    placeholder: '粘贴参考视频链接、写下爆款主题，或点击下方「+ 上传图/视频/剧本」直接导入参考视频……',
    enPlaceholder: 'Paste a viral reference link, describe the hit concept, or upload a video...',
    cta: '进入爆款改编',
    enCta: 'Open Viral Studio',
  },
  {
    id: 'edit',
    label: '导入素材直接剪',
    enLabel: 'Import & Cut',
    icon: Scissors,
    placeholder: '拖入或上传本地视频、音频素材，或写下剪辑目标（如：自动去掉口播静音气口、按文字删减台词）……',
    enPlaceholder: 'Drop local video/audio files or describe your rough-cut goal...',
    cta: '进入剪辑台',
    enCta: 'Open Editor',
  },
];

const INSPIRATION_CAPSULES: Array<{
  id: string;
  title: string;
  badge: string;
  aspect: '16:9' | '9:16' | '1:1';
  duration: number;
  pacing: 'cinematic' | 'short_drama' | 'commercial';
  prompt: string;
  preview: string;
}> = [
  {
    id: 'coast-mystery',
    title: '剧情短片',
    badge: '16:9 · 60s',
    aspect: '16:9',
    duration: 60,
    pacing: 'cinematic',
    prompt: '暮色黑礁海岸，穿深炭色风衣的女孩走向海雾中亮起光束的旧灯塔，冷调电影光影与宽银幕慢推镜头，克制而充满悬念',
    preview: '/studio-art/hero-cinema-stage.jpg',
  },
  {
    id: 'rain-drama',
    title: '竖屏短剧',
    badge: '9:16 · 30s',
    aspect: '9:16',
    duration: 30,
    pacing: 'short_drama',
    prompt: '雨夜老电车窗内向外望去，湿润柏油街角倒映着暖色路灯，一名撑伞神秘人突然抬头望向镜头，3秒强钩子都市悬疑短剧开场',
    preview: '/studio-art/hero-cinema-stage-3.jpg',
  },
  {
    id: 'gallery-brand',
    title: '商业广告',
    badge: '16:9 · 30s',
    aspect: '16:9',
    duration: 30,
    pacing: 'commercial',
    prompt: '极简清水混凝土美术馆中庭，午后天窗斜射出锐利光束，电影轨道车缓缓平推掠过光影长廊与极简金属腕表特写，高级商业品牌质感',
    preview: '/studio-art/hero-cinema-stage-2.jpg',
  },
];

const ASPECT_OPTIONS: Array<{ value: '16:9' | '9:16' | '1:1'; label: string; hint: string }> = [
  { value: '16:9', label: '16:9 横屏', hint: '电影 · B站 · YouTube' },
  { value: '9:16', label: '9:16 竖屏', hint: '短剧 · 抖音 · Reels' },
  { value: '1:1', label: '1:1 方屏', hint: '社媒 · 电商主图' },
];

const DURATION_OPTIONS = [15, 30, 60, 180] as const;

const PACING_OPTIONS: Array<{ id: 'cinematic' | 'short_drama' | 'commercial'; label: string }> = [
  { id: 'cinematic', label: '电影叙事' },
  { id: 'short_drama', label: '强钩子短剧' },
  { id: 'commercial', label: '商业广告' },
];

function formatShortUpdatedAt(raw?: string): string {
  if (!raw) return '刚刚编辑';
  if (!raw.includes('T')) return raw;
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
    createProjectFromPrompt,
    selectProject,
    openStudioDrawer,
    locale,
    setToast,
    backendOnline,
  } = useStudioStore();

  const [intent, setIntent] = useState<HomeIntentId>('create');
  const [autoDirect, setAutoDirect] = useState(false);
  const [viralSubMode, setViralSubMode] = useState<'adapt' | 'shorts'>('adapt');
  const [editSubTool, setEditSubTool] = useState<'manual' | 'rough_cut' | 'transcript'>('manual');
  const [prompt, setPrompt] = useState('');
  const [activeInspirationId, setActiveInspirationId] = useState<string | null>(null);
  const [aspect, setAspect] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [durationS, setDurationS] = useState<number>(60);
  const [pacing, setPacing] = useState<'cinematic' | 'short_drama' | 'commercial'>('cinematic');
  const [paramsOpen, setParamsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [attachedPreview, setAttachedPreview] = useState<string | null>(null);
  const [attachedName, setAttachedName] = useState('');
  const [attachedKind, setAttachedKind] = useState<'image' | 'video' | 'audio' | null>(null);

  const [appFilter, setAppFilter] = useState<AppCategoryFilter>('all');
  const [projectFilter, setProjectFilter] = useState<'all' | 'in_progress' | 'completed'>('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!paramsOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setParamsOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setParamsOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('mousedown', onDown);
    };
  }, [paramsOpen]);

  useEffect(() => {
    return () => {
      if (attachedPreview && attachedPreview.startsWith('blob:')) {
        URL.revokeObjectURL(attachedPreview);
      }
    };
  }, [attachedPreview]);

  const clearAttachment = () => {
    if (attachedPreview && attachedPreview.startsWith('blob:')) {
      URL.revokeObjectURL(attachedPreview);
    }
    setAttachedFile(null);
    setAttachedPreview(null);
    setAttachedName('');
    setAttachedKind(null);
  };

  /**
   * Resolves a real persisted backend project ID from live store state so quick tools
   * never bounce to `/projects/workspace-default/manual` during bootstrap races.
   */
  const resolveRealProjectId = (): string | null => {
    const state = useStudioStore.getState();
    if (isBackendProjectId(state.activeProjectId) && state.projects.some((p) => p.id === state.activeProjectId)) {
      return state.activeProjectId;
    }
    const firstReal = state.projects.find((p) => isBackendProjectId(p.id));
    return firstReal ? firstReal.id : null;
  };

  const openManualTool = (tool?: 'rough_cut' | 'transcript') => {
    const query = tool ? `?tool=${tool}` : '';
    const realId = resolveRealProjectId();
    if (realId) {
      void selectProject(realId);
      navigate(`/projects/${realId}/manual${query}`);
      return;
    }
    navigate(`/manual${query}`);
  };

  const openModeWorkspace = async (mode: CreationMode) => {
    if (prompt.trim() || attachedFile) {
      await handleCreateProject(mode);
      return;
    }
    const realId = resolveRealProjectId();
    if (realId) {
      void selectProject(realId);
      navigate(`/projects/${realId}/${mode}`);
      return;
    }
    navigate(`/${mode}`);
  };

  const openGlobalStudio = (
    tab: 'image' | 'video' | 'audio' | 'camera',
    ctx?: { assetId?: string; previewUrl?: string; prompt?: string; subMode?: string },
  ) => {
    openStudioDrawer(tab, ctx || (prompt.trim() ? { prompt: prompt.trim() } : null));
  };

  const ingestScriptDocument = async (file: File) => {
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
        if (!seriesId) throw new Error('创建剧集系列失败');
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
          setToast(`已解析并导入剧本《${file.name}》（共 ${Math.max(1, epCount)} 集）`, 'success');
          navigate(`/projects/${firstProjectId}/${epCount > 1 ? 'auto' : 'guided'}`);
        } else {
          setToast(`已完成解析《${file.name}》（${epCount} 集）`, 'success');
        }
      } else {
        if (isBinaryDoc) {
          setToast('启动主控服务后即可解析 Word / PDF / FDX / EPUB 剧本文档', 'warning');
          return;
        }
        const text = (await file.text()).trim();
        if (!text) {
          setToast('导入剧本文本为空', 'warning');
          return;
        }
        setPrompt(text);
        setToast(`已载入剧本《${file.name}》，点击「开始创作」即可分镜拍片`, 'success');
      }
    } catch (err) {
      setToast(`剧本导入失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const attachMediaFile = (file: File) => {
    if (attachedPreview && attachedPreview.startsWith('blob:')) {
      URL.revokeObjectURL(attachedPreview);
    }
    const localUrl = URL.createObjectURL(file);
    const kind: 'image' | 'video' | 'audio' = file.type.startsWith('video/')
      ? 'video'
      : file.type.startsWith('audio/')
        ? 'audio'
        : 'image';
    setAttachedFile(file);
    setAttachedPreview(localUrl);
    setAttachedName(file.name);
    setAttachedKind(kind);
    setToast(
      kind === 'video'
        ? `已载入视频《${file.name}》，可直接开始制作、爆款拆解或进多轨剪辑`
        : kind === 'audio'
          ? `已载入音频《${file.name}》，可直接入轨剪辑或配音对口型`
          : `已载入参考图《${file.name}》，将自动作为画面参考与作品封面`,
      'info',
    );
  };

  const handleUnifiedFile = (file?: File | null) => {
    if (!file) return;
    if (/\.(txt|md|srt|json|docx|pdf|fountain|fdx|epub)$/i.test(file.name)) {
      void ingestScriptDocument(file);
      return;
    }
    attachMediaFile(file);
  };

  const handleCreateProject = async (targetMode: CreationMode, manualTool?: 'rough_cut' | 'transcript') => {
    if (busy) return;
    setBusy(true);
    try {
      const basePrompt =
        prompt.trim() ||
        (attachedName ? `基于素材《${attachedName.replace(/\.[^.]+$/, '')}》的短片工程` : '我的新电影感短片工程');
      const pacingHint =
        pacing === 'short_drama' ? '（强钩子短剧节奏）' : pacing === 'commercial' ? '（商业广告质感）' : '';
      const proj = await createProjectFromPrompt(`${basePrompt}${pacingHint}`, targetMode, {
        aspect,
        duration_seconds: durationS,
      });

      if (attachedFile && backendOnline) {
        try {
          const uploaded = await narralumeApi.uploadAssetFile(attachedFile, proj.id);
          if (uploaded?.id) {
            const uploadedId = String(uploaded.id);
            if (attachedKind !== 'audio') {
              await narralumeApi.setProjectCover(proj.id, uploadedId).catch(() => {});
            }
            if (attachedKind === 'video' || attachedKind === 'audio') {
              useStudioStore.getState().appendClipToTrack(proj.id, attachedKind === 'audio' ? 'A1' : 'V1', {
                asset_id: uploadedId,
                label: attachedName || (attachedKind === 'audio' ? '上传音频' : '上传视频'),
                duration_frames: 120,
                preview_url: `/api/v1/assets/${uploadedId}/content`,
              });
            }
          }
        } catch (uploadErr) {
          setToast(`工程已创建，但附件上传受阻：${formatApiError(uploadErr)}`, 'warning');
        }
      }

      const query = targetMode === 'manual' && manualTool ? `?tool=${manualTool}` : '';
      navigate(`/projects/${proj.id}/${targetMode}${query}`);
    } catch (err) {
      setToast(`创建项目失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handlePrimarySubmit = async () => {
    if (busy) return;
    if (intent === 'create') {
      await handleCreateProject(autoDirect ? 'auto' : 'guided');
      return;
    }

    if (intent === 'viral') {
      setBusy(true);
      try {
        let assetId: string | undefined;
        if (attachedFile && backendOnline) {
          const targetProjectId = resolveRealProjectId() || undefined;
          const uploaded = await narralumeApi.uploadAssetFile(attachedFile, targetProjectId);
          if (uploaded?.id) assetId = String(uploaded.id);
        }
        const trimmedPrompt = prompt.trim();
        const isUrl = /^https?:\/\//i.test(trimmedPrompt);
        const targetView =
          isUrl || (assetId && viralSubMode === 'adapt') ? 'breakdown' : viralSubMode;
        const params = new URLSearchParams({ view: targetView });
        if (assetId) params.set('assetId', assetId);
        if (trimmedPrompt) {
          if (isUrl) {
            params.set('refUrl', trimmedPrompt);
            setToast('已带入参考视频链接进入爆款逐镜拆解工坊', 'info');
          } else {
            params.set('brief', trimmedPrompt);
            setToast(`已带入选题「${trimmedPrompt.slice(0, 24)}」进入爆款原创改编工坊`, 'info');
          }
        }
        navigate(`/viral?${params.toString()}`);
      } catch (err) {
        setToast(`进入爆款工坊失败：${formatApiError(err)}`, 'error');
      } finally {
        setBusy(false);
      }
      return;
    }

    // intent === 'edit'
    const toolParam = editSubTool === 'manual' ? undefined : editSubTool;
    if (attachedFile || prompt.trim()) {
      await handleCreateProject('manual', toolParam);
      return;
    }
    openManualTool(toolParam);
  };

  const handleOpenProject = async (projectId: string, mode: CreationMode) => {
    await selectProject(projectId);
    navigate(`/projects/${projectId}/${mode || 'guided'}`);
  };

  const workshopApps: Array<{
    id: string;
    testId?: string;
    category: 'studio' | 'tool';
    title: string;
    desc: string;
    fitFor: string;
    cover: string;
    coverPos?: string;
    icon: React.ComponentType<{ className?: string }>;
    run: () => void;
  }> = [
    {
      id: 'app-guided',
      category: 'studio',
      title: '引导制作',
      desc: '输入创意、生成剧本与分镜，按 5 步向导完成成片导出',
      fitFor: '5 步引导',
      cover: '/studio-art/mode-guided.jpg',
      icon: Layers,
      run: () => void openModeWorkspace('guided'),
    },
    {
      id: 'app-assisted',
      category: 'studio',
      title: 'AI 辅助导演',
      desc: '通过对话微调分镜画面与剧情，支持多版对比与一键回滚',
      fitFor: '对话共创',
      cover: '/studio-art/mode-assisted.jpg',
      icon: Sparkles,
      run: () => void openModeWorkspace('assisted'),
    },
    {
      id: 'app-auto',
      category: 'studio',
      title: '全自动成片',
      desc: '按流水线自动完成出片与多语种变体，执行过程随时暂停接管',
      fitFor: '自动流水线',
      cover: '/studio-art/mode-auto.jpg',
      icon: Zap,
      run: () => void openModeWorkspace('auto'),
    },
    {
      id: 'app-manual',
      category: 'studio',
      title: '专业多轨精剪',
      desc: '视频、字幕、配音多轨时间线剪辑，支持调色与剪映草稿导出',
      fitFor: '多轨剪辑',
      cover: '/studio-art/mode-manual.jpg',
      icon: SlidersHorizontal,
      run: () => openManualTool(),
    },
    {
      id: 'app-ref-packs',
      testId: 'home-quick-tool-ref-packs',
      category: 'tool',
      title: '创建角色 / 道具 / 场景',
      desc: '建立角色形象、道具商品、场景与画风参考库，全片锁脸不跑偏',
      fitFor: '一致性资产',
      cover: '/studio-art/mode-guided.jpg',
      icon: UserCheck,
      run: () => navigate('/media?tab=packs'),
    },
    {
      id: 'app-digital-human',
      testId: 'home-quick-tool-digital-human',
      category: 'tool',
      title: '数字人口播',
      desc: '上传 1 张正面照片 + 文案或音频，生成自然对口型播报视频',
      fitFor: '照片口播',
      cover: '/studio-art/hero-cinema-stage.jpg',
      coverPos: 'object-center',
      icon: UserSquare2,
      run: () => openGlobalStudio('video', { subMode: 'digital_human' }),
    },
    {
      id: 'app-layer-decompose',
      testId: 'home-quick-tool-layer-decompose',
      category: 'tool',
      title: '图片拆图层',
      desc: '将单张图片拆分为人物、主体、文字与背景等独立透明 PNG 图层',
      fitFor: '透明分层',
      cover: '/studio-art/hero-cinema-stage-2.jpg',
      coverPos: 'object-center',
      icon: ImageIcon,
      run: () => openGlobalStudio('image', { subMode: 'image_layers' }),
    },
    {
      id: 'app-long-shorts',
      testId: 'home-quick-tool-long-shorts',
      category: 'tool',
      title: '长视频切竖屏',
      desc: '自动识别长视频高光片段，人物居中裁切生成多条 9:16 竖屏短视频',
      fitFor: '智能切片',
      cover: '/studio-art/hero-cinema-stage-3.jpg',
      coverPos: 'object-center',
      icon: SplitSquareHorizontal,
      run: () => navigate('/viral?view=shorts'),
    },
    {
      id: 'app-transcript',
      testId: 'home-quick-tool-transcript',
      category: 'tool',
      title: '按文字剪辑',
      desc: '像改文档一样勾选删去多余口播台词，对应视频片段与字幕同步剪好',
      fitFor: '文稿剪辑',
      cover: '/studio-art/mode-manual.jpg',
      coverPos: 'object-top',
      icon: FileText,
      run: () => openManualTool('transcript'),
    },
    {
      id: 'app-rough-cut',
      testId: 'home-quick-tool-rough-cut',
      category: 'tool',
      title: '智能粗剪',
      desc: '自动剔除静音停顿、口误气口与废镜头，一键生成可精剪多轨时间线',
      fitFor: '自动初剪',
      cover: '/studio-art/mode-assisted.jpg',
      coverPos: 'object-bottom',
      icon: Scissors,
      run: () => openManualTool('rough_cut'),
    },
  ];

  const filteredProjects = projects.filter((p) => {
    if (projectFilter === 'completed' && p.status !== 'completed') return false;
    if (projectFilter === 'in_progress' && p.status === 'completed') return false;
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return p.title.toLowerCase().includes(q) || (p.prompt || '').toLowerCase().includes(q);
  });

  // Deduplicate by title so recent-project-card always displays distinct works
  const recentShowcase = filteredProjects.reduce<typeof filteredProjects>((acc, item) => {
    if (acc.length < 6 && !acc.some((x) => x.title === item.title)) {
      acc.push(item);
    }
    return acc;
  }, []);

  const activeIntentMeta = INTENT_TABS.find((t) => t.id === intent) || INTENT_TABS[0];

  return (
    <AppShell searchValue={search} onSearchChange={setSearch}>
      <div className="relative min-h-full overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
        {/* Seamless theme-adaptive ambient optical light & shadow (Gallery White in Light / Obsidian Darkroom in Dark) */}
        <AmbientCinemaBackdrop variant="hero" />

        <div className="relative z-10 mx-auto w-full max-w-[1440px] px-5 pb-14 pt-5 md:px-8 md:pt-7 2xl:max-w-[1640px]">
          {/* ========================================================================
              SECTION 1 · SINGLE HERO FOCAL POINT — KLING × RUNNINGHUB CREATION POD
             ======================================================================== */}
          <section className="mx-auto max-w-[860px]">
            <div className="mb-4 text-center">
              <h1 className="text-[26px] font-semibold tracking-tight text-[var(--text)] sm:text-[32px] md:text-[36px]">
                {locale === 'en' ? 'What scene do you want to film?' : '你想拍出什么画面？'}
              </h1>
              <p className="mt-1.5 text-[13px] text-[var(--muted)] sm:text-[13.5px]">
                {locale === 'en'
                  ? 'Start from one prompt, adapt a viral hit, or drop local footage directly into the studio.'
                  : '选一种开始方式，一句话直出成片、改编爆款或直接剪辑本地素材'}
              </p>
            </div>

            {/* Unified Elevated Creation Pod (Harmonious in Both Gallery White & Cinema Darkroom) */}
            <div
              ref={composerRef}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) handleUnifiedFile(dropped);
              }}
              className={`relative z-30 rounded-[22px] border bg-[var(--surface)] p-3.5 shadow-[var(--shadow-float)] transition-all sm:p-4 ${
                dragOver
                  ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/25'
                  : 'border-[var(--border)] focus-within:border-[var(--accent)]/60'
              }`}
            >
              {/* Top 3 Plain-Language Intent Slots + Quiet Sub-Option */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                <div
                  role="tablist"
                  aria-label="创作起点选择"
                  className="inline-flex flex-wrap items-center gap-1 rounded-full bg-[var(--surface-raised)] p-1"
                >
                  {INTENT_TABS.map((tab) => {
                    const TabIcon = tab.icon;
                    const active = intent === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`home-intent-${tab.id}`}
                        onClick={() => setIntent(tab.id)}
                        className={`flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-all ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--on-accent)] shadow-xs'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <TabIcon className="h-3.5 w-3.5" />
                        <span>{locale === 'en' ? tab.enLabel : tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Contextual Light Toggle per Intent */}
                {intent === 'create' && (
                  <button
                    type="button"
                    onClick={() => setAutoDirect((v) => !v)}
                    aria-pressed={autoDirect}
                    title="开启后直接进入全自动流水线生成，否则进入 5 步手把手引导成片"
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium transition ${
                      autoDirect
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                    }`}
                  >
                    <Zap className="h-3 w-3" />
                    <span>{autoDirect ? '已选：全自动直出' : '全自动直出'}</span>
                  </button>
                )}

                {intent === 'viral' && (
                  <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-0.5 text-[11.5px]">
                    <button
                      type="button"
                      onClick={() => setViralSubMode('adapt')}
                      className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                        viralSubMode === 'adapt'
                          ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      深度原创改编
                    </button>
                    <button
                      type="button"
                      onClick={() => setViralSubMode('shorts')}
                      className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                        viralSubMode === 'shorts'
                          ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      长视频切短
                    </button>
                  </div>
                )}

                {intent === 'edit' && (
                  <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-0.5 text-[11.5px]">
                    {(
                      [
                        { id: 'manual', label: '多轨精剪' },
                        { id: 'rough_cut', label: '智能粗剪' },
                        { id: 'transcript', label: '按文字剪' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setEditSubTool(opt.id)}
                        className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                          editSubTool === opt.id
                            ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Clean Spacious Prompt Canvas */}
              <div className="relative flex items-start gap-3">
                <textarea
                  data-testid="home-prompt-input"
                  rows={3}
                  value={prompt}
                  onChange={(e) => {
                    setPrompt(e.target.value);
                    if (activeInspirationId) setActiveInspirationId(null);
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      void handlePrimarySubmit();
                    }
                  }}
                  placeholder={locale === 'en' ? activeIntentMeta.enPlaceholder : activeIntentMeta.placeholder}
                  className="composer-input min-h-[82px] w-full flex-1 resize-none bg-transparent py-1 text-[15px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                />
                <div className="pt-1">
                  <VoiceDictationButton
                    value={prompt}
                    onChange={setPrompt}
                    variant="icon"
                    tone="surface"
                    testId="home-voice-dictation-btn"
                  />
                </div>
              </div>

              {/* Compact Attached Media Chip (Shown Only When a File Is Attached) */}
              {attachedFile && (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/80 px-3 py-2 text-[12px]">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {attachedKind === 'image' && attachedPreview ? (
                      <img src={attachedPreview} alt={attachedName} className="h-9 w-12 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <div className="flex h-9 w-12 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--muted)]">
                        <Film className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--text)]">{attachedName}</div>
                      <div className="text-[11px] text-[var(--muted)]">
                        {attachedKind === 'video'
                          ? '已挂载视频素材 · 点击右侧主按钮直接带入工作台'
                          : attachedKind === 'audio'
                            ? '已挂载音频素材 · 将自动载入时间线音轨'
                            : '已挂载参考画面 · 将自动作为作品视觉参考与封面'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={clearAttachment}
                    aria-label="移除附件"
                    className="rounded-full p-1 text-[var(--muted)] transition hover:bg-[var(--surface)] hover:text-[var(--text)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Bottom Bar — Strictly 3 Clean Controls: Attach | Spec Pill | Primary CTA */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                {/* Control 1: Unified Attachment Upload */}
                <div>
                  <button
                    type="button"
                    data-testid="home-attach-btn"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
                  >
                    <Paperclip className="h-3.5 w-3.5 text-[var(--muted)]" />
                    <span>+ 上传图/视频/剧本</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,video/*,audio/*,.txt,.md,.srt,.json,.docx,.pdf,.fountain,.fdx,.epub"
                    onChange={(e) => {
                      handleUnifiedFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                </div>

                {/* Right Pair: Control 2 (Aspect & Duration Pill) + Control 3 (Primary CTA) */}
                <div className="flex items-center gap-2.5">
                  <div className="relative">
                    <button
                      type="button"
                      data-testid="home-params-pill"
                      onClick={() => setParamsOpen((v) => !v)}
                      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium transition ${
                        paramsOpen
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)]/60 hover:text-[var(--text)]'
                      }`}
                    >
                      <span className="timecode text-[var(--text)]">{aspect}</span>
                      <span className="opacity-45">·</span>
                      <span className="timecode text-[var(--text)]">{durationS > 60 ? `${durationS / 60}min` : `${durationS}s`}</span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                    </button>

                    {paramsOpen && (
                      <div
                        data-testid="home-params-popover"
                        className="absolute right-0 top-full z-50 mt-2 w-[min(352px,calc(100vw-32px))] space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left text-[var(--text)] shadow-[var(--shadow-float)]"
                      >
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-semibold tracking-wide text-[var(--muted)]">画幅比例</div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {ASPECT_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => setAspect(opt.value)}
                                className={`rounded-xl border px-2.5 py-2 text-left transition ${
                                  aspect === opt.value
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--border)]'
                                }`}
                              >
                                <div className="text-[12px] font-semibold">{opt.label}</div>
                                <div
                                  className={`mt-0.5 truncate text-[10px] ${
                                    aspect === opt.value ? 'opacity-75' : 'text-[var(--muted)]'
                                  }`}
                                >
                                  {opt.hint}
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="text-[11px] font-semibold tracking-wide text-[var(--muted)]">目标时长</div>
                          <div className="grid grid-cols-4 gap-1.5">
                            {DURATION_OPTIONS.map((sec) => (
                              <button
                                key={sec}
                                type="button"
                                onClick={() => setDurationS(sec)}
                                className={`timecode rounded-lg border py-1.5 text-[12px] font-medium transition ${
                                  durationS === sec
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--border)]'
                                }`}
                              >
                                {sec >= 60 ? `${sec / 60} 分钟` : `${sec} 秒`}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="text-[11px] font-semibold tracking-wide text-[var(--muted)]">叙事节奏</div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {PACING_OPTIONS.map((pOpt) => (
                              <button
                                key={pOpt.id}
                                type="button"
                                onClick={() => setPacing(pOpt.id)}
                                className={`rounded-lg border py-1.5 text-[11.5px] font-medium transition ${
                                  pacing === pOpt.id
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--border)]'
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
                    data-testid="home-start-button"
                    disabled={busy}
                    onClick={() => void handlePrimarySubmit()}
                    className="btn-iris inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-5 py-2 text-[13.5px] font-semibold disabled:opacity-55"
                  >
                    <span>
                      {busy
                        ? locale === 'en'
                          ? 'Preparing…'
                          : '正在进入…'
                        : locale === 'en'
                          ? activeIntentMeta.enCta
                          : activeIntentMeta.cta}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* 3 One-Click Story Inspiration Capsules */}
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <span className="text-[11.5px] text-[var(--muted-dim)]">快速示例：</span>
              {INSPIRATION_CAPSULES.map((item) => {
                const selected = activeInspirationId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setIntent('create');
                      setPrompt(item.prompt);
                      setAspect(item.aspect);
                      setDurationS(item.duration);
                      setPacing(item.pacing);
                      setActiveInspirationId(item.id);
                    }}
                    className={`group inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-[12px] transition-all ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text)]'
                        : 'border-[var(--border-subtle)] bg-[var(--surface)]/85 text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                    }`}
                  >
                    <img
                      src={item.preview}
                      alt=""
                      aria-hidden="true"
                      className="h-4.5 w-6 rounded-full object-cover"
                    />
                    <span>{item.title}</span>
                    {selected && <Check className="h-3 w-3 text-[var(--accent)]" />}
                  </button>
                );
              })}
            </div>
          </section>

          {/* ========================================================================
              SECTION 2 · STUDIO WORKSPACES (4 MATCHING VISUAL CARDS) + STANDALONE TOOLS
             ======================================================================== */}
          <section className="mt-8 space-y-6">
            <div>
              <div className="mb-3.5 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-[18px] font-semibold tracking-tight text-[var(--text)]">创作工作台与单点工具</h2>
                  <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                    按需要选择完整拍片工作台，或直接打开单个 AI 工具使用
                  </p>
                </div>
                <div className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[12px]">
                  {(
                    [
                      { id: 'all', label: `全部 (${workshopApps.length})` },
                      { id: 'studio', label: '四种创作模式' },
                      { id: 'tool', label: '常用单点工具' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setAppFilter(tab.id)}
                      className={`rounded-full px-3 py-1 font-medium transition-colors ${
                        appFilter === tab.id
                          ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {(appFilter === 'all' || appFilter === 'studio') && (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                  {workshopApps
                    .filter((a) => a.category === 'studio')
                    .map((app) => {
                      const AppIcon = app.icon;
                      return (
                        <button
                          key={app.id}
                          type="button"
                          data-testid={app.testId}
                          onClick={app.run}
                          className="surface-card surface-card-interactive group flex flex-col overflow-hidden text-left"
                        >
                          <div className="relative aspect-[16/8.2] w-full overflow-hidden bg-[var(--preview)]">
                            <img
                              src={app.cover}
                              alt={app.title}
                              className={`h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.05] ${app.coverPos || 'object-center'}`}
                            />
                            <div
                              aria-hidden="true"
                              className="absolute inset-0 bg-gradient-to-t from-black/72 via-black/15 to-transparent"
                            />
                            <div className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full border border-white/18 bg-black/52 px-2 py-0.5 text-[10px] font-medium text-white/95 backdrop-blur-md">
                              <AppIcon className="h-3 w-3" />
                              <span>{app.fitFor}</span>
                            </div>
                            <span className="absolute bottom-2.5 right-2.5 flex h-6.5 w-6.5 items-center justify-center rounded-full border border-white/25 bg-black/48 text-white backdrop-blur-md transition-all group-hover:border-white group-hover:bg-white group-hover:text-[#111110]">
                              <ArrowUpRight className="h-3 w-3" />
                            </span>
                          </div>
                          <div className="flex flex-1 flex-col justify-between p-3.5">
                            <div>
                              <div className="text-[14.5px] font-semibold tracking-tight text-[var(--text)]">{app.title}</div>
                              <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                                {app.desc}
                              </p>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                </div>
              )}
            </div>

            {(appFilter === 'all' || appFilter === 'tool') && (
              <div>
                {appFilter === 'all' && (
                  <div className="mb-2.5 flex items-center justify-between text-[12px] text-[var(--muted)]">
                    <span className="font-semibold text-[var(--text)]">常用单点工具</span>
                    <span>不需建剧本，点开即用</span>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                  {workshopApps
                    .filter((a) => a.category === 'tool')
                    .map((app) => {
                      const AppIcon = app.icon;
                      return (
                        <button
                          key={app.id}
                          type="button"
                          data-testid={app.testId}
                          onClick={app.run}
                          className="surface-card surface-card-interactive group flex flex-col justify-between gap-2.5 p-3.5 text-left"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--surface-raised)] text-[var(--text)] transition-colors group-hover:bg-[var(--accent)] group-hover:text-[var(--on-accent)]">
                              <AppIcon className="h-4 w-4" />
                            </span>
                            <ArrowUpRight className="h-3.5 w-3.5 text-[var(--muted-dim)] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--text)]" />
                          </div>
                          <div>
                            <div className="text-[13.5px] font-semibold text-[var(--text)]">{app.title}</div>
                            <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--muted)]">
                              {app.desc}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                </div>
              </div>
            )}
          </section>

          {/* ========================================================================
              SECTION 3 · CONTINUE YOUR WORKS — CLEAN 3-COLUMN CINEMA GALLERY
             ======================================================================== */}
          <section className="mt-14">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text)]">继续你的作品</h2>
                  <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
                    同一作品支持在引导、AI 导演、专业精剪与自动成片之间随时切换
                  </p>
                </div>
                <div className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[11.5px]">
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
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigate('/projects')}
                  className="rounded-full px-3 py-1.5 text-[12.5px] font-medium text-[var(--muted)] transition hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  管理全部工程 →
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateProject('guided')}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--surface-raised)] disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>新建空白作品</span>
                </button>
              </div>
            </div>

            {recentShowcase.length === 0 ? (
              <div className="surface-card flex flex-col items-center justify-center gap-2.5 py-12 text-center">
                <Layers className="h-6 w-6 text-[var(--muted)]" />
                <div className="text-[14px] font-medium text-[var(--text)]">当前筛选条件下暂无匹配作品</div>
                <button
                  type="button"
                  onClick={() => {
                    setProjectFilter('all');
                    setSearch('');
                  }}
                  className="mt-1 rounded-full border border-[var(--border)] px-4 py-1.5 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
                >
                  查看全部作品
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {recentShowcase.map((proj) => {
                  const completed = proj.status === 'completed';
                  const shotCount = (proj.shots || []).length;
                  const v1Count =
                    (proj.timeline_data?.tracks || []).find((t) => t.id === 'V1' || t.kind === 'video')?.clips?.length || 0;
                  return (
                    <div
                      key={proj.id}
                      role="button"
                      data-testid="recent-project-card"
                      tabIndex={0}
                      onClick={() => void handleOpenProject(proj.id, proj.active_mode || 'guided')}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleOpenProject(proj.id, proj.active_mode || 'guided');
                      }}
                      className="surface-card surface-card-interactive group flex cursor-pointer flex-col overflow-hidden text-left"
                    >
                      <div className="relative aspect-[16/9] w-full overflow-hidden bg-[var(--preview)]">
                        <MediaPreview
                          src={proj.cover_url || proj.shots?.[0]?.preview_url}
                          alt={proj.title}
                          compact={!proj.cover_url && !proj.shots?.[0]?.preview_url}
                          className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-[1.04]"
                        />
                        <div
                          aria-hidden="true"
                          className="absolute inset-0 bg-gradient-to-t from-black/68 via-transparent to-black/15"
                        />

                        <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium backdrop-blur-md ${
                              completed ? 'bg-emerald-500/30 text-emerald-100' : 'bg-black/55 text-white/92'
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
                              AI 导演
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleOpenProject(proj.id, 'manual');
                              }}
                              className="rounded-full bg-black/68 px-2.5 py-1 text-[10.5px] font-medium text-white backdrop-blur-md transition hover:bg-white hover:text-[#111110]"
                            >
                              多轨精剪
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3 p-4">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[15px] font-semibold tracking-tight text-[var(--text)]">
                            {proj.title}
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-[11.5px] text-[var(--muted)]">
                            <span>
                              {shotCount > 0
                                ? `${shotCount} 个镜头`
                                : v1Count > 0
                                  ? `${v1Count} 段素材`
                                  : '空白工程'}
                            </span>
                            <span>·</span>
                            <span className="timecode">{String(proj.settings?.aspect || '16:9')}</span>
                            <span>·</span>
                            <span className="truncate">{formatShortUpdatedAt(proj.updated_at)}</span>
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--text)] transition group-hover:border-[var(--accent)] group-hover:bg-[var(--accent)] group-hover:text-[var(--on-accent)]">
                          <span>继续</span>
                          <ArrowRight className="h-3.5 w-3.5" />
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

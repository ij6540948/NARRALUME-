import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  AtSign,
  Check,
  ChevronDown,
  Clapperboard,
  Film,
  Flame,
  Image as ImageIcon,
  Layers,
  MapPin,
  Monitor,
  MoreHorizontal,
  Package,
  Palette,
  Paperclip,
  Plus,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  UserCheck,
  UserSquare2,
  X,
  Zap,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { StudioDropdownMenu, StudioPopover } from '@/components/StudioControls';
import { VoiceDictationButton } from '@/components/VoiceDictationButton';
import { formatApiError, narralumeApi } from '@/lib/api';
import {
  isBackendProjectId,
  useStudioStore,
  type StudioObjectPackData,
  type StudioPackType,
} from '@/store/useStudioStore';
import type { CreationMode } from '@/lib/types';

type HomeIntentId = 'film' | 'visual' | 'avatar' | 'viral' | 'edit';
type GalleryTabId = 'works' | 'objects';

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
    id: 'film',
    label: '拍短片',
    enLabel: 'Film',
    icon: Clapperboard,
    placeholder: '描述你想拍的故事、画面或镜头，点击「@ 角色/场景」可直接锁脸一致……',
    enPlaceholder: 'Describe your story, scene, or shot...',
    cta: '开始拍片',
    enCta: 'Start Film',
  },
  {
    id: 'visual',
    label: '出图 / 分层',
    enLabel: 'Image',
    icon: ImageIcon,
    placeholder: '描述你想生成的电影静帧、服装造型，或上传图片直接拆透明图层 / 局部重绘……',
    enPlaceholder: 'Describe an image to generate, restyle, or decompose into layers...',
    cta: '进入图像工坊',
    enCta: 'Open Image Studio',
  },
  {
    id: 'avatar',
    label: '数字人口播',
    enLabel: 'Avatar',
    icon: UserSquare2,
    placeholder: '绑定角色正脸或上传照片，写下播报台词，自动生成自然对口型视频……',
    enPlaceholder: 'Select a character or upload a portrait and enter spoken script...',
    cta: '生成口播',
    enCta: 'Create Avatar',
  },
  {
    id: 'viral',
    label: '爆款改编',
    enLabel: 'Viral',
    icon: Flame,
    placeholder: '粘贴参考视频链接、写下改编主题，或拖入参考视频拆解节奏 / 长视频切竖屏……',
    enPlaceholder: 'Paste a viral link, theme, or drop a reference video...',
    cta: '进入爆款台',
    enCta: 'Open Viral',
  },
  {
    id: 'edit',
    label: '素材剪辑',
    enLabel: 'Edit',
    icon: Scissors,
    placeholder: '拖入本地视频或音频素材，直接进多轨精剪、智能粗剪或按文字删台词……',
    enPlaceholder: 'Drop local video/audio to cut on the multi-track timeline...',
    cta: '进入剪辑台',
    enCta: 'Open Editor',
  },
];

const STUDIO_FALLBACK_COVERS = [
  '/studio-art/cinema-scifi-station.jpg',
  '/studio-art/cinema-portrait-actress.jpg',
  '/studio-art/cinema-wuxia-inn.jpg',
  '/studio-art/cinema-brand-gallery.jpg',
  '/studio-art/cinema-rain-drama.jpg',
  '/studio-art/cinema-coast-hero.jpg',
] as const;

const INSPIRATION_STARTERS: Array<{
  id: string;
  title: string;
  subtitle: string;
  aspect: '16:9' | '9:16' | '1:1';
  duration: number;
  pacing: 'cinematic' | 'short_drama' | 'commercial';
  prompt: string;
  artwork: string;
}> = [
  {
    id: 'coast-mystery',
    title: '暮色海岸灯塔',
    subtitle: '16:9 · 悬疑电影短片',
    aspect: '16:9',
    duration: 60,
    pacing: 'cinematic',
    prompt: '暮色黑礁海岸，穿深炭色风衣的女孩走向海雾中亮起光束的旧灯塔，冷调电影光影与宽银幕慢推镜头，克制而充满悬念',
    artwork: '/studio-art/cinema-coast-hero.jpg',
  },
  {
    id: 'rain-drama',
    title: '雨夜电车街角',
    subtitle: '9:16 · 3秒钩子竖屏短剧',
    aspect: '9:16',
    duration: 30,
    pacing: 'short_drama',
    prompt: '雨夜老电车窗内向外望去，湿润柏油街角倒映着暖色路灯，一名撑伞神秘人突然抬头望向镜头，3秒强钩子都市悬疑短剧开场',
    artwork: '/studio-art/cinema-rain-drama.jpg',
  },
  {
    id: 'gallery-brand',
    title: '极简美术馆商业片',
    subtitle: '16:9 · 高级品牌广告',
    aspect: '16:9',
    duration: 30,
    pacing: 'commercial',
    prompt: '极简清水混凝土美术馆中庭，午后天窗斜射出锐利光束，电影轨道车缓缓平推掠过光影长廊与金属腕表特写，高级商业质感',
    artwork: '/studio-art/cinema-brand-gallery.jpg',
  },
];

const ASPECT_OPTIONS: Array<{ value: '16:9' | '9:16' | '1:1'; label: string; hint: string }> = [
  { value: '16:9', label: '16:9 横屏', hint: '电影 · YouTube' },
  { value: '9:16', label: '9:16 竖屏', hint: '短剧 · 抖音' },
  { value: '1:1', label: '1:1 方屏', hint: '社媒 · 电商' },
];

const DURATION_OPTIONS = [15, 30, 60, 180] as const;

const PACING_OPTIONS: Array<{ id: 'cinematic' | 'short_drama' | 'commercial'; label: string }> = [
  { id: 'cinematic', label: '电影叙事' },
  { id: 'short_drama', label: '强钩子短剧' },
  { id: 'commercial', label: '商业广告' },
];

const PACK_TYPE_LABEL: Record<StudioPackType, string> = {
  character: '角色',
  product: '道具',
  scene: '场景',
  style: '风格',
};

const PACK_TYPE_ICON: Record<StudioPackType, React.ComponentType<{ className?: string }>> = {
  character: UserCheck,
  product: Package,
  scene: MapPin,
  style: Palette,
};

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

/**
 * Clean-Sheet Flagship Commercial Home (Kling 3.0 × Runway Gen-4 × Sora).
 * - ZERO 10-card portal wall, ZERO horizontal row of 6 tool buttons across the middle of the screen!
 * - Task intents live naturally inside ONE focal creation composer; directly below is a pure visual gallery of Works & Live Characters/Props/Scenes.
 * - Clicking any Character / Prop / Scene opens the docked right-side StudioObjectInspector IN PLACE.
 */
export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const {
    projects,
    createProjectFromPrompt,
    selectProject,
    updateProjectSettings,
    openStudioDrawer,
    inspectStudioObject,
    selectedStudioObject,
    studioObjectsVersion,
    locale,
    setToast,
    backendOnline,
  } = useStudioStore();

  const [intent, setIntent] = useState<HomeIntentId>('film');
  const [autoDirect, setAutoDirect] = useState(false);
  const [visualSubMode, setVisualSubMode] = useState<'image' | 'image_edit' | 'image_layers'>('image');
  const [viralSubMode, setViralSubMode] = useState<'adapt' | 'shorts'>('adapt');
  const [editSubTool, setEditSubTool] = useState<'manual' | 'rough_cut' | 'transcript'>('manual');
  const [prompt, setPrompt] = useState('');
  const [aspect, setAspect] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [durationS, setDurationS] = useState<number>(60);
  const [pacing, setPacing] = useState<'cinematic' | 'short_drama' | 'commercial'>('cinematic');
  const [paramsOpen, setParamsOpen] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const [studioPacks, setStudioPacks] = useState<StudioObjectPackData[]>([]);
  const [boundPackIds, setBoundPackIds] = useState<string[]>([]);
  const [packFilter, setPackFilter] = useState<'all' | StudioPackType>('all');
  const [galleryTab, setGalleryTab] = useState<GalleryTabId>('works');

  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [attachedPreview, setAttachedPreview] = useState<string | null>(null);
  const [attachedName, setAttachedName] = useState('');
  const [attachedKind, setAttachedKind] = useState<'image' | 'video' | 'audio' | null>(null);
  const [projectFilter, setProjectFilter] = useState<'all' | 'in_progress' | 'completed'>('all');
  const [busy, setBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!backendOnline) {
      setStudioPacks([]);
      return;
    }
    narralumeApi
      .listReferencePacks()
      .then((res) => setStudioPacks((res.items || []) as unknown as StudioObjectPackData[]))
      .catch(() => {});
  }, [backendOnline, studioObjectsVersion]);

  useEffect(() => {
    return () => {
      if (attachedPreview && attachedPreview.startsWith('blob:')) URL.revokeObjectURL(attachedPreview);
    };
  }, [attachedPreview]);

  const clearAttachment = () => {
    if (attachedPreview && attachedPreview.startsWith('blob:')) URL.revokeObjectURL(attachedPreview);
    setAttachedFile(null);
    setAttachedPreview(null);
    setAttachedName('');
    setAttachedKind(null);
  };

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

  const boundPacks = useMemo(
    () => studioPacks.filter((p) => boundPackIds.includes(p.id)),
    [studioPacks, boundPackIds],
  );

  const toggleBoundPack = (packId: string) => {
    setBoundPackIds((prev) => (prev.includes(packId) ? prev.filter((x) => x !== packId) : [...prev, packId]));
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
          setToast(`已导入剧本《${file.name}》（共 ${Math.max(1, epCount)} 集）`, 'success');
          navigate(`/projects/${firstProjectId}/${epCount > 1 ? 'auto' : 'guided'}`);
        }
      } else {
        if (isBinaryDoc) {
          setToast('启动主控服务后即可解析 Word / PDF / FDX / EPUB 剧本文档', 'warning');
          return;
        }
        const text = (await file.text()).trim();
        if (!text) return;
        setPrompt(text);
        setToast(`已载入剧本《${file.name}》`, 'success');
      }
    } catch (err) {
      setToast(`剧本导入失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const attachMediaFile = (file: File) => {
    if (attachedPreview && attachedPreview.startsWith('blob:')) URL.revokeObjectURL(attachedPreview);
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
    setToast(`已载入${kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '参考图'}《${file.name}》`, 'info');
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
      const packRefs = boundPacks.map((p) => `@[${p.name}](${p.id})`).join(' ');
      const rawPrompt =
        prompt.trim() ||
        (attachedName ? `基于素材《${attachedName.replace(/\.[^.]+$/, '')}》的短片工程` : '我的新电影感短片工程');
      const pacingHint =
        pacing === 'short_drama' ? '（强钩子短剧节奏）' : pacing === 'commercial' ? '（商业广告质感）' : '';
      const composedPrompt = [packRefs, `${rawPrompt}${pacingHint}`].filter(Boolean).join(' ');
      const proj = await createProjectFromPrompt(composedPrompt, targetMode, {
        aspect,
        duration_seconds: durationS,
      });

      if (boundPackIds.length > 0) {
        await updateProjectSettings(proj.id, { bound_pack_ids: boundPackIds });
      }

      if (attachedFile && backendOnline) {
        try {
          const uploaded = await narralumeApi.uploadAssetFile(attachedFile, proj.id);
          if (uploaded?.id) {
            const uploadedId = String(uploaded.id);
            if (attachedKind !== 'audio') {
              await narralumeApi.setProjectCover(proj.id, uploadedId).catch(() => {});
            }
            if (attachedKind === 'video' || attachedKind === 'audio') {
              await useStudioStore.getState().appendClipToTrack(proj.id, attachedKind === 'audio' ? 'A1' : 'V1', {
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

      if (backendOnline) {
        await selectProject(proj.id);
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
    if (intent === 'film') {
      await handleCreateProject(autoDirect ? 'auto' : 'guided');
      return;
    }
    if (intent === 'visual') {
      let uploadedAssetId: string | undefined;
      if (attachedFile && backendOnline) {
        setBusy(true);
        try {
          const uploaded = await narralumeApi.uploadAssetFile(attachedFile, resolveRealProjectId() || undefined);
          if (uploaded?.id) uploadedAssetId = String(uploaded.id);
        } catch (err) {
          setToast(`上传参考图失败：${formatApiError(err)}`, 'warning');
        } finally {
          setBusy(false);
        }
      }
      openStudioDrawer('image', {
        subMode: visualSubMode,
        assetId: uploadedAssetId,
        ...(boundPackIds.length > 0 ? { packIds: boundPackIds } : {}),
        ...(prompt.trim() ? { promptPrefill: prompt.trim() } : {}),
      });
      return;
    }
    if (intent === 'avatar') {
      let uploadedAssetId: string | undefined;
      if (attachedFile && backendOnline) {
        setBusy(true);
        try {
          const uploaded = await narralumeApi.uploadAssetFile(attachedFile, resolveRealProjectId() || undefined);
          if (uploaded?.id) uploadedAssetId = String(uploaded.id);
        } catch (err) {
          setToast(`上传人像失败：${formatApiError(err)}`, 'warning');
        } finally {
          setBusy(false);
        }
      }
      const firstPackAsset = boundPacks[0]?.ref_asset_ids?.[0];
      openStudioDrawer('video', {
        subMode: 'digital_human',
        assetId: uploadedAssetId || firstPackAsset,
        ...(boundPackIds.length > 0 ? { packIds: boundPackIds } : {}),
        ...(prompt.trim() ? { promptPrefill: prompt.trim() } : {}),
      });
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
        const targetView = isUrl || (assetId && viralSubMode === 'adapt') ? 'breakdown' : viralSubMode;
        const sp = new URLSearchParams({ view: targetView });
        if (assetId) sp.set('assetId', assetId);
        if (trimmedPrompt) {
          if (isUrl) sp.set('refUrl', trimmedPrompt);
          else sp.set('brief', trimmedPrompt);
        }
        navigate(`/viral?${sp.toString()}`);
      } catch (err) {
        setToast(`进入爆款台失败：${formatApiError(err)}`, 'error');
      } finally {
        setBusy(false);
      }
      return;
    }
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

  const filteredProjects = projects.filter((p) => {
    if (projectFilter === 'completed' && p.status !== 'completed') return false;
    if (projectFilter === 'in_progress' && p.status === 'completed') return false;
    return true;
  });

  const recentShowcase = filteredProjects.reduce<typeof filteredProjects>((acc, item) => {
    if (acc.length < 12 && !acc.some((x) => x.title === item.title)) {
      acc.push(item);
    }
    return acc;
  }, []);

  const visiblePacks = useMemo(
    () => (packFilter === 'all' ? studioPacks : studioPacks.filter((p) => p.pack_type === packFilter)),
    [studioPacks, packFilter],
  );

  const activeIntentMeta = INTENT_TABS.find((t) => t.id === intent) || INTENT_TABS[0];

  return (
    <AppShell>
      <div className="min-h-full bg-[var(--bg)] text-[var(--text)]">
        <div className="mx-auto w-full max-w-[1440px] space-y-10 px-5 pb-16 pt-8 md:px-10 md:pt-10 2xl:max-w-[1640px]">
          {/* ===================================================================
              1. FOCAL STUDIO COMPOSER — Single Calm Centerpiece (Zero Tool Walls)
             =================================================================== */}
          <section className="mx-auto max-w-[780px] space-y-4">
            <div className="text-center">
              <h1 className="text-[28px] font-semibold tracking-tight text-[var(--text)] sm:text-[34px]">
                {locale === 'en' ? 'What scene will you direct?' : '你想拍出什么画面？'}
              </h1>
            </div>

            <div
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
              className={`studio-composer p-4 sm:p-5 ${dragOver ? 'ring-2 ring-[var(--accent)]/35' : ''}`}
            >
              {/* Contextual Intent Switcher cleanly nested inside the composer */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div role="tablist" aria-label="创作类型" className="inline-flex flex-wrap items-center gap-0.5 rounded-lg bg-[var(--surface-raised)] p-0.5">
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
                        className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
                          active
                            ? 'bg-[var(--surface)] text-[var(--text)] shadow-2xs'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <TabIcon className="h-3.5 w-3.5" />
                        <span>{locale === 'en' ? tab.enLabel : tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Contextual Secondary Toggle — Only appears when relevant to the selected intent */}
                {intent === 'film' && (
                  <button
                    type="button"
                    onClick={() => setAutoDirect((v) => !v)}
                    aria-pressed={autoDirect}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium transition ${
                      autoDirect ? 'bg-[var(--accent-soft)] text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    <Zap className="h-3 w-3" />
                    <span>{autoDirect ? '全自动直出 · 开' : '全自动直出'}</span>
                  </button>
                )}
                {intent === 'visual' && (
                  <div className="inline-flex rounded-md bg-[var(--surface-raised)] p-0.5 text-[11px]">
                    {(
                      [
                        { id: 'image', label: '生图' },
                        { id: 'image_edit', label: '改图换装' },
                        { id: 'image_layers', label: '拆透明图层' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setVisualSubMode(opt.id)}
                        className={`rounded px-2 py-0.5 font-medium ${visualSubMode === opt.id ? 'bg-[var(--surface)] text-[var(--text)]' : 'text-[var(--muted)]'}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
                {intent === 'viral' && (
                  <div className="inline-flex rounded-md bg-[var(--surface-raised)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setViralSubMode('adapt')}
                      className={`rounded px-2 py-0.5 font-medium ${viralSubMode === 'adapt' ? 'bg-[var(--surface)] text-[var(--text)]' : 'text-[var(--muted)]'}`}
                    >
                      原创改编
                    </button>
                    <button
                      type="button"
                      onClick={() => setViralSubMode('shorts')}
                      className={`rounded px-2 py-0.5 font-medium ${viralSubMode === 'shorts' ? 'bg-[var(--surface)] text-[var(--text)]' : 'text-[var(--muted)]'}`}
                    >
                      长视频切竖屏
                    </button>
                  </div>
                )}
                {intent === 'edit' && (
                  <div className="inline-flex rounded-md bg-[var(--surface-raised)] p-0.5 text-[11px]">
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
                        className={`rounded px-2 py-0.5 font-medium ${editSubTool === opt.id ? 'bg-[var(--surface)] text-[var(--text)]' : 'text-[var(--muted)]'}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Bound Reference Objects Chips */}
              {boundPacks.length > 0 && (
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  {boundPacks.map((pack) => {
                    const PIcon = PACK_TYPE_ICON[pack.pack_type] || UserCheck;
                    return (
                      <span
                        key={pack.id}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--text)]"
                      >
                        <PIcon className="h-3 w-3 text-[var(--accent)]" />
                        <span>@{pack.name}</span>
                        <button type="button" onClick={() => toggleBoundPack(pack.id)} aria-label={`移除 ${pack.name}`}>
                          <X className="h-3 w-3 text-[var(--muted)] hover:text-[var(--text)]" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {/* Prompt Canvas */}
              <div className="flex items-start gap-2.5">
                <textarea
                  data-testid="home-prompt-input"
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void handlePrimarySubmit();
                  }}
                  placeholder={locale === 'en' ? activeIntentMeta.enPlaceholder : activeIntentMeta.placeholder}
                  className="composer-input min-h-[70px] w-full flex-1 resize-none bg-transparent py-1 text-[15px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                />
                <VoiceDictationButton
                  value={prompt}
                  onChange={setPrompt}
                  variant="icon"
                  tone="surface"
                  testId="home-voice-dictation-btn"
                />
              </div>

              {attachedFile && (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-raised)] px-3 py-2 text-[12px]">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {attachedKind === 'image' && attachedPreview ? (
                      <img src={attachedPreview} alt={attachedName} className="h-8 w-11 shrink-0 rounded-md object-cover" />
                    ) : (
                      <Film className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                    )}
                    <span className="truncate font-medium text-[var(--text)]">{attachedName}</span>
                  </div>
                  <button type="button" onClick={clearAttachment} aria-label="移除附件" className="text-[var(--muted)] hover:text-[var(--text)]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Minimal Bottom Action Row */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="home-attach-btn"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium text-[var(--muted)] transition hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    <span>上传参考 / 剧本</span>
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

                  <StudioPopover
                    open={mentionOpen}
                    onOpenChange={setMentionOpen}
                    align="start"
                    side="bottom"
                    contentClassName="w-[300px] p-2.5 space-y-2"
                    trigger={
                      <button
                        type="button"
                        data-testid="home-bind-object-btn"
                        className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition ${
                          boundPackIds.length > 0
                            ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                            : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                        }`}
                      >
                        <AtSign className="h-3.5 w-3.5" />
                        <span>{boundPackIds.length > 0 ? `已锁 ${boundPackIds.length} 个对象` : '角色 / 场景'}</span>
                      </button>
                    }
                  >
                    <div className="flex items-center justify-between px-1 text-[11.5px]">
                      <span className="font-semibold text-[var(--text)]">点选锁定角色 / 道具 / 场景</span>
                      <button
                        type="button"
                        onClick={() => {
                          setMentionOpen(false);
                          navigate('/media?tab=packs');
                        }}
                        className="text-[var(--accent)] hover:underline"
                      >
                        + 新建
                      </button>
                    </div>
                    {studioPacks.length === 0 ? (
                      <div className="rounded-lg bg-[var(--bg)] p-3 text-center text-[11.5px] text-[var(--muted)]">
                        还没有角色或场景资产，点击右上角「+ 新建」即可创建。
                      </div>
                    ) : (
                      <div className="max-h-[220px] space-y-1 overflow-y-auto">
                        {studioPacks.map((pack) => {
                          const checked = boundPackIds.includes(pack.id);
                          const firstAid = pack.ref_asset_ids?.[0];
                          const PIcon = PACK_TYPE_ICON[pack.pack_type] || UserCheck;
                          return (
                            <button
                              key={pack.id}
                              type="button"
                              onClick={() => toggleBoundPack(pack.id)}
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition ${
                                checked ? 'bg-[var(--accent-soft)] font-medium text-[var(--text)]' : 'hover:bg-[var(--surface-raised)]'
                              }`}
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <div className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[var(--bg)]">
                                  {firstAid ? (
                                    <MediaPreview src={`/api/v1/assets/${firstAid}/thumbnail`} alt={pack.name} className="h-full w-full object-cover" />
                                  ) : (
                                    <PIcon className="h-3.5 w-3.5 text-[var(--muted)]" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <div className="truncate text-[var(--text)]">{pack.name}</div>
                                  <div className="text-[10px] text-[var(--muted)]">{PACK_TYPE_LABEL[pack.pack_type]}</div>
                                </div>
                              </div>
                              {checked && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </StudioPopover>
                </div>

                <div className="flex items-center gap-2">
                  <StudioPopover
                    open={paramsOpen}
                    onOpenChange={setParamsOpen}
                    align="end"
                    side="bottom"
                    contentClassName="w-[min(340px,calc(100vw-32px))] space-y-3.5 p-4"
                    testId="home-params-popover"
                    trigger={
                      <button
                        type="button"
                        data-testid="home-params-pill"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--surface-raised)] px-2.5 text-[12px] font-medium text-[var(--text)] transition hover:bg-[var(--surface-hover)]"
                      >
                        <span className="timecode">{aspect}</span>
                        <span className="opacity-40">·</span>
                        <span className="timecode">{durationS > 60 ? `${durationS / 60}m` : `${durationS}s`}</span>
                        <ChevronDown className="h-3.5 w-3.5 opacity-65" />
                      </button>
                    }
                  >
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[var(--muted)]">画幅比例</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {ASPECT_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setAspect(opt.value)}
                            className={`rounded-lg border px-2 py-1.5 text-left transition ${
                              aspect === opt.value
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--text)]'
                            }`}
                          >
                            <div className="text-[12px] font-semibold">{opt.label}</div>
                            <div className={`text-[10px] ${aspect === opt.value ? 'opacity-75' : 'text-[var(--muted)]'}`}>{opt.hint}</div>
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[var(--muted)]">目标时长</div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {DURATION_OPTIONS.map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setDurationS(sec)}
                            className={`timecode rounded-lg py-1.5 text-[12px] font-medium transition ${
                              durationS === sec
                                ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'bg-[var(--bg)] text-[var(--text)] hover:bg-[var(--surface-raised)]'
                            }`}
                          >
                            {sec >= 60 ? `${sec / 60}分` : `${sec}秒`}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[var(--muted)]">叙事节奏</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {PACING_OPTIONS.map((pOpt) => (
                          <button
                            key={pOpt.id}
                            type="button"
                            onClick={() => setPacing(pOpt.id)}
                            className={`rounded-lg py-1.5 text-[11.5px] font-medium transition ${
                              pacing === pOpt.id
                                ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'bg-[var(--bg)] text-[var(--text)] hover:bg-[var(--surface-raised)]'
                            }`}
                          >
                            {pOpt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </StudioPopover>

                  <button
                    type="button"
                    data-testid="home-start-button"
                    disabled={busy}
                    onClick={() => void handlePrimarySubmit()}
                    className="btn-iris inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-4 text-[13px] font-semibold disabled:opacity-55"
                  >
                    <span>
                      {busy
                        ? locale === 'en'
                          ? 'Preparing…'
                          : '进入片场…'
                        : locale === 'en'
                          ? activeIntentMeta.enCta
                          : activeIntentMeta.cta}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* ===================================================================
              2. PURE VISUAL CINEMA GALLERY — Works & Objects Lead the Screen
             =================================================================== */}
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex rounded-lg bg-[var(--surface-raised)] p-0.5 text-[13px]">
                  <button
                    type="button"
                    data-testid="home-gallery-tab-works"
                    onClick={() => setGalleryTab('works')}
                    className={`rounded-md px-3.5 py-1 font-medium transition ${
                      galleryTab === 'works'
                        ? 'bg-[var(--surface)] text-[var(--text)] shadow-2xs'
                        : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    我的作品 ({projects.length})
                  </button>
                  <button
                    type="button"
                    data-testid="home-gallery-tab-objects"
                    onClick={() => setGalleryTab('objects')}
                    className={`rounded-md px-3.5 py-1 font-medium transition ${
                      galleryTab === 'objects'
                        ? 'bg-[var(--surface)] text-[var(--text)] shadow-2xs'
                        : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    角色与场景 ({studioPacks.length})
                  </button>
                </div>

                {galleryTab === 'works' ? (
                  <div className="flex items-center gap-1 text-[12px]">
                    {(
                      [
                        { id: 'all', label: '全部' },
                        { id: 'in_progress', label: '制作中' },
                        { id: 'completed', label: '已完成' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setProjectFilter(f.id)}
                        className={`rounded-md px-2.5 py-1 font-medium transition ${
                          projectFilter === f.id
                            ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-1 text-[12px]">
                    {(['all', 'character', 'product', 'scene', 'style'] as const).map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setPackFilter(cat)}
                        className={`rounded-md px-2.5 py-1 font-medium transition ${
                          packFilter === cat
                            ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {cat === 'all' ? '全部' : PACK_TYPE_LABEL[cat]}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 text-[12.5px]">
                {galleryTab === 'works' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => navigate('/projects')}
                      className="rounded-lg px-2.5 py-1.5 font-medium text-[var(--muted)] transition hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                    >
                      管理全部 ({projects.length}) →
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCreateProject('guided')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>新建作品</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => navigate('/media?tab=packs')}
                    className="btn-iris inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-medium"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>新建角色 / 道具 / 场景</span>
                  </button>
                )}
              </div>
            </div>

            {/* WORKS GALLERY — Full-Bleed Cinema Cards (Zero Box-in-Box Clutter) */}
            {galleryTab === 'works' && (
              recentShowcase.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-[var(--border)] py-16 text-center">
                  <Layers className="h-6 w-6 text-[var(--muted)]" />
                  <div className="text-[14px] font-medium text-[var(--text)]">当前筛选条件下暂无匹配作品</div>
                  <button
                    type="button"
                    onClick={() => setProjectFilter('all')}
                    className="rounded-lg border border-[var(--border)] px-3.5 py-1.5 text-[12px]"
                  >
                    查看全部作品
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                  {recentShowcase.map((proj, idx) => {
                    const completed = proj.status === 'completed';
                    const shotCount = (proj.shots || []).length;
                    const v1Count =
                      (proj.timeline_data?.tracks || []).find((t) => t.id === 'V1' || t.kind === 'video')?.clips?.length || 0;
                    const fallbackArt = STUDIO_FALLBACK_COVERS[idx % STUDIO_FALLBACK_COVERS.length];
                    const rawCover = proj.cover_url || proj.shots?.[0]?.preview_url || '';
                    // Use lightweight JPEG /thumbnail for gallery cards instead of spawning concurrent <video> streams
                    const visualSrc = rawCover
                      ? rawCover.replace(/(\/api\/v1\/assets\/[^/?#]+)\/content\b/i, '$1/thumbnail')
                      : fallbackArt;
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
                        className="group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl bg-[var(--preview)] ring-1 ring-[var(--border-subtle)] transition hover:ring-[var(--border)]"
                      >
                        <div className="relative aspect-[16/9] w-full overflow-hidden">
                          <MediaPreview
                            src={visualSrc}
                            fallbackSrc={fallbackArt}
                            alt={proj.title}
                            className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-[1.04]"
                          />
                          <div
                            aria-hidden="true"
                            className="absolute inset-0 bg-gradient-to-t from-black/78 via-black/15 to-transparent"
                          />
                          <div className="absolute inset-x-2.5 top-2.5 flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium backdrop-blur-md ${
                                completed ? 'bg-emerald-500/35 text-emerald-100' : 'bg-black/48 text-white/90'
                              }`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${completed ? 'bg-emerald-400' : 'bg-white/80'}`} />
                              <span>{completed ? '已完成' : '制作中'}</span>
                            </span>
                            <div
                              className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => void handleOpenProject(proj.id, 'assisted')}
                                className="rounded-md bg-black/70 px-2 py-1 text-[10.5px] font-medium text-white backdrop-blur-md hover:bg-white hover:text-[#111110]"
                              >
                                AI 导演
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleOpenProject(proj.id, 'manual')}
                                className="rounded-md bg-black/70 px-2 py-1 text-[10.5px] font-medium text-white backdrop-blur-md hover:bg-white hover:text-[#111110]"
                              >
                                精剪
                              </button>
                              <StudioDropdownMenu
                                align="end"
                                side="bottom"
                                items={[
                                  { id: 'g', label: '引导制作', icon: <Layers className="h-3.5 w-3.5" />, onSelect: () => void handleOpenProject(proj.id, 'guided') },
                                  { id: 'a', label: 'AI 辅助导演', icon: <Sparkles className="h-3.5 w-3.5" />, onSelect: () => void handleOpenProject(proj.id, 'assisted') },
                                  { id: 'm', label: '专业多轨精剪', icon: <SlidersHorizontal className="h-3.5 w-3.5" />, onSelect: () => void handleOpenProject(proj.id, 'manual') },
                                  { id: 'au', label: '全自动成片', icon: <Zap className="h-3.5 w-3.5" />, onSelect: () => void handleOpenProject(proj.id, 'auto') },
                                  { id: 'p', label: '独立全屏审片', icon: <Monitor className="h-3.5 w-3.5" />, separatorBefore: true, onSelect: () => navigate(`/preview/${proj.id}`) },
                                ]}
                                trigger={
                                  <button
                                    type="button"
                                    aria-label="更多打开方式"
                                    className="flex h-6 w-6 items-center justify-center rounded-md bg-black/70 text-white backdrop-blur-md hover:bg-white hover:text-[#111110]"
                                  >
                                    <MoreHorizontal className="h-3.5 w-3.5" />
                                  </button>
                                }
                              />
                            </div>
                          </div>
                          <div className="absolute inset-x-3.5 bottom-3 text-white">
                            <div className="truncate text-[14.5px] font-semibold leading-snug">{proj.title}</div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-white/75">
                              <span>{shotCount > 0 ? `${shotCount} 镜` : v1Count > 0 ? `${v1Count} 段素材` : '就绪'}</span>
                              <span>·</span>
                              <span className="timecode">{String(proj.settings?.aspect || '16:9')}</span>
                              <span>·</span>
                              <span>{formatShortUpdatedAt(proj.updated_at)}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            )}

            {/* OBJECTS GALLERY — Click ANY Character/Prop/Scene -> Right-Docked Object Inspector! */}
            {galleryTab === 'objects' && (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                <button
                  type="button"
                  onClick={() => navigate('/media?tab=packs')}
                  className="flex aspect-[4/3] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)]/50 p-4 text-center transition hover:border-[var(--accent)] hover:bg-[var(--surface)]"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--surface-raised)] text-[var(--text)]">
                    <Plus className="h-5 w-5" />
                  </span>
                  <div className="text-[13px] font-semibold text-[var(--text)]">新建角色 / 道具 / 场景</div>
                  <div className="text-[11px] text-[var(--muted)]">上传 1–3 张参考图全片锁脸一致</div>
                </button>

                {visiblePacks.map((pack) => {
                  const firstAid = pack.ref_asset_ids?.[0];
                  const PIcon = PACK_TYPE_ICON[pack.pack_type] || UserCheck;
                  const isActive = selectedStudioObject?.kind === 'pack' && selectedStudioObject.id === pack.id;
                  return (
                    <div
                      key={pack.id}
                      role="button"
                      tabIndex={0}
                      onClick={() =>
                        inspectStudioObject({
                          kind: 'pack',
                          id: pack.id,
                          packType: pack.pack_type,
                          name: pack.name,
                          projectId: resolveRealProjectId() || undefined,
                          pack,
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          inspectStudioObject({
                            kind: 'pack',
                            id: pack.id,
                            packType: pack.pack_type,
                            name: pack.name,
                            projectId: resolveRealProjectId() || undefined,
                            pack,
                          });
                        }
                      }}
                      className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl bg-[var(--surface)] transition ${
                        isActive ? 'ring-2 ring-[var(--accent)]' : 'ring-1 ring-[var(--border-subtle)] hover:ring-[var(--border)]'
                      }`}
                    >
                      <div className="relative aspect-[4/3] w-full overflow-hidden bg-[var(--preview)]">
                        {firstAid ? (
                          <MediaPreview src={`/api/v1/assets/${firstAid}/thumbnail`} alt={pack.name} className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]" />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[var(--surface-raised)] text-[var(--muted)]">
                            <PIcon className="h-8 w-8" />
                          </div>
                        )}
                        <span className="absolute left-2 top-2 rounded-md bg-black/55 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-md">
                          {PACK_TYPE_LABEL[pack.pack_type]}
                        </span>
                      </div>
                      <div className="p-3">
                        <div className="truncate text-[13.5px] font-semibold text-[var(--text)]">{pack.name}</div>
                        <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]">
                          {pack.description || '点选右侧调锁脸 / 服装 / 声线 / 表情'}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* ===================================================================
              3. EDITORIAL INSPIRATION REEL — 3 Visual Cinema Frames (1-Click Fill)
             =================================================================== */}
          <section className="space-y-3 pt-2">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-[var(--muted)]">电影感灵感样片 · 点击带入创作框</h2>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {INSPIRATION_STARTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setIntent('film');
                    setPrompt(item.prompt);
                    setAspect(item.aspect);
                    setDurationS(item.duration);
                    setPacing(item.pacing);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="group relative aspect-[16/8.2] overflow-hidden rounded-2xl bg-[var(--preview)] text-left ring-1 ring-[var(--border-subtle)] transition hover:ring-[var(--border)]"
                >
                  <img
                    src={item.artwork}
                    alt={item.title}
                    className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-[1.05]"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
                  <div className="absolute inset-x-4 bottom-3 text-white">
                    <div className="text-[14px] font-semibold">{item.title}</div>
                    <div className="mt-0.5 text-[11.5px] text-white/75">{item.subtitle}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
};

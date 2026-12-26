import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Camera,
  Check,
  ChevronRight,
  Clapperboard,
  Copy,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  MapPin,
  Mic,
  Music,
  Package,
  Palette,
  Plus,
  Scissors,
  Shirt,
  Smile,
  Sparkles,
  SplitSquareHorizontal,
  Upload,
  UserCheck,
  UserSquare2,
  Volume2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';

import { MediaPreview } from './MediaPreview';
import { StudioSlider } from './StudioControls';
import { formatApiError, narralumeApi } from '@/lib/api';
import {
  useStudioStore,
  type StudioObjectPackData,
  type StudioObjectSelection,
  type StudioPackType,
} from '@/store/useStudioStore';

const PACK_TYPE_META: Record<
  StudioPackType,
  { label: string; short: string; icon: React.ComponentType<{ className?: string }> }
> = {
  character: { label: '人物角色', short: '角色', icon: UserCheck },
  product: { label: '道具与商品', short: '道具', icon: Package },
  scene: { label: '场景空间', short: '场景', icon: MapPin },
  style: { label: '画面风格', short: '风格', icon: Palette },
};

const VOICE_PRESETS = [
  { id: 'cool_female', label: '清冷女声', hint: '悬疑 / 现代女主' },
  { id: 'warm_narrator', label: '温柔旁白', hint: '治愈 / 情感叙事' },
  { id: 'steady_male', label: '沉稳男声', hint: '职场 / 商业品牌' },
  { id: 'youth_bright', label: '少年清亮', hint: '国漫 / 青春活力' },
  { id: 'noir_deep', label: '低沉悬疑', hint: '惊悚 / 电影预告' },
  { id: 'anchor_clear', label: '清晰口播', hint: '带货 / 科普数字人' },
] as const;

const EXPRESSION_PRESETS = [
  '克制平静',
  '微笑亲和',
  '紧张警觉',
  '愤怒质问',
  '悲伤含泪',
  '自信播报',
] as const;

const WARDROBE_QUICK_TAGS = [
  '深炭色长风衣',
  '干练西装外套',
  '复古格纹大衣',
  '赛博机能夹克',
  '素雅古风长衫',
  '简约纯白衬衫',
] as const;

const SCENE_MOOD_TAGS = [
  '雨夜霓虹反光',
  '清晨逆光薄雾',
  '阴天青灰电影调',
  '暖光室内咖啡馆',
  '日落黄金时刻',
] as const;

const STYLE_TEXTURE_TAGS = [
  '35mm 电影胶片颗粒',
  '高清国漫厚涂光影',
  '极简高级商业清透',
  '高对比暗调悬疑',
] as const;

const WEIGHT_PRESETS: Array<{ label: string; value: number }> = [
  { label: '轻度', value: 0.6 },
  { label: '标准', value: 1.0 },
  { label: '强锁', value: 1.4 },
];

function extractAssetIdFromUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const m = url.match(/\/api\/v1\/assets\/([^/?#]+)/i);
  if (!m?.[1]) return undefined;
  try {
    return decodeURIComponent(m[1]).trim() || undefined;
  } catch {
    return m[1].trim() || undefined;
  }
}

function inferIsVideo(mediaKind?: string, mime?: string, previewUrl?: string, status?: string): boolean {
  if (mediaKind === 'video') return true;
  if (mediaKind === 'image' || mediaKind === 'audio') return false;
  const m = (mime || '').toLowerCase();
  if (m.startsWith('video/')) return true;
  if (m.startsWith('image/') || m.startsWith('audio/')) return false;
  const u = (previewUrl || '').toLowerCase();
  if (/\.(mp4|mov|webm|mkv|avi|m4v)(\?.*)?$/i.test(u)) return true;
  if (/\.(png|jpe?g|webp|gif|bmp|avif|svg)(\?.*)?$/i.test(u)) return false;
  const st = (status || '').toLowerCase();
  return st.includes('video') || st.includes('render');
}

export interface StudioObjectInspectorProps {
  /** When true (e.g. inside 3-pane studio workspaces), always dock as an elevated right overlay so the center monitor is never squished. */
  overlayMode?: boolean;
}

/**
 * Global Unified Object Contextual Inspector (OOUX + Contextual UI + Progressive Disclosure).
 * Docks cleanly on the right side of the studio whenever a Character, Prop, Scene, Style, Image, Video, Audio, or Shot is selected.
 * Capabilities follow the selected object in-place — zero bouncing across disconnected pages.
 */
export const StudioObjectInspector: React.FC<StudioObjectInspectorProps> = ({ overlayMode = false }) => {
  const navigate = useNavigate();
  const {
    selectedStudioObject,
    closeObjectInspector,
    inspectStudioObject,
    bumpStudioObjectsVersion,
    backendOnline,
    activeProjectId,
    projects,
    openStudioDrawer,
    appendClipToTrack,
    updateProjectSettings,
    setToast,
  } = useStudioStore();

  const [packRecord, setPackRecord] = useState<StudioObjectPackData | null>(null);
  const [loadingPack, setLoadingPack] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [analysisText, setAnalysisText] = useState<string | null>(null);

  // Editable object fields (Character / Prop / Scene / Style)
  const [appearanceDraft, setAppearanceDraft] = useState('');
  const [wardrobeDraft, setWardrobeDraft] = useState('');
  const [voiceProfile, setVoiceProfile] = useState<string>('cool_female');
  const [expressionDraft, setExpressionDraft] = useState<string>('克制平静');
  const [consistencyWeight, setConsistencyWeight] = useState<number>(1.0);
  const [sceneMood, setSceneMood] = useState<string>('');
  const [shotNoteLabel, setShotNoteLabel] = useState('镜 01');
  const [shotNoteDetail, setShotNoteDetail] = useState('');
  const [uploadingRef, setUploadingRef] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const pid = selectedStudioObject?.projectId || activeProjectId || projects[0]?.id || 'workspace-default';
  const currentProject = useMemo(() => projects.find((p) => p.id === pid), [projects, pid]);

  // Close cleanly on Escape key
  useEffect(() => {
    if (!selectedStudioObject) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag && ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
        closeObjectInspector();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedStudioObject, closeObjectInspector]);

  const selectedPackId = selectedStudioObject?.kind === 'pack' ? selectedStudioObject.id : '';
  const selectedPackTypeKey = selectedStudioObject?.kind === 'pack' ? selectedStudioObject.packType : '';

  // Hydrate local form fields immediately whenever the selected object changes
  useEffect(() => {
    setAnalysisText(null);
    setBusyAction(null);
    if (!selectedStudioObject) {
      setPackRecord(null);
      return;
    }

    if (selectedStudioObject.kind === 'pack') {
      const seed = selectedStudioObject.pack || null;
      if (seed) {
        setPackRecord(seed);
        const attrs = (seed.attributes || {}) as Record<string, unknown>;
        setAppearanceDraft(String(attrs.appearance || ''));
        setWardrobeDraft(String(attrs.costume || seed.description || ''));
        setVoiceProfile(String(attrs.voice_profile || 'cool_female'));
        setExpressionDraft(String(attrs.default_expression || '克制平静'));
        setSceneMood(String(attrs.mood || ''));
        const firstAid = seed.ref_asset_ids?.[0];
        const w = firstAid ? Number(seed.ref_weights?.[firstAid] ?? 1.0) : Number(attrs.consistency_weight ?? 1.0);
        setConsistencyWeight(Number.isFinite(w) ? Math.min(1.5, Math.max(0.4, w)) : 1.0);
      }
      return;
    }

    if (selectedStudioObject.kind === 'character_bible') {
      setPackRecord(null);
      setAppearanceDraft(selectedStudioObject.appearance || '');
      setWardrobeDraft(selectedStudioObject.costume || '');
      setVoiceProfile(selectedStudioObject.voice || 'cool_female');
      setExpressionDraft(selectedStudioObject.expression || '克制平静');
      const existingChars = Array.isArray((currentProject?.settings as Record<string, unknown> | undefined)?.characters)
        ? ((currentProject?.settings as Record<string, unknown>).characters as Array<Record<string, unknown>>)
        : [];
      const matchedChar = existingChars.find(
        (c) => String(c.id || c.name || '') === selectedStudioObject.id || String(c.name || '') === selectedStudioObject.name,
      );
      const w = Number(matchedChar?.consistency_weight ?? 1.0);
      setConsistencyWeight(Number.isFinite(w) ? Math.min(1.5, Math.max(0.4, w)) : 1.0);
      return;
    }

    setPackRecord(null);
  }, [selectedStudioObject]);

  // Remote pack hydration keyed strictly on pack id + packType with cancellation guard (R13-P1-1)
  useEffect(() => {
    if (!backendOnline || !selectedPackId || !selectedPackTypeKey) return;
    let cancelled = false;
    setLoadingPack(true);
    narralumeApi
      .listReferencePacks(undefined, selectedPackTypeKey)
      .then((res) => {
        if (cancelled) return;
        const found = (res.items || []).find((x) => String(x.id) === selectedPackId) as
          | StudioObjectPackData
          | undefined;
        if (found) {
          setPackRecord(found);
          const attrs = (found.attributes || {}) as Record<string, unknown>;
          setAppearanceDraft(String(attrs.appearance || ''));
          setWardrobeDraft(String(attrs.costume || found.description || ''));
          setVoiceProfile(String(attrs.voice_profile || 'cool_female'));
          setExpressionDraft(String(attrs.default_expression || '克制平静'));
          setSceneMood(String(attrs.mood || ''));
          const firstAid = found.ref_asset_ids?.[0];
          const w = firstAid ? Number(found.ref_weights?.[firstAid] ?? 1.0) : Number(attrs.consistency_weight ?? 1.0);
          setConsistencyWeight(Number.isFinite(w) ? Math.min(1.5, Math.max(0.4, w)) : 1.0);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingPack(false);
      });
    return () => {
      cancelled = true;
    };
  }, [backendOnline, selectedPackId, selectedPackTypeKey]);

  if (!selectedStudioObject) return null;

  const isPack = selectedStudioObject.kind === 'pack';
  const isCharBible = selectedStudioObject.kind === 'character_bible';
  const isCharacterObj = (isPack && selectedStudioObject.packType === 'character') || isCharBible;
  const packType: StudioPackType = isPack ? selectedStudioObject.packType : 'character';
  const activePackMeta = PACK_TYPE_META[packType];
  const refAssetIds = packRecord?.ref_asset_ids || [];
  const primaryPackAssetId = refAssetIds[0];
  const primaryPackPreview = primaryPackAssetId ? `/api/v1/assets/${primaryPackAssetId}/thumbnail` : undefined;

  const resolvedMediaAssetId =
    selectedStudioObject.kind === 'asset'
      ? selectedStudioObject.id
      : selectedStudioObject.kind === 'shot'
        ? selectedStudioObject.assetId || extractAssetIdFromUrl(selectedStudioObject.previewUrl)
        : primaryPackAssetId;

  const resolvedPreviewUrl =
    selectedStudioObject.kind === 'asset'
      ? selectedStudioObject.previewUrl || `/api/v1/assets/${selectedStudioObject.id}/content`
      : selectedStudioObject.kind === 'shot'
        ? selectedStudioObject.previewUrl
        : primaryPackPreview;

  const shotMediaKind: 'image' | 'video' | 'audio' =
    selectedStudioObject.kind === 'asset'
      ? selectedStudioObject.mediaKind
      : selectedStudioObject.kind === 'shot'
        ? inferIsVideo(undefined, selectedStudioObject.mime, selectedStudioObject.previewUrl, selectedStudioObject.status)
          ? 'video'
          : 'image'
        : 'image';

  const voiceLabel = VOICE_PRESETS.find((v) => v.id === voiceProfile)?.label || voiceProfile;

  const buildCharacterPrompt = (mode: 'image' | 'video' | 'wardrobe' | 'digital_human'): string => {
    const objName = selectedStudioObject.kind === 'shot' ? selectedStudioObject.title : selectedStudioObject.name;
    const mention = isPack ? `@[${objName}](${selectedStudioObject.id})` : objName;
    const look = [appearanceDraft.trim(), wardrobeDraft.trim()].filter(Boolean).join('，');
    const expr = expressionDraft.trim();
    const mood = sceneMood.trim();
    if (mode === 'digital_human') {
      return `${mention}${look ? `，${look}` : ''}${expr ? `，神情${expr}` : ''}，声线偏向${voiceLabel}，正对镜头自然口播表达`;
    }
    if (mode === 'wardrobe') {
      return `${mention} 人物保持面部一致，更换服装造型为：${wardrobeDraft.trim() || look || '质感电影风衣造型'}${expr ? `，神情${expr}` : ''}`;
    }
    if (mode === 'video') {
      return `${mention}${look ? `，${look}` : ''}${expr && isCharacterObj ? `，神情${expr}` : ''}${mood ? `，${mood}` : ''}，电影级动态镜头与连贯外观锁定`;
    }
    return `${mention}${look ? `，${look}` : ''}${expr && isCharacterObj ? `，神情${expr}` : ''}${mood ? `，${mood}` : ''}，电影感构图与稳定细节还原`;
  };

  const persistPackPatch = async (
    patch: {
      description?: string;
      ref_asset_ids?: string[];
      ref_weights?: Record<string, number>;
      attributes?: Record<string, unknown>;
      shot_states?: Array<{ shot_label: string; wardrobe: string; expression: string; note: string }>;
    },
    successMsg: string,
  ) => {
    if (!isPack) return;
    setSaving(true);
    try {
      const mergedAttrs = {
        ...(packRecord?.attributes || {}),
        ...(patch.attributes || {}),
      };
      const payload = {
        ...patch,
        ...(patch.attributes ? { attributes: mergedAttrs } : {}),
      };
      if (backendOnline) {
        await narralumeApi.updateReferencePack(selectedStudioObject.id, payload);
      }
      const nextPack: StudioObjectPackData = {
        id: selectedStudioObject.id,
        project_id: packRecord?.project_id ?? pid,
        pack_type: selectedStudioObject.packType,
        name: selectedStudioObject.name,
        description: patch.description ?? packRecord?.description ?? '',
        ref_asset_ids: patch.ref_asset_ids ?? packRecord?.ref_asset_ids ?? [],
        ref_weights: patch.ref_weights ?? packRecord?.ref_weights ?? {},
        attributes: mergedAttrs,
        shot_states: patch.shot_states ?? packRecord?.shot_states ?? [],
      };
      setPackRecord(nextPack);
      inspectStudioObject({ ...selectedStudioObject, pack: nextPack });
      bumpStudioObjectsVersion();
      setToast(successMsg, 'success');
    } catch (err) {
      setToast(`保存对象设定失败：${formatApiError(err)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const persistCharacterBiblePatch = async (
    next: { appearance?: string; costume?: string; voice?: string; expression?: string; consistency_weight?: number },
    successMsg: string,
  ) => {
    if (!isCharBible || !currentProject) return;
    setSaving(true);
    try {
      const existing = Array.isArray((currentProject.settings as Record<string, unknown> | undefined)?.characters)
        ? ((currentProject.settings as Record<string, unknown>).characters as Array<Record<string, unknown>>)
        : [];
      let matched = false;
      let matchedDbId = '';
      const updated = existing.map((c) => {
        const cid = String(c.id || c.name || '');
        if (cid !== selectedStudioObject.id && String(c.name || '') !== selectedStudioObject.name) return c;
        matched = true;
        if (typeof c.id === 'string' && c.id && c.id !== selectedStudioObject.name && !c.id.startsWith('local-')) {
          matchedDbId = c.id;
        }
        return {
          ...c,
          ...(next.appearance !== undefined ? { appearance: next.appearance } : {}),
          ...(next.costume !== undefined ? { costume: next.costume } : {}),
          ...(next.voice !== undefined ? { voice: next.voice } : {}),
          ...(next.expression !== undefined ? { expression: next.expression } : {}),
          ...(next.consistency_weight !== undefined ? { consistency_weight: next.consistency_weight } : {}),
        };
      });
      const resolvedAppearance = next.appearance ?? selectedStudioObject.appearance ?? '';
      const resolvedCostume = next.costume ?? selectedStudioObject.costume ?? '';
      const resolvedVoice = next.voice ?? selectedStudioObject.voice ?? voiceProfile;
      const resolvedExpr = next.expression ?? selectedStudioObject.expression ?? expressionDraft;
      const resolvedWeight = next.consistency_weight ?? Number(consistencyWeight.toFixed(2));
      if (!matched) {
        updated.push({
          id: selectedStudioObject.id || selectedStudioObject.name,
          name: selectedStudioObject.name,
          role: selectedStudioObject.role || '角色',
          appearance: resolvedAppearance,
          costume: resolvedCostume,
          voice: resolvedVoice,
          expression: resolvedExpr,
          consistency_weight: resolvedWeight,
        });
      }
      await updateProjectSettings(currentProject.id, { characters: updated });
      const candidateDbId =
        matchedDbId ||
        (selectedStudioObject.id &&
        selectedStudioObject.id !== selectedStudioObject.name &&
        !selectedStudioObject.id.startsWith('local-') &&
        !selectedStudioObject.id.startsWith('char-draft-')
          ? selectedStudioObject.id
          : '');
      if (backendOnline && candidateDbId) {
        try {
          await narralumeApi.updateCharacter(candidateDbId, {
            name: selectedStudioObject.name,
            role: selectedStudioObject.role || '角色',
            appearance: resolvedAppearance,
            costume: resolvedCostume,
            voice_profile: {
              preset: resolvedVoice,
              expression: resolvedExpr,
              consistency_weight: resolvedWeight,
            },
          });
          bumpStudioObjectsVersion();
        } catch {
          // Character may exist only in project.settings.characters rather than DB table
        }
      }
      inspectStudioObject({
        ...selectedStudioObject,
        ...(next.appearance !== undefined ? { appearance: next.appearance } : {}),
        ...(next.costume !== undefined ? { costume: next.costume } : {}),
        ...(next.voice !== undefined ? { voice: next.voice } : {}),
        ...(next.expression !== undefined ? { expression: next.expression } : {}),
      });
      setToast(successMsg, 'success');
    } catch (err) {
      setToast(`更新角色圣经失败：${formatApiError(err)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const persistConsistencyWeight = async (nextVal: number) => {
    const rounded = Number(Math.min(1.5, Math.max(0.4, nextVal)).toFixed(2));
    setConsistencyWeight(rounded);
    if (isPack) {
      const nextWeights: Record<string, number> = { ...(packRecord?.ref_weights || {}) };
      for (const aid of refAssetIds) {
        nextWeights[aid] = rounded;
      }
      await persistPackPatch(
        {
          ref_weights: nextWeights,
          attributes: { consistency_weight: rounded },
        },
        `已更新「${selectedStudioObject.name}」一致性锁定强度为 ${Math.round(rounded * 100)}%`,
      );
    } else if (isCharBible) {
      await persistCharacterBiblePatch(
        { consistency_weight: rounded },
        `已更新角色「${selectedStudioObject.name}」一致性锁定强度为 ${Math.round(rounded * 100)}%`,
      );
    }
  };

  const handleSaveProfile = async () => {
    if (isPack) {
      const nextWeights: Record<string, number> = { ...(packRecord?.ref_weights || {}) };
      for (const aid of refAssetIds) {
        nextWeights[aid] = Number(consistencyWeight.toFixed(2));
      }
      await persistPackPatch(
        {
          description: wardrobeDraft.trim(),
          ref_weights: nextWeights,
          attributes: {
            appearance: appearanceDraft.trim(),
            costume: wardrobeDraft.trim(),
            voice_profile: voiceProfile,
            default_expression: expressionDraft,
            mood: sceneMood.trim(),
            consistency_weight: Number(consistencyWeight.toFixed(2)),
          },
        },
        `已保存「${selectedStudioObject.name}」的对象设定`,
      );
    } else if (isCharBible) {
      await persistCharacterBiblePatch(
        {
          appearance: appearanceDraft.trim(),
          costume: wardrobeDraft.trim(),
          voice: voiceProfile,
          expression: expressionDraft,
          consistency_weight: Number(consistencyWeight.toFixed(2)),
        },
        `已更新角色「${selectedStudioObject.name}」的外貌、服装、声线与表情`,
      );
    }
  };

  const handlePromoteCharBibleToPack = async () => {
    if (!isCharBible) return;
    if (!backendOnline) {
      setToast('启动主控服务后可将角色一键存为全站复用角色参考包', 'warning');
      return;
    }
    setBusyAction('promote_pack');
    try {
      const created = await narralumeApi.createReferencePack({
        project_id: pid,
        pack_type: 'character',
        name: selectedStudioObject.name,
        description: wardrobeDraft.trim() || appearanceDraft.trim() || selectedStudioObject.role || '',
        attributes: {
          appearance: appearanceDraft.trim(),
          costume: wardrobeDraft.trim(),
          voice_profile: voiceProfile,
          default_expression: expressionDraft,
          consistency_weight: Number(consistencyWeight.toFixed(2)),
        },
      });
      bumpStudioObjectsVersion();
      const newPack = created as unknown as StudioObjectPackData;
      if (newPack?.id) {
        inspectStudioObject({
          kind: 'pack',
          id: newPack.id,
          packType: 'character',
          name: newPack.name || selectedStudioObject.name,
          projectId: pid,
          pack: newPack,
        });
      }
      setToast(`已将「${selectedStudioObject.name}」升级为全站可复用角色参考包`, 'success');
    } catch (err) {
      setToast(`保存角色参考包失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadAngleImage = async (file?: File | null) => {
    if (!file || !isPack) return;
    if (!backendOnline) {
      setToast('请先连接主控服务后再上传角色参考图', 'warning');
      return;
    }
    setUploadingRef(true);
    try {
      const uploaded = await narralumeApi.uploadAssetFile(file, pid);
      const aid = String(uploaded?.id || '');
      if (!aid) throw new Error('未返回素材 ID');
      const nextIds = Array.from(new Set([...refAssetIds, aid]));
      const nextWeights = { ...(packRecord?.ref_weights || {}), [aid]: Number(consistencyWeight.toFixed(2)) };
      await persistPackPatch(
        { ref_asset_ids: nextIds, ref_weights: nextWeights },
        `已为「${selectedStudioObject.name}」追加新的参考图`,
      );
    } catch (err) {
      setToast(`上传参考图失败：${formatApiError(err)}`, 'error');
    } finally {
      setUploadingRef(false);
    }
  };

  const handleAppendShotState = async () => {
    if (!isPack) return;
    if (!shotNoteDetail.trim()) {
      setToast('请填写该镜头的服装、表情或道具状态备注', 'warning');
      return;
    }
    const nextStates = [
      ...(packRecord?.shot_states || []),
      {
        shot_label: shotNoteLabel.trim() || '镜 01',
        wardrobe: shotNoteDetail.trim(),
        expression: expressionDraft || '延续主状态',
        note: '跨镜头一致性锁定',
      },
    ];
    await persistPackPatch({ shot_states: nextStates }, `已记录「${selectedStudioObject.name}」的防穿帮状态`);
    setShotNoteDetail('');
  };

  const handleSaveAssetAsPack = async (targetType: StudioPackType) => {
    if (!resolvedMediaAssetId) {
      setToast('当前对象尚未入库，请先上传或生成画面后再存入参考包', 'warning');
      return;
    }
    const meta = PACK_TYPE_META[targetType];
    if (!backendOnline) {
      navigate('/media?tab=packs');
      return;
    }
    setBusyAction(`save_pack_${targetType}`);
    try {
      const labelBase =
        selectedStudioObject.kind === 'shot' ? selectedStudioObject.title : selectedStudioObject.name;
      const created = await narralumeApi.createReferencePack({
        project_id: pid,
        pack_type: targetType,
        name: `${labelBase.slice(0, 14)}·${meta.short}`,
        description: `从对象操控台一键锁定为${meta.label}参考包`,
        ref_asset_ids: [resolvedMediaAssetId],
        ref_weights: { [resolvedMediaAssetId]: 1.0 },
      });
      bumpStudioObjectsVersion();
      const newPack = created as unknown as StudioObjectPackData;
      setToast(`已存为${meta.label}参考包，可随时原地调锁脸、服装与声线`, 'success');
      if (newPack?.id) {
        inspectStudioObject({
          kind: 'pack',
          id: newPack.id,
          packType: targetType,
          name: newPack.name || labelBase,
          projectId: pid,
          pack: newPack,
        });
      }
    } catch (err) {
      setToast(`存入参考包失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnderstandMedia = async () => {
    if (!backendOnline) {
      setToast('连接主控服务后可使用 AI 读图与视听分析', 'warning');
      return;
    }
    if (!resolvedMediaAssetId) {
      setToast('当前对象尚未关联已入库素材', 'warning');
      return;
    }
    setBusyAction('understand');
    try {
      const res = await narralumeApi.directorUnderstandMedia(
        pid,
        resolvedMediaAssetId,
        shotMediaKind === 'video'
          ? '请用简洁中文分析这段视频镜头的景别运镜、光影节奏，并给出 2 条可直接提升成片质感的优化建议。'
          : '请用简洁中文分析这张画面的主体构图、光线色调，并给出 2 条可直接提升电影感的修改建议。',
      );
      setAnalysisText(String(res.summary || '已完成画面分析'));
      setToast('AI 画面分析已完成', 'success');
    } catch (err) {
      setToast(`AI 分析失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitJobAction = async (kind: 'upscale' | 'interpolate' | 'asr' | 'reframe') => {
    if (!backendOnline) {
      setToast('请先连接主控服务再提交算力任务', 'warning');
      return;
    }
    if (!resolvedMediaAssetId) {
      setToast('当前对象尚未入库，无法提交任务', 'warning');
      return;
    }
    setBusyAction(kind);
    try {
      const shotIdParam = selectedStudioObject.kind === 'shot' ? selectedStudioObject.id : undefined;
      if (kind === 'upscale') {
        await narralumeApi.createJob(
          pid,
          'enhance.video',
          { mode: 'upscale', scale_factor: 2, shot_id: shotIdParam, source_asset_id: resolvedMediaAssetId },
          [resolvedMediaAssetId],
        );
        setToast('已提交 4K 超分放大任务至主力算力队列', 'success');
      } else if (kind === 'interpolate') {
        await narralumeApi.createJob(
          pid,
          'enhance.video',
          { mode: 'interpolate', target_fps: 60, multiplier: 2, shot_id: shotIdParam, source_asset_id: resolvedMediaAssetId },
          [resolvedMediaAssetId],
        );
        setToast('已提交 60fps 丝滑补帧任务至算力队列', 'success');
      } else if (kind === 'asr') {
        await narralumeApi.createJob(
          pid,
          'asr.transcribe',
          { shot_id: shotIdParam, language: 'zh', source_asset_id: resolvedMediaAssetId },
          [resolvedMediaAssetId],
        );
        setToast('已提交离线语音识别字幕任务（完成后自动回流字幕轨）', 'success');
      } else if (kind === 'reframe') {
        const res = await narralumeApi.exportSmartReframe(pid, resolvedMediaAssetId, '9:16', true);
        setToast(String(res.message || '已生成 9:16 智能竖屏构图版本'), 'success');
      }
    } catch (err) {
      setToast(`提交任务失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendToTimeline = (lane: 'V1' | 'A1' | 'A2') => {
    const labelText =
      selectedStudioObject.kind === 'shot' ? selectedStudioObject.title : selectedStudioObject.name;
    appendClipToTrack(pid, lane, {
      asset_id: resolvedMediaAssetId || selectedStudioObject.id,
      shot_id: selectedStudioObject.kind === 'shot' ? selectedStudioObject.id : undefined,
      label: labelText,
      duration_frames: selectedStudioObject.kind === 'shot' ? selectedStudioObject.durationFrames || 120 : 120,
      preview_url: resolvedPreviewUrl,
    });
    setToast(`已将「${labelText}」加入多轨时间线（${lane}）`, 'success', {
      label: '前往精剪',
      route: `/projects/${pid}/manual`,
    });
  };

  const objectBadge = (() => {
    if (isCharBible) return { label: '人物角色', Icon: UserCheck };
    if (isPack) return { label: activePackMeta.label, Icon: activePackMeta.icon };
    if (selectedStudioObject.kind === 'shot') {
      return shotMediaKind === 'video'
        ? { label: '视频镜头', Icon: Film }
        : { label: '分镜画面', Icon: ImageIcon };
    }
    if (selectedStudioObject.mediaKind === 'video') return { label: '视频素材', Icon: Film };
    if (selectedStudioObject.mediaKind === 'audio') return { label: '音频素材', Icon: Music };
    return { label: '图片素材', Icon: ImageIcon };
  })();

  const ObjectIcon = objectBadge.Icon;
  const headerTitle = selectedStudioObject.kind === 'shot' ? selectedStudioObject.title : selectedStudioObject.name;
  const canExtendVideo =
    shotMediaKind === 'video' &&
    Boolean(resolvedMediaAssetId || (resolvedPreviewUrl && !resolvedPreviewUrl.startsWith('/studio-art/')));

  return (
    <aside
      data-testid="studio-object-inspector"
      aria-label="对象上下文操控台"
      className={
        overlayMode
          ? 'fixed bottom-14 right-0 top-[48px] z-30 flex w-[min(392px,94vw)] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--surface)]/98 text-[var(--text)] shadow-2xl backdrop-blur-xl md:bottom-0'
          : 'fixed bottom-14 right-0 top-[48px] z-30 flex w-[min(392px,94vw)] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--surface)]/98 text-[var(--text)] shadow-2xl backdrop-blur-xl md:bottom-0 xl:static xl:bottom-auto xl:top-auto xl:z-20 xl:h-full xl:w-[376px] xl:shadow-none'
      }
    >
      {/* Top Object Identity Header */}
      <div className="flex items-start justify-between gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent)]">
              <ObjectIcon className="h-3 w-3" />
              <span>{objectBadge.label}</span>
            </span>
            {loadingPack && <Loader2 className="h-3 w-3 animate-spin text-[var(--muted)]" />}
          </div>
          <div className="mt-1 truncate text-[14.5px] font-semibold text-[var(--text)]" title={headerTitle}>
            {headerTitle}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isPack && (
            <button
              type="button"
              title="复制 @ 引用标记，粘贴至任意提示词锁定外观"
              onClick={() => {
                navigator.clipboard?.writeText(`@[${selectedStudioObject.name}](${selectedStudioObject.id})`).catch(() => {});
                setToast(`已复制「@${selectedStudioObject.name}」`, 'success');
              }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
            >
              <span className="inline-flex items-center gap-1">
                <Copy className="h-3 w-3" />
                <span>@引用</span>
              </span>
            </button>
          )}
          <button
            type="button"
            data-testid="studio-object-inspector-close"
            onClick={closeObjectInspector}
            aria-label="关闭对象操控台"
            className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Contextual Controls Body */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3.5 text-[12px]">
        {/* ============================================================
            MODE 1: CHARACTER / PROP / SCENE / STYLE OBJECT INSPECTOR
           ============================================================ */}
        {(isPack || isCharBible) && (
          <>
            {/* Section 1: Visual Consistency Lock & Reference Angles */}
            <section className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                  <UserCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>{isCharacterObj ? '人物一致性锁脸' : `${activePackMeta.short}外观一致性锁定`}</span>
                </span>
                {isPack && (
                  <>
                    <button
                      type="button"
                      disabled={uploadingRef}
                      onClick={() => uploadInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-50"
                    >
                      <Upload className="h-3 w-3" />
                      <span>{uploadingRef ? '上传中…' : '+ 追加参考图'}</span>
                    </button>
                    <input
                      ref={uploadInputRef}
                      type="file"
                      accept="image/*,video/*"
                      className="hidden"
                      onChange={(e) => {
                        void handleUploadAngleImage(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </>
                )}
              </div>

              {isPack ? (
                refAssetIds.length > 0 ? (
                  <div className="grid grid-cols-4 gap-1.5">
                    {refAssetIds.slice(0, 8).map((aid) => (
                      <div
                        key={aid}
                        className="aspect-square overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#141414]"
                      >
                        <MediaPreview
                          src={`/api/v1/assets/${aid}/thumbnail`}
                          alt={selectedStudioObject.name}
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)]/50 px-3 py-3 text-center text-[11px] text-[var(--muted)]">
                    尚未绑定参考图，点击右上角「+ 追加参考图」上传正脸/多角度图即可锁脸一致
                  </div>
                )
              ) : (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-[11px] text-[var(--muted)]">
                  <span>本角色来自当前剧本圣经，可一键升级为全站角色参考包绑定锁脸图。</span>
                  <button
                    type="button"
                    disabled={busyAction === 'promote_pack'}
                    onClick={() => void handlePromoteCharBibleToPack()}
                    className="shrink-0 rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                  >
                    {busyAction === 'promote_pack' ? '升级中…' : '存为锁脸包'}
                  </button>
                </div>
              )}

              {/* Consistency Weight Radix Slider + Quick Tiers */}
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[var(--muted)]">
                    一致性锁定强度{' '}
                    <span className="timecode font-semibold text-[var(--text)]">
                      {Math.round(consistencyWeight * 100)}%
                    </span>
                  </span>
                  <div className="flex items-center gap-1">
                    {WEIGHT_PRESETS.map((wp) => (
                      <button
                        key={wp.label}
                        type="button"
                        onClick={() => void persistConsistencyWeight(wp.value)}
                        className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium transition ${
                          Math.abs(consistencyWeight - wp.value) < 0.15
                            ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {wp.label}
                      </button>
                    ))}
                  </div>
                </div>
                <StudioSlider
                  min={0.4}
                  max={1.5}
                  step={0.05}
                  value={consistencyWeight}
                  defaultValue={1.0}
                  ariaLabel="一致性锁定强度"
                  onValueChange={setConsistencyWeight}
                  onValueCommit={(val) => void persistConsistencyWeight(val)}
                />
              </div>
            </section>

            {/* Section 2: Wardrobe / Look / Appearance (or Prop/Scene/Style Details) */}
            <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                  <Shirt className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>
                    {isCharacterObj
                      ? '服装与造型锚点'
                      : packType === 'product'
                        ? '材质与外观细节'
                        : packType === 'scene'
                          ? '空间布局与光影氛围'
                          : '色调与画面质感'}
                  </span>
                </span>
                {isCharacterObj && (
                  <button
                    type="button"
                    onClick={() =>
                      openStudioDrawer('image', {
                        subMode: 'image_edit',
                        assetId: primaryPackAssetId,
                        ...(isPack ? { packIds: [selectedStudioObject.id] } : {}),
                        promptPrefill: buildCharacterPrompt('wardrobe'),
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <Wand2 className="h-3 w-3 text-[var(--accent)]" />
                    <span>原地换装 / 试妆</span>
                  </button>
                )}
              </div>

              {isCharacterObj && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--muted)]">外貌与五官特征</div>
                  <textarea
                    rows={2}
                    value={appearanceDraft}
                    onChange={(e) => setAppearanceDraft(e.target.value)}
                    placeholder="描述年龄感、五官、发型与标志性体态特征（如：25岁女性、黑长直发、左眉淡疤）"
                    className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                  />
                </div>
              )}

              <div className="space-y-1">
                {isCharacterObj && <div className="text-[11px] font-medium text-[var(--muted)]">服装与随身配饰</div>}
                <textarea
                  rows={2}
                  value={wardrobeDraft}
                  onChange={(e) => setWardrobeDraft(e.target.value)}
                  placeholder={
                    isCharacterObj
                      ? '描述主服装、材质色彩与标志性配饰（如：深炭色风衣、银色怀表）'
                      : '补充该对象的关键视觉锚点，生成镜头时自动保持一致'
                  }
                  className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                />
              </div>

              <div className="flex flex-wrap gap-1">
                {(isCharacterObj
                  ? WARDROBE_QUICK_TAGS
                  : packType === 'scene'
                    ? SCENE_MOOD_TAGS
                    : STYLE_TEXTURE_TAGS
                ).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      if (packType === 'scene' && !isCharacterObj) {
                        setSceneMood(tag);
                      } else {
                        setWardrobeDraft((prev) => (prev.includes(tag) ? prev : prev.trim() ? `${prev.trim()}，${tag}` : tag));
                      }
                    }}
                    className={`rounded-full border px-2 py-0.5 text-[10.5px] transition ${
                      (packType === 'scene' && sceneMood === tag) || wardrobeDraft.includes(tag)
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                    }`}
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            </section>

            {/* Section 3 & 4 (Character-Specific): Dedicated Voice & Expression Controls */}
            {isCharacterObj && (
              <>
                <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                      <Volume2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>专属声线与口播</span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('audio', {
                          subMode: 'audio_tts',
                          ...(isPack ? { packIds: [selectedStudioObject.id] } : {}),
                          promptPrefill: `${selectedStudioObject.name}（${voiceLabel}，情绪：${expressionDraft}）配音台词`,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      <Mic className="h-3 w-3 text-[var(--accent)]" />
                      <span>试听 / 配音</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {VOICE_PRESETS.map((vp) => {
                      const active = voiceProfile === vp.id;
                      return (
                        <button
                          key={vp.id}
                          type="button"
                          onClick={() => setVoiceProfile(vp.id)}
                          className={`rounded-xl border px-2.5 py-1.5 text-left transition ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                              : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[11.5px] font-medium">
                            <span>{vp.label}</span>
                            {active && <Check className="h-3 w-3 text-[var(--accent)]" />}
                          </div>
                          <div className="text-[10px] opacity-75">{vp.hint}</div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                    <Smile className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>默认表情与演出情绪</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {EXPRESSION_PRESETS.map((expr) => {
                      const active = expressionDraft === expr;
                      return (
                        <button
                          key={expr}
                          type="button"
                          onClick={() => setExpressionDraft(expr)}
                          className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                          }`}
                        >
                          {expr}
                        </button>
                      );
                    })}
                  </div>
                </section>
              </>
            )}

            {/* Save Profile Button */}
            <button
              type="button"
              data-testid="inspector-save-object-btn"
              disabled={saving}
              onClick={() => void handleSaveProfile()}
              className="btn-iris flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-[12.5px] font-semibold disabled:opacity-55"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              <span>{saving ? '正在保存…' : '保存当前对象设定'}</span>
            </button>

            {/* Direct Contextual Actions for this Object */}
            <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
              <div className="text-[11.5px] font-semibold text-[var(--muted)]">带着此对象直接创作</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    openStudioDrawer('image', {
                      subMode: 'image',
                      assetId: primaryPackAssetId,
                      ...(isPack ? { packIds: [selectedStudioObject.id] } : {}),
                      promptPrefill: buildCharacterPrompt('image'),
                    })
                  }
                  className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>以此{activePackMeta.short}生图</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    openStudioDrawer('video', {
                      subMode: 'video',
                      assetId: primaryPackAssetId,
                      ...(isPack ? { packIds: [selectedStudioObject.id] } : {}),
                      promptPrefill: buildCharacterPrompt('video'),
                    })
                  }
                  className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                >
                  <Film className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>以此{activePackMeta.short}生视频</span>
                </button>
                {isCharacterObj && (
                  <button
                    type="button"
                    onClick={() =>
                      openStudioDrawer('video', {
                        subMode: 'digital_human',
                        assetId: primaryPackAssetId,
                        ...(isPack ? { packIds: [selectedStudioObject.id] } : {}),
                        promptPrefill: buildCharacterPrompt('digital_human'),
                      })
                    }
                    className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                  >
                    <UserSquare2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>数字人口播</span>
                  </button>
                )}
                {packType === 'scene' && !isCharacterObj && (
                  <button
                    type="button"
                    onClick={() =>
                      openStudioDrawer('camera', {
                        assetId: primaryPackAssetId,
                        ...(isPack ? { packIds: [selectedStudioObject.id] } : {}),
                        promptPrefill: buildCharacterPrompt('video'),
                      })
                    }
                    className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                  >
                    <Camera className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>3D 导演运镜</span>
                  </button>
                )}
                {isPack && (
                  <button
                    type="button"
                    onClick={() => {
                      const swapType = selectedStudioObject.packType === 'style' ? 'scene' : selectedStudioObject.packType;
                      const sp = new URLSearchParams({
                        view: 'breakdown',
                        projectId: pid,
                        swapPackId: selectedStudioObject.id,
                        swapTarget: swapType,
                      });
                      if (primaryPackAssetId) sp.set('swapAssetId', primaryPackAssetId);
                      navigate(`/viral?${sp.toString()}`);
                    }}
                    className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                  >
                    <SplitSquareHorizontal className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>爆款替换主角/道具</span>
                  </button>
                )}
              </div>
            </section>

            {/* Progressive Disclosure: Cross-Shot Continuity Notes */}
            {isPack && (
              <details className="group/notes rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/50">
                <summary className="flex cursor-pointer select-none list-none items-center justify-between px-3 py-2.5 text-[12px] font-medium text-[var(--text)] [&::-webkit-details-marker]:hidden">
                  <span className="inline-flex items-center gap-1.5">
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--muted)] transition-transform group-open/notes:rotate-90" />
                    <span>跨镜头防穿帮记录</span>
                  </span>
                  <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                    {(packRecord?.shot_states || []).length} 条
                  </span>
                </summary>
                <div className="space-y-2 border-t border-[var(--border-subtle)] p-3">
                  {(packRecord?.shot_states || []).map((st, idx) => (
                    <div
                      key={`${st.shot_label}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)] px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="font-semibold text-[var(--accent)]">{st.shot_label}</span>
                      <span className="flex-1 truncate text-[var(--text)]">{st.wardrobe}</span>
                      <span className="text-[var(--muted)]">{st.expression}</span>
                    </div>
                  ))}
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={shotNoteLabel}
                      onChange={(e) => setShotNoteLabel(e.target.value)}
                      placeholder="镜号"
                      className="w-16 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px]"
                    />
                    <input
                      type="text"
                      value={shotNoteDetail}
                      onChange={(e) => setShotNoteDetail(e.target.value)}
                      placeholder="记录服装/伤痕/道具变化…"
                      className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAppendShotState()}
                      className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </details>
            )}
          </>
        )}

        {/* ============================================================
            MODE 2: IMAGE / VIDEO / AUDIO / SHOT OBJECT INSPECTOR
           ============================================================ */}
        {!isPack && !isCharBible && (
          <>
            {/* Live Visual / Audio Stage Preview */}
            <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[#101010]">
              {shotMediaKind === 'audio' ? (
                <div className="space-y-3 bg-[var(--bg)] p-4">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Music className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-semibold text-[var(--text)]">{headerTitle}</div>
                      <div className="text-[11px] text-[var(--muted)]">音频素材 · 原地试听与音轨调度</div>
                    </div>
                  </div>
                  {resolvedPreviewUrl && <audio controls src={resolvedPreviewUrl} className="w-full" />}
                </div>
              ) : shotMediaKind === 'video' && resolvedPreviewUrl ? (
                <video
                  key={resolvedPreviewUrl}
                  controls
                  playsInline
                  preload="metadata"
                  src={resolvedPreviewUrl}
                  className="aspect-video w-full bg-black object-contain"
                />
              ) : (
                <div className="aspect-video w-full overflow-hidden">
                  <MediaPreview
                    src={resolvedPreviewUrl}
                    mime={selectedStudioObject.mime}
                    alt={headerTitle}
                    className="h-full w-full object-cover"
                  />
                </div>
              )}
            </div>

            {selectedStudioObject.kind === 'shot' && selectedStudioObject.prompt && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5 text-[11.5px] leading-relaxed text-[var(--muted)]">
                {selectedStudioObject.prompt}
              </div>
            )}

            {/* IMAGE CONTEXTUAL CAPABILITIES */}
            {shotMediaKind === 'image' && (
              <>
                <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
                  <div className="text-[11.5px] font-semibold text-[var(--muted)]">图片专属创作与精修</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('video', {
                          subMode: 'video',
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                          shotId: selectedStudioObject.kind === 'shot' ? selectedStudioObject.id : undefined,
                          promptPrefill: selectedStudioObject.kind === 'shot' ? selectedStudioObject.prompt : undefined,
                        })
                      }
                      className="btn-iris col-span-2 flex items-center justify-center gap-1.5 rounded-xl py-2 text-[12px] font-semibold"
                    >
                      <Film className="h-3.5 w-3.5" />
                      <span>以此图生成动态视频</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('image', {
                          subMode: 'image_edit',
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                        })
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Wand2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>局部改图 / 换装</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('image', {
                          subMode: 'image_layers',
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                        })
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>图片拆透明图层</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('video', {
                          subMode: 'digital_human',
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                        })
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <UserSquare2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>数字人口播</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('image', {
                          subMode: 'image_upscale',
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                        })
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>高清超分放大</span>
                    </button>
                  </div>
                </section>

                {/* Save Image as Reusable Object Reference Pack */}
                <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
                  <div className="text-[11.5px] font-semibold text-[var(--muted)]">锁定为可复用创作对象</div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['character', 'product', 'scene', 'style'] as StudioPackType[]).map((t) => {
                      const meta = PACK_TYPE_META[t];
                      const Icon = meta.icon;
                      return (
                        <button
                          key={t}
                          type="button"
                          disabled={busyAction === `save_pack_${t}`}
                          onClick={() => void handleSaveAssetAsPack(t)}
                          className="flex flex-col items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] py-2 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                        >
                          <Icon className="h-3.5 w-3.5 text-[var(--accent)]" />
                          <span>存{meta.short}</span>
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSendToTimeline('V1')}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-1.5 text-[11.5px] font-medium hover:border-[var(--accent)]"
                  >
                    <Scissors className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>加入多轨时间线（留在当前页）</span>
                  </button>
                </section>
              </>
            )}

            {/* VIDEO CONTEXTUAL CAPABILITIES */}
            {shotMediaKind === 'video' && (
              <>
                <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
                  <div className="text-[11.5px] font-semibold text-[var(--muted)]">视频镜头专属编辑能力</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('video', {
                          subMode: 'video_edit',
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                          shotId: selectedStudioObject.kind === 'shot' ? selectedStudioObject.id : undefined,
                        })
                      }
                      className="btn-iris flex items-center justify-center gap-1.5 rounded-xl py-2 text-[11.5px] font-semibold"
                    >
                      <Wand2 className="h-3.5 w-3.5" />
                      <span>局部精修 / 去物</span>
                    </button>
                    <button
                      type="button"
                      disabled={!canExtendVideo}
                      onClick={() =>
                        openStudioDrawer('video', {
                          subMode: 'extend',
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                          shotId: selectedStudioObject.kind === 'shot' ? selectedStudioObject.id : undefined,
                        })
                      }
                      className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2 text-[11.5px] font-medium hover:border-[var(--accent)] disabled:opacity-45"
                    >
                      <Film className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>末帧续写延长</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('audio', {
                          subMode: 'audio_lipsync',
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                        })
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Mic className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>配音与口型同步</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('camera', {
                          assetId: resolvedMediaAssetId,
                          previewUrl: resolvedPreviewUrl,
                          shotId: selectedStudioObject.kind === 'shot' ? selectedStudioObject.id : undefined,
                        })
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Camera className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>3D 导演运镜</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === 'upscale'}
                      onClick={() => void handleSubmitJobAction('upscale')}
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>4K 超分放大</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === 'interpolate'}
                      onClick={() => void handleSubmitJobAction('interpolate')}
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>60fps 丝滑补帧</span>
                    </button>
                  </div>
                </section>

                <section className="space-y-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
                  <div className="text-[11.5px] font-semibold text-[var(--muted)]">剪辑 · 切片 · 爆款联动</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleSendToTimeline('V1')}
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Scissors className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>加入时间线 V1</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === 'asr'}
                      onClick={() => void handleSubmitJobAction('asr')}
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Mic className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>识别时间码字幕</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/viral?view=shorts&projectId=${encodeURIComponent(pid)}${resolvedMediaAssetId ? `&assetId=${encodeURIComponent(resolvedMediaAssetId)}` : ''}`,
                        )
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <Clapperboard className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>长视频切竖屏</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/viral?view=breakdown&projectId=${encodeURIComponent(pid)}${resolvedMediaAssetId ? `&assetId=${encodeURIComponent(resolvedMediaAssetId)}` : ''}`,
                        )
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] font-medium hover:border-[var(--accent)]"
                    >
                      <SplitSquareHorizontal className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>爆款逐镜拆解</span>
                    </button>
                  </div>
                </section>
              </>
            )}

            {/* AUDIO CONTEXTUAL CAPABILITIES */}
            {shotMediaKind === 'audio' && (
              <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3">
                <div className="text-[11.5px] font-semibold text-[var(--muted)]">音频专属能力</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction === 'asr'}
                    onClick={() => void handleSubmitJobAction('asr')}
                    className="btn-iris col-span-2 flex items-center justify-center gap-1.5 rounded-xl py-2 text-[12px] font-semibold"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    <span>离线语音自动转字幕</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openStudioDrawer('audio', {
                        subMode: 'audio_lipsync',
                        assetId: resolvedMediaAssetId,
                        previewUrl: resolvedPreviewUrl,
                      })
                    }
                    className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                  >
                    <UserSquare2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>驱动人物口型</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openStudioDrawer('audio', {
                        subMode: 'audio_clean',
                        assetId: resolvedMediaAssetId,
                        previewUrl: resolvedPreviewUrl,
                      })
                    }
                    className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>降噪 / 人声分离</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendToTimeline('A1')}
                    className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                  >
                    <Scissors className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>加入 A1 对白轨</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendToTimeline('A2')}
                    className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] font-medium hover:border-[var(--accent)]"
                  >
                    <Music className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>加入 A2 配乐轨</span>
                  </button>
                </div>
              </section>
            )}

            {/* Progressive Disclosure: AI Visual/Audio Analysis & Advanced Operations */}
            {shotMediaKind !== 'audio' && (
              <details className="group/adv rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/50">
                <summary className="flex cursor-pointer select-none list-none items-center justify-between px-3 py-2.5 text-[12px] font-medium text-[var(--text)] [&::-webkit-details-marker]:hidden">
                  <span className="inline-flex items-center gap-1.5">
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--muted)] transition-transform group-open/adv:rotate-90" />
                    <span>AI 读图拉片与高级动作</span>
                  </span>
                  <span className="text-[10.5px] text-[var(--muted)]">按需展开</span>
                </summary>
                <div className="space-y-2 border-t border-[var(--border-subtle)] p-3">
                  <button
                    type="button"
                    disabled={busyAction === 'understand'}
                    onClick={() => void handleUnderstandMedia()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-1.5 text-[11.5px] font-medium hover:border-[var(--accent)]"
                  >
                    {busyAction === 'understand' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    )}
                    <span>{busyAction === 'understand' ? 'AI 正在分析画面…' : 'AI 读图 / 镜头诊断'}</span>
                  </button>
                  {analysisText && (
                    <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-2.5 text-[11.5px] leading-relaxed text-[var(--text)]">
                      <div>{analysisText}</div>
                      <button
                        type="button"
                        onClick={() =>
                          openStudioDrawer(shotMediaKind === 'video' ? 'video' : 'image', {
                            subMode: shotMediaKind === 'video' ? 'video_edit' : 'image_edit',
                            assetId: resolvedMediaAssetId,
                            previewUrl: resolvedPreviewUrl,
                            promptPrefill: analysisText.slice(0, 260),
                          })
                        }
                        className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                      >
                        带着 AI 建议去精修 →
                      </button>
                    </div>
                  )}
                  {shotMediaKind === 'video' && (
                    <div className="grid grid-cols-2 gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          openStudioDrawer('video', {
                            subMode: 'extract_frame',
                            assetId: resolvedMediaAssetId,
                            previewUrl: resolvedPreviewUrl,
                          })
                        }
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-1.5 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                      >
                        提取高清关键帧
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === 'reframe'}
                        onClick={() => void handleSubmitJobAction('reframe')}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-1.5 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                      >
                        9:16 智能构图
                      </button>
                    </div>
                  )}
                </div>
              </details>
            )}
          </>
        )}
      </div>
    </aside>
  );
};

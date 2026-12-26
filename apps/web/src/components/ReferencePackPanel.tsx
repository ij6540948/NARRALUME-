import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronUp,
  Copy,
  Film,
  Image as ImageIcon,
  Layers,
  MapPin,
  MoreHorizontal,
  Package,
  Palette,
  Plus,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Trash2,
  UserCheck,
  UserSquare2,
  Volume2,
  Wand2,
} from 'lucide-react';

import { MediaPreview } from './MediaPreview';
import {
  StudioConfirmDialog,
  StudioDropdownMenu,
  type StudioDropdownMenuItem,
} from './StudioControls';
import { VisualAssetPicker, formatFriendlyAssetName, type VisualPickerAsset } from './VisualAssetPicker';
import { WorkstationAgentStrip } from './WorkstationAgentStrip';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { LibraryAsset } from './AssetLibraryPanel';

export interface ReferencePackRecord {
  id: string;
  project_id?: string | null;
  pack_type: 'character' | 'product' | 'scene' | 'style';
  name: string;
  description: string;
  ref_asset_ids: string[];
  ref_weights: Record<string, number>;
  attributes: Record<string, unknown>;
  shot_states: Array<{ shot_label: string; wardrobe: string; expression: string; note: string }>;
}

interface ReferencePackPanelProps {
  projectId: string;
  availableAssets: LibraryAsset[];
  pendingAsset?: LibraryAsset | null;
  onClearPendingAsset?: () => void;
  onAssetUploaded?: (asset: LibraryAsset) => void;
}

const PACK_META: Array<{
  id: 'character' | 'product' | 'scene' | 'style';
  label: string;
  shortName: string;
  actionShort: string;
  guide: string;
  namePlaceholder: string;
  descPlaceholder: string;
  emptyTitle: string;
  emptyDesc: string;
  quickTags: string[];
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'character',
    label: '创建角色',
    shortName: '角色',
    actionShort: '角色',
    guide: '上传 1–4 张同角色正脸/侧脸/全身图，后续生成视频与分镜时输入 @ 即可锁脸不换人。',
    namePlaceholder: '给角色起个名字（如：林汐 / 侦探阿哲）',
    descPlaceholder: '一句话描述发型、衣着与气质（如：黑色微卷长发、深棕连帽大衣、神情克制）',
    emptyTitle: '还没有建立人物参考包',
    emptyDesc: '选 1–3 张角色图并起个名字，全片跨镜头就能保持同一张脸和服装，并可直接驱动数字人口播。',
    quickTags: ['黑长发 · 黑色风衣', '短发干练 · 复古夹克', '二次元国漫 · 高马尾'],
    icon: UserCheck,
  },
  {
    id: 'product',
    label: '创建道具与商品',
    shortName: '道具与商品',
    actionShort: '道具',
    guide: '上传商品多角度白底图或实拍图，广告镜头里自动保持瓶身、Logo 与外观一致。',
    namePlaceholder: '商品或道具名称（如：复古怀表 / 极光精华瓶）',
    descPlaceholder: '材质、颜色与核心卖点特征（如：磨砂银色金属外壳、玻璃瓶身质感）',
    emptyTitle: '还没有建立道具与商品参考包',
    emptyDesc: '上传关键道具或带货产品图片，创作时 @ 引用或点击一键生图/生视频即可固定外观细节。',
    quickTags: ['金属质感 · 精致反光', '极简透明玻璃瓶', '暖光复古手作道具'],
    icon: Package,
  },
  {
    id: 'scene',
    label: '创建场景',
    shortName: '场景',
    actionShort: '场景',
    guide: '上传主场景参考图或空镜视频，多集连拍时保持建筑结构、光线和色调统一。',
    namePlaceholder: '场景名称（如：霓虹雨夜街角 / 海岸灯塔）',
    descPlaceholder: '空间布局、天气与时间氛围（如：雨后潮湿反光石板路、青灰冷调夜景）',
    emptyTitle: '还没有建立场景参考包',
    emptyDesc: '添加核心拍摄空间参考图，让整集不同机位都像在同一个片场实拍。',
    quickTags: ['雨夜霓虹 · 湿润反光', '阴天海岸 · 电影青灰调', '温馨暖光室内咖啡馆'],
    icon: MapPin,
  },
  {
    id: 'style',
    label: '创建画面风格',
    shortName: '画面风格',
    actionShort: '风格',
    guide: '上传最满意的样片截图或海报，锁定整部片子的胶片质感、调色与光影风格。',
    namePlaceholder: '风格名称（如：35mm 悬疑胶片 / 赛博国漫）',
    descPlaceholder: '画面质感、色彩与光影基调（如：高对比暗调电影光影、细腻胶片颗粒）',
    emptyTitle: '还没有建立风格预设包',
    emptyDesc: '收藏 1–2 张目标质感样图，全片出图和生视频自动统一高级色调。',
    quickTags: ['35mm 电影胶片 · 低饱和暗调', '高清国漫厚涂 · 戏剧光影', '高级商业广告 · 清透柔光'],
    icon: Palette,
  },
];

const VOICE_LABELS: Record<string, string> = {
  cool_female: '清冷女声',
  warm_narrator: '温柔旁白',
  steady_male: '沉稳男声',
  youth_bright: '少年清亮',
  noir_deep: '低沉悬疑',
  anchor_clear: '清晰口播',
};

/**
 * Commercial 4-Category Visual Reference Pack Studio (Character / Product / Scene / Style).
 * Gallery-First + OOUX Object-First: click any card to dock its dedicated controls in StudioObjectInspector.
 */
export const ReferencePackPanel: React.FC<ReferencePackPanelProps> = ({
  projectId,
  availableAssets,
  pendingAsset,
  onClearPendingAsset,
  onAssetUploaded,
}) => {
  const navigate = useNavigate();
  const {
    backendOnline,
    setToast,
    openStudioDrawer,
    selectedStudioObject,
    inspectStudioObject,
    closeObjectInspector,
    studioObjectsVersion,
  } = useStudioStore();
  const [packType, setPackType] = useState<'character' | 'product' | 'scene' | 'style'>('character');
  const [packs, setPacks] = useState<ReferencePackRecord[]>([]);
  const [localAssets, setLocalAssets] = useState<LibraryAsset[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [createPanelOverride, setCreatePanelOverride] = useState<boolean | null>(null);
  const [pendingDeletePack, setPendingDeletePack] = useState<ReferencePackRecord | null>(null);

  const activeMeta = PACK_META.find((t) => t.id === packType) || PACK_META[0];

  // Merge assets passed from parent + self-fetched/uploaded assets (so tab works directly even without visiting Assets tab first!)
  const mergedAssets: LibraryAsset[] = React.useMemo(() => {
    const map = new Map<string, LibraryAsset>();
    [...localAssets, ...availableAssets].forEach((a) => {
      if (a?.id && !map.has(a.id)) map.set(a.id, a);
    });
    return Array.from(map.values());
  }, [availableAssets, localAssets]);

  const loadPacks = async () => {
    if (!backendOnline) {
      setPacks([]);
      return;
    }
    try {
      // Load studio-wide reference packs by category so packs persist reliably across reloads & project switches
      const res = await narralumeApi.listReferencePacks(undefined, packType);
      setPacks((res.items || []) as unknown as ReferencePackRecord[]);
    } catch (err) {
      setToast(`读取参考资产包失败：${formatApiError(err)}`);
    }
  };

  useEffect(() => {
    void loadPacks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, projectId, packType, studioObjectsVersion]);

  // Self-load project visual assets if user navigated directly to Reference Packs tab
  useEffect(() => {
    if (!backendOnline || availableAssets.length > 0) return;
    narralumeApi
      .listAssets(undefined, {})
      .then((res) => {
        const items = (res.items || []) as unknown as LibraryAsset[];
        setLocalAssets(items);
      })
      .catch((err) => setToast(`加载参考备选素材失败：${formatApiError(err)}`, 'warning'));
  }, [backendOnline, availableAssets.length, setToast]);

  useEffect(() => {
    if (pendingAsset) {
      setSelectedAssetIds((prev) => (prev.includes(pendingAsset.id) ? prev : [...prev, pendingAsset.id]));
      setName((prev) => prev || formatFriendlyAssetName(pendingAsset));
      setCreatePanelOverride(true);
      onClearPendingAsset?.();
    }
  }, [pendingAsset, onClearPendingAsset]);

  const handleInspectPack = (pack: ReferencePackRecord) => {
    inspectStudioObject({
      kind: 'pack',
      id: pack.id,
      packType: pack.pack_type,
      name: pack.name,
      projectId,
      pack,
    });
  };

  const resolveRefPreviewSrc = (aid: string): { src: string; mime?: string } => {
    const matched = mergedAssets.find((x) => x.id === aid);
    if (matched) {
      const url =
        matched.thumb_url ||
        (backendOnline && aid && !aid.startsWith('local-') ? `/api/v1/assets/${aid}/thumbnail` : matched.content_url || '');
      return { src: url, mime: matched.mime };
    }
    if (backendOnline && aid && !aid.startsWith('local-')) {
      return { src: `/api/v1/assets/${aid}/thumbnail` };
    }
    return { src: '' };
  };

  const handleCreatePack = async () => {
    if (!name.trim()) {
      setToast(`请先给「${activeMeta.shortName}」参考包起一个容易记住的名字`);
      return;
    }
    const createdName = name.trim();
    const weights: Record<string, number> = {};
    selectedAssetIds.forEach((aid) => {
      weights[aid] = 1.0;
    });
    if (!backendOnline) {
      const localPack: ReferencePackRecord = {
        id: `pack-${Date.now()}`,
        project_id: projectId,
        pack_type: packType,
        name: createdName,
        description: description.trim(),
        ref_asset_ids: selectedAssetIds,
        ref_weights: weights,
        attributes: { costume: description.trim(), consistency_weight: 1.0 },
        shot_states: [],
      };
      setPacks((prev) => [localPack, ...prev]);
      setName('');
      setDescription('');
      setSelectedAssetIds([]);
      setCreatePanelOverride(false);
      handleInspectPack(localPack);
      setToast(`已创建「${createdName}」参考包`);
      return;
    }
    try {
      const createdRaw = await narralumeApi.createReferencePack({
        project_id: projectId,
        pack_type: packType,
        name: createdName,
        description: description.trim(),
        ref_asset_ids: selectedAssetIds,
        ref_weights: weights,
        attributes: { costume: description.trim() },
      });
      setName('');
      setDescription('');
      setSelectedAssetIds([]);
      setCreatePanelOverride(false);
      setToast(`已建好「${createdName}」，可直接点选卡片在右侧细调属性或一键生图/生视频`);
      await loadPacks();
      const createdPack = createdRaw as unknown as ReferencePackRecord | undefined;
      if (createdPack?.id) {
        inspectStudioObject({
          kind: 'pack',
          id: String(createdPack.id),
          packType: createdPack.pack_type || packType,
          name: createdPack.name || createdName,
          projectId,
          pack: createdPack,
        });
      }
    } catch (err) {
      setToast(`创建参考包失败：${formatApiError(err)}`);
    }
  };

  const handleConfirmDeletePack = async () => {
    if (!pendingDeletePack) return;
    const pack = pendingDeletePack;
    try {
      if (backendOnline) {
        await narralumeApi.deleteReferencePack(pack.id);
      }
      setPacks((prev) => prev.filter((x) => x.id !== pack.id));
      if (selectedStudioObject?.kind === 'pack' && selectedStudioObject.id === pack.id) {
        closeObjectInspector();
      }
      setToast(`已删除参考包「${pack.name}」`, 'success');
    } catch (err) {
      setToast(`删除参考包失败：${formatApiError(err)}`, 'error');
    }
  };

  const buildPackPromptPrefill = (pack: ReferencePackRecord, mode: 'image' | 'video' | 'digital_human'): string => {
    const mention = `@[${pack.name}](${pack.id})`;
    const attrs = (pack.attributes || {}) as Record<string, unknown>;
    const desc = (pack.description || String(attrs.costume || '')).trim();
    const expr = typeof attrs.default_expression === 'string' ? attrs.default_expression.trim() : '';
    const mood = typeof attrs.mood === 'string' ? attrs.mood.trim() : '';
    const voiceId = typeof attrs.voice_profile === 'string' ? attrs.voice_profile : '';
    const voiceLabel = voiceId ? VOICE_LABELS[voiceId] || voiceId : '';
    if (mode === 'digital_human') {
      return `${mention}${desc ? `，${desc}` : ''}${expr ? `，神情${expr}` : ''}${voiceLabel ? `，声线偏向${voiceLabel}` : ''}，正对镜头自然口播表达`;
    }
    if (mode === 'video') {
      return `${mention}${desc ? `，${desc}` : ''}${expr && pack.pack_type === 'character' ? `，神情${expr}` : ''}${mood ? `，${mood}` : ''}，电影级动态运镜，保持跨镜外观一致`;
    }
    return `${mention}${desc ? `，${desc}` : ''}${expr && pack.pack_type === 'character' ? `，神情${expr}` : ''}${mood ? `，${mood}` : ''}，高质感电影构图与光线`;
  };

  const visiblePacks = packs.filter((p) => p.pack_type === packType);
  const visualAssets = mergedAssets.filter((a) => !String(a.mime || '').startsWith('audio/'));

  // Auto-open creation panel whenever current category has 0 packs (or user already started typing/selecting)
  // so first-time users and E2E tests see refpack-name-input & refpack-create-btn immediately.
  const isCreateOpen =
    createPanelOverride !== null
      ? createPanelOverride
      : visiblePacks.length === 0 || Boolean(name.trim()) || selectedAssetIds.length > 0;

  return (
    <div className="space-y-4">
      {/* Top 4-Category Bar + Prominent "+ 新建{当前类型}" Primary CTA */}
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {PACK_META.map((t) => {
            const Icon = t.icon;
            const active = packType === t.id;
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`refpack-tab-${t.id}`}
                onClick={() => {
                  setPackType(t.id);
                  setCreatePanelOverride(null);
                }}
                className={`flex items-center gap-2 rounded-full border px-3.5 py-2 text-[12.5px] font-medium transition ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] shadow-2xs'
                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{t.label}</span>
                {active && visiblePacks.length > 0 && (
                  <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.2 text-[10.5px] font-semibold text-[var(--on-accent)]">
                    {visiblePacks.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="refpack-toggle-create-btn"
          onClick={() => setCreatePanelOverride(!isCreateOpen)}
          className={
            isCreateOpen && visiblePacks.length > 0
              ? 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-4 py-2 text-[12.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]'
              : 'btn-iris flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-medium'
          }
        >
          {isCreateOpen && visiblePacks.length > 0 ? (
            <>
              <ChevronUp className="h-4 w-4" />
              <span>收起新建面板</span>
            </>
          ) : (
            <>
              <Plus className="h-4 w-4" />
              <span>新建{activeMeta.shortName}</span>
            </>
          )}
        </button>
      </div>

      {/* Expandable 2-Step Creation Studio Card (auto-open on empty category, toggled via "+ 新建" when gallery has items) */}
      {isCreateOpen && (
        <div data-testid="refpack-create-panel" className="surface-card space-y-5 border-[var(--accent)]/40 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
                <Layers className="h-4 w-4 text-[var(--accent)]" />
                <span>新建{activeMeta.shortName}参考包</span>
              </div>
              <p className="mt-1 text-[12.5px] text-[var(--muted)]">{activeMeta.guide}</p>
            </div>
            <div className="flex items-center gap-2">
              {selectedAssetIds.length > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-3 py-1 text-[12px] font-medium text-[var(--accent)]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>已选 {selectedAssetIds.length} 张参考画面</span>
                </span>
              )}
              {visiblePacks.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCreatePanelOverride(false)}
                  className="rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-[11.5px] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]"
                >
                  收起
                </button>
              )}
            </div>
          </div>

          {/* Step 1: Visual Thumbnail Picker + Direct Upload */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text)]">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-semibold text-[var(--on-accent)]">
                  1
                </span>
                <span>点选或上传参考图 / 视频</span>
                <span className="text-[11.5px] font-normal text-[var(--muted)]">（建议选 1–3 张清晰正面或不同角度画面）</span>
              </div>
              {selectedAssetIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedAssetIds([])}
                  className="text-[11.5px] text-[var(--muted)] hover:text-[var(--text)]"
                >
                  清空已选
                </button>
              )}
            </div>

            <VisualAssetPicker
              assets={visualAssets}
              selectedIds={selectedAssetIds}
              onChange={setSelectedAssetIds}
              mode="multiple"
              projectId={projectId}
              allowUpload
              uploadLabel={`上传${activeMeta.shortName}参考图`}
              emptyHint={`直接拖入或点击上传${activeMeta.shortName}参考图 / 视频，上传后自动选中`}
              onUploaded={(created: VisualPickerAsset) => {
                const libItem = created as unknown as LibraryAsset;
                setLocalAssets((prev) => [libItem, ...prev.filter((x) => x.id !== libItem.id)]);
                onAssetUploaded?.(libItem);
              }}
            />
          </div>

          {/* Step 2: Name & Friendly Description */}
          <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
            <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text)]">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-semibold text-[var(--on-accent)]">
                2
              </span>
              <span>命名并填写视觉特征（方便创作时直接 @ 呼叫）</span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-[260px_1fr_auto]">
              <input
                type="text"
                data-testid="refpack-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={activeMeta.namePlaceholder}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13px] text-[var(--text)]"
              />
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={activeMeta.descPlaceholder}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13px] text-[var(--text)]"
              />
              <button
                type="button"
                data-testid="refpack-create-btn"
                onClick={handleCreatePack}
                className="btn-iris flex items-center justify-center gap-1.5 rounded-xl px-5 py-2.5 text-[13px] font-medium"
              >
                <Plus className="h-4 w-4" />
                <span>创建参考包</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
              <span className="flex items-center gap-1 text-[var(--muted)]">
                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                <span>快速填入参考描述：</span>
              </span>
              {activeMeta.quickTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setDescription((prev) => (prev.trim() ? `${prev.trim()}，${tag}` : tag))}
                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                >
                  + {tag}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Gallery-First: Existing Visual Reference Packs Grid (Top Priority when Packs Exist) */}
      {visiblePacks.length === 0 ? (
        <div className="surface-card flex flex-col items-center justify-center gap-2 px-6 py-8 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--surface-raised)] text-[var(--accent)]">
            <activeMeta.icon className="h-5 w-5" />
          </div>
          <div className="text-[14px] font-semibold text-[var(--text)]">{activeMeta.emptyTitle}</div>
          <p className="max-w-md text-[12px] text-[var(--muted)]">{activeMeta.emptyDesc}</p>
        </div>
      ) : (
        <div data-testid="refpack-gallery-grid" className="grid grid-cols-1 gap-3.5 md:grid-cols-2 2xl:grid-cols-3">
          {visiblePacks.map((pack) => {
            const refIds = pack.ref_asset_ids || [];
            const firstAssetId = refIds[0];
            const previewItems = refIds.slice(0, 3).map((aid) => ({
              aid,
              ...resolveRefPreviewSrc(aid),
            }));
            const extraCount = Math.max(0, refIds.length - 3);
            const attrs = (pack.attributes || {}) as Record<string, unknown>;
            const firstWeight = firstAssetId ? Number(pack.ref_weights?.[firstAssetId]) : NaN;
            const attrWeight = Number(attrs.consistency_weight);
            const rawWeight = Number.isFinite(firstWeight)
              ? firstWeight
              : Number.isFinite(attrWeight)
                ? attrWeight
                : 1.0;
            const strengthPct = Math.round(Math.min(1.5, Math.max(0.4, rawWeight)) * 100);
            const voiceId = typeof attrs.voice_profile === 'string' ? attrs.voice_profile : '';
            const voiceLabel = voiceId ? VOICE_LABELS[voiceId] || voiceId : '';
            const exprLabel = typeof attrs.default_expression === 'string' ? attrs.default_expression.trim() : '';
            const moodLabel = typeof attrs.mood === 'string' ? attrs.mood.trim() : '';
            const displayDesc = (pack.description || String(attrs.costume || '')).trim();
            const shotStateCount = (pack.shot_states || []).length;
            const isInspected = selectedStudioObject?.kind === 'pack' && selectedStudioObject.id === pack.id;

            const secondaryItems: StudioDropdownMenuItem[] = [
              {
                id: 'open-inspector',
                label: '打开专属操控台',
                desc: '在右侧调节锁脸强度、服装造型、声线表情与多角度参考图',
                icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
                onSelect: () => handleInspectPack(pack),
              },
              {
                id: 'copy-mention',
                label: '复制 @ 引用',
                desc: '粘贴至导演、生图或生视频提示词自动锁定外观',
                icon: <Copy className="h-3.5 w-3.5" />,
                separatorBefore: true,
                onSelect: () => {
                  const token = `@[${pack.name}](${pack.id})`;
                  navigator.clipboard?.writeText(token).catch(() => {});
                  setToast(`已复制「@${pack.name}」，可直接粘贴到导演或生图提示词中`, 'success');
                },
              },
              {
                id: 'viral-swap-target',
                label: '设为爆款元素替换目标',
                desc: '带入爆款拆解区进行人物/道具/场景替换复刻',
                icon: <Wand2 className="h-3.5 w-3.5" />,
                onSelect: () => {
                  const swapTargetType = pack.pack_type === 'style' ? 'scene' : pack.pack_type;
                  const params = new URLSearchParams({
                    view: 'breakdown',
                    projectId,
                    swapPackId: pack.id,
                    swapTarget: swapTargetType,
                  });
                  if (firstAssetId) params.set('swapAssetId', firstAssetId);
                  navigator.clipboard?.writeText(`@[${pack.name}](${pack.id})`).catch(() => {});
                  setToast(`已设为爆款替换目标「${pack.name}」，正在前往爆款逐镜拆解区`, 'success');
                  navigate(`/viral?${params.toString()}`);
                },
              },
              {
                id: 'delete-pack',
                label: '删除参考包',
                icon: <Trash2 className="h-3.5 w-3.5" />,
                danger: true,
                separatorBefore: true,
                onSelect: () => setPendingDeletePack(pack),
              },
            ];

            return (
              <div
                key={pack.id}
                role="button"
                tabIndex={0}
                data-testid={`refpack-card-${pack.id}`}
                onClick={() => handleInspectPack(pack)}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    handleInspectPack(pack);
                  }
                }}
                className={`surface-card group relative flex cursor-pointer flex-col overflow-hidden transition-all duration-150 ${
                  isInspected
                    ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/20 shadow-sm'
                    : 'hover:border-[var(--accent)]/55 hover:shadow-xs'
                }`}
              >
                {/* Visual Cover / Multi-Angle Strip (Up to 3 Bound Images) */}
                <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-[var(--border-subtle)] bg-[#141414]">
                  {previewItems.length === 0 ? (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[var(--surface-raised)]/40 px-4 text-center">
                      <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--accent)]">
                        <activeMeta.icon className="h-5 w-5" />
                      </div>
                      <span className="text-[11.5px] text-[var(--muted)]">
                        点选卡片在右侧追加{activeMeta.shortName}参考图
                      </span>
                    </div>
                  ) : previewItems.length === 1 ? (
                    <MediaPreview
                      src={previewItems[0].src}
                      mime={previewItems[0].mime}
                      alt={pack.name}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  ) : previewItems.length === 2 ? (
                    <div className="grid h-full w-full grid-cols-2 gap-0.5 bg-black/50">
                      {previewItems.map((item, idx) => (
                        <div key={item.aid} className="h-full w-full overflow-hidden bg-[#141414]">
                          <MediaPreview
                            src={item.src}
                            mime={item.mime}
                            alt={`${pack.name} 角度 ${idx + 1}`}
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                          />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="grid h-full w-full grid-cols-[1.55fr_1fr] gap-0.5 bg-black/50">
                      <div className="h-full w-full overflow-hidden bg-[#141414]">
                        <MediaPreview
                          src={previewItems[0].src}
                          mime={previewItems[0].mime}
                          alt={`${pack.name} 主参考`}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                        />
                      </div>
                      <div className="grid h-full grid-rows-2 gap-0.5">
                        <div className="h-full w-full overflow-hidden bg-[#141414]">
                          <MediaPreview
                            src={previewItems[1].src}
                            mime={previewItems[1].mime}
                            alt={`${pack.name} 角度 2`}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <div className="relative h-full w-full overflow-hidden bg-[#141414]">
                          <MediaPreview
                            src={previewItems[2].src}
                            mime={previewItems[2].mime}
                            alt={`${pack.name} 角度 3`}
                            className="h-full w-full object-cover"
                          />
                          {extraCount > 0 && (
                            <div className="absolute inset-0 flex items-center justify-center bg-black/55 text-[12px] font-semibold text-white backdrop-blur-[1px]">
                              +{extraCount}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Top-Left Reference Count Badge */}
                  <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-sm">
                      <activeMeta.icon className="h-3 w-3" />
                      <span>{refIds.length} 张参考</span>
                    </span>
                    {shotStateCount > 0 && (
                      <span className="rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-sm">
                        {shotStateCount} 镜防穿帮
                      </span>
                    )}
                  </div>

                  {/* Top-Right Active / Inspect Hint Badge */}
                  <div className="pointer-events-none absolute right-2.5 top-2.5">
                    {isInspected ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[10.5px] font-semibold text-[var(--on-accent)] shadow-xs">
                        <SlidersHorizontal className="h-3 w-3" />
                        <span>操控台已展开</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-black/60 px-2.5 py-0.5 text-[10.5px] font-medium text-white/90 backdrop-blur-sm transition group-hover:bg-[var(--accent)] group-hover:text-[var(--on-accent)]">
                        <span>点选调属性 →</span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Clean Object Identity + Live Saved Summary Pills + Direct OOUX Bar */}
                <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-[14.5px] font-semibold text-[var(--text)]" title={pack.name}>
                          {pack.name}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--muted)]">
                          {displayDesc || '已在创作工作台就绪，点选卡片即可在右侧细调外观与锁定参数'}
                        </p>
                      </div>

                      <div onClick={(e) => e.stopPropagation()} className="shrink-0">
                        <StudioDropdownMenu
                          align="end"
                          side="bottom"
                          contentClassName="w-[244px]"
                          testId={`refpack-more-menu-${pack.id}`}
                          items={secondaryItems}
                          trigger={
                            <button
                              type="button"
                              data-testid={`refpack-more-btn-${pack.id}`}
                              aria-label={`更多操作：${pack.name}`}
                              title="打开专属操控台、复制 @ 引用、设为爆款替换目标或删除"
                              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] p-1.5 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          }
                        />
                      </div>
                    </div>

                    {/* Live Saved Attribute Summary Pills (auto-synced with StudioObjectInspector) */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent)]">
                        <UserCheck className="h-3 w-3" />
                        <span>{pack.pack_type === 'character' ? `锁脸 ${strengthPct}%` : `锁定 ${strengthPct}%`}</span>
                      </span>
                      {pack.pack_type === 'character' ? (
                        <>
                          {voiceLabel && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[var(--text)]">
                              <Volume2 className="h-3 w-3 text-[var(--muted)]" />
                              <span>{voiceLabel}</span>
                            </span>
                          )}
                          {exprLabel && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[var(--text)]">
                              <Smile className="h-3 w-3 text-[var(--muted)]" />
                              <span>{exprLabel}</span>
                            </span>
                          )}
                        </>
                      ) : (
                        moodLabel && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[var(--text)]">
                            <Sparkles className="h-3 w-3 text-[var(--muted)]" />
                            <span>{moodLabel}</span>
                          </span>
                        )
                      )}
                    </div>
                  </div>

                  {/* OOUX Object-Native Direct Creation Bar (No Workflow Interruption) */}
                  <div
                    data-testid={`refpack-ooux-actions-${pack.id}`}
                    onClick={(e) => e.stopPropagation()}
                    className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2.5"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openStudioDrawer('image', {
                          subMode: 'image',
                          packIds: [pack.id],
                          assetId: firstAssetId,
                          promptPrefill: buildPackPromptPrefill(pack, 'image'),
                        });
                      }}
                      className="btn-iris inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-medium"
                    >
                      <ImageIcon className="h-3.5 w-3.5" />
                      <span>以此{activeMeta.actionShort}生图</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openStudioDrawer('video', {
                          subMode: 'video',
                          packIds: [pack.id],
                          assetId: firstAssetId,
                          promptPrefill: buildPackPromptPrefill(pack, 'video'),
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                    >
                      <Film className="h-3.5 w-3.5" />
                      <span>以此生视频</span>
                    </button>
                    {pack.pack_type === 'character' && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openStudioDrawer('video', {
                            subMode: 'digital_human',
                            assetId: firstAssetId,
                            packIds: [pack.id],
                            promptPrefill: buildPackPromptPrefill(pack, 'digital_human'),
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                      >
                        <UserSquare2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>数字人口播</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Compact AI Specialist Strip positioned below the Gallery so Asset Packs remain above the fold */}
      <WorkstationAgentStrip
        compact
        station="reference-packs"
        projectId={projectId}
        agents={[
          {
            role: 'character_designer',
            label: '角色造型设计师',
            actionLabel: '生成角色/外观锚点描述',
            hint: '输出可直接锁脸锁穿搭的清晰视觉锚点描述与跨镜头连贯提示词',
          },
          {
            role: 'asset_librarian',
            label: '素材归档管理官',
            actionLabel: '参考图配比建议',
            hint: '建议正脸、侧脸、全景与道具细节参考图的最佳搭配与锁脸权重',
          },
        ]}
        buildPrompt={(role) => {
          const subject = name.trim() || `${activeMeta.shortName}主设定`;
          if (role === 'character_designer') {
            return `请为「${activeMeta.label}」中的「${subject}」（当前描述：${description.trim() || '待补充'}，已选参考图 ${selectedAssetIds.length} 张）撰写一份清晰稳定的视觉外观锁定描述，便于全剧跨镜头保持一致。`;
          }
          return `当前「${activeMeta.label}」已有 ${visiblePacks.length} 个参考包，正在新建「${subject}」（已选 ${selectedAssetIds.length} 张参考图）。请给出参考图角度覆盖、权重分配与跨镜头防穿帮归档建议。`;
        }}
        buildContext={() => ({
          pack_type: packType,
          pack_name: name.trim(),
          selected_assets_count: selectedAssetIds.length,
          existing_packs_count: visiblePacks.length,
        })}
        onApplyResult={(_role, data) => {
          setDescription((prev) => (prev.trim() ? `${prev.trim()}；${data.summary}` : data.summary));
          setCreatePanelOverride(true);
        }}
        applyLabel="填入视觉特征描述"
      />

      {/* Commercial Confirm Dialog for Reference Pack Deletion */}
      <StudioConfirmDialog
        open={Boolean(pendingDeletePack)}
        onOpenChange={(v) => !v && setPendingDeletePack(null)}
        testId="refpack-delete-confirm-dialog"
        danger
        title={`确认删除参考包「${pendingDeletePack?.name || ''}」？`}
        description="删除参考包不会删除素材库原图，但后续镜头将无法通过该 @ 引用自动锁定此组外观。"
        confirmLabel="确认删除"
        cancelLabel="取消"
        onConfirm={handleConfirmDeletePack}
      />
    </div>
  );
};

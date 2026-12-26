import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronRight,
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
  Sparkles,
  Trash2,
  UserCheck,
  UserSquare2,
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

const WEIGHT_LEVELS: Array<{ label: string; value: number; hint: string }> = [
  { label: '轻度参考', value: 0.6, hint: '保留创意自由度' },
  { label: '标准均衡', value: 1.0, hint: '日常推荐' },
  { label: '强力锁定', value: 1.4, hint: '严格一致' },
];

/**
 * Commercial 4-Category Visual Reference Pack Studio (Character / Product / Scene / Style).
 * Gallery-First + OOUX Object-First: existing packs surface first with 1-click studio creation actions.
 */
export const ReferencePackPanel: React.FC<ReferencePackPanelProps> = ({
  projectId,
  availableAssets,
  pendingAsset,
  onClearPendingAsset,
  onAssetUploaded,
}) => {
  const navigate = useNavigate();
  const { backendOnline, setToast, openStudioDrawer } = useStudioStore();
  const [packType, setPackType] = useState<'character' | 'product' | 'scene' | 'style'>('character');
  const [packs, setPacks] = useState<ReferencePackRecord[]>([]);
  const [localAssets, setLocalAssets] = useState<LibraryAsset[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [stateDrafts, setStateDrafts] = useState<Record<string, { shot: string; wardrobe: string }>>({});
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
  }, [backendOnline, projectId, packType]);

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
      setPacks((prev) => [
        {
          id: `pack-${Date.now()}`,
          project_id: projectId,
          pack_type: packType,
          name: createdName,
          description: description.trim(),
          ref_asset_ids: selectedAssetIds,
          ref_weights: weights,
          attributes: {},
          shot_states: [],
        },
        ...prev,
      ]);
      setName('');
      setDescription('');
      setSelectedAssetIds([]);
      setCreatePanelOverride(false);
      setToast(`已创建「${createdName}」参考包`);
      return;
    }
    try {
      await narralumeApi.createReferencePack({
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
      setToast(`已建好「${createdName}」，可直接点击卡片生图/生视频或输入 @ 锁定外观`);
      await loadPacks();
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
      setToast(`已删除参考包「${pack.name}」`, 'success');
    } catch (err) {
      setToast(`删除参考包失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleUpdateWeight = async (pack: ReferencePackRecord, assetId: string, weight: number) => {
    const nextWeights = { ...(pack.ref_weights || {}), [assetId]: weight };
    setPacks((prev) => prev.map((p) => (p.id === pack.id ? { ...p, ref_weights: nextWeights } : p)));
    if (backendOnline) {
      try {
        await narralumeApi.updateReferencePack(pack.id, { ref_weights: nextWeights });
      } catch (err) {
        setToast(`更新参考权重失败：${formatApiError(err)}`);
      }
    }
  };

  const handleAppendShotState = async (pack: ReferencePackRecord) => {
    const draft = stateDrafts[pack.id] || { shot: '镜 01', wardrobe: '' };
    if (!draft.wardrobe.trim()) {
      setToast('请先填写该镜头的服装、发饰或道具变化说明再记录', 'warning');
      return;
    }
    const nextStates = [
      ...(pack.shot_states || []),
      { shot_label: draft.shot || '镜 01', wardrobe: draft.wardrobe.trim(), expression: '延续主状态', note: '跨镜头一致性锁定' },
    ];
    if (backendOnline) {
      try {
        await narralumeApi.updateReferencePack(pack.id, { shot_states: nextStates });
      } catch (err) {
        setToast(`保存镜头造型备注失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    setPacks((prev) => prev.map((p) => (p.id === pack.id ? { ...p, shot_states: nextStates } : p)));
    setStateDrafts((prev) => ({ ...prev, [pack.id]: { shot: draft.shot, wardrobe: '' } }));
    setToast(`已记录「${pack.name}」的镜头造型备注`, 'success');
  };

  const buildPackPromptPrefill = (pack: ReferencePackRecord, mode: 'image' | 'video' | 'digital_human'): string => {
    const mention = `@[${pack.name}](${pack.id})`;
    const desc = (pack.description || '').trim();
    if (mode === 'digital_human') {
      return desc ? `${mention}，${desc}，正对镜头自然口播表达` : `${mention}，正对镜头自然口播表达`;
    }
    if (mode === 'video') {
      return desc
        ? `${mention}，${desc}，电影级动态运镜，保持跨镜外观一致`
        : `${mention}，电影级动态运镜，保持跨镜外观一致`;
    }
    return desc
      ? `${mention}，${desc}，高质感电影构图与光线`
      : `${mention}，高质感电影构图与光线`;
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
        <div data-testid="refpack-gallery-grid" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {visiblePacks.map((pack) => {
            const draft = stateDrafts[pack.id] || { shot: '镜 01', wardrobe: '' };
            const firstAssetId = pack.ref_asset_ids?.[0];
            const firstAsset = firstAssetId ? mergedAssets.find((x) => x.id === firstAssetId) : undefined;
            const coverSrc = firstAsset ? firstAsset.thumb_url || firstAsset.content_url || '' : '';
            const shotStateCount = (pack.shot_states || []).length;

            const secondaryItems: StudioDropdownMenuItem[] = [
              {
                id: 'copy-mention',
                label: '复制 @ 引用',
                desc: '粘贴至导演、生图或生视频提示词自动锁定外观',
                icon: <Copy className="h-3.5 w-3.5" />,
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
              <div key={pack.id} data-testid={`refpack-card-${pack.id}`} className="surface-card space-y-3.5 p-4 sm:p-5">
                {/* Identity Row + Compact Overflow Menu */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#151515]">
                      {coverSrc ? (
                        <MediaPreview
                          src={coverSrc}
                          mime={firstAsset?.mime}
                          alt={pack.name}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <activeMeta.icon className="h-5 w-5 text-[var(--accent)]" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[15px] font-semibold text-[var(--text)]">{pack.name}</span>
                        <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                          {(pack.ref_asset_ids || []).length} 张参考图
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                        {pack.description || '已在创作工作台就绪，点击下方按钮即可直接锁定外观生成画面'}
                      </p>
                    </div>
                  </div>

                  <StudioDropdownMenu
                    align="end"
                    side="bottom"
                    contentClassName="w-[240px]"
                    testId={`refpack-more-menu-${pack.id}`}
                    items={secondaryItems}
                    trigger={
                      <button
                        type="button"
                        data-testid={`refpack-more-btn-${pack.id}`}
                        aria-label={`更多操作：${pack.name}`}
                        title="复制 @ 引用、设为爆款替换目标或删除"
                        className="shrink-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] p-1.5 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    }
                  />
                </div>

                {/* OOUX Object-Native Direct Creation Bar (No Workflow Interruption) */}
                <div
                  data-testid={`refpack-ooux-actions-${pack.id}`}
                  className="flex flex-wrap items-center gap-2 border-y border-[var(--border-subtle)] py-2.5"
                >
                  <button
                    type="button"
                    onClick={() =>
                      openStudioDrawer('image', {
                        subMode: 'image',
                        packIds: [pack.id],
                        assetId: firstAssetId,
                        promptPrefill: buildPackPromptPrefill(pack, 'image'),
                      })
                    }
                    className="btn-iris inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium"
                  >
                    <ImageIcon className="h-3.5 w-3.5" />
                    <span>以此{activeMeta.actionShort}生图</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openStudioDrawer('video', {
                        subMode: 'video',
                        packIds: [pack.id],
                        assetId: firstAssetId,
                        promptPrefill: buildPackPromptPrefill(pack, 'video'),
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                  >
                    <Film className="h-3.5 w-3.5" />
                    <span>以此{activeMeta.actionShort}生视频</span>
                  </button>
                  {pack.pack_type === 'character' && (
                    <button
                      type="button"
                      onClick={() =>
                        openStudioDrawer('video', {
                          subMode: 'digital_human',
                          assetId: firstAssetId,
                          packIds: [pack.id],
                          promptPrefill: buildPackPromptPrefill(pack, 'digital_human'),
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                    >
                      <UserSquare2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>数字人口播</span>
                    </button>
                  )}
                </div>

                {/* Bound Visual Thumbnails + Beginner-Friendly Influence Strength Buttons */}
                {(pack.ref_asset_ids || []).length > 0 && (
                  <div className="space-y-2 rounded-xl bg-[var(--bg)]/60 p-3">
                    <div className="text-[11.5px] font-medium text-[var(--muted)]">绑定参考画面与锁脸/参考强度</div>
                    <div className="space-y-2">
                      {pack.ref_asset_ids.map((aid) => {
                        const matched = mergedAssets.find((x) => x.id === aid);
                        const w = Number(pack.ref_weights?.[aid] ?? 1.0);
                        const previewSrc = matched ? (matched.thumb_url || matched.content_url || '') : '';
                        const friendlyName = matched ? formatFriendlyAssetName(matched) : '已绑定参考图';
                        return (
                          <div
                            key={aid}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/80 p-2"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <div className="h-10 w-14 shrink-0 overflow-hidden rounded-lg bg-[#151515]">
                                <MediaPreview
                                  src={previewSrc}
                                  mime={matched?.mime}
                                  alt={friendlyName}
                                  className="h-full w-full object-cover"
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="truncate text-[12px] font-medium text-[var(--text)]" title={matched?.original_name}>
                                  {friendlyName}
                                </div>
                                <div className="text-[10.5px] text-[var(--muted)]">
                                  {w >= 1.25 ? '强力锁定外观特征' : w <= 0.75 ? '轻度参考氛围' : '标准均衡还原'}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-0.5 text-[11px]">
                              {WEIGHT_LEVELS.map((lvl) => {
                                const isNear = Math.abs(w - lvl.value) < 0.25;
                                return (
                                  <button
                                    key={lvl.label}
                                    type="button"
                                    title={lvl.hint}
                                    onClick={() => handleUpdateWeight(pack, aid, lvl.value)}
                                    className={`rounded-full px-2 py-0.5 transition ${
                                      isNear
                                        ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                                        : 'text-[var(--muted)] hover:text-[var(--text)]'
                                    }`}
                                  >
                                    {lvl.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Collapsible Cross-Shot Continuity Notes (<details> collapsed by default to eliminate card clutter) */}
                <details className="group/notes rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/40 text-[12px]">
                  <summary className="flex cursor-pointer select-none list-none items-center justify-between gap-2 px-3 py-2 text-[var(--muted)] transition-colors hover:text-[var(--text)] [&::-webkit-details-marker]:hidden">
                    <span className="flex items-center gap-1.5 font-medium text-[var(--text)]">
                      <ChevronRight className="h-3.5 w-3.5 text-[var(--muted)] transition-transform group-open/notes:rotate-90" />
                      <span>分镜造型连贯备忘</span>
                      <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] font-normal text-[var(--muted)]">
                        已记录 {shotStateCount} 条
                      </span>
                    </span>
                    <span className="text-[11px] text-[var(--muted)]">防穿帮记录</span>
                  </summary>
                  <div className="space-y-2 border-t border-[var(--border-subtle)] px-3 py-2.5">
                    {(pack.shot_states || []).length === 0 ? (
                      <div className="text-[11.5px] text-[var(--muted)]">
                        暂无造型变化记录，可在下方补充各镜头的服装、发饰或道具细节防穿帮。
                      </div>
                    ) : (
                      (pack.shot_states || []).map((st, idx) => (
                        <div
                          key={`${st.shot_label}-${idx}`}
                          className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)] px-3 py-1.5 text-[11.5px]"
                        >
                          <span className="font-semibold text-[var(--accent)]">{st.shot_label}</span>
                          <span className="flex-1 truncate text-[var(--text)]">{st.wardrobe}</span>
                          <span className="text-[var(--muted)]">{st.expression}</span>
                        </div>
                      ))
                    )}
                    <div className="flex gap-1.5 pt-1">
                      <input
                        type="text"
                        value={draft.shot}
                        onChange={(e) =>
                          setStateDrafts((prev) => ({ ...prev, [pack.id]: { ...draft, shot: e.target.value } }))
                        }
                        placeholder="镜号"
                        className="w-20 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[11.5px]"
                      />
                      <input
                        type="text"
                        value={draft.wardrobe}
                        onChange={(e) =>
                          setStateDrafts((prev) => ({ ...prev, [pack.id]: { ...draft, wardrobe: e.target.value } }))
                        }
                        placeholder="记录该镜头服装/发饰/道具变化（如：淋雨湿发、手持怀表）"
                        className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[11.5px]"
                      />
                      <button
                        type="button"
                        onClick={() => handleAppendShotState(pack)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--accent)] hover:border-[var(--accent)]"
                      >
                        记录
                      </button>
                    </div>
                  </div>
                </details>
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

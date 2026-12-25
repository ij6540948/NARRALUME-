import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Layers,
  MapPin,
  Package,
  Palette,
  Plus,
  Sparkles,
  Trash2,
  UserCheck,
} from 'lucide-react';

import { MediaPreview } from './MediaPreview';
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
    guide: '上传 1–4 张同角色正脸/侧脸/全身图，后续生成视频与分镜时输入 @ 即可锁脸不换人。',
    namePlaceholder: '给角色起个名字（如：林汐 / 侦探阿哲）',
    descPlaceholder: '一句话描述发型、衣着与气质（如：黑色微卷长发、深棕连帽大衣、神情克制）',
    emptyTitle: '还没有建立人物参考包',
    emptyDesc: '在上方选 1–3 张角色图并起个名字，全片跨镜头就能保持同一张脸和服装。',
    quickTags: ['黑长发 · 黑色风衣', '短发干练 · 复古夹克', '二次元国漫 · 高马尾'],
    icon: UserCheck,
  },
  {
    id: 'product',
    label: '创建道具 / 商品',
    shortName: '道具商品',
    guide: '上传商品多角度白底图或实拍图，广告镜头里自动保持瓶身、Logo 与外观一致。',
    namePlaceholder: '商品或道具名称（如：复古怀表 / 极光精华瓶）',
    descPlaceholder: '材质、颜色与核心卖点特征（如：磨砂银色金属外壳、琥珀色玻璃瓶身）',
    emptyTitle: '还没有建立商品 / 道具参考包',
    emptyDesc: '上传关键道具或带货产品图片，创作时 @ 引用即可固定外观细节。',
    quickTags: ['金属质感 · 精致反光', '极简透明玻璃瓶', '暖光复古手作道具'],
    icon: Package,
  },
  {
    id: 'scene',
    label: '创建场景',
    shortName: '场景',
    guide: '上传主场景参考图或空镜视频，多集连拍时保持建筑结构、光线和色调统一。',
    namePlaceholder: '场景名称（如：霓虹雨夜街角 / 海岸灯塔）',
    descPlaceholder: '空间布局、天气与时间氛围（如：雨后潮湿反光石板路、青橙色冷调夜景）',
    emptyTitle: '还没有建立场景参考包',
    emptyDesc: '添加核心拍摄空间参考图，让整集不同机位都像在同一个片场实拍。',
    quickTags: ['雨夜霓虹 · 湿润反光', '阴天海岸 · 电影青灰调', '温馨暖光室内咖啡馆'],
    icon: MapPin,
  },
  {
    id: 'style',
    label: '创建画面风格',
    shortName: '画面风格',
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
 * Thumbnail-first visual selection + direct drag/click upload + beginner-friendly strength presets.
 */
export const ReferencePackPanel: React.FC<ReferencePackPanelProps> = ({
  projectId,
  availableAssets,
  pendingAsset,
  onClearPendingAsset,
  onAssetUploaded,
}) => {
  const { backendOnline, setToast } = useStudioStore();
  const [packType, setPackType] = useState<'character' | 'product' | 'scene' | 'style'>('character');
  const [packs, setPacks] = useState<ReferencePackRecord[]>([]);
  const [localAssets, setLocalAssets] = useState<LibraryAsset[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [stateDrafts, setStateDrafts] = useState<Record<string, { shot: string; wardrobe: string }>>({});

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
      onClearPendingAsset?.();
    }
  }, [pendingAsset, onClearPendingAsset]);

  const handleCreatePack = async () => {
    if (!name.trim()) {
      setToast(`请先给「${activeMeta.shortName}」参考包起一个容易记住的名字`);
      return;
    }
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
          name: name.trim(),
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
      setToast(`已创建「${name.trim()}」参考包`);
      return;
    }
    try {
      await narralumeApi.createReferencePack({
        project_id: projectId,
        pack_type: packType,
        name: name.trim(),
        description: description.trim(),
        ref_asset_ids: selectedAssetIds,
        ref_weights: weights,
        attributes: { costume: description.trim() },
      });
      setName('');
      setDescription('');
      setSelectedAssetIds([]);
      setToast(`已建好「${name.trim()}」，创作时输入 @ 即可直接锁定外观`);
      await loadPacks();
    } catch (err) {
      setToast(`创建参考包失败：${formatApiError(err)}`);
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

  const visiblePacks = packs.filter((p) => p.pack_type === packType);
  const visualAssets = mergedAssets.filter((a) => !String(a.mime || '').startsWith('audio/'));

  return (
    <div className="space-y-5">
      {/* 4-Category Visual Mode Bar */}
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
        }}
        applyLabel="填入视觉特征描述"
      />

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {PACK_META.map((t) => {
          const Icon = t.icon;
          const active = packType === t.id;
          return (
            <button
              key={t.id}
              type="button"
              data-testid={`refpack-tab-${t.id}`}
              onClick={() => setPackType(t.id)}
              className={`flex items-center gap-2.5 rounded-2xl border px-4 py-3 text-left transition ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 text-[var(--text)] shadow-sm'
                  : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
              }`}
            >
              <div
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  active ? 'bg-[var(--accent)] text-[var(--on-accent)]' : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                }`}
              >
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-semibold">{t.label}</div>
                <div className="truncate text-[11px] text-[var(--muted)]">
                  {t.id === 'character'
                    ? '固定角色脸部与穿搭'
                    : t.id === 'product'
                      ? '固定商品与核心道具'
                      : t.id === 'scene'
                        ? '统一空间与光影氛围'
                        : '锁定全片画面质感'}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Commercial 2-Step Visual Creation Studio Card */}
      <div className="surface-card space-y-5 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[15.5px] font-semibold text-[var(--text)]">
              <Layers className="h-4 w-4 text-[var(--accent)]" />
              <span>创建{activeMeta.shortName}参考包</span>
            </div>
            <p className="mt-1 text-[12.5px] text-[var(--muted)]">{activeMeta.guide}</p>
          </div>
          {selectedAssetIds.length > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-3 py-1 text-[12px] font-medium text-[var(--accent)]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>已选 {selectedAssetIds.length} 张参考画面</span>
            </span>
          )}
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

      {/* Existing Visual Reference Packs Grid */}
      {visiblePacks.length === 0 ? (
        <div className="surface-card flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--surface-raised)] text-[var(--accent)]">
            <activeMeta.icon className="h-5 w-5" />
          </div>
          <div className="text-[14.5px] font-semibold text-[var(--text)]">{activeMeta.emptyTitle}</div>
          <p className="max-w-md text-[12.5px] text-[var(--muted)]">{activeMeta.emptyDesc}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {visiblePacks.map((pack) => {
            const draft = stateDrafts[pack.id] || { shot: '镜 01', wardrobe: '' };
            return (
              <div key={pack.id} className="surface-card space-y-4 p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[15px] font-semibold text-[var(--text)]">{pack.name}</span>
                      <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                        {(pack.ref_asset_ids || []).length} 张参考图
                      </span>
                    </div>
                    <p className="mt-1 text-[12.5px] text-[var(--muted)]">
                      {pack.description || '已在创作工作台就绪，输入 @ 即可直接调用'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(`@[${pack.name}](${pack.id})`).catch(() => {});
                        setToast(`已复制「@${pack.name}」，可直接粘贴到导演或生图提示词中`);
                      }}
                      className="flex items-center gap-1 rounded-full border border-[var(--accent)]/50 bg-[var(--accent-soft)]/40 px-3 py-1 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                    >
                      <Copy className="h-3 w-3" />
                      <span>复制 @ 引用</span>
                    </button>
                    <button
                      type="button"
                      title="删除参考包"
                      onClick={async () => {
                        try {
                          if (backendOnline) {
                            await narralumeApi.deleteReferencePack(pack.id);
                          }
                          setPacks((prev) => prev.filter((x) => x.id !== pack.id));
                          setToast(`已删除参考包「${pack.name}」`, 'success');
                        } catch (err) {
                          setToast(`删除参考包失败：${formatApiError(err)}`, 'error');
                        }
                      }}
                      className="rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--error)]/10 hover:text-[var(--error)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Bound Visual Thumbnails + Beginner-Friendly Influence Strength Buttons */}
                {(pack.ref_asset_ids || []).length > 0 && (
                  <div className="space-y-2.5 rounded-xl bg-[var(--bg)]/60 p-3.5">
                    <div className="text-[12px] font-medium text-[var(--text)]">绑定参考画面与锁脸/参考强度</div>
                    <div className="space-y-2">
                      {pack.ref_asset_ids.map((aid) => {
                        const matched = mergedAssets.find((x) => x.id === aid);
                        const w = Number(pack.ref_weights?.[aid] ?? 1.0);
                        const previewSrc = matched ? (matched.thumb_url || matched.content_url || '') : '';
                        const friendlyName = matched ? formatFriendlyAssetName(matched) : '已绑定参考图';
                        return (
                          <div
                            key={aid}
                            className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/80 p-2"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <div className="h-11 w-16 shrink-0 overflow-hidden rounded-lg bg-[#151515]">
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
                            <div className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-0.5 text-[11px]">
                              {WEIGHT_LEVELS.map((lvl) => {
                                const isNear = Math.abs(w - lvl.value) < 0.25;
                                return (
                                  <button
                                    key={lvl.label}
                                    type="button"
                                    title={lvl.hint}
                                    onClick={() => handleUpdateWeight(pack, aid, lvl.value)}
                                    className={`rounded-full px-2.5 py-0.5 transition ${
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

                {/* Cross-Shot Continuity Notes (Plain Chinese UX) */}
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/40 p-3.5 text-[12px]">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--text)]">分镜造型连贯备忘</span>
                    <span className="text-[11px] text-[var(--muted)]">防穿帮 · 跨镜头保持服装与状态一致</span>
                  </div>
                  {(pack.shot_states || []).map((st, idx) => (
                    <div
                      key={`${st.shot_label}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)] px-3 py-1.5 text-[11.5px]"
                    >
                      <span className="font-semibold text-[var(--accent)]">{st.shot_label}</span>
                      <span className="flex-1 truncate text-[var(--text)]">{st.wardrobe}</span>
                      <span className="text-[var(--muted)]">{st.expression}</span>
                    </div>
                  ))}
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
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

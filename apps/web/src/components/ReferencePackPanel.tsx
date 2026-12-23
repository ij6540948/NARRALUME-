import React, { useEffect, useState } from 'react';
import { Copy, Layers, MapPin, Package, Palette, Plus, Trash2, UserCheck } from 'lucide-react';

import { narralumeApi } from '@/lib/api';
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
}

const PACK_TABS: Array<{ id: 'character' | 'product' | 'scene' | 'style'; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'character', label: '人物参考库', icon: UserCheck },
  { id: 'product', label: '商品道具库', icon: Package },
  { id: 'scene', label: '场景参考库', icon: MapPin },
  { id: 'style', label: '风格预设库', icon: Palette },
];

/**
 * Commercial 4-Category ReferencePack Library + Multi-Ref Weights + Cross-Shot State Sheet (A03-09..14, A09-02/04/07..10, A28-01/02).
 */
export const ReferencePackPanel: React.FC<ReferencePackPanelProps> = ({
  projectId,
  availableAssets,
  pendingAsset,
  onClearPendingAsset,
}) => {
  const { backendOnline, setToast } = useStudioStore();
  const [packType, setPackType] = useState<'character' | 'product' | 'scene' | 'style'>('character');
  const [packs, setPacks] = useState<ReferencePackRecord[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [stateShotLabel, setStateShotLabel] = useState('镜 01');
  const [stateWardrobe, setStateWardrobe] = useState('');

  const loadPacks = async () => {
    if (!backendOnline) {
      setPacks([
        {
          id: 'pack-linxi',
          project_id: projectId,
          pack_type: 'character',
          name: '林汐 · 主角多角度参考包',
          description: '黑长微湿发丝、冷峻眼神、深锈棕色连帽毛呢大衣与旧帆布斜挎包',
          ref_asset_ids: ['demo-coast-closeup', 'demo-coast-walking'],
          ref_weights: { 'demo-coast-closeup': 1.2, 'demo-coast-walking': 0.9 },
          attributes: { costume: '深锈棕色连帽大衣', voice_id: '清冷女声' },
          shot_states: [{ shot_label: '镜 01-03', wardrobe: '湿发+连帽大衣', expression: '克制凝望', note: '海风状态保持一致' }],
        },
      ]);
      return;
    }
    try {
      const res = await narralumeApi.listReferencePacks(projectId, packType);
      setPacks((res.items || []) as unknown as ReferencePackRecord[]);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadPacks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, projectId, packType]);

  useEffect(() => {
    if (pendingAsset) {
      setSelectedAssetIds((prev) => (prev.includes(pendingAsset.id) ? prev : [...prev, pendingAsset.id]));
      setName((prev) => prev || pendingAsset.original_name.replace(/\.[^.]+$/, ''));
      onClearPendingAsset?.();
    }
  }, [pendingAsset, onClearPendingAsset]);

  const handleCreatePack = async () => {
    if (!name.trim()) {
      setToast('请输入参考资产包名称');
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
      setToast('已创建本地参考资产包');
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
      setToast('已入库参考资产包，可在任意生图/生视频/AI导演中输入 @ 直接引用');
      await loadPacks();
    } catch (err) {
      setToast(`创建参考包失败：${String(err)}`);
    }
  };

  const handleUpdateWeight = async (pack: ReferencePackRecord, assetId: string, weight: number) => {
    const nextWeights = { ...(pack.ref_weights || {}), [assetId]: weight };
    setPacks((prev) => prev.map((p) => (p.id === pack.id ? { ...p, ref_weights: nextWeights } : p)));
    if (backendOnline) {
      await narralumeApi.updateReferencePack(pack.id, { ref_weights: nextWeights }).catch(() => {});
    }
  };

  const handleAppendShotState = async (pack: ReferencePackRecord) => {
    if (!stateWardrobe.trim()) return;
    const nextStates = [
      ...(pack.shot_states || []),
      { shot_label: stateShotLabel || '镜 01', wardrobe: stateWardrobe.trim(), expression: '延续主状态', note: '跨镜头一致性锁定' },
    ];
    setPacks((prev) => prev.map((p) => (p.id === pack.id ? { ...p, shot_states: nextStates } : p)));
    setStateWardrobe('');
    if (backendOnline) {
      await narralumeApi.updateReferencePack(pack.id, { shot_states: nextStates }).catch(() => {});
    }
    setToast(`已更新「${pack.name}」的跨镜头连续性状态表`);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-1 text-[12.5px]">
        {PACK_TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              data-testid={`refpack-tab-${t.id}`}
              onClick={() => setPackType(t.id)}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-medium ${
                packType === t.id ? 'btn-iris text-white' : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Create New Pack Card */}
      <div className="surface-card space-y-3 p-4">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text)]">
          <Layers className="h-4 w-4 text-[var(--accent)]" />
          <span>新建{PACK_TABS.find((t) => t.id === packType)?.label}（支持绑定多角度图 / 视频参考）</span>
        </div>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-[240px_1fr_auto]">
          <input
            type="text"
            data-testid="refpack-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="参考包名称（如：林汐 / 复古怀表 / 灯塔海岸）"
            className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="核心视觉特征、服装、材质或光影风格描述..."
            className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]"
          />
          <button
            type="button"
            data-testid="refpack-create-btn"
            onClick={handleCreatePack}
            className="btn-iris flex items-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-medium"
          >
            <Plus className="h-4 w-4" />
            <span>创建参考包</span>
          </button>
        </div>

        {availableAssets.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11.5px] text-[var(--muted)]">勾选绑定多张参考图或视频（已选 {selectedAssetIds.length} 项）：</div>
            <div className="flex flex-wrap gap-1.5">
              {availableAssets.slice(0, 14).map((a) => {
                const active = selectedAssetIds.includes(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() =>
                      setSelectedAssetIds((prev) => (prev.includes(a.id) ? prev.filter((x) => x !== a.id) : [...prev, a.id]))
                    }
                    className={`rounded-full border px-2.5 py-1 text-[11px] ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {a.original_name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Existing Packs */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {packs
          .filter((p) => p.pack_type === packType)
          .map((pack) => (
            <div key={pack.id} className="surface-card space-y-3 p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[14.5px] font-semibold text-[var(--text)]">{pack.name}</div>
                  <div className="mt-0.5 text-[12px] text-[var(--muted)]">{pack.description || '多参考资产锁定包'}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(`@[${pack.name}](${pack.id})`).catch(() => {});
                      setToast(`已复制参考包引用：@[${pack.name}](${pack.id})`);
                    }}
                    className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--accent)] hover:border-[var(--accent)]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>@引用</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (backendOnline) await narralumeApi.deleteReferencePack(pack.id).catch(() => {});
                      setPacks((prev) => prev.filter((x) => x.id !== pack.id));
                      setToast(`已删除参考包：${pack.name}`);
                    }}
                    className="rounded-lg p-1 text-[var(--muted)] hover:text-[var(--error)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Per-Reference Weights (A28-02) */}
              {(pack.ref_asset_ids || []).length > 0 && (
                <div className="space-y-1.5 rounded-xl bg-[var(--bg)]/60 p-3 text-[11.5px]">
                  <div className="font-medium text-[var(--muted)]">绑定参考素材与权重</div>
                  {pack.ref_asset_ids.map((aid) => {
                    const matched = availableAssets.find((x) => x.id === aid);
                    const w = Number(pack.ref_weights?.[aid] ?? 1.0);
                    return (
                      <div key={aid} className="flex items-center justify-between gap-2">
                        <span className="truncate text-[var(--text)]">{matched?.original_name || aid.slice(0, 12)}</span>
                        <div className="flex items-center gap-2">
                          <input
                            type="range"
                            min={0.2}
                            max={1.8}
                            step={0.1}
                            value={w}
                            onChange={(e) => handleUpdateWeight(pack, aid, Number(e.target.value))}
                            className="w-24 accent-[var(--accent)]"
                          />
                          <span className="timecode w-8 text-right text-[var(--muted)]">{w.toFixed(1)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Cross-Shot Continuity State Sheet (A09-08, A28-01) */}
              <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/40 p-3 text-[11.5px]">
                <div className="font-medium text-[var(--text)]">跨镜头连续性状态表</div>
                {(pack.shot_states || []).map((st, idx) => (
                  <div key={`${st.shot_label}-${idx}`} className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)] px-2.5 py-1.5">
                    <span className="font-medium text-[var(--accent)]">{st.shot_label}</span>
                    <span className="flex-1 truncate text-[var(--text)]">{st.wardrobe}</span>
                    <span className="text-[var(--muted)]">{st.expression}</span>
                  </div>
                ))}
                <div className="flex gap-1.5 pt-1">
                  <input
                    type="text"
                    value={stateShotLabel}
                    onChange={(e) => setStateShotLabel(e.target.value)}
                    placeholder="镜号"
                    className="w-20 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    value={stateWardrobe}
                    onChange={(e) => setStateWardrobe(e.target.value)}
                    placeholder="服装/发饰/伤痕等跨镜状态..."
                    className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={() => handleAppendShotState(pack)}
                    className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--accent)] hover:border-[var(--accent)]"
                  >
                    记录状态
                  </button>
                </div>
              </div>
            </div>
          ))}
      </div>
    </div>
  );
};

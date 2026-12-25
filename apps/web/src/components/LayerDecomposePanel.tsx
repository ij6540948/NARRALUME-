import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Layers,
  Loader2,
  Move,
  Plus,
  RotateCcw,
  SplitSquareHorizontal,
  Trash2,
} from 'lucide-react';

import { VisualAssetPicker, formatFriendlyAssetName, type VisualPickerAsset } from './VisualAssetPicker';
import { formatApiError, narralumeApi } from '@/lib/api';
import { formatFriendlyJobError } from '@/lib/friendlyErrors';
import { useStudioStore } from '@/store/useStudioStore';

export interface LayerDecomposePanelProps {
  projectId: string;
  libraryAssets: VisualPickerAsset[];
  initialSourceAssetId?: string;
  onAssetsChanged?: (created?: VisualPickerAsset) => void;
}

type MatteMode = 'checkerboard' | 'black' | 'white' | 'compare';

interface CanvasLayerItem {
  id: string;
  assetId: string;
  label: string;
  url: string;
  visible: boolean;
  x: number;
  y: number;
  scale: number;
  opacity: number;
}

interface ActiveDecomposeJob {
  jobId: string;
  state: string;
  progress: number | null;
  waitReason: string | null;
  errorMessage: string | null;
  layerCount: number;
}

const TERMINAL_JOB_STATES = new Set(['succeeded', 'failed', 'cancelled']);

function resolveAssetUrl(asset: VisualPickerAsset): string {
  if (asset.content_url && asset.content_url.trim()) return asset.content_url.trim();
  return `/api/v1/assets/${encodeURIComponent(asset.id)}/content`;
}

function extractAllOutputAssetIds(job: Record<string, unknown>): Array<{ assetId: string; label?: string }> {
  const results: Array<{ assetId: string; label?: string }> = [];
  const seen = new Set<string>();
  const pushId = (aid: unknown, label?: unknown) => {
    const clean = typeof aid === 'string' ? aid.trim() : '';
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    results.push({
      assetId: clean,
      label: typeof label === 'string' && label.trim() ? label.trim() : undefined,
    });
  };

  if (Array.isArray(job.outputs)) {
    for (const item of job.outputs) {
      if (typeof item === 'string') {
        pushId(item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        pushId(obj.asset_id ?? obj.id, obj.label ?? obj.layer_name ?? obj.filename ?? obj.original_name);
      }
    }
  }
  if (typeof job.output_asset_id === 'string') {
    pushId(job.output_asset_id);
  }
  return results;
}

function extractReadableJobError(job: Record<string, unknown>): string {
  const candidates: string[] = [];
  if (typeof job.error === 'string' && job.error.trim()) candidates.push(job.error.trim());
  if (typeof job.wait_reason === 'string' && job.wait_reason.trim()) candidates.push(job.wait_reason.trim());
  if (Array.isArray(job.events)) {
    for (let i = job.events.length - 1; i >= 0; i -= 1) {
      const ev = job.events[i] as Record<string, unknown> | null;
      if (!ev || typeof ev !== 'object') continue;
      for (const key of ['error', 'message', 'reason', 'detail']) {
        const val = ev[key];
        if (typeof val === 'string' && val.trim()) candidates.push(val.trim());
      }
    }
  }
  const raw = candidates[0] || '';
  return formatFriendlyJobError(raw, '图片拆图层任务暂未完成，请检查模型文件与算力机状态后重试').replace(
    /^\s*WAITING_[A-Z_]+\s*[:：]\s*/i,
    '',
  );
}

function sanitizeWaitReason(raw: string): string {
  return formatFriendlyJobError(raw, '等待可用算力机认领多图层拆分任务').replace(
    /^\s*WAITING_[A-Z_]+\s*[:：]\s*/i,
    '',
  );
}

function decomposeStateLabel(state: string, progress: number | null): string {
  switch (state) {
    case 'queued':
      return '排队中';
    case 'leased':
      return '已派发算力';
    case 'running':
      return typeof progress === 'number' && progress > 0 ? `拆分中 · ${Math.round(progress * 100)}%` : '正在拆分图层…';
    case 'WAITING_DEVICE':
      return '等待算力机';
    case 'succeeded':
      return '拆分已完成';
    case 'failed':
      return '拆分失败';
    case 'cancelled':
      return '已取消';
    default:
      return '处理中';
  }
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundColor: '#F4F4F5',
  backgroundImage:
    'linear-gradient(45deg, #D4D4D8 25%, transparent 25%), linear-gradient(-45deg, #D4D4D8 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #D4D4D8 75%), linear-gradient(-45deg, transparent 75%, #D4D4D8 75%)',
  backgroundSize: '18px 18px',
  backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0',
};

/**
 * Novice-friendly Multi-Layer RGBA Decomposition & Interactive Matte Inspector (补15).
 */
export const LayerDecomposePanel: React.FC<LayerDecomposePanelProps> = ({
  projectId,
  libraryAssets,
  initialSourceAssetId = '',
  onAssetsChanged,
}) => {
  const { backendOnline, setToast } = useStudioStore();
  const [sourceAssetId, setSourceAssetId] = useState(initialSourceAssetId);
  const [layerCount, setLayerCount] = useState<number>(4);
  const [hintPrompt, setHintPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<ActiveDecomposeJob | null>(null);

  // Interactive Compositor & Matte Preview state
  const [matteMode, setMatteMode] = useState<MatteMode>('checkerboard');
  const [compareSplitPct, setCompareSplitPct] = useState<number>(50);
  const [layers, setLayers] = useState<CanvasLayerItem[]>([]);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [showAssetQuickAdd, setShowAssetQuickAdd] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    layerId: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const imageAssets = useMemo(
    () => libraryAssets.filter((a) => String(a.mime || '').startsWith('image/')),
    [libraryAssets],
  );

  const pngAssets = useMemo(
    () =>
      imageAssets.filter(
        (a) =>
          String(a.mime || '').toLowerCase() === 'image/png' ||
          String(a.original_name || '').toLowerCase().endsWith('.png'),
      ),
    [imageAssets],
  );

  useEffect(() => {
    if (initialSourceAssetId && !sourceAssetId) {
      setSourceAssetId(initialSourceAssetId);
    }
  }, [initialSourceAssetId, sourceAssetId]);

  useEffect(() => {
    if (!sourceAssetId && imageAssets.length > 0) {
      setSourceAssetId(imageAssets[0].id);
    }
  }, [imageAssets, sourceAssetId]);

  const sourceAsset = useMemo(
    () => imageAssets.find((a) => a.id === sourceAssetId) || null,
    [imageAssets, sourceAssetId],
  );

  const sourceAssetUrl = sourceAsset ? resolveAssetUrl(sourceAsset) : '';

  const selectedLayer = useMemo(
    () => layers.find((l) => l.id === selectedLayerId) || null,
    [layers, selectedLayerId],
  );

  const loadLayersFromAssetRefs = useCallback(
    (refs: Array<{ assetId: string; label?: string }>, replaceExisting: boolean) => {
      const nextItems: CanvasLayerItem[] = refs.map((ref, idx) => {
        const matched = libraryAssets.find((a) => a.id === ref.assetId);
        const label =
          ref.label ||
          (matched ? formatFriendlyAssetName(matched) : `透明图层 ${idx + 1}`);
        return {
          id: `layer-${ref.assetId}-${idx}-${Date.now()}`,
          assetId: ref.assetId,
          label,
          url: matched ? resolveAssetUrl(matched) : `/api/v1/assets/${encodeURIComponent(ref.assetId)}/content`,
          visible: true,
          x: 0,
          y: 0,
          scale: 1,
          opacity: 1,
        };
      });
      setLayers((prev) => (replaceExisting ? nextItems : [...nextItems, ...prev]));
      if (nextItems.length > 0) {
        setSelectedLayerId(nextItems[0].id);
      }
    },
    [libraryAssets],
  );

  // Real polling against GET /api/v1/jobs/{job_id}
  useEffect(() => {
    if (!activeJob || !backendOnline || TERMINAL_JOB_STATES.has(activeJob.state)) return;
    let cancelled = false;

    const pollOnce = async () => {
      try {
        const resp = await fetch(`/api/v1/jobs/${encodeURIComponent(activeJob.jobId)}`, {
          credentials: 'same-origin',
          headers: { 'X-Narralume-Csrf': '1' },
        });
        if (!resp.ok || cancelled) return;
        const job = (await resp.json()) as Record<string, unknown>;
        const nextState = String(job.state || activeJob.state);
        const nextProgress = typeof job.progress === 'number' ? job.progress : activeJob.progress;
        const nextWaitReason =
          typeof job.wait_reason === 'string' && job.wait_reason.trim()
            ? sanitizeWaitReason(job.wait_reason.trim())
            : null;

        if (nextState === 'succeeded') {
          const outRefs = extractAllOutputAssetIds(job);
          setActiveJob((prev) =>
            prev
              ? {
                  ...prev,
                  state: 'succeeded',
                  progress: 1,
                  waitReason: null,
                  errorMessage: null,
                }
              : null,
          );
          if (outRefs.length > 0) {
            loadLayersFromAssetRefs(outRefs, true);
            setToast(`已完成图片拆图层，共加载 ${outRefs.length} 个透明图层，可直接拖拽与检查边缘`, 'success');
          } else {
            setToast('图片拆图层任务已完成，已刷新项目素材库', 'success');
          }
          onAssetsChanged?.();
          return;
        }

        if (nextState === 'failed' || nextState === 'cancelled') {
          const errMsg = nextState === 'failed' ? extractReadableJobError(job) : '任务已取消';
          setActiveJob((prev) =>
            prev
              ? {
                  ...prev,
                  state: nextState,
                  waitReason: nextWaitReason,
                  errorMessage: errMsg,
                }
              : null,
          );
          return;
        }

        setActiveJob((prev) =>
          prev
            ? {
                ...prev,
                state: nextState,
                progress: nextProgress,
                waitReason: nextWaitReason,
              }
            : null,
        );
      } catch {
        // transient network blip; next interval will retry
      }
    };

    const initTimer = window.setTimeout(() => void pollOnce(), 600);
    const interval = window.setInterval(() => void pollOnce(), 2200);
    return () => {
      cancelled = true;
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
    };
  }, [activeJob?.jobId, activeJob?.state, backendOnline, loadLayersFromAssetRefs, onAssetsChanged, setToast]);

  const handleSubmitDecompose = async () => {
    setInlineError(null);
    if (!backendOnline) {
      const msg = '主控端未连接，启动主控服务后即可提交图片拆图层任务';
      setInlineError(msg);
      setToast(msg, 'warning');
      return;
    }
    if (!sourceAssetId) {
      const msg = '请先上传或选择一张需要拆分图层的原图';
      setInlineError(msg);
      setToast(msg, 'warning');
      return;
    }
    setSubmitting(true);
    try {
      const res = await narralumeApi.decomposeImageLayers(projectId, {
        source_asset_id: sourceAssetId,
        layer_count: layerCount,
        prompt: hintPrompt.trim() || undefined,
      });
      setActiveJob({
        jobId: res.job_id,
        state: res.state || 'queued',
        progress: 0,
        waitReason: res.state === 'WAITING_DEVICE' ? '等待可用显卡算力机认领多图层拆分任务' : null,
        errorMessage: null,
        layerCount: res.layer_count || layerCount,
      });
      setToast(`已提交 ${res.layer_count || layerCount} 层透明拆图任务，正在实时同步进度`, 'success');
    } catch (err) {
      const msg = `提交拆图层任务失败：${formatFriendlyJobError(formatApiError(err))}`;
      setInlineError(msg);
      setToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryJob = async () => {
    if (!activeJob?.jobId || !backendOnline) return;
    setInlineError(null);
    try {
      await narralumeApi.retryJob(activeJob.jobId);
      setActiveJob((prev) =>
        prev
          ? {
              ...prev,
              state: 'queued',
              progress: 0,
              errorMessage: null,
              waitReason: null,
            }
          : null,
      );
      setToast('已重新排队执行图片拆图层任务', 'success');
    } catch (err) {
      const msg = `重试拆图层任务失败：${formatFriendlyJobError(formatApiError(err))}`;
      setInlineError(msg);
      setToast(msg, 'error');
    }
  };

  const handleAddExistingAssetAsLayer = (asset: VisualPickerAsset) => {
    const item: CanvasLayerItem = {
      id: `layer-${asset.id}-${Date.now()}`,
      assetId: asset.id,
      label: formatFriendlyAssetName(asset),
      url: resolveAssetUrl(asset),
      visible: true,
      x: 0,
      y: 0,
      scale: 1,
      opacity: 1,
    };
    setLayers((prev) => [item, ...prev]);
    setSelectedLayerId(item.id);
    setToast(`已将「${item.label}」载入图层合成预览画布`, 'info');
  };

  const updateLayer = (id: string, patch: Partial<CanvasLayerItem>) => {
    setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const moveLayerOrder = (index: number, delta: -1 | 1) => {
    setLayers((prev) => {
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  };

  const deleteLayer = (id: string) => {
    setLayers((prev) => prev.filter((l) => l.id !== id));
    setSelectedLayerId((prev) => (prev === id ? null : prev));
  };

  // Pointer drag handlers on the interactive compositor stage
  const handleLayerPointerDown = (e: React.PointerEvent<HTMLDivElement>, layer: CanvasLayerItem) => {
    e.stopPropagation();
    setSelectedLayerId(layer.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      layerId: layer.id,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: layer.x,
      origY: layer.y,
    };
  };

  const handleLayerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    updateLayer(drag.layerId, {
      x: Math.round(drag.origX + dx),
      y: Math.round(drag.origY + dy),
    });
  };

  const handleLayerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if already released
      }
      dragRef.current = null;
    }
  };

  const stageMatteStyle: React.CSSProperties =
    matteMode === 'black'
      ? { backgroundColor: '#000000' }
      : matteMode === 'white'
        ? { backgroundColor: '#FFFFFF' }
        : CHECKERBOARD_STYLE;

  const isJobRunning = Boolean(activeJob && !TERMINAL_JOB_STATES.has(activeJob.state));

  return (
    <div data-testid="layer-decompose-panel" className="space-y-4">
      {/* Header & Plain-Chinese Intro */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-[13.5px] font-semibold text-[var(--text)]">图片拆成多图层（透明通道 PNG）</h3>
          </div>
          <span className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
            支持拖拽排布 · 黑白底查边缘 · 原图对比
          </span>
        </div>
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--muted)]">
          自动把一张完整图片拆分为人物、产品、文字标题、背景等多个独立透明图层。拆分完成后，可在下方画布自由拖拽位置、缩放大小、隐藏或删除单层，并切换棋盘格/纯黑/纯白底检查抠图边缘。
        </p>
      </div>

      {inlineError && (
        <div
          role="alert"
          data-testid="layer-decompose-error"
          className="flex items-start justify-between gap-2 rounded-xl border border-[var(--error)]/55 bg-[var(--error)]/10 px-3.5 py-2.5 text-[12px] text-[var(--error)]"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{inlineError}</span>
          </div>
          <button type="button" onClick={() => setInlineError(null)} className="shrink-0 text-[11px] underline">
            关闭
          </button>
        </div>
      )}

      {/* Step 1: Source Image & Decompose Controls */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-[var(--text)]">1. 选择或上传待拆分原图</span>
          <span className="text-[11px] text-[var(--muted)]">
            {sourceAsset ? `当前已选：${formatFriendlyAssetName(sourceAsset)}` : '请选择一张图片'}
          </span>
        </div>

        <VisualAssetPicker
          assets={imageAssets}
          selectedIds={sourceAssetId ? [sourceAssetId] : []}
          onChange={(ids) => setSourceAssetId(ids[0] || '')}
          mode="single"
          filterMime="image/"
          compact
          maxItems={10}
          projectId={projectId}
          allowUpload
          uploadLabel="上传待拆原图"
          emptyHint="点击或拖入需要拆分成多个透明图层的图片（PNG / JPG / WebP）"
          onUploaded={(created) => {
            onAssetsChanged?.(created);
            setSourceAssetId(created.id);
          }}
        />

        <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-[auto_1fr_auto] md:items-end">
          <div className="space-y-1.5">
            <span className="block text-[11.5px] font-medium text-[var(--muted)]">拆分图层数量</span>
            <div className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-0.5">
              {[2, 3, 4, 5, 6].map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  data-testid={`layer-count-${cnt}`}
                  onClick={() => setLayerCount(cnt)}
                  className={`rounded-full px-2.5 py-1 text-[11.5px] font-medium transition ${
                    layerCount === cnt
                      ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {cnt} 层
                </button>
              ))}
            </div>
          </div>

          <label className="space-y-1.5">
            <span className="block text-[11.5px] font-medium text-[var(--muted)]">拆分重点提示（选填）</span>
            <input
              type="text"
              data-testid="layer-decompose-prompt-input"
              value={hintPrompt}
              onChange={(e) => setHintPrompt(e.target.value)}
              placeholder="拆分重点，如：人物、产品、文字标题、背景"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
            />
          </label>

          <button
            type="button"
            data-testid="layer-decompose-submit-btn"
            disabled={submitting || !sourceAssetId}
            title={!sourceAssetId ? '请先上传或选择一张待拆分原图' : `提交拆分为 ${layerCount} 个透明 PNG 图层`}
            onClick={() => void handleSubmitDecompose()}
            className="btn-iris inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-5 py-2 text-[12.5px] font-medium disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers className="h-3.5 w-3.5" />}
            <span>{submitting ? '提交中…' : `开始拆分为 ${layerCount} 层`}</span>
          </button>
        </div>
      </div>

      {/* Honest Live Job Progress Card */}
      {activeJob && (
        <div
          data-testid="layer-decompose-job-status"
          className={`space-y-2 rounded-xl border p-3.5 text-[12px] ${
            activeJob.state === 'failed'
              ? 'border-[var(--error)]/55 bg-[var(--error)]/8'
              : activeJob.state === 'succeeded'
                ? 'border-[var(--success)]/50 bg-[var(--success)]/8'
                : 'border-[var(--border)] bg-[var(--surface-raised)]/65'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-[var(--text)]">
              {activeJob.state === 'succeeded' ? (
                <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
              ) : activeJob.state === 'failed' ? (
                <AlertCircle className="h-4 w-4 text-[var(--error)]" />
              ) : (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
              )}
              <span>多图层拆分任务（目标 {activeJob.layerCount} 层）</span>
            </div>
            <span className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)]">
              {decomposeStateLabel(activeJob.state, activeJob.progress)}
            </span>
          </div>

          {isJobRunning && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]">
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                style={{
                  width: `${
                    typeof activeJob.progress === 'number' && activeJob.progress > 0
                      ? Math.min(100, Math.round(activeJob.progress * 100))
                      : 16
                  }%`,
                }}
              />
            </div>
          )}

          {activeJob.waitReason && activeJob.state !== 'succeeded' && activeJob.state !== 'failed' && (
            <div className="text-[11.5px] text-[var(--muted)]">{activeJob.waitReason}</div>
          )}

          {activeJob.state === 'failed' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--error)]">
              <span className="leading-relaxed">{activeJob.errorMessage}</span>
              {backendOnline && (
                <button
                  type="button"
                  onClick={() => void handleRetryJob()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--error)]/50 bg-[var(--surface)] px-3 py-1 text-[11px] font-medium text-[var(--error)] hover:bg-[var(--error)]/10"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>重试拆分</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Step 2: Interactive Layer Compositor & Matte Edge Inspector (补15) */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] font-semibold text-[var(--text)]">2. 图层边缘检查与交互拼装画布</span>
            <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
              画布图层：{layers.length} 个
            </span>
          </div>

          {/* Matte Preview Switcher (棋盘格透明底 / 纯黑底 / 纯白底 / 原图对比) */}
          <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-0.5 text-[11px]">
            {(
              [
                { id: 'checkerboard', label: '棋盘格透明底', testId: 'layer-matte-checkerboard' },
                { id: 'black', label: '纯黑底检查边缘', testId: 'layer-matte-black' },
                { id: 'white', label: '纯白底检查边缘', testId: 'layer-matte-white' },
                { id: 'compare', label: '原图对比', testId: 'layer-matte-original' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={opt.testId}
                onClick={() => setMatteMode(opt.id)}
                className={`rounded-full px-2.5 py-1 font-medium transition ${
                  matteMode === opt.id
                    ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1.45fr_1fr]">
          {/* Interactive Pointer-Drag Stage */}
          <div className="space-y-2">
            <div
              ref={stageRef}
              data-testid="layer-compositor-stage"
              data-matte-mode={matteMode}
              style={stageMatteStyle}
              onPointerDown={() => setSelectedLayerId(null)}
              className="relative aspect-[16/10] w-full select-none overflow-hidden rounded-xl border border-[var(--border)] shadow-inner"
            >
              {/* Layer Stack rendered from bottom (last in list) to top (first in list) */}
              {[...layers]
                .reverse()
                .filter((l) => l.visible)
                .map((layer, renderIdx) => {
                  const isSelected = layer.id === selectedLayerId;
                  return (
                    <div
                      key={layer.id}
                      data-testid={`layer-stage-item-${layer.assetId}`}
                      onPointerDown={(e) => handleLayerPointerDown(e, layer)}
                      onPointerMove={handleLayerPointerMove}
                      onPointerUp={handleLayerPointerUp}
                      onPointerCancel={handleLayerPointerUp}
                      style={{
                        zIndex: renderIdx + 1,
                        transform: `translate(-50%, -50%) translate3d(${layer.x}px, ${layer.y}px, 0) scale(${layer.scale})`,
                        opacity: layer.opacity,
                        touchAction: 'none',
                      }}
                      className={`absolute left-1/2 top-1/2 max-h-[86%] max-w-[86%] cursor-grab active:cursor-grabbing ${
                        isSelected ? 'ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-transparent' : ''
                      }`}
                    >
                      <img
                        src={layer.url}
                        alt={layer.label}
                        draggable={false}
                        className="pointer-events-none block max-h-[260px] max-w-full object-contain"
                      />
                      {isSelected && (
                        <span className="pointer-events-none absolute left-1 top-1 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white">
                          <Move className="h-2.5 w-2.5" />
                          <span>{layer.label}</span>
                        </span>
                      )}
                    </div>
                  );
                })}

              {/* Original Comparison Split Overlay */}
              {matteMode === 'compare' && sourceAssetUrl && (
                <>
                  <div
                    className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
                    style={{ clipPath: `inset(0 ${100 - compareSplitPct}% 0 0)` }}
                  >
                    <img
                      src={sourceAssetUrl}
                      alt="拆分前原图"
                      className="h-full w-full object-contain bg-[var(--surface-raised)]"
                    />
                    <span className="absolute left-2.5 top-2.5 rounded-full bg-black/72 px-2.5 py-0.5 text-[10.5px] font-medium text-white">
                      原图
                    </span>
                  </div>
                  <span className="pointer-events-none absolute right-2.5 top-2.5 z-30 rounded-full bg-black/72 px-2.5 py-0.5 text-[10.5px] font-medium text-white">
                    拆分图层合成
                  </span>
                  <div
                    className="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-white shadow-[0_0_6px_rgba(0,0,0,0.8)]"
                    style={{ left: `${compareSplitPct}%` }}
                  />
                </>
              )}

              {/* Empty Stage Hint */}
              {layers.length === 0 && matteMode !== 'compare' && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-4 text-center">
                  <div className="max-w-[300px] rounded-xl border border-[var(--border)] bg-[var(--surface)]/92 px-4 py-3 shadow-sm backdrop-blur-sm">
                    <div className="text-[12px] font-semibold text-[var(--text)]">画布等待载入透明图层</div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
                      点击上方「开始拆分为 {layerCount} 层」自动拆图，或点击右侧「添加已有透明 PNG」立即预览检查透明边缘。
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Split Compare Slider when in compare mode */}
            {matteMode === 'compare' && (
              <div className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-[11.5px]">
                <SplitSquareHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span className="shrink-0 text-[var(--muted)]">原图 / 合成对比分割线</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={compareSplitPct}
                  onChange={(e) => setCompareSplitPct(Number(e.target.value))}
                  aria-label="原图对比滑块"
                  className="h-1.5 flex-1 cursor-pointer accent-[var(--accent)]"
                />
                <span className="timecode w-9 text-right text-[var(--text)]">{compareSplitPct}%</span>
              </div>
            )}

            {/* Selected Layer Scale & Position Controls */}
            {selectedLayer && (
              <div
                data-testid="layer-transform-toolbar"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[11.5px]"
              >
                <div className="flex min-w-[160px] flex-1 items-center gap-2">
                  <span className="shrink-0 text-[var(--muted)]">缩放</span>
                  <input
                    type="range"
                    data-testid="layer-scale-slider"
                    min={0.3}
                    max={2.0}
                    step={0.05}
                    value={selectedLayer.scale}
                    onChange={(e) => updateLayer(selectedLayer.id, { scale: Number(e.target.value) })}
                    aria-label="图层缩放比例"
                    className="h-1.5 flex-1 cursor-pointer accent-[var(--accent)]"
                  />
                  <span className="timecode w-10 text-right font-medium text-[var(--text)]">
                    {Math.round(selectedLayer.scale * 100)}%
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-[var(--muted)]">
                  <span className="timecode">
                    偏移 X:{selectedLayer.x} Y:{selectedLayer.y}
                  </span>
                  <button
                    type="button"
                    onClick={() => updateLayer(selectedLayer.id, { x: 0, y: 0, scale: 1, opacity: 1 })}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-0.5 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>复位</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right Layer Stack Inspector + Quick Add Existing Transparent PNGs */}
          <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--text)]">图层顺序与开关</span>
                <button
                  type="button"
                  data-testid="layer-quick-add-png-btn"
                  onClick={() => setShowAssetQuickAdd((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>{showAssetQuickAdd ? '收起素材' : '添加已有透明 PNG'}</span>
                </button>
              </div>

              {showAssetQuickAdd && (
                <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-2">
                  <div className="text-[10.5px] text-[var(--muted)]">
                    点击下方已有图片（优先展示 PNG 透明素材）立即加入画布：
                  </div>
                  {(pngAssets.length > 0 ? pngAssets : imageAssets).length === 0 ? (
                    <div className="py-2 text-center text-[11px] text-[var(--muted)]">当前项目暂无可用图片素材</div>
                  ) : (
                    <div className="grid max-h-32 grid-cols-2 gap-1.5 overflow-y-auto">
                      {(pngAssets.length > 0 ? pngAssets : imageAssets).slice(0, 10).map((asset) => (
                        <button
                          key={asset.id}
                          type="button"
                          onClick={() => handleAddExistingAssetAsLayer(asset)}
                          className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] p-1 text-left transition hover:border-[var(--accent)]"
                        >
                          <div
                            style={CHECKERBOARD_STYLE}
                            className="h-7 w-9 shrink-0 overflow-hidden rounded border border-[var(--border-subtle)]"
                          >
                            <img
                              src={resolveAssetUrl(asset)}
                              alt={formatFriendlyAssetName(asset)}
                              className="h-full w-full object-contain"
                            />
                          </div>
                          <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text)]">
                            {formatFriendlyAssetName(asset)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {layers.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/45 px-3 py-6 text-center">
                  <ImageIcon className="h-5 w-5 text-[var(--muted-dim)]" />
                  <div className="text-[11.5px] text-[var(--muted)]">
                    尚未加载图层 · 可直接提交拆图，或点右上角载入已有 PNG 图层检查透明边缘
                  </div>
                </div>
              ) : (
                <div className="max-h-[250px] space-y-1.5 overflow-y-auto pr-0.5">
                  {layers.map((layer, idx) => {
                    const selected = layer.id === selectedLayerId;
                    return (
                      <div
                        key={layer.id}
                        onClick={() => setSelectedLayerId(layer.id)}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border p-1.5 transition ${
                          selected
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg)]/55 hover:border-[var(--border)]'
                        }`}
                      >
                        <div
                          style={CHECKERBOARD_STYLE}
                          className="h-9 w-11 shrink-0 overflow-hidden rounded border border-[var(--border-subtle)]"
                        >
                          <img src={layer.url} alt={layer.label} className="h-full w-full object-contain" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[11.5px] font-medium text-[var(--text)]">{layer.label}</div>
                          <div className="timecode text-[10px] text-[var(--muted)]">
                            {Math.round(layer.scale * 100)}% · {layer.visible ? '显示中' : '已隐藏'}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            data-testid={`layer-toggle-visible-${idx}`}
                            title={layer.visible ? '隐藏此图层' : '显示此图层'}
                            onClick={() => updateLayer(layer.id, { visible: !layer.visible })}
                            className="rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                          >
                            {layer.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                          </button>
                          <button
                            type="button"
                            disabled={idx === 0}
                            title="上移一层"
                            onClick={() => moveLayerOrder(idx, -1)}
                            className="rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)] disabled:opacity-30"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === layers.length - 1}
                            title="下移一层"
                            onClick={() => moveLayerOrder(idx, 1)}
                            className="rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)] disabled:opacity-30"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          <a
                            href={layer.url}
                            download={`${layer.label}.png`}
                            title="下载单层透明 PNG"
                            className="rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            data-testid={`layer-delete-${idx}`}
                            title="从画布移除此图层"
                            onClick={() => deleteLayer(layer.id)}
                            className="rounded p-1 text-[var(--muted)] hover:bg-[var(--error)]/12 hover:text-[var(--error)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="border-t border-[var(--border-subtle)] pt-2 text-[10.5px] leading-relaxed text-[var(--muted)]">
              提示：在画布上按住任意图层拖动即可调整位置；选中图层后可拖动下方滑块进行 30%–200% 缩放。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

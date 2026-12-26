import React, { useEffect, useRef } from 'react';
import {
  CheckCircle2,
  GitMerge,
  Image as ImageIcon,
  Layers,
  Loader2,
  Scissors,
  ShieldAlert,
  Sparkles,
  Volume2,
  Wand2,
} from 'lucide-react';

import { MediaPreview } from '@/components/MediaPreview';
import { VisualAssetPicker, type VisualPickerAsset } from '@/components/VisualAssetPicker';
import type { LibraryAsset } from '@/components/AssetLibraryPanel';
import { useStudioStore } from '@/store/useStudioStore';

export interface AnalyzedShotItem {
  shot_id: string;
  start_tick: number;
  end_tick: number;
  keyframe_asset_ids?: string[];
  role?: string;
  note?: string;
}

interface Props {
  projectId: string;
  libraryAssets: LibraryAsset[];
  selectedRefAssetId: string;
  refKeyframeUrl: string | null;
  sourcePreviewUrl?: string | null;
  refUrl: string;
  refPermission: 'owned' | 'licensed' | 'public_reference_abstract_only';
  autoDownloadUrl: boolean;
  syncFrame: number;
  refId: string | null;
  analyzedRefIds: string[];
  refRevision: number;
  analysisData: Record<string, unknown> | null;
  recipeTraits: Array<Record<string, unknown>>;
  recipeConflicts: string[];
  videoMd: string;
  busy: boolean;
  onSelectRefAsset: (id: string) => void;
  onAssetUploaded: (created: VisualPickerAsset) => void;
  onRefUrlChange: (v: string) => void;
  onPermissionChange: (v: 'owned' | 'licensed' | 'public_reference_abstract_only') => void;
  onAutoDownloadChange: (v: boolean) => void;
  onSyncFrameChange: (frame: number) => void;
  onAnalyze: () => void;
  onShotCommand: (cmd: 'split' | 'merge' | 'annotate', payload: Record<string, unknown>) => void;
  onFuseReferences: () => void;
  onProceedAdapt: () => void;
  deepeningShotId?: string | null;
  onDeepenShot?: (shotIndex: number, shot: AnalyzedShotItem) => void;
  onElementSwapShot?: (shotIndex: number, shot: AnalyzedShotItem) => void;
  onKeyframeRemakeShot?: (shotIndex: number, shot: AnalyzedShotItem) => void;
}

const BEAT_ROLES = [
  { id: 'golden_3s_hook', label: '黄金3秒钩子' },
  { id: 'pain_conflict', label: '痛点/冲突' },
  { id: 'beat_escalation', label: '节奏推进' },
  { id: 'plot_reversal', label: '情绪反转' },
  { id: 'climax_cta', label: '高潮/CTA' },
];

export const ViralBreakdownLogsheet: React.FC<Props> = ({
  projectId,
  libraryAssets,
  selectedRefAssetId,
  refKeyframeUrl,
  sourcePreviewUrl,
  refUrl,
  refPermission,
  autoDownloadUrl,
  syncFrame,
  refId,
  analyzedRefIds,
  refRevision,
  analysisData,
  recipeTraits,
  recipeConflicts,
  videoMd,
  busy,
  onSelectRefAsset,
  onAssetUploaded,
  onRefUrlChange,
  onPermissionChange,
  onAutoDownloadChange,
  onSyncFrameChange,
  onAnalyze,
  onShotCommand,
  onFuseReferences,
  onProceedAdapt,
  deepeningShotId,
  onDeepenShot,
  onElementSwapShot,
  onKeyframeRemakeShot,
}) => {
  const { openStudioDrawer } = useStudioStore();
  const refVideoEl = useRef<HTMLVideoElement | null>(null);
  const shots = Array.isArray(analysisData?.shots) ? (analysisData?.shots as AnalyzedShotItem[]) : [];
  const audioFeat = (analysisData?.audio_features as Record<string, unknown> | null) || null;
  const mediaObserved = Boolean(analysisData?.media_observed);
  const maxTick = shots.length > 0 ? Math.max(240, Number(shots[shots.length - 1]?.end_tick || 240)) : 240;
  const tbRaw = analysisData?.timebase as { num?: number; den?: number } | number | undefined;
  const parsedFps =
    typeof tbRaw === 'number'
      ? tbRaw
      : tbRaw && typeof tbRaw === 'object' && typeof tbRaw.num === 'number'
        ? tbRaw.num / Math.max(1, Number(tbRaw.den || 1))
        : typeof analysisData?.fps === 'number'
          ? (analysisData.fps as number)
          : 24;
  const fps = Number.isFinite(parsedFps) && parsedFps > 0 ? parsedFps : 24;

  // Real timecode seek when user scrubs syncFrame slider or clicks a shot row
  useEffect(() => {
    const v = refVideoEl.current;
    if (v && Number.isFinite(v.duration) && v.duration > 0) {
      const t = Math.min(v.duration, Math.max(0, syncFrame / fps));
      if (Math.abs(v.currentTime - t) > 0.08) {
        try {
          v.currentTime = t;
        } catch {
          // ignore unbuffered seek
        }
      }
    }
  }, [syncFrame, fps]);

  const pickedAsset = libraryAssets.find((a) => a.id === selectedRefAssetId);
  const refVideoSrc = pickedAsset && String(pickedAsset.mime || '').startsWith('video/')
    ? `/api/v1/assets/${pickedAsset.id}/content`
    : refKeyframeUrl && refKeyframeUrl.endsWith('/content') && selectedRefAssetId
      ? `/api/v1/assets/${selectedRefAssetId}/content`
      : null;

  const fmtTc = (ticks: number) => {
    const sec = ticks / fps;
    const m = Math.floor(sec / 60);
    const s = (sec % 60).toFixed(1).padStart(4, '0');
    return `${String(m).padStart(2, '0')}:${s}`;
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.08fr_1.12fr]">
        {/* Left: Dual-Video Sync Player + Asset / Authorized URL Ingest */}
        <div className="surface-card space-y-4 p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <span>爆款参考双片同步拉片台</span>
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                上传本地参考片或粘贴已获授权的抖音/TikTok/B站/YouTube 链接，自动切镜、提炼音频节拍与黄金 3 秒骨架。
              </p>
            </div>
            <span className="timecode shrink-0 whitespace-nowrap rounded-full bg-[var(--bg)] px-2.5 py-0.5 text-[11.5px] text-[var(--muted)]">
              {fmtTc(syncFrame)} · 第 {syncFrame} 帧
            </span>
          </div>

          {/* Top Primary URL Ingest + Rights Permission + Analyze CTA (Always immediately visible!) */}
          <div className="space-y-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--bg)]/65 p-3">
            <input
              type="text"
              value={refUrl}
              onChange={(e) => onRefUrlChange(e.target.value)}
              placeholder="粘贴爆款视频链接（B站 / YouTube / Vimeo / 抖音 / TikTok），或下方直接点选本地视频…"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12.5px] outline-none focus:border-[var(--accent)]"
            />
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={refPermission}
                onChange={(e) => onPermissionChange(e.target.value as 'owned' | 'licensed' | 'public_reference_abstract_only')}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[12px]"
              >
                <option value="owned">自有版权（可下载分析）</option>
                <option value="licensed">已获授权（可下载分析）</option>
                <option value="public_reference_abstract_only">公开参考（仅抽象结构）</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--muted)]">
                <input
                  type="checkbox"
                  checked={autoDownloadUrl}
                  disabled={refPermission === 'public_reference_abstract_only'}
                  onChange={(e) => onAutoDownloadChange(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>有权链接自动拉取本地画质代理并生成版权存证</span>
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onAnalyze}
                  className="btn-iris rounded-full px-5 py-2 text-[12.5px] font-medium disabled:opacity-60"
                >
                  {busy ? '正在逐镜拆解…' : '开始逐镜拆解'}
                </button>
                <button
                  type="button"
                  data-testid="breakdown-proceed-adapt-btn"
                  onClick={onProceedAdapt}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  送入跨市场改编 →
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="cinema-monitor overflow-hidden rounded-[14px]">
              {refVideoSrc ? (
                <video
                  ref={refVideoEl}
                  src={refVideoSrc}
                  controls
                  muted
                  playsInline
                  onTimeUpdate={(e) => onSyncFrameChange(Math.round(e.currentTarget.currentTime * fps))}
                  className="aspect-[16/9] w-full object-cover"
                />
              ) : (
                <MediaPreview src={refKeyframeUrl} alt="参考视频画面" className="aspect-[16/9] w-full object-cover" />
              )}
              <div className="flex items-center justify-between border-t border-white/10 bg-black/55 px-3 py-1.5 text-[11px] text-white/78">
                <span>参考视频 · 仅提取节奏骨架</span>
                {audioFeat && typeof audioFeat.estimated_bpm === 'number' && (
                  <span className="timecode flex items-center gap-1 text-white">
                    <Volume2 className="h-3 w-3" /> {Math.round(audioFeat.estimated_bpm)} BPM
                  </span>
                )}
              </div>
            </div>
            <div className="cinema-monitor overflow-hidden rounded-[14px]">
              <MediaPreview src={sourcePreviewUrl} alt="原创分镜预览" className="aspect-[16/9] w-full object-cover" />
              <div className="border-t border-white/10 bg-black/55 px-3 py-1.5 text-[11px] text-white/78">我的原创工程对照画面</div>
            </div>
          </div>

          <div className="space-y-1">
            <input
              type="range"
              min={0}
              max={maxTick}
              value={Math.min(syncFrame, maxTick)}
              onChange={(e) => onSyncFrameChange(Number(e.target.value))}
              className="w-full accent-[var(--accent)]"
            />
            <div className="flex justify-between text-[10.5px] text-[var(--muted)]">
              <span>00:00.0（拖动帧条同步定位参考视频画面）</span>
              <span className="timecode">{fmtTc(maxTick)}</span>
            </div>
          </div>

          <VisualAssetPicker
            assets={libraryAssets}
            selectedIds={selectedRefAssetId ? [selectedRefAssetId] : []}
            onChange={(ids) => onSelectRefAsset(ids[0] || '')}
            mode="single"
            filterMime="video/"
            compact
            projectId={projectId}
            allowUpload
            uploadLabel="上传本地参考视频"
            emptyHint="拖入或点击上传 MP4 / MOV 参考视频，实时进行帧级拉片与关键帧提取"
            onUploaded={onAssetUploaded}
          />

          {/* Multi-Reference Fusion Bar (X04-08) */}
          {analyzedRefIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/60 px-3.5 py-2.5 text-[12px]">
              <div className="flex items-center gap-2 text-[var(--text)]">
                <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>
                  本会话已拆解 <strong>{analyzedRefIds.length}</strong> 条参考视频（修订 v{refRevision}）
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {analyzedRefIds.length >= 2 && (
                  <button
                    type="button"
                    onClick={onFuseReferences}
                    className="rounded-full border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)]"
                  >
                    多参考融合（{analyzedRefIds.length} 片合骨架）
                  </button>
                )}
                <button
                  type="button"
                  onClick={onProceedAdapt}
                  className="btn-iris rounded-full px-3.5 py-1 text-[11.5px] font-medium"
                >
                  带此配方去换骨改编 →
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right: Structured Shot-by-Shot Logsheet (拉片表 X04-02..07) */}
        <div className="surface-card flex flex-col space-y-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[15px] font-semibold text-[var(--text)]">工业级逐镜拉片表与骨架隔离</div>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                支持点选任意镜头精准拆点、合并或标注节奏功能（黄金 3 秒 / 冲突 / 反转 / CTA），实时写入原创配方。
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {shots.length > 0 && (
                <span className="timecode rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)]">
                  {shots.length} 镜 · {mediaObserved ? '实测帧级' : '抽象骨架'}
                </span>
              )}
              {(shots.length > 0 || videoMd) && (
                <button
                  type="button"
                  onClick={onProceedAdapt}
                  className="btn-iris rounded-full px-3 py-1 text-[11.5px] font-medium"
                >
                  送入跨市场改编 →
                </button>
              )}
            </div>
          </div>

          {/* Recipe Isolation Banner (X04-07) */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-[11.5px]">
            <div className="rounded-xl border border-[var(--success)]/35 bg-[var(--success)]/8 px-3 py-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--success)]">
                <CheckCircle2 className="h-3.5 w-3.5" /> 可迁移抽象骨架（允许复刻）
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                镜头时长分布、切镜密度、黄金 3 秒钩子类型、情绪推进弧线、景别运镜节奏。
              </p>
            </div>
            <div className="rounded-xl border border-[var(--error)]/30 bg-[var(--error)]/8 px-3 py-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--error)]">
                <ShieldAlert className="h-3.5 w-3.5" /> 禁止复用原素材（硬隔离）
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                原片视频帧、原台词文案、原演员肖像、原配乐音频与水印，进入改编后自动四维查重拦截。
              </p>
            </div>
          </div>

          {recipeConflicts.length > 0 && (
            <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3 py-2 text-[11.5px] text-[var(--text)]">
              多参考融合冲突提醒：{recipeConflicts.join('；')}
            </div>
          )}

          {shots.length === 0 && !videoMd ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/50 p-8 text-center text-[12.5px] text-[var(--muted)]">
              在左侧选择或上传一段参考视频，点击「开始逐镜拆解」，系统将自动输出带关键帧缩略图的逐镜拉片表。
            </div>
          ) : (
            <div className="flex flex-1 flex-col gap-2.5">
              {!mediaObserved && (
                <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 p-3 text-[12px] text-[var(--text)]">
                  提示：当前参考未包含可解码本地视频（公开链接仅作抽象节奏参考，严禁伪造实测镜头）。如需帧级切点与关键帧，请上传本地 MP4/MOV 或勾选有权下载。
                </div>
              )}

              <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
                {shots.map((sh, idx) => {
                  const kfId = sh.keyframe_asset_ids?.[0];
                  const durS = Math.max(0.1, (Number(sh.end_tick || 0) - Number(sh.start_tick || 0)) / fps);
                  const curRole = sh.role || (idx === 0 ? 'golden_3s_hook' : idx === shots.length - 1 ? 'climax_cta' : 'beat_escalation');
                  const roleLabel = BEAT_ROLES.find((r) => r.id === curRole)?.label || '节奏节点';
                  const traitText = recipeTraits[idx]?.trait ? String(recipeTraits[idx].trait) : sh.note ? String(sh.note) : '';
                  const isActiveShot =
                    syncFrame >= Number(sh.start_tick || 0) && syncFrame <= Number(sh.end_tick || 0);
                  const isDeepeningThis = deepeningShotId === sh.shot_id;
                  const keyframePreviewUrl = kfId ? `/api/v1/assets/${kfId}/content` : refKeyframeUrl || undefined;
                  const keyframePrompt = `参考第 ${idx + 1} 镜（${roleLabel} · ${durS.toFixed(1)}s）构图与情绪节拍进行原创仿拍${traitText ? `：${traitText}` : ''}，保留光影节奏与景别张力，替换为全新原创主体`;
                  return (
                    <div
                      key={`${sh.shot_id}-${idx}`}
                      data-testid={`viral-logsheet-shot-row-${idx}`}
                      className={`space-y-2 rounded-xl border p-2.5 text-[12px] transition ${
                        isActiveShot
                          ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]/20 shadow-2xs'
                          : 'border-[var(--border-subtle)] bg-[var(--bg)]/65 hover:border-[var(--border)]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => onSyncFrameChange(Number(sh.start_tick || 0))}
                          title="点击同步定位视频到此镜头"
                          className="h-12 w-20 shrink-0 overflow-hidden rounded-lg bg-[#151515]"
                        >
                          <MediaPreview
                            compact
                            src={keyframePreviewUrl || null}
                            alt={sh.shot_id}
                            className="h-full w-full object-cover"
                          />
                        </button>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="timecode rounded bg-[var(--accent)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--on-accent)]">
                              镜 {String(idx + 1).padStart(2, '0')}
                            </span>
                            <span className="timecode text-[11.5px] font-medium text-[var(--text)]">
                              {fmtTc(sh.start_tick)} – {fmtTc(sh.end_tick)} ({durS.toFixed(1)}s)
                            </span>
                            <select
                              value={curRole}
                              onChange={(e) => onShotCommand('annotate', { shot_id: sh.shot_id, role: e.target.value })}
                              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--text)]"
                            >
                              {BEAT_ROLES.map((r) => (
                                <option key={r.id} value={r.id}>{r.label}</option>
                              ))}
                            </select>
                          </div>
                          <div className="truncate text-[11px] text-[var(--muted)]">
                            {traitText || `骨架节点 ${sh.shot_id} · 可映射到原创分镜`}
                          </div>
                        </div>

                        {refId && (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              title="按中点或当前播放头拆分为两镜"
                              onClick={() =>
                                onShotCommand('split', {
                                  shot_id: sh.shot_id,
                                  split_tick:
                                    syncFrame > sh.start_tick && syncFrame < sh.end_tick
                                      ? syncFrame
                                      : Math.floor((sh.start_tick + sh.end_tick) / 2),
                                })
                              }
                              className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] hover:border-[var(--accent)]"
                            >
                              <Scissors className="h-3 w-3" /> 拆
                            </button>
                            {idx < shots.length - 1 && (
                              <button
                                type="button"
                                title="与下一镜头合并"
                                onClick={() => onShotCommand('merge', { shot_id: sh.shot_id })}
                                className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] hover:border-[var(--accent)]"
                              >
                                <GitMerge className="h-3 w-3" /> 并
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* OOUX Shot-Level In-Place Action Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)]/70 pt-2">
                        <span className="text-[10.5px] text-[var(--muted-dim)]">本镜就地操作：</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            data-testid={`viral-shot-deepen-btn-${idx}`}
                            disabled={!refId || busy || Boolean(deepeningShotId)}
                            title={!refId ? '完成参考视频拆解后可深化单镜语义' : `对第 ${idx + 1} 镜补充深度视觉语义解析`}
                            onClick={() => {
                              onSyncFrameChange(Number(sh.start_tick || 0));
                              onDeepenShot?.(idx, sh);
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-45"
                          >
                            {isDeepeningThis ? (
                              <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                            ) : (
                              <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                            )}
                            <span>{isDeepeningThis ? '深化中…' : '深化语义'}</span>
                          </button>
                          <button
                            type="button"
                            data-testid={`viral-shot-swap-btn-${idx}`}
                            disabled={!refId || busy}
                            title={!refId ? '完成参考视频拆解后可展开元素替换复刻' : `展开元素替换面板并针对第 ${idx + 1} 镜换主角/商品/场景`}
                            onClick={() => {
                              onSyncFrameChange(Number(sh.start_tick || 0));
                              onElementSwapShot?.(idx, sh);
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-45"
                          >
                            <Wand2 className="h-3 w-3 text-[var(--accent)]" />
                            <span>元素替换</span>
                          </button>
                          <button
                            type="button"
                            data-testid={`viral-shot-keyframe-remake-btn-${idx}`}
                            title={`带入第 ${idx + 1} 镜关键帧与节拍构图，不离开当前页直接生图仿拍`}
                            onClick={() => {
                              onSyncFrameChange(Number(sh.start_tick || 0));
                              if (onKeyframeRemakeShot) {
                                onKeyframeRemakeShot(idx, sh);
                              } else {
                                openStudioDrawer('image', {
                                  assetId: kfId || undefined,
                                  previewUrl: keyframePreviewUrl,
                                  prompt: keyframePrompt,
                                });
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                          >
                            <ImageIcon className="h-3 w-3" />
                            <span>关键帧仿拍</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {videoMd && (
                <details className="mt-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3 text-[11.5px] text-[var(--muted)]">
                  <summary className="cursor-pointer font-medium text-[var(--text)]">查看完整结构化蓝图（专家视图 · VIDEO.md）</summary>
                  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed">{videoMd}</pre>
                </details>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

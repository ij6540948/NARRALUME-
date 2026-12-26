import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  ExternalLink,
  Film,
  Info,
  Loader2,
  Scissors,
  Sparkles,
  Upload,
  UserCheck,
  WrapText,
} from 'lucide-react';

import type { LibraryAsset } from '@/components/AssetLibraryPanel';
import { VisualAssetPicker, type VisualPickerAsset } from '@/components/VisualAssetPicker';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export interface LongToShortsPanelProps {
  projectId: string;
  initialAssetId?: string;
  libraryAssets: LibraryAsset[];
  backendOnline: boolean;
  onAssetUploaded?: (created: LibraryAsset) => void;
}

interface AnalyzedShortClip {
  clip_id: string;
  start_s: number;
  end_s: number;
  duration_s: number;
  title: string;
  transcript_excerpt: string;
  score: number;
  score_label: string;
  sentence_boundary_aligned: boolean;
  face_crop_box?: Record<string, unknown>;
}

interface CreatedShortProject {
  project_id: string;
  title: string;
  route: string;
  reframed_asset_id?: string | null;
}

function formatTimecode(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatScoreDisplay(score: number): string {
  if (!Number.isFinite(score)) return '--';
  if (score > 0 && score <= 1) {
    return String(Math.round(score * 100));
  }
  return Number.isInteger(score) ? String(score) : score.toFixed(1);
}

export const LongToShortsPanel: React.FC<LongToShortsPanelProps> = ({
  projectId,
  initialAssetId,
  libraryAssets,
  backendOnline,
  onAssetUploaded,
}) => {
  const navigate = useNavigate();
  const { bootstrap, selectProject, setToast } = useStudioStore();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const videoAssets = useMemo(
    () => libraryAssets.filter((a) => String(a.mime || '').startsWith('video/')),
    [libraryAssets],
  );

  const [selectedAssetId, setSelectedAssetId] = useState<string>(() => {
    if (initialAssetId && videoAssets.some((a) => a.id === initialAssetId)) return initialAssetId;
    if (initialAssetId) return initialAssetId;
    const projVideo = videoAssets.find((a) => a.project_id === projectId);
    return projVideo?.id || videoAssets[0]?.id || '';
  });
  const prevProjectIdRef = useRef<string>(projectId);
  const lastAppliedInitialRef = useRef<string>(initialAssetId || '');
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);

  const [clipCount, setClipCount] = useState<number>(3);
  const [minSeconds, setMinSeconds] = useState<number>(12);
  const [maxSeconds, setMaxSeconds] = useState<number>(60);
  const [targetAspect, setTargetAspect] = useState<'9:16' | '1:1' | '16:9'>('9:16');
  const [renderReframed, setRenderReframed] = useState<boolean>(true);

  const [analyzing, setAnalyzing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [disclaimer, setDisclaimer] = useState<string>('');
  const [analyzedAssetId, setAnalyzedAssetId] = useState<string>('');
  const [clips, setClips] = useState<AnalyzedShortClip[]>([]);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [createdProjects, setCreatedProjects] = useState<CreatedShortProject[]>([]);

  // Sync explicit OOUX cross-page `initialAssetId` (e.g. from AssetLibrary right-click "智能切竖屏")
  useEffect(() => {
    const target = (initialAssetId || '').trim();
    if (!target || target === lastAppliedInitialRef.current) return;
    lastAppliedInitialRef.current = target;
    setSelectedAssetId(target);
    setClips([]);
    setSelectedClipIds([]);
    setCreatedProjects([]);
    setAnalyzedAssetId('');
  }, [initialAssetId]);

  // When bound project changes, sync selection to the newly bound project's video & clear stale clip state
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      setClips([]);
      setSelectedClipIds([]);
      setCreatedProjects([]);
      setAnalyzedAssetId('');
      if (initialAssetId && videoAssets.some((a) => a.id === initialAssetId)) {
        setSelectedAssetId(initialAssetId);
      } else {
        const projVideo = videoAssets.find((a) => a.project_id === projectId);
        setSelectedAssetId(projVideo?.id || videoAssets[0]?.id || '');
      }
    } else if (!selectedAssetId && videoAssets.length > 0) {
      const projVideo = videoAssets.find((a) => a.project_id === projectId);
      setSelectedAssetId(initialAssetId || projVideo?.id || videoAssets[0]?.id || '');
    }
  }, [projectId, videoAssets, selectedAssetId, initialAssetId]);

  const effectiveAssetId = selectedAssetId || videoAssets[0]?.id || '';

  const handleQuickVideoUpload = async (file: File) => {
    if (!backendOnline) {
      setToast('请先启动主控端服务后再上传待切短的长视频', 'warning');
      return;
    }
    setUploadingVideo(true);
    setUploadProgress(5);
    try {
      const created = (await narralumeApi.uploadAssetFile(file, projectId, (pct) => {
        setUploadProgress(pct);
      })) as unknown as LibraryAsset;
      onAssetUploaded?.(created);
      if (created?.id) {
        setSelectedAssetId(created.id);
      }
      setToast(`已上传长视频《${created.original_name || file.name}》，可直接开始智能切短`, 'success');
    } catch (err) {
      setToast(`上传视频失败：${formatApiError(err)}`, 'error');
    } finally {
      setUploadingVideo(false);
      setUploadProgress(0);
    }
  };

  const handleAnalyze = async () => {
    if (!backendOnline) {
      setToast('请先启动主控端服务后再执行长视频智能切短分析', 'warning');
      return;
    }
    if (!effectiveAssetId) {
      setToast('请先从素材库点选或上传一条长视频', 'warning');
      return;
    }
    const clampedMin = Math.max(3, Math.min(180, minSeconds));
    const clampedMax = Math.max(clampedMin, Math.min(180, maxSeconds));
    setAnalyzing(true);
    setCreatedProjects([]);
    try {
      const res = await narralumeApi.analyzeLongToShorts(projectId, {
        asset_id: effectiveAssetId,
        clip_count: clipCount,
        min_s: clampedMin,
        max_s: clampedMax,
        target_aspect: targetAspect,
      });
      const list = Array.isArray(res.clips) ? res.clips : [];
      setClips(list);
      setAnalyzedAssetId(res.asset_id || effectiveAssetId);
      setSelectedClipIds(list.map((c) => c.clip_id));
      setDisclaimer(
        res.disclaimer ||
          '参考评分（仅供参考）：仅基于节奏密度、语音能量与开场钩子特征综合估算，不代表平台真实播放预测。',
      );
      setToast(
        list.length > 0
          ? `已从长视频中智能挑出 ${list.length} 条整句对齐高光片段，勾选后可一键转为独立竖屏工程`
          : '未在该长视频中检测到满足时长区间的高光片段，可适当放宽最短/最长秒数重试',
        list.length > 0 ? 'success' : 'warning',
      );
    } catch (err) {
      setToast(`智能切短分析失败：${formatApiError(err)}`, 'error');
    } finally {
      setAnalyzing(false);
    }
  };

  const toggleClipSelection = (clipId: string) => {
    setSelectedClipIds((prev) =>
      prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId],
    );
  };

  const handleCreateChildProjects = async () => {
    if (!backendOnline) {
      setToast('请先启动主控端服务后再生成子工程', 'warning');
      return;
    }
    const pickedClips = clips.filter((c) => selectedClipIds.includes(c.clip_id));
    if (pickedClips.length === 0) {
      setToast('请至少勾选 1 条高光片段再转为短视频工程', 'warning');
      return;
    }
    setCreating(true);
    try {
      const res = await narralumeApi.createLongToShortsProjects(projectId, {
        asset_id: analyzedAssetId || effectiveAssetId,
        selected_clips: pickedClips as unknown as Array<Record<string, unknown>>,
        target_aspect: targetAspect,
        create_child_projects: true,
        render_reframed: renderReframed,
      });
      const created = Array.isArray(res.created_projects) ? res.created_projects : [];
      setCreatedProjects(created);
      void bootstrap();
      setToast(
        `已成功创建 ${created.length} 个独立短视频工程，点击下方任意条目即可进入时间线精剪`,
        'success',
      );
    } catch (err) {
      setToast(`批量生成短视频工程失败：${formatApiError(err)}`, 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleOpenChildProject = async (proj: CreatedShortProject) => {
    try {
      await selectProject(proj.project_id);
    } catch {
      // non-fatal, destination page also loads project directly
    }
    navigate(proj.route || `/projects/${proj.project_id}/manual`);
  };

  return (
    <div data-testid="long-to-shorts-panel" className="space-y-5">
      {/* Step 1: Select or Upload Source Long Video */}
      <section className="surface-card space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
              <Scissors className="h-4 w-4 text-[var(--accent)]" />
              <span>长视频智能切短工作台</span>
            </div>
            <p className="mt-1 text-[12px] text-[var(--muted)]">
              自动从长片/播客/访谈/剧集里挑选高光片段，严格在自然停顿与整句边界切分不断句，并按人脸居中裁切转为竖屏独立工程。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={uploadInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleQuickVideoUpload(file);
                e.currentTarget.value = '';
              }}
            />
            <button
              type="button"
              disabled={uploadingVideo}
              onClick={() => uploadInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-50"
            >
              {uploadingVideo ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              <span>{uploadingVideo ? `上传中 ${uploadProgress}%` : '上传长视频'}</span>
            </button>
          </div>
        </div>

        {/* Visual Video Asset Picker */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium text-[var(--text)]">选择待切短的长视频素材</span>
            <span className="text-[11px] text-[var(--muted)]">
              当前素材库可选视频：{videoAssets.length} 条
            </span>
          </div>
          <VisualAssetPicker
            assets={libraryAssets as unknown as VisualPickerAsset[]}
            selectedIds={effectiveAssetId ? [effectiveAssetId] : []}
            onChange={(ids) => setSelectedAssetId(ids[0] || '')}
            mode="single"
            filterMime="video/"
            projectId={projectId}
            allowUpload
            compact
            maxItems={16}
            uploadLabel="上传本地长视频"
            emptyHint="拖入或点击上传待切短的长视频，或从素材库点选已有视频"
            onUploaded={(created) => {
              const lib = created as unknown as LibraryAsset;
              onAssetUploaded?.(lib);
              setSelectedAssetId(created.id);
            }}
          />
        </div>

        {/* Slicing Parameters */}
        <div className="grid grid-cols-1 gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-4 text-[12px] md:grid-cols-[0.9fr_1.25fr_0.85fr]">
          {/* Clip Count */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium text-[var(--text)]">期望切出条数</span>
              <span className="timecode text-[11px] text-[var(--muted)]">{clipCount} 条</span>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {[2, 3, 4, 5, 6].map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  onClick={() => setClipCount(cnt)}
                  className={`timecode rounded-lg border py-1.5 text-[12px] font-medium transition ${
                    clipCount === cnt
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                  }`}
                >
                  {cnt}
                </button>
              ))}
            </div>
          </div>

          {/* Min / Max Duration */}
          <div className="min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap font-medium text-[var(--text)]">单条最短 / 最长秒数</span>
              <span className="timecode shrink-0 whitespace-nowrap text-[11px] text-[var(--muted)]">
                {minSeconds}s ~ {maxSeconds}s
              </span>
            </div>
            <div className="flex items-center gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5">
                <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--muted)]">最短</span>
                <input
                  type="number"
                  min={3}
                  max={180}
                  value={minSeconds}
                  onChange={(e) => {
                    const next = Math.max(3, Math.min(180, Number(e.target.value) || 3));
                    setMinSeconds(next);
                    if (next > maxSeconds) setMaxSeconds(next);
                  }}
                  className="timecode min-w-[44px] w-full flex-1 bg-transparent text-right text-[12px] font-medium text-[var(--text)] outline-none"
                />
                <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--muted)]">秒</span>
              </label>
              <span className="shrink-0 text-[var(--muted)]">-</span>
              <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5">
                <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--muted)]">最长</span>
                <input
                  type="number"
                  min={3}
                  max={180}
                  value={maxSeconds}
                  onChange={(e) => {
                    const next = Math.max(3, Math.min(180, Number(e.target.value) || 60));
                    setMaxSeconds(next);
                    if (next < minSeconds) setMinSeconds(next);
                  }}
                  className="timecode min-w-[44px] w-full flex-1 bg-transparent text-right text-[12px] font-medium text-[var(--text)] outline-none"
                />
                <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--muted)]">秒</span>
              </label>
            </div>
          </div>

          {/* Target Aspect */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium text-[var(--text)]">目标画幅</span>
              <span className="text-[11px] text-[var(--muted)]">自动主体居中</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: '9:16', label: '9:16 竖屏' },
                  { id: '1:1', label: '1:1 方形' },
                  { id: '16:9', label: '16:9 横屏' },
                ] as const
              ).map((asp) => (
                <button
                  key={asp.id}
                  type="button"
                  onClick={() => setTargetAspect(asp.id)}
                  className={`rounded-lg border py-1.5 text-[11.5px] font-medium transition ${
                    targetAspect === asp.id
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                  }`}
                >
                  {asp.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Analyze Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-[11px] text-[var(--text)]">
              <WrapText className="h-3 w-3 text-[var(--accent)]" />
              整句边界对齐不断句
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-[11px] text-[var(--text)]">
              <UserCheck className="h-3 w-3 text-[var(--accent)]" />
              人脸追踪 {targetAspect} 居中
            </span>
          </div>
          <button
            type="button"
            data-testid="long-to-shorts-analyze-btn"
            disabled={analyzing || !effectiveAssetId}
            onClick={() => void handleAnalyze()}
            className="btn-iris flex shrink-0 items-center gap-2 rounded-full px-5 py-2 text-[12.5px] font-semibold disabled:opacity-50"
          >
            {analyzing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>{analyzing ? '正在识别高光片段与整句边界…' : '智能分析并挑出高光片段'}</span>
          </button>
        </div>
      </section>

      {/* Step 2: Candidate Highlight Clips */}
      {clips.length > 0 && (
        <section className="surface-card space-y-4 p-5">
          {/* Top Honest Disclaimer Banner */}
          <div
            data-testid="long-to-shorts-disclaimer"
            className="flex items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-[12px] text-[var(--muted)]"
          >
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text)]" />
            <div className="leading-relaxed">
              <span className="font-semibold text-[var(--text)]">评分说明：</span>
              <span>
                {disclaimer ||
                  '参考评分（仅供参考）：仅基于节奏密度、语音能量与开场钩子特征估算，非平台真实播放量承诺。'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14.5px] font-semibold text-[var(--text)]">
                候选高光片段（已选 {selectedClipIds.length} / {clips.length} 条）
              </h2>
              <p className="text-[11.5px] text-[var(--muted)]">
                勾选要转成独立短视频的片段，系统将为每条自动创建可继续精剪的子工程。
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setSelectedClipIds(
                  selectedClipIds.length === clips.length ? [] : clips.map((c) => c.clip_id),
                )
              }
              className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
            >
              {selectedClipIds.length === clips.length ? '全部取消' : '全选片段'}
            </button>
          </div>

          <div className="space-y-3">
            {clips.map((clip, idx) => {
              const checked = selectedClipIds.includes(clip.clip_id);
              const scoreDisplay = formatScoreDisplay(clip.score);
              return (
                <div
                  key={clip.clip_id || idx}
                  data-testid={`long-to-shorts-clip-${idx}`}
                  className={`rounded-xl border p-4 transition ${
                    checked
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/35'
                      : 'border-[var(--border-subtle)] bg-[var(--bg)]/55 opacity-75 hover:opacity-100'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleClipSelection(clip.clip_id)}
                      className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
                    />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13.5px] font-semibold text-[var(--text)]">
                            {clip.title || `高光片段 #${idx + 1}`}
                          </span>
                          <span className="timecode rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text)]">
                            {formatTimecode(clip.start_s)} - {formatTimecode(clip.end_s)}
                          </span>
                          <span className="timecode text-[11px] text-[var(--muted)]">
                            时长 {Math.max(0.1, Number(clip.duration_s || clip.end_s - clip.start_s) || 0).toFixed(1)}s
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 font-semibold text-[var(--text)]">
                            参考评分：{scoreDisplay}（仅供参考）
                          </span>
                          {clip.sentence_boundary_aligned !== false && (
                            <span className="rounded-full border border-[var(--success)]/40 bg-[var(--success)]/12 px-2.5 py-0.5 font-medium text-[var(--success)]">
                              整句边界对齐
                            </span>
                          )}
                          <span className="rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2.5 py-0.5 font-medium text-[var(--text)]">
                            人脸追踪 {targetAspect} 居中
                          </span>
                        </div>
                      </div>

                      {clip.transcript_excerpt && (
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-[12px] leading-relaxed text-[var(--muted)]">
                          “{clip.transcript_excerpt}”
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Bottom Create Child Projects Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5">
            <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text)]">
              <input
                type="checkbox"
                checked={renderReframed}
                onChange={(e) => setRenderReframed(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>同步输出人脸居中 {targetAspect} 裁切视频素材</span>
            </label>
            <button
              type="button"
              data-testid="long-to-shorts-create-btn"
              disabled={creating || selectedClipIds.length === 0}
              onClick={() => void handleCreateChildProjects()}
              className="btn-iris flex shrink-0 items-center gap-2 rounded-full px-5 py-2 text-[12.5px] font-semibold disabled:opacity-50"
            >
              {creating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Film className="h-3.5 w-3.5" />
              )}
              <span>
                {creating
                  ? '正在生成独立短视频工程…'
                  : `生成 ${selectedClipIds.length} 条独立短视频工程`}
              </span>
            </button>
          </div>
        </section>
      )}

      {/* Step 3: Created Child Projects Links */}
      {createdProjects.length > 0 && (
        <section
          data-testid="long-to-shorts-created-list"
          className="surface-card space-y-3 border border-[var(--success)]/40 p-5"
        >
          <div className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--text)]">
            <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
            <span>已生成 {createdProjects.length} 个独立短视频子工程</span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {createdProjects.map((proj) => (
              <div
                key={proj.project_id}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-semibold text-[var(--text)]">
                    {proj.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                    {proj.reframed_asset_id
                      ? `已生成 ${targetAspect} 主体居中视频并载入时间线`
                      : '已载入片段入出点与时间线，可随时二次精剪'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleOpenChildProject(proj)}
                  className="btn-iris flex shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-[11.5px] font-medium"
                >
                  <span>进入精剪</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

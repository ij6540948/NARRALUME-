import React, { useRef, useState } from 'react';
import { Check, Film, Image as ImageIcon, Music, Upload } from 'lucide-react';

import { MediaPreview } from './MediaPreview';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export interface VisualPickerAsset {
  id: string;
  original_name?: string;
  mime?: string;
  content_url?: string | null;
  thumb_url?: string | null;
  size?: number;
}

/**
 * Turn raw internal/UUID filenames into clean human-readable studio labels.
 * Full raw filename remains available via hover tooltip when needed.
 */
export function formatFriendlyAssetName(asset: { original_name?: string; mime?: string; id?: string }): string {
  const raw = String(asset.original_name || '').trim();
  const mime = String(asset.mime || '');
  if (!raw) {
    if (mime.startsWith('video/')) return '视频片段';
    if (mime.startsWith('audio/')) return '音频素材';
    return '参考图片';
  }
  const noExt = raw.replace(/\.[a-zA-Z0-9]{2,5}$/, '');

  // Generated keyframe pattern: narralume_keyframe_00042_
  const kfMatch = noExt.match(/narralume_keyframe_0*(\d+)/i);
  if (kfMatch) return `AI 关键帧 #${kfMatch[1]}`;

  // Generated video pattern: narralume_wan22_i2v_00015_
  const vidMatch = noExt.match(/narralume_[a-z0-9]+_[a-z0-9]+_0*(\d+)/i);
  if (vidMatch) return `AI 视频镜头 #${vidMatch[1]}`;

  // Exported master with UUID prefix: 0bd53e39-9659-4650-96bf-959ebe081825_1080p_rec709
  const uuidExport = noExt.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[_-](.+)$/i);
  if (uuidExport) {
    const tail = uuidExport[1];
    if (/1080p/i.test(tail)) return '1080p 高清成片';
    if (/720p/i.test(tail)) return '720p 预览成片';
    if (/4k|2160p/i.test(tail)) return '4K 超清成片';
    return `导出成片 · ${tail.replace(/[_-]+/g, ' ').slice(0, 14)}`;
  }

  // Pure UUID or long hash
  if (/^[0-9a-f-]{24,}$/i.test(noExt)) {
    if (mime.startsWith('video/')) return `视频素材 ${noExt.slice(0, 4).toUpperCase()}`;
    if (mime.startsWith('audio/')) return `音频素材 ${noExt.slice(0, 4).toUpperCase()}`;
    return `图片素材 ${noExt.slice(0, 4).toUpperCase()}`;
  }

  // Technical test/mask prefixes
  if (/^mask_\d+$/i.test(noExt)) return '局部编辑遮罩';
  if (/^pluggable_|^e2e_|^smoke_/i.test(noExt)) {
    return mime.startsWith('video/') ? '测试生成视频' : mime.startsWith('audio/') ? '测试音频' : '测试参考图';
  }

  return noExt.replace(/[_-]+/g, ' ').trim().slice(0, 22) || raw;
}

export function getAssetMediaKindLabel(mime?: string): string {
  const m = String(mime || '');
  if (m.startsWith('video/')) return '视频';
  if (m.startsWith('audio/')) return '音频';
  return '图片';
}

interface VisualAssetPickerProps {
  assets: VisualPickerAsset[];
  selectedIds: string[];
  onChange: (nextIds: string[]) => void;
  mode?: 'single' | 'multiple';
  filterMime?: 'all' | 'image/' | 'video/' | 'audio/';
  projectId?: string;
  allowUpload?: boolean;
  onUploaded?: (created: VisualPickerAsset) => void;
  compact?: boolean;
  maxItems?: number;
  emptyHint?: string;
  uploadLabel?: string;
  allowClear?: boolean;
  clearLabel?: string;
}

/**
 * Commercial visual thumbnail media picker with built-in drag/click local upload.
 * Replaces developer filename pills & raw <select> asset dropdowns across the studio.
 */
export const VisualAssetPicker: React.FC<VisualAssetPickerProps> = ({
  assets,
  selectedIds,
  onChange,
  mode = 'multiple',
  filterMime = 'all',
  projectId,
  allowUpload = true,
  onUploaded,
  compact = false,
  maxItems = 18,
  emptyHint = '拖入或点击上传图片 / 视频，上传后自动选中',
  uploadLabel = '上传本地素材',
  allowClear = false,
  clearLabel = '不指定（自动）',
}) => {
  const { backendOnline, setToast } = useStudioStore();
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = assets
    .filter((a) => filterMime === 'all' || String(a.mime || '').startsWith(filterMime))
    .slice(0, maxItems);

  const acceptAttr =
    filterMime === 'image/'
      ? 'image/*'
      : filterMime === 'video/'
        ? 'video/*'
        : filterMime === 'audio/'
          ? 'audio/*'
          : 'image/*,video/*,audio/*';

  const handleToggle = (id: string) => {
    if (mode === 'single') {
      if (selectedIds.includes(id) && allowClear) {
        onChange([]);
      } else {
        onChange([id]);
      }
      return;
    }
    onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  const handleFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setUploading(true);
    try {
      const newlySelected: string[] = [];
      for (const file of list) {
        if (backendOnline) {
          const created = (await narralumeApi.uploadAssetFile(file, projectId)) as unknown as VisualPickerAsset;
          onUploaded?.(created);
          newlySelected.push(created.id);
        } else {
          const url = URL.createObjectURL(file);
          const local: VisualPickerAsset = {
            id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            original_name: file.name,
            mime: file.type || 'image/png',
            content_url: url,
            thumb_url: file.type.startsWith('image/') ? url : null,
          };
          onUploaded?.(local);
          newlySelected.push(local.id);
        }
      }
      if (newlySelected.length > 0) {
        if (mode === 'single') {
          onChange([newlySelected[0]]);
        } else {
          onChange(Array.from(new Set([...selectedIds, ...newlySelected])));
        }
        setToast(`已上传并选中 ${newlySelected.length} 项素材`, 'success');
      }
    } catch (err) {
      setToast(`上传素材失败：${formatApiError(err)}`, 'error');
    } finally {
      setUploading(false);
    }
  };

  const gridCols = compact
    ? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5'
    : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6';

  return (
    <div
      onDragOver={(e) => {
        if (!allowUpload) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!allowUpload) return;
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) void handleFiles(e.dataTransfer.files);
      }}
      className={`rounded-xl transition-all ${dragOver ? 'ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg)]' : ''}`}
    >
      <input
        ref={inputRef}
        type="file"
        accept={acceptAttr}
        multiple={mode === 'multiple'}
        onChange={(e) => {
          if (e.target.files?.length) void handleFiles(e.target.files);
          e.target.value = '';
        }}
        className="hidden"
      />

      {filtered.length === 0 ? (
        <div
          onClick={() => allowUpload && inputRef.current?.click()}
          className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/50 px-4 py-6 text-center transition ${
            allowUpload ? 'cursor-pointer hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/25' : ''
          }`}
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--accent)]">
            <Upload className="h-4 w-4" />
          </div>
          <div className="text-[12.5px] font-medium text-[var(--text)]">
            {uploading ? '正在上传并生成缩略图…' : allowUpload ? uploadLabel : '暂无可选素材'}
          </div>
          <div className="text-[11.5px] text-[var(--muted)]">{emptyHint}</div>
        </div>
      ) : (
        <div className={`grid gap-2.5 ${gridCols}`}>
          {allowClear && mode === 'single' && (
            <button
              type="button"
              onClick={() => onChange([])}
              className={`group relative flex flex-col items-center justify-center gap-1.5 rounded-xl border p-2 text-center transition ${
                compact ? 'aspect-[16/10]' : 'aspect-[4/3]'
              } ${
                selectedIds.length === 0
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/35 text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg)]/60 text-[var(--muted)] hover:border-[var(--accent)]/60 hover:text-[var(--text)]'
              }`}
            >
              <span className="text-[11.5px] font-medium">{clearLabel}</span>
            </button>
          )}

          {allowUpload && (
            <button
              type="button"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
              className={`group flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/45 p-2 text-center transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/20 ${
                compact ? 'aspect-[16/10]' : 'aspect-[4/3]'
              }`}
            >
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--accent)] transition group-hover:scale-105">
                <Upload className="h-3.5 w-3.5" />
              </div>
              <span className="text-[11px] font-medium text-[var(--text)]">
                {uploading ? '上传中…' : uploadLabel}
              </span>
            </button>
          )}

          {filtered.map((a) => {
            const active = selectedIds.includes(a.id);
            const isVideo = String(a.mime || '').startsWith('video/');
            const isAudio = String(a.mime || '').startsWith('audio/');
            const friendlyName = formatFriendlyAssetName(a);
            const previewSrc = a.thumb_url || (a.content_url !== undefined ? a.content_url : `/api/v1/assets/${a.id}/content`);
            return (
              <button
                key={a.id}
                type="button"
                title={a.original_name || friendlyName}
                onClick={() => handleToggle(a.id)}
                className={`group relative overflow-hidden rounded-xl border text-left transition ${
                  compact ? 'aspect-[16/10]' : 'aspect-[4/3]'
                } ${
                  active
                    ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/45'
                    : 'border-[var(--border-subtle)] hover:border-[var(--accent)]/70'
                } bg-[#151515]`}
              >
                {isAudio ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[var(--surface-raised)] text-[var(--accent)]">
                    <Music className="h-5 w-5" />
                    <span className="px-2 text-[10.5px] text-[var(--muted)]">音频轨</span>
                  </div>
                ) : (
                  <MediaPreview
                    src={previewSrc}
                    mime={a.mime}
                    alt={friendlyName}
                    className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                  />
                )}

                {/* Top-left clean media type badge */}
                <span className="pointer-events-none absolute left-1.5 top-1.5 flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
                  {isVideo ? (
                    <Film className="h-2.5 w-2.5" />
                  ) : isAudio ? (
                    <Music className="h-2.5 w-2.5" />
                  ) : (
                    <ImageIcon className="h-2.5 w-2.5" />
                  )}
                  <span>{getAssetMediaKindLabel(a.mime)}</span>
                </span>

                {/* Top-right selection check circle */}
                <span
                  className={`pointer-events-none absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full border transition ${
                    active
                      ? 'border-white/70 bg-[var(--accent)] text-[var(--on-accent)] shadow-md'
                      : 'border-white/45 bg-black/45 text-transparent group-hover:border-white/80'
                  }`}
                >
                  <Check className="h-3 w-3" />
                </span>

                {/* Bottom subtle title gradient */}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-2 pb-1.5 pt-5">
                  <div className="truncate text-[11px] font-medium text-white">{friendlyName}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

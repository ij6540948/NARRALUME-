import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ExternalLink, Image as ImageIcon, Sparkles, Star, Tag, X } from 'lucide-react';

import { ContextualActionBar } from '@/components/ContextualActionBar';
import { narralumeApi } from '@/lib/api';

export interface LightboxAssetItem {
  id: string;
  original_name: string;
  mime: string;
  size?: number;
  content_url?: string;
  thumb_url?: string | null;
  tags?: string[];
  collection?: string;
  favorite?: boolean;
  media_info?: Record<string, unknown>;
}

interface MediaLightboxModalProps {
  asset: LightboxAssetItem | null;
  projectId?: string;
  backendOnline: boolean;
  onClose: () => void;
  onAssetUpdated?: (updated: LightboxAssetItem) => void;
  onToast?: (msg: string) => void;
}

/**
 * Fullscreen Lightbox Preview + Metadata/Tag Editor + Pop-out Window launcher (A01-05, A01-11, A03-05/06/15, A02-04).
 */
export const MediaLightboxModal: React.FC<MediaLightboxModalProps> = ({
  asset,
  projectId,
  backendOnline,
  onClose,
  onAssetUpdated,
  onToast,
}) => {
  const [name, setName] = useState('');
  const [collection, setCollection] = useState('未分类素材');
  const [tagsInput, setTagsInput] = useState('');
  const [favorite, setFavorite] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!asset) return;
    setName(asset.original_name || '');
    setCollection(asset.collection || '未分类素材');
    setTagsInput((asset.tags || []).join(', '));
    setFavorite(Boolean(asset.favorite));
  }, [asset]);

  if (!asset) return null;

  const mediaUrl = asset.content_url || `/api/v1/assets/${asset.id}/content`;
  const isVideo = asset.mime.startsWith('video/');
  const isAudio = asset.mime.startsWith('audio/');

  const handleSaveMeta = async () => {
    const parsedTags = tagsInput.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (!backendOnline) {
      onAssetUpdated?.({ ...asset, original_name: name, collection, tags: parsedTags, favorite });
      onToast?.('已更新素材名称与标签');
      return;
    }
    setBusy(true);
    try {
      const updated = (await narralumeApi.patchAsset(asset.id, {
        original_name: name,
        collection,
        tags: parsedTags,
        favorite,
      })) as unknown as LightboxAssetItem;
      onAssetUpdated?.(updated);
      onToast?.('已保存素材名称、标签与集合分类');
    } catch (err) {
      onToast?.(`保存失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAutoTag = async () => {
    if (!backendOnline) {
      onToast?.('请先启动主控端后再执行 AI 自动识别分类');
      return;
    }
    setBusy(true);
    try {
      const res = await narralumeApi.autoTagAsset(asset.id);
      const updated = res.asset as unknown as LightboxAssetItem;
      setTagsInput((updated.tags || []).join(', '));
      setCollection(updated.collection || '未分类素材');
      onAssetUpdated?.(updated);
      onToast?.(`AI 已完成识别打标：${(updated.tags || []).join('、')}`);
    } catch (err) {
      onToast?.(`自动识别失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSetCover = async () => {
    if (!backendOnline || !projectId) return;
    try {
      await narralumeApi.setProjectCover(projectId, asset.id);
      onToast?.('已设为当前项目封面');
    } catch (err) {
      onToast?.(`设置封面失败：${String(err)}`);
    }
  };

  const handlePopout = () => {
    window.open(`/preview/${encodeURIComponent(asset.id)}`, `narralume_preview_${asset.id}`, 'width=1180,height=720,noopener');
  };

  return (
    <Dialog.Root open={Boolean(asset)} onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm" />
        <Dialog.Content
          data-testid="media-lightbox-modal"
          className="fixed left-1/2 top-1/2 z-50 flex h-[86vh] w-[92vw] max-w-[1280px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl"
        >
          {/* Left Media Stage */}
          <div className="flex min-w-0 flex-1 flex-col bg-black/95">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5 text-[13px] text-white/90">
              <Dialog.Title className="truncate font-medium">{asset.original_name}</Dialog.Title>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="lightbox-popout-btn"
                  onClick={handlePopout}
                  className="flex items-center gap-1 rounded-lg border border-white/20 px-2.5 py-1 text-[11.5px] text-white/85 hover:border-white/50"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>独立窗口预览</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭全屏预览"
                  className="rounded-lg p-1 text-white/75 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center p-4">
              {isVideo ? (
                <video src={mediaUrl} controls autoPlay className="max-h-full max-w-full rounded-lg" />
              ) : isAudio ? (
                <div className="w-full max-w-[480px] space-y-3 rounded-xl border border-white/15 bg-white/5 p-6 text-center text-white">
                  <div className="text-[14px] font-medium">{asset.original_name}</div>
                  <audio src={mediaUrl} controls className="w-full" />
                </div>
              ) : (
                <img src={mediaUrl} alt={asset.original_name} className="max-h-full max-w-full rounded-lg object-contain" />
              )}
            </div>
          </div>

          {/* Right Metadata & Tagging Inspector */}
          <div className="flex w-[320px] shrink-0 flex-col gap-3.5 overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--surface)] p-4 text-[12.5px]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--text)]">素材详情与标签</span>
              <button
                type="button"
                onClick={() => setFavorite((f) => !f)}
                className={`flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] ${
                  favorite ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'border border-[var(--border)] text-[var(--muted)]'
                }`}
              >
                <Star className="h-3 w-3" />
                <span>{favorite ? '已收藏' : '收藏'}</span>
              </button>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-[var(--muted)]">素材名称</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-[var(--muted)]">所属集合</label>
              <input
                type="text"
                value={collection}
                onChange={(e) => setCollection(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px]"
              />
            </div>

            <div className="space-y-1">
              <label className="flex items-center gap-1 text-[11px] text-[var(--muted)]">
                <Tag className="h-3 w-3" /> 标签（逗号分隔，支持人工纠偏）
              </label>
              <textarea
                rows={3}
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px]"
              />
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveMeta}
                className="btn-iris rounded-xl py-2 text-[12.5px] font-medium disabled:opacity-50"
              >
                保存标签与分类
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleAutoTag}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] py-2 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>AI 智能识别与打标</span>
              </button>
              {!isAudio && projectId && backendOnline && (
                <button
                  type="button"
                  onClick={handleSetCover}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] py-2 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span>设为当前项目封面</span>
                </button>
              )}
            </div>

            <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
              <div className="text-[11px] font-medium text-[var(--muted)]">基于此素材，直接继续创作</div>
              <ContextualActionBar
                compact
                objectType={isVideo ? 'video' : isAudio ? 'audio' : 'image'}
                projectId={projectId}
                assetId={asset.id}
                previewUrl={mediaUrl}
                label={asset.original_name}
              />
            </div>

            <div className="mt-auto space-y-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[11px] text-[var(--muted)]">
              <div>媒体类型：{asset.mime}</div>
              {asset.size ? <div>文件大小：{(asset.size / 1024).toFixed(1)} KB</div> : null}
              <div>引用语法：<code className="text-[var(--text)]">@{asset.original_name}</code></div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

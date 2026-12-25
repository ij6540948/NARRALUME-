import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Clapperboard, Maximize2, RefreshCw } from 'lucide-react';

import { narralumeApi } from '@/lib/api';

/**
 * Multi-window standalone media monitor / pop-out preview page (A01-11).
 * Safely supports BOTH a stored Asset ID AND a Project ID without issuing 404 image requests.
 */
export const StandalonePreviewPage: React.FC = () => {
  const navigate = useNavigate();
  const { assetId } = useParams<{ assetId: string }>();
  const [loading, setLoading] = useState(true);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mime, setMime] = useState<string>('image/jpeg');
  const [title, setTitle] = useState<string>(assetId || '独立监看窗');
  const [subtitle, setSubtitle] = useState<string>('');
  const [matchedProjectId, setMatchedProjectId] = useState<string | null>(null);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');

  useEffect(() => {
    if (!assetId) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    narralumeApi
      .listAssets()
      .then(async (res) => {
        if (!active) return;
        const hit = (res.items || []).find((a) => String(a.id) === assetId);
        if (hit) {
          setTitle(String(hit.original_name || assetId));
          setMime(String(hit.mime || 'image/jpeg'));
          setMediaUrl(`/api/v1/assets/${assetId}/content`);
          setSubtitle(`资产 ID：${assetId}`);
          setLoading(false);
          return;
        }
        // Fallback: route param is a projectId (e.g. from Command Palette "打开独立全屏预览窗口")
        try {
          const proj = await narralumeApi.getProject(assetId);
          if (!active) return;
          setMatchedProjectId(proj.id);
          setTitle(proj.title || assetId);
          const shots = proj.shots || [];
          const matchedShot = shots.find((s) => s.selected_take_id === assetId || s.id === assetId);
          const firstMedia =
            matchedShot?.preview_url ||
            proj.cover_url ||
            shots.find((s) => Boolean(s.preview_url))?.preview_url ||
            (proj.timeline_data?.tracks || []).flatMap((t) => t.clips || []).find((c) => Boolean(c.preview_url))?.preview_url ||
            null;
          setSubtitle(`工程 ${proj.id} · 共 ${shots.length} 镜 · ${String(proj.settings?.aspect || '16:9')}`);
          if (firstMedia) {
            setMediaUrl(firstMedia);
            let detectedMime = /\.(mp4|webm|mov)/i.test(firstMedia)
              ? 'video/mp4'
              : /\.(mp3|wav|ogg|m4a)/i.test(firstMedia)
                ? 'audio/mpeg'
                : 'image/jpeg';
            const assetMatch = firstMedia.match(/\/api\/v1\/assets\/([^/?#]+)\/content/i);
            const matchedAsset = assetMatch
              ? (res.items || []).find((a) => String(a.id) === assetMatch[1])
              : undefined;
            if (matchedAsset && matchedAsset.mime) {
              detectedMime = String(matchedAsset.mime);
            } else {
              try {
                const head = await fetch(firstMedia, { method: 'HEAD', credentials: 'same-origin' });
                const ct = head.headers.get('content-type');
                if (ct) detectedMime = ct.split(';')[0].trim();
              } catch {
                // keep best-effort fallback
              }
            }
            if (active) setMime(detectedMime);
          } else {
            setMediaUrl(null);
          }
        } catch {
          if (active) {
            setTitle(assetId);
            setSubtitle(`未找到对应的已渲染媒体资产（${assetId}）`);
            setMediaUrl(null);
          }
        } finally {
          if (active) setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setTitle(assetId);
          setMediaUrl(null);
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [assetId]);

  return (
    <div className="flex h-screen w-screen flex-col bg-[#0D0D0C] text-[#F4F3EF]">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-white/10 px-4 text-[12.5px]">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => navigate(matchedProjectId ? `/projects/${matchedProjectId}/manual` : '/')}
            className="flex shrink-0 items-center gap-1 rounded-full border border-white/15 px-2.5 py-0.5 text-[11px] text-white/80 hover:border-white/40 hover:text-white"
          >
            <ArrowLeft className="h-3 w-3" />
            <span>返回</span>
          </button>
          <span className="shrink-0 rounded bg-white/12 px-2 py-0.5 text-[11px] font-medium text-white/90">独立监看窗</span>
          <span className="truncate font-medium">{title}</span>
          {assetId && !title.includes(assetId) && (
            <span className="hidden truncate text-[11px] text-white/45 md:inline">({assetId})</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setFitMode((m) => (m === 'contain' ? 'cover' : 'contain'))}
            className="flex items-center gap-1 rounded-full border border-white/15 px-2.5 py-1 text-[11px] text-white/80 hover:border-white/40"
          >
            <Maximize2 className="h-3 w-3" />
            <span>{fitMode === 'contain' ? '适应画面' : '铺满画面'}</span>
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            aria-label="刷新监看窗"
            className="flex items-center gap-1 rounded-full border border-white/15 px-2 py-1 text-[11px] text-white/80 hover:border-white/40"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center p-5">
        {loading ? (
          <div className="text-[13px] text-white/55">正在加载监看画面…</div>
        ) : !mediaUrl ? (
          <div className="relative flex aspect-[16/9] w-full max-w-[820px] flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl border border-white/12 bg-gradient-to-br from-[#191918] via-[#131312] to-[#0D0D0C] p-8 text-center">
            <span aria-hidden="true" className="pointer-events-none absolute left-5 top-5 h-4 w-4 border-l border-t border-white/20" />
            <span aria-hidden="true" className="pointer-events-none absolute right-5 top-5 h-4 w-4 border-r border-t border-white/20" />
            <span aria-hidden="true" className="pointer-events-none absolute bottom-5 left-5 h-4 w-4 border-b border-l border-white/20" />
            <span aria-hidden="true" className="pointer-events-none absolute bottom-5 right-5 h-4 w-4 border-b border-r border-white/20" />
            <Clapperboard className="h-8 w-8 text-white/40" />
            <div className="text-[16px] font-semibold text-white">{title}</div>
            <div className="text-[12.5px] text-white/55">
              {subtitle || '当前工程尚未生成可播放的视频或关键帧画面'}
            </div>
            {matchedProjectId && (
              <button
                type="button"
                onClick={() => navigate(`/projects/${matchedProjectId}/guided`)}
                className="mt-2 rounded-full bg-white px-4 py-1.5 text-[12px] font-medium text-[#111110] hover:bg-white/90"
              >
                返回工作台生成镜头画面
              </button>
            )}
          </div>
        ) : mime.startsWith('video/') ? (
          <video
            src={mediaUrl}
            controls
            autoPlay
            onError={() => setMediaUrl(null)}
            className={`max-h-full max-w-full rounded-xl ${fitMode === 'cover' ? 'h-full w-full object-cover' : 'object-contain'}`}
          />
        ) : mime.startsWith('audio/') ? (
          <audio src={mediaUrl} controls autoPlay className="w-[420px]" />
        ) : (
          <img
            src={mediaUrl}
            alt={title}
            className={`max-h-full max-w-full rounded-xl ${fitMode === 'cover' ? 'h-full w-full object-cover' : 'object-contain'}`}
            onError={() => setMediaUrl(null)}
          />
        )}
      </div>
    </div>
  );
};

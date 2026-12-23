import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Maximize2, RefreshCw } from 'lucide-react';

import { narralumeApi } from '@/lib/api';

/**
 * Multi-window standalone media monitor / pop-out preview page (A01-11).
 */
export const StandalonePreviewPage: React.FC = () => {
  const { assetId } = useParams<{ assetId: string }>();
  const [meta, setMeta] = useState<Record<string, unknown> | null>(null);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');

  useEffect(() => {
    if (!assetId) return;
    narralumeApi
      .listAssets()
      .then((res) => {
        const hit = (res.items || []).find((a) => String(a.id) === assetId);
        if (hit) setMeta(hit);
      })
      .catch(() => {});
  }, [assetId]);

  const mime = String(meta?.mime || 'image/jpeg');
  const title = String(meta?.original_name || assetId || '独立预览窗口');
  const contentUrl = assetId ? `/api/v1/assets/${assetId}/content` : '';

  return (
    <div className="flex h-screen w-screen flex-col bg-[#0E0F12] text-white">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-white/10 px-4 text-[12.5px]">
        <div className="flex items-center gap-2 truncate">
          <span className="rounded bg-[#5B6BFF]/25 px-2 py-0.5 text-[11px] font-medium text-[#9AA6FF]">独立监看窗</span>
          <span className="truncate font-medium">{title}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFitMode((m) => (m === 'contain' ? 'cover' : 'contain'))}
            className="flex items-center gap-1 rounded border border-white/15 px-2.5 py-1 text-[11px] text-white/80 hover:border-white/40"
          >
            <Maximize2 className="h-3 w-3" />
            <span>{fitMode === 'contain' ? '适应画面' : '铺满画面'}</span>
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex items-center gap-1 rounded border border-white/15 px-2 py-1 text-[11px] text-white/80 hover:border-white/40"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center p-3">
        {mime.startsWith('video/') ? (
          <video src={contentUrl} controls autoPlay className={`max-h-full max-w-full ${fitMode === 'cover' ? 'h-full w-full object-cover' : 'object-contain'}`} />
        ) : mime.startsWith('audio/') ? (
          <audio src={contentUrl} controls autoPlay className="w-[420px]" />
        ) : (
          <img src={contentUrl} alt={title} className={`max-h-full max-w-full ${fitMode === 'cover' ? 'h-full w-full object-cover' : 'object-contain'}`} />
        )}
      </div>
    </div>
  );
};

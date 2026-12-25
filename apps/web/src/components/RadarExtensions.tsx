import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MessageSquarePlus, Rss } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY, Spin } from '@/pages/media/ui';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const RSSHUB_PRESETS = [
  { label: 'B 站全站排行', route: '/bilibili/ranking/0/3/1', platform: 'B 站' },
  { label: '微博热搜', route: '/weibo/search/hot', platform: '微博' },
  { label: '知乎热榜', route: '/zhihu/hot', platform: '知乎' },
];

export const RadarExtensions: React.FC = () => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const setToast = useStudioStore((s) => s.setToast);
  const [route, setRoute] = useState('/bilibili/ranking/0/3/1');
  const [platform, setPlatform] = useState('B 站');
  const [baseUrl, setBaseUrl] = useState('');
  const [rssLimit, setRssLimit] = useState(30);
  const [rssStatus, setRssStatus] = useState('');

  const [keyword, setKeyword] = useState('');
  const [notes, setNotes] = useState('');
  const [genAdvice, setGenAdvice] = useState(true);
  const [ingestStatus, setIngestStatus] = useState('');

  const rssMut = useMutation({
    mutationFn: () =>
      narralumeApi.fetchRsshubTrends({
        route: route.trim(),
        platform: platform.trim(),
        category: 'rsshub',
        limit: rssLimit,
        base_url: baseUrl.trim() || null,
      }),
    onSuccess: async (res) => {
      await cache.invalidateQueries({ queryKey: ['trends'] });
      setRssStatus(`已从「${res.feed_title || res.feed_url}」采集 ${res.count} 条热点并入库`);
      setToast(`订阅源采集完成：入库 ${res.count} 条热点`);
    },
    onError: (err: Error) => setToast(err.message),
  });

  const ingestMut = useMutation({
    mutationFn: () => {
      const items = notes
        .split('\n')
        .map((ln) => ln.trim())
        .filter(Boolean)
        .map((ln, idx) => {
          const [titlePart, urlPart, platPart] = ln.split('|').map((s) => s.trim());
          return {
            title: titlePart,
            url: urlPart || `https://example.invalid/discussion/${idx + 1}`,
            platform: platPart || '跨平台讨论',
            story: keyword.trim(),
          };
        });
      return narralumeApi.ingestLast30days({
        keyword: keyword.trim(),
        items,
        generate_advice: genAdvice,
        advice_want: keyword.trim(),
      });
    },
    onSuccess: async (res) => {
      await cache.invalidateQueries({ queryKey: ['trends'] });
      await cache.invalidateQueries({ queryKey: ['advice'] });
      setIngestStatus(`已整理入库「${res.keyword}」共 ${res.count} 条近 30 天讨论${res.advice ? '，并同步生成选题建议' : ''}`);
      setToast(`近 30 天讨论整理入库完成（${res.count} 条）`);
      setNotes('');
    },
    onError: (err: Error) => setToast(err.message),
  });

  return (
    <section data-testid="radar-extensions" aria-label={t('radarExt.title', { defaultValue: '订阅源与近 30 天讨论入库' })} className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div className="surface-card space-y-3 p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
            <Rss className="h-4 w-4 text-[var(--accent)]" />
            {t('radarExt.rsshubTitle', { defaultValue: '订阅源采集（RSSHub 路由）' })}
          </h2>
        </div>
        <p className="text-[12.5px] text-[var(--muted)]">{t('radarExt.rsshubHint', { defaultValue: '填入标准 RSSHub 路由或完整订阅地址，自动拉取并写入灵感雷达趋势库。' })}</p>
        <div className="flex flex-wrap gap-1.5">
          {RSSHUB_PRESETS.map((p) => (
            <button key={p.route} type="button" onClick={() => (setRoute(p.route), setPlatform(p.platform))} className={PILL}>{p.label}</button>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <input data-testid="rsshub-route-input" value={route} onChange={(e) => setRoute(e.target.value)} aria-label="RSSHub 路由或地址" placeholder="/bilibili/ranking/0/3/1" className={FIELD} />
          <input value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="来源平台名称" placeholder="来源平台（可选）" className={FIELD} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} aria-label="自建 RSSHub 地址" placeholder="自建 RSSHub 地址（留空用系统默认）" className={`${FIELD} flex-1`} />
          <input type="number" min={1} max={200} value={rssLimit} onChange={(e) => setRssLimit(Math.max(1, Math.min(200, Number(e.target.value) || 30)))} aria-label="抓取条数" className={`${FIELD} metric-num w-20`} />
          <button type="button" data-testid="rsshub-fetch-btn" disabled={!route.trim() || rssMut.isPending} onClick={() => rssMut.mutate()} className={PRIMARY}>
            {rssMut.isPending ? <Spin /> : <Rss className="h-4 w-4" />}
            采集入库
          </button>
        </div>
        {rssStatus && <p role="status" className="text-[12.5px] text-[var(--success)]">{rssStatus}</p>}
      </div>

      <div className="surface-card space-y-3 p-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
          <MessageSquarePlus className="h-4 w-4 text-[var(--accent)]" />
          {t('radarExt.last30Title', { defaultValue: '近 30 天讨论整理入库' })}
        </h2>
        <p className="text-[12.5px] text-[var(--muted)]">{t('radarExt.last30Hint', { defaultValue: '每行粘贴一条讨论摘要（支持“标题 | 链接 | 平台”），一键整理入库并可选生成选题建议。' })}</p>
        <input data-testid="last30-keyword-input" value={keyword} onChange={(e) => setKeyword(e.target.value)} aria-label="讨论题材关键词" placeholder="题材关键词，例如：AI 短剧分镜、职场微电影" className={FIELD} />
        <textarea data-testid="last30-notes-input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="近 30 天讨论条目" placeholder="每行一条：讨论标题 | 原帖链接（可选） | 平台名（可选）" className={`${FIELD} resize-none`} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
            <StudioSwitch ariaLabel="同时生成选题建议" checked={genAdvice} onCheckedChange={setGenAdvice} />
            <span>同步生成选题建议</span>
          </label>
          <button type="button" data-testid="last30-ingest-btn" disabled={!keyword.trim() || !notes.trim() || ingestMut.isPending} onClick={() => ingestMut.mutate()} className={PRIMARY}>
            {ingestMut.isPending ? <Spin /> : <MessageSquarePlus className="h-4 w-4" />}
            整理入库
          </button>
        </div>
        {ingestStatus && <p role="status" className="text-[12.5px] text-[var(--success)]">{ingestStatus}</p>}
      </div>
    </section>
  );
};

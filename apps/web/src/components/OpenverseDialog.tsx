import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Download, ExternalLink, Globe, Image as ImageIcon, Loader2, Music, Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Waveform } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import type { OpenverseItem, OpenverseSearchResponse } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY } from '@/pages/media/ui';

export const OpenverseDialogButton: React.FC<{ projectId?: string; onImported?: (assetId: string) => void }> = ({ projectId, onImported }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const setToast = useStudioStore((s) => s.setToast);
  const [open, setOpen] = useState(false);
  const [mediaType, setMediaType] = useState<'image' | 'audio'>('image');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<OpenverseSearchResponse | null>(null);
  const [importedIds, setImportedIds] = useState<Record<string, boolean>>({});

  const searchMut = useMutation({
    mutationFn: ({ query, type, nextPage }: { query: string; type: 'image' | 'audio'; nextPage: number }) =>
      narralumeApi.searchOpenverse(query, type, nextPage),
    onSuccess: (res, vars) => {
      setResult(res);
      setPage(vars.nextPage);
    },
    onError: (err: Error) => setToast(err.message),
  });

  const importMut = useMutation({
    mutationFn: (item: OpenverseItem) =>
      narralumeApi.importOpenverse({
        openverse_id: item.id,
        media_type: item.media_type || mediaType,
        url: item.url,
        title: item.title,
        creator: item.creator,
        creator_url: item.creator_url,
        license: item.license || 'cc0',
        license_version: item.license_version,
        license_url: item.license_url,
        attribution: item.attribution,
        source_name: item.source || 'openverse',
        foreign_landing_url: item.foreign_landing_url,
        project_id: projectId ?? null,
      }),
    onSuccess: async (res, item) => {
      setImportedIds((prev) => ({ ...prev, [item.id]: true }));
      await cache.invalidateQueries({ queryKey: ['assets'] });
      onImported?.(res.asset_id);
      setToast(t('openverse.imported', { title: item.title, defaultValue: '已带版权署名入库：“{{title}}”' }));
    },
    onError: (err: Error) => setToast(err.message),
  });

  const runSearch = (nextPage = 1, nextType = mediaType) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    searchMut.mutate({ query: trimmed, type: nextType, nextPage });
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" data-testid="open-openverse-dialog" className={PILL}>
          <Globe className="h-4 w-4 text-[var(--accent)]" />
          <span>{t('openverse.trigger', { defaultValue: '公共版权参考库' })}</span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/65" />
        <Dialog.Content data-testid="openverse-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] flex max-h-[88vh] w-[min(860px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
            <div>
              <Dialog.Title className="flex items-center gap-2 text-[16px] font-semibold">
                <Globe className="h-4 w-4 text-[var(--accent)]" />
                {t('openverse.title', { defaultValue: '公共版权参考库（Openverse）' })}
              </Dialog.Title>
              <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">{t('openverse.subtitle', { defaultValue: '检索可免费使用的公共许可图片与音频素材，入库时自动保留作者与许可署名。' })}</p>
            </div>
            <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>

          <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] bg-[var(--rail-bg)] px-6 py-3">
            <Tabs.Root value={mediaType} onValueChange={(v) => { const next = v as 'image' | 'audio'; setMediaType(next); if (q.trim()) runSearch(1, next); }}>
              <Tabs.List className="studio-tabs-list">
                <Tabs.Trigger value="image" data-testid="openverse-tab-image" className="studio-tab-trigger"><ImageIcon className="h-3.5 w-3.5" />{t('openverse.images', { defaultValue: '图片' })}</Tabs.Trigger>
                <Tabs.Trigger value="audio" data-testid="openverse-tab-audio" className="studio-tab-trigger"><Music className="h-3.5 w-3.5" />{t('openverse.audio', { defaultValue: '音频' })}</Tabs.Trigger>
              </Tabs.List>
            </Tabs.Root>
            <form
              className="flex min-w-[240px] flex-1 items-center gap-2"
              onSubmit={(e) => { e.preventDefault(); runSearch(1); }}
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted-dim)]" />
                <input
                  data-testid="openverse-query"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  aria-label={t('openverse.searchPlaceholder', { defaultValue: '输入英文或中文关键词检索公共素材' })}
                  placeholder={t('openverse.searchPlaceholder', { defaultValue: '输入关键词，例如 harbor、rain、piano…' })}
                  className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-9 pr-4 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                />
              </div>
              <button type="submit" data-testid="openverse-search-btn" disabled={!q.trim() || searchMut.isPending} className={PRIMARY}>
                {searchMut.isPending ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Search className="h-4 w-4" />}
                {t('openverse.search', { defaultValue: '检索' })}
              </button>
            </form>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-6">
            {!result && !searchMut.isPending && (
              <p className="py-12 text-center text-[13.5px] text-[var(--muted)]">{t('openverse.emptyPrompt', { defaultValue: '输入画面或声音关键词，一键检索并署名入库到本地素材墙。' })}</p>
            )}
            {result && result.items.length === 0 && (
              <p className="py-12 text-center text-[13.5px] text-[var(--muted)]">{t('openverse.noResults', { defaultValue: '没有找到匹配的公共版权素材，换个关键词试试。' })}</p>
            )}
            {result && result.items.length > 0 && (
              <ul data-testid="openverse-results" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {result.items.map((item) => {
                  const done = Boolean(importedIds[item.id]);
                  const importing = importMut.isPending && importMut.variables?.id === item.id;
                  return (
                    <li key={item.id} className="surface-card flex flex-col overflow-hidden">
                      {item.media_type === 'audio' ? (
                        <div className="bg-[var(--surface-raised)] p-3">
                          <Waveform url={item.url} label={item.title} height={44} />
                        </div>
                      ) : (
                        <img src={item.thumbnail || item.url} alt={item.title} loading="lazy" referrerPolicy="no-referrer" className="aspect-[16/10] w-full bg-[var(--bg)] object-cover" />
                      )}
                      <div className="flex flex-1 flex-col gap-2 p-3 text-[12px]">
                        <p className="line-clamp-1 font-medium text-[var(--text)]" title={item.title}>{item.title}</p>
                        <p className="line-clamp-2 text-[var(--muted)]" title={item.attribution}>{item.attribution}</p>
                        <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                          <span className="rounded-md bg-[var(--surface-raised)] px-2 py-0.5 text-[11px] uppercase text-[var(--muted)]">
                            {item.license || 'CC'} {item.license_version}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {item.foreign_landing_url && (
                              <a href={item.foreign_landing_url} target="_blank" rel="noreferrer" aria-label="查看原页面" className="rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--text)]">
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            )}
                            <button
                              type="button"
                              data-testid={`openverse-import-${item.id}`}
                              disabled={done || importing}
                              onClick={() => importMut.mutate(item)}
                              className={done ? `${PILL} text-[var(--success)]` : 'btn-iris inline-flex h-7 items-center gap-1 rounded-full px-3 text-[12px] font-medium disabled:opacity-50'}
                            >
                              {importing ? <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" /> : done ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3" />}
                              {done ? t('openverse.saved', { defaultValue: '已入库' }) : t('openverse.importBtn', { defaultValue: '署名入库' })}
                            </button>
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {result && result.page_count > 1 && (
            <footer className="flex shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-6 py-3 text-[12.5px] text-[var(--muted)]">
              <span className="metric-num">第 {page} / {result.page_count} 页（共 {result.result_count} 条）</span>
              <div className="flex gap-2">
                <button type="button" disabled={page <= 1 || searchMut.isPending} onClick={() => runSearch(page - 1)} className={PILL}>上一页</button>
                <button type="button" disabled={page >= result.page_count || searchMut.isPending} onClick={() => runSearch(page + 1)} className={PILL}>下一页</button>
              </div>
            </footer>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

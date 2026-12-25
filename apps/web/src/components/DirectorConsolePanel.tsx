import React, { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookMarked, CheckSquare, Clapperboard, Loader2, Lock, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { DirectorMethodsTab } from '@/components/DirectorMethodsTab';
import { Frame } from '@/components/Frame';
import { StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type BatchReshootResponse, type ProjectRecord, type ShotItem } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const PILL = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';

export interface DirectorConsoleButtonProps {
  project: ProjectRecord;
  activeShot?: ShotItem;
}

/** Multi-shot selective reshoot & director/screenwriting method library dialog (补04 / 补05). */
export const DirectorConsoleButton: React.FC<DirectorConsoleButtonProps> = ({ project, activeShot }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { selectProject, setToast } = useStudioStore();

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'reshoot' | 'methods'>('reshoot');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [keepContinuity, setKeepContinuity] = useState(true);
  const [reshootNote, setReshootNote] = useState('');
  const [reshootResult, setReshootResult] = useState<BatchReshootResponse | null>(null);

  const shots = project.shots ?? [];
  const unlockedShots = useMemo(() => shots.filter((s) => !s.locked), [shots]);

  const reshootMutation = useMutation({
    mutationFn: () =>
      narralumeApi.batchReshootShots(project.id, {
        shot_ids: selectedIds,
        keep_continuity: keepContinuity,
        note: reshootNote.trim(),
      }),
    onSuccess: async (res) => {
      setReshootResult(res);
      setSelectedIds([]);
      await Promise.all([selectProject(project.id), cache.invalidateQueries({ queryKey: ['takes'] })]);
      setToast(
        t('directorConsole.reshootQueued', {
          created: res.created_jobs.length,
          skipped: res.skipped_locked_ids.length,
          defaultValue: '已提交 {{created}} 个镜头重拍（跳过 {{skipped}} 个已锁定镜头）',
        }),
      );
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const toggleShot = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <>
      <button type="button" data-testid="assisted-director-console-btn" onClick={() => setOpen(true)} className={PILL}>
        <Clapperboard className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
        <span>{t('directorConsole.trigger', { defaultValue: '多镜重拍与方法库' })}</span>
      </button>

      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/65" />
          <Dialog.Content data-testid="director-console-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] flex max-h-[88vh] w-[min(900px,95vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
              <div>
                <Dialog.Title className="text-[17px] font-semibold text-[var(--text)]">
                  {t('directorConsole.title', { defaultValue: '导演控制台：多镜头重拍与方法库' })}
                </Dialog.Title>
                <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
                  {t('directorConsole.subtitle', { defaultValue: '跨镜头勾选局部重拍（保持前后连贯），或调用与沉淀你的专属导演编剧方法。' })}
                </p>
              </div>
              <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </header>

            <Tabs.Root value={tab} onValueChange={(v) => setTab(v as 'reshoot' | 'methods')} className="flex min-h-0 flex-1 flex-col">
              <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--rail-bg)] px-6 py-2.5">
                <Tabs.List aria-label={t('directorConsole.tabsLabel', { defaultValue: '导演台功能切换' })} className="studio-tabs-list">
                  <Tabs.Trigger value="reshoot" data-testid="director-tab-reshoot" className="studio-tab-trigger">
                    <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('directorConsole.tabReshoot', { defaultValue: '多镜头勾选重拍' })}</span>
                  </Tabs.Trigger>
                  <Tabs.Trigger value="methods" data-testid="director-tab-methods" className="studio-tab-trigger">
                    <BookMarked className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('directorConsole.tabMethods', { defaultValue: '导演与编剧方法库' })}</span>
                  </Tabs.Trigger>
                </Tabs.List>
              </div>

              <Tabs.Content value="reshoot" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6 text-[13px]">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-4 py-3">
                  <div>
                    <p className="font-medium text-[var(--text)]">{t('directorConsole.keepContinuity', { defaultValue: '保持前后镜头连续衔接' })}</p>
                    <p className="text-[12px] text-[var(--muted)]">{t('directorConsole.keepContinuityHint', { defaultValue: '自动继承相邻镜头的人物状态与道具锁，已锁定镜头将安全跳过。' })}</p>
                  </div>
                  <StudioSwitch testId="batch-reshoot-continuity" ariaLabel="保持前后镜头连续衔接" checked={keepContinuity} onCheckedChange={setKeepContinuity} />
                </div>

                <input
                  data-testid="batch-reshoot-note"
                  aria-label="统一重拍补充要求"
                  value={reshootNote}
                  onChange={(e) => setReshootNote(e.target.value)}
                  placeholder={t('directorConsole.reshootNotePlaceholder', { defaultValue: '统一重拍补充要求（可选），例如：改为微雨冷调光影' })}
                  className={FIELD}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] text-[var(--muted)]">
                    {t('directorConsole.selectedSummary', { selected: selectedIds.length, total: shots.length, defaultValue: '已勾选 {{selected}} / {{total}} 个镜头' })}
                  </span>
                  <div className="flex gap-2">
                    <button type="button" disabled={unlockedShots.length === 0} onClick={() => setSelectedIds(unlockedShots.map((s) => s.id))} className={PILL}>
                      {t('directorConsole.selectAllUnlocked', { defaultValue: '全选未锁镜头' })}
                    </button>
                    <button type="button" disabled={selectedIds.length === 0} onClick={() => setSelectedIds([])} className={PILL}>
                      {t('directorConsole.clearSelection', { defaultValue: '清空勾选' })}
                    </button>
                  </div>
                </div>

                {shots.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)] p-6 text-center text-[var(--muted)]">
                    {t('directorConsole.noShots', { defaultValue: '当前项目还没有分镜，先生成分镜后再勾选重拍。' })}
                  </p>
                ) : (
                  <ul data-testid="batch-reshoot-list" className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {shots.map((s, idx) => {
                      const checked = selectedIds.includes(s.id);
                      return (
                        <li key={s.id}>
                          <label className={`flex cursor-pointer items-center gap-3 rounded-xl border p-2.5 transition-colors ${checked ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)] hover:border-[var(--border-strong)]'}`}>
                            <input type="checkbox" data-testid={`batch-reshoot-check-${idx}`} checked={checked} onChange={() => toggleShot(s.id)} className="h-4 w-4 shrink-0 rounded accent-[var(--accent)]" />
                            <Frame src={s.preview_url} alt={s.title} empty="" className="h-12 w-20 shrink-0 rounded-lg object-cover" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="metric-num text-[11.5px] font-medium text-[var(--muted)]">#{String(idx + 1).padStart(2, '0')}</span>
                                <span className="truncate font-medium text-[var(--text)]">{s.title}</span>
                                {s.locked && (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] text-[var(--warning)]">
                                    <Lock className="h-3 w-3" aria-hidden="true" /><span>已锁定</span>
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 line-clamp-1 text-[12px] text-[var(--muted)]">{sanitizeVisibleText(String(s.camera.summary ?? s.prompt))}</p>
                            </div>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {reshootResult && (
                  <div role="status" data-testid="batch-reshoot-result" className="rounded-xl border border-[var(--success)]/45 bg-[var(--success-soft)] px-4 py-3 text-[12.5px] text-[var(--success)]">
                    已按时间线顺序提交 {reshootResult.created_jobs.length} 个重拍任务
                    {reshootResult.skipped_locked_ids.length > 0 ? `，自动跳过 ${reshootResult.skipped_locked_ids.length} 个已锁定镜头` : ''}
                    {reshootResult.continuity_preserved ? '（已保留前后镜头连续衔接）' : ''}。
                  </div>
                )}

                <div className="flex justify-end border-t border-[var(--border-subtle)] pt-3">
                  <button type="button" data-testid="batch-reshoot-submit" disabled={selectedIds.length === 0 || reshootMutation.isPending} onClick={() => reshootMutation.mutate()} className="btn-iris inline-flex h-9 items-center gap-2 rounded-full px-5 text-[13px] font-medium disabled:opacity-50">
                    {reshootMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <RefreshCw className="h-4 w-4" />}
                    <span>{t('directorConsole.submitReshoot', { count: selectedIds.length, defaultValue: '提交勾选重拍（{{count}} 个镜头）' })}</span>
                  </button>
                </div>
              </Tabs.Content>

              <Tabs.Content value="methods" className="min-h-0 flex-1 overflow-y-auto p-6 text-[13px]">
                <DirectorMethodsTab
                  projectId={project.id}
                  activeShot={activeShot}
                  enabled={open}
                  onApplyToReshoot={(note, name) => {
                    setReshootNote(note);
                    setTab('reshoot');
                    setToast(t('directorConsole.appliedToReshoot', { name, defaultValue: '已将「{{name}}」带入多镜重拍要求' }));
                  }}
                />
              </Tabs.Content>
            </Tabs.Root>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
};

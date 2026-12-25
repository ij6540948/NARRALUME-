import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useConfirm } from '@/components/ConfirmDialog';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type DirectorMethodItem, type ShotItem } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const PILL = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const GENRE_OPTIONS = [
  { value: 'short_drama', label: '短剧快节奏' },
  { value: 'commercial', label: '广告品牌片' },
  { value: 'documentary', label: '纪实纪录' },
  { value: 'animation', label: '动画演艺' },
  { value: 'custom', label: '自定义风格' },
];
const GENRE_LABELS: Record<string, string> = Object.fromEntries(GENRE_OPTIONS.map((g) => [g.value, g.label]));
const INITIAL_FORM = { name: '', genre: 'custom', description: '', pacing: '', camera_language: '', story_structure: '', prompt_guidelines: '' };

export interface DirectorMethodsTabProps {
  projectId: string;
  activeShot?: ShotItem;
  enabled: boolean;
  onApplyToReshoot: (note: string, methodName: string) => void;
}

/** Built-in and custom director/screenwriting method library tab (补05). */
export const DirectorMethodsTab: React.FC<DirectorMethodsTabProps> = ({ projectId, activeShot, enabled, onApplyToReshoot }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { updateShot, setToast } = useStudioStore();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(INITIAL_FORM);

  const methodsQuery = useQuery({
    queryKey: ['director-methods'],
    queryFn: narralumeApi.listDirectorMethods,
    enabled,
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      narralumeApi.saveDirectorMethod({
        name: form.name.trim(),
        genre: form.genre,
        description: form.description.trim(),
        pacing: form.pacing.trim(),
        camera_language: form.camera_language.trim(),
        story_structure: form.story_structure.trim(),
        prompt_guidelines: form.prompt_guidelines.trim(),
      }),
    onSuccess: async (saved) => {
      setForm(INITIAL_FORM);
      setShowForm(false);
      await cache.invalidateQueries({ queryKey: ['director-methods'] });
      setToast(t('directorConsole.methodSaved', { name: saved.name, defaultValue: '已保存自定义导演方法「{{name}}」' }));
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const deleteMutation = useMutation({
    mutationFn: (methodId: string) => narralumeApi.deleteDirectorMethod(methodId),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['director-methods'] });
      setToast(t('directorConsole.methodDeleted', { defaultValue: '自定义导演方法已删除' }));
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const handleDelete = async (m: DirectorMethodItem) => {
    const ok = await confirm({
      title: t('directorConsole.deleteTitle', { defaultValue: '删除自定义导演方法' }),
      description: t('directorConsole.deleteDesc', { name: m.name, defaultValue: '确定删除自定义导演方法「{{name}}」？删除后不可恢复。' }),
      confirmLabel: t('directorConsole.deleteConfirm', { defaultValue: '删除' }),
      danger: true,
    });
    if (ok) deleteMutation.mutate(m.id);
  };

  const applyToShot = async (m: DirectorMethodItem) => {
    if (!activeShot || activeShot.locked) {
      setToast(t('directorConsole.activeShotUnavailable', { defaultValue: '当前未选中可编辑镜头或镜头已锁定' }));
      return;
    }
    const addition = [m.camera_language, m.prompt_guidelines].filter(Boolean).join('；');
    await updateShot(projectId, activeShot.id, { prompt: [activeShot.prompt.trim(), `【导演风格：${m.name}】${addition}`].filter(Boolean).join('\n') });
    setToast(t('directorConsole.appliedToShot', { name: m.name, defaultValue: '已将「{{name}}」写入当前镜头描述' }));
  };

  const methods = methodsQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-[var(--muted)]">{t('directorConsole.methodsIntro', { defaultValue: '内置短剧、广告、纪录、动画四大方法，支持沉淀与删除你的自定义导演风格。' })}</p>
        <button type="button" data-testid="director-method-new-toggle" onClick={() => setShowForm((v) => !v)} className={PILL}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{showForm ? t('common.cancel', { defaultValue: '取消' }) : t('directorConsole.addCustomMethod', { defaultValue: '保存自定义风格' })}</span>
        </button>
      </div>

      {showForm && (
        <form data-testid="director-method-form" onSubmit={(e) => { e.preventDefault(); if (form.name.trim()) saveMutation.mutate(); }} className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <input required data-testid="method-name-input" aria-label="风格名称" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="风格名称 *，例如：雨夜悬疑长镜头" className={FIELD} />
            <StudioSelect ariaLabel="导演方法类型" testId="method-genre-select" value={form.genre} onValueChange={(genre) => setForm((f) => ({ ...f, genre }))} options={GENRE_OPTIONS} className="w-full" />
            <input aria-label="节奏控制" value={form.pacing} onChange={(e) => setForm((f) => ({ ...f, pacing: e.target.value }))} placeholder="节奏控制，例如：5-8 秒平稳推进" className={FIELD} />
            <input aria-label="镜头语言" value={form.camera_language} onChange={(e) => setForm((f) => ({ ...f, camera_language: e.target.value }))} placeholder="镜头语言，例如：低机位缓慢推镜" className={FIELD} />
          </div>
          <input aria-label="核心简介" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="核心简介：视觉基调与叙事定位" className={FIELD} />
          <input aria-label="故事结构" value={form.story_structure} onChange={(e) => setForm((f) => ({ ...f, story_structure: e.target.value }))} placeholder="故事结构：设疑入场 → 对峙升级 → 反转收尾" className={FIELD} />
          <textarea rows={2} aria-label="创作指导要点" value={form.prompt_guidelines} onChange={(e) => setForm((f) => ({ ...f, prompt_guidelines: e.target.value }))} placeholder="创作指导要点（光线、视线、台词节奏等）" className={FIELD} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowForm(false)} className={PILL}>{t('common.cancel', { defaultValue: '取消' })}</button>
            <button type="submit" data-testid="method-save-submit" disabled={saveMutation.isPending || !form.name.trim()} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
              {saveMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
              <span>{t('directorConsole.saveMethodBtn', { defaultValue: '保存到方法库' })}</span>
            </button>
          </div>
        </form>
      )}

      {methodsQuery.isLoading && <p className="flex items-center gap-2 text-[var(--muted)]"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /><span>{t('common.loading', { defaultValue: '正在加载…' })}</span></p>}
      {methodsQuery.error && <p role="alert" className="text-[var(--error)]">{sanitizeVisibleText((methodsQuery.error as Error).message)}</p>}

      <ul data-testid="director-methods-list" className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {methods.map((m) => (
          <li key={m.id} data-testid={`director-method-${m.id}`} className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-4">
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-[14px] font-semibold text-[var(--text)]">{sanitizeVisibleText(m.name)}</h3>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-[11.5px]">
                    <span className="rounded-md bg-[var(--surface-raised)] px-2 py-0.5 text-[var(--muted)]">{GENRE_LABELS[m.genre] ?? sanitizeVisibleText(m.genre)}</span>
                    <span className={`rounded-md px-2 py-0.5 ${m.builtin ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'bg-[var(--success-soft)] text-[var(--success)]'}`}>{m.builtin ? '内置标准' : '自定义'}</span>
                  </div>
                </div>
                {!m.builtin && (
                  <button type="button" data-testid={`delete-method-${m.id}`} aria-label={`删除 ${m.name}`} disabled={deleteMutation.isPending} onClick={() => void handleDelete(m)} className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--error)]">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {m.description && <p className="text-[12.5px] leading-relaxed text-[var(--text)]">{sanitizeVisibleText(m.description)}</p>}
              {m.pacing && <p className="text-[12px] text-[var(--muted)]"><strong className="font-medium text-[var(--text)]">节奏：</strong>{sanitizeVisibleText(m.pacing)}</p>}
              {m.camera_language && <p className="text-[12px] text-[var(--muted)]"><strong className="font-medium text-[var(--text)]">镜头语言：</strong>{sanitizeVisibleText(m.camera_language)}</p>}
              {m.story_structure && <p className="text-[12px] text-[var(--muted)]"><strong className="font-medium text-[var(--text)]">结构：</strong>{sanitizeVisibleText(m.story_structure)}</p>}
            </div>
            <div className="flex flex-wrap gap-2 border-t border-[var(--border-subtle)] pt-2.5">
              <button type="button" onClick={() => onApplyToReshoot(sanitizeVisibleText(`按「${m.name}」执行：${[m.camera_language, m.pacing, m.prompt_guidelines].filter(Boolean).join('；')}`), m.name)} className={PILL}>
                <RefreshCw className="h-3 w-3" aria-hidden="true" /><span>带入多镜重拍</span>
              </button>
              {activeShot && !activeShot.locked && (
                <button type="button" onClick={() => void applyToShot(m)} className={PILL}>
                  <Sparkles className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" /><span>写入当前镜头</span>
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {confirmDialog}
    </div>
  );
};

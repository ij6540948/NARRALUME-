import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { BookOpen, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';

import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import { PILL, PRIMARY, Spin } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD =
  'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)] focus:outline-none';

interface TermRow { key: string; term: string; value: string; }

export interface SeriesBibleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  seriesId: string;
  seriesTitle?: string;
  staticBible?: Record<string, unknown>;
  onSaved: () => Promise<void>;
}

/** Static-bible editor (world_rules, glossary, style_lock, themes) wired to PATCH /api/v1/series/{seriesId}. */
export const SeriesBibleDialog: React.FC<SeriesBibleDialogProps> = ({
  open,
  onOpenChange,
  seriesId,
  seriesTitle,
  staticBible,
  onSaved,
}) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [worldRules, setWorldRules] = useState('');
  const [terms, setTerms] = useState<TermRow[]>([]);
  const [styleTone, setStyleTone] = useState('');
  const [stylePalette, setStylePalette] = useState('');
  const [styleCamera, setStyleCamera] = useState('');
  const [themesText, setThemesText] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const sb = staticBible ?? {};
    setWorldRules(typeof sb.world_rules === 'string' ? sb.world_rules : '');
    const rawGlossary = (sb.glossary && typeof sb.glossary === 'object' ? sb.glossary : {}) as Record<string, unknown>;
    const rows = Object.entries(rawGlossary).map(([term, val], i) => ({ key: `t-${i}-${term}`, term, value: String(val ?? '') }));
    setTerms(rows.length ? rows : [{ key: 't-0', term: '', value: '' }]);
    const sl = (sb.style_lock && typeof sb.style_lock === 'object' ? sb.style_lock : {}) as Record<string, unknown>;
    setStyleTone(String(sl.visual_tone ?? sl.tone ?? ''));
    setStylePalette(String(sl.palette ?? sl.color ?? ''));
    setStyleCamera(String(sl.camera_language ?? sl.lens ?? ''));
    const rawThemes = Array.isArray(sb.themes) ? sb.themes.map(String) : [];
    setThemesText(rawThemes.join('、'));
  }, [open, staticBible]);

  const handleSave = async () => {
    if (!seriesId || saving) return;
    setSaving(true);
    try {
      const glossary: Record<string, string> = {};
      for (const row of terms) {
        if (row.term.trim()) glossary[row.term.trim()] = row.value.trim();
      }
      const style_lock: Record<string, string> = {};
      if (styleTone.trim()) style_lock.visual_tone = styleTone.trim();
      if (stylePalette.trim()) style_lock.palette = stylePalette.trim();
      if (styleCamera.trim()) style_lock.camera_language = styleCamera.trim();
      const themes = themesText.split(/[\s,，、]+/).map((s) => s.trim()).filter(Boolean);
      await narralumeApi.updateSeries(seriesId, {
        world_rules: worldRules.trim(),
        glossary,
        style_lock,
        themes,
        replace_glossary: true,
        replace_style_lock: true,
      });
      await onSaved();
      onOpenChange(false);
      toast('全剧设定档案已保存，后续分集与海外译制将自动沿用');
    } catch (err) {
      setToast(sanitizeVisibleText(err instanceof Error ? err.message : '保存全剧设定档案失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/60" />
        <Dialog.Content data-testid="series-bible-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[91] flex max-h-[86vh] w-[min(600px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
            <Dialog.Title className="flex items-center gap-2 text-[15.5px] font-semibold">
              <BookOpen className="h-4 w-4 text-[var(--accent)]" />
              <span>编辑全剧设定档案{seriesTitle ? `：${seriesTitle}` : ''}</span>
            </Dialog.Title>
            <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-[13px]">
            <label className="block space-y-1.5">
              <span className="font-medium text-[var(--text)]">世界观规则与时代设定</span>
              <textarea data-testid="bible-world-rules" rows={3} value={worldRules} onChange={(e) => setWorldRules(e.target.value)} placeholder="例如：架空民国江南水乡，严格禁现代霓虹与电子设备，全剧维持冷青雨夜质感。" className={FIELD} />
            </label>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[var(--text)]">全剧术语表（海外译制自动注入）</span>
                <button type="button" data-testid="bible-add-term" onClick={() => setTerms((cur) => [...cur, { key: `t-${Date.now()}`, term: '', value: '' }])} className={PILL}><Plus className="h-3.5 w-3.5" />新增词条</button>
              </div>
              <ul className="space-y-2">
                {terms.map((row) => (
                  <li key={row.key} className="flex items-center gap-2">
                    <input value={row.term} onChange={(e) => setTerms((cur) => cur.map((x) => (x.key === row.key ? { ...x, term: e.target.value } : x)))} aria-label="原词条" placeholder="原词/人名（如：渡口老陈）" className={FIELD} />
                    <input value={row.value} onChange={(e) => setTerms((cur) => cur.map((x) => (x.key === row.key ? { ...x, value: e.target.value } : x)))} aria-label="标准译法或统一称呼" placeholder="固定译名或标准称呼（如：Old Chen）" className={FIELD} />
                    <button type="button" aria-label="删除词条" onClick={() => setTerms((cur) => cur.filter((x) => x.key !== row.key))} className="rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--error)]"><Trash2 className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
              <span className="block font-medium text-[var(--text)]">全剧风格锁定</span>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <input data-testid="bible-style-tone" value={styleTone} onChange={(e) => setStyleTone(e.target.value)} aria-label="画风基调" placeholder="画风基调（如写实胶片）" className={FIELD} />
                <input value={stylePalette} onChange={(e) => setStylePalette(e.target.value)} aria-label="色彩倾向" placeholder="色彩倾向（如冷青配暖灯）" className={FIELD} />
                <input value={styleCamera} onChange={(e) => setStyleCamera(e.target.value)} aria-label="镜头语言" placeholder="镜头语言（如克制推轨）" className={FIELD} />
              </div>
            </div>

            <label className="block space-y-1.5">
              <span className="font-medium text-[var(--text)]">主题标签（用顿号或空格隔开）</span>
              <input value={themesText} onChange={(e) => setThemesText(e.target.value)} placeholder="悬疑、反转、双时空" className={FIELD} />
            </label>
          </div>

          <footer className="flex justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
            <Dialog.Close className={PILL}>取消</Dialog.Close>
            <button type="button" data-testid="bible-save-btn" disabled={saving} onClick={() => void handleSave()} className={PRIMARY}>
              {saving ? <Spin /> : null}
              <span>{saving ? '保存中…' : '保存设定档案'}</span>
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

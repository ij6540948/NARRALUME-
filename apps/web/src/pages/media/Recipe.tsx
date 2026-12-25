import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MessageSquareShare, Plus, Shuffle, Trash2 } from 'lucide-react';

import { AskElsewhere } from '@/components/HandoffDialog';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { Recipe, RecipeParts } from '@/lib/types';
import { OldDrafts } from './OldDrafts';
import { PILL } from './ui';

const BOX = 'w-full resize-none rounded-lg border border-transparent bg-transparent px-2 py-1 text-[13.5px] leading-relaxed text-[var(--text)] hover:border-[var(--border)] focus:border-[var(--accent)] focus:outline-none';
const GROW = { fieldSizing: 'content' } as React.CSSProperties;

/** 一条能改、能删的话。离开输入框才存。 */
const Row: React.FC<{ text: string; from?: string; label: string; busy: boolean; onSave: (text: string) => void; onDrop: () => void }> = ({ text, from, label, busy, onSave, onDrop }) => {
  const [value, setValue] = useState(text);
  return (
    <li className="flex items-start gap-1">
      <div className="min-w-0 flex-1">
        <textarea rows={1} aria-label={label} readOnly={busy} value={value} style={GROW} onChange={(e) => setValue(e.target.value)} onBlur={() => (value.trim() ? value.trim() !== text && onSave(value.trim()) : setValue(text))} className={BOX} />
        {from && <p className="truncate px-2 text-[12.5px] text-[var(--muted)]">来自《{from}》</p>}
      </div>
      <button type="button" aria-label={`删掉：${text}`} disabled={busy} onClick={onDrop} className="p-1.5 text-[var(--muted-dim)] hover:text-[var(--error)] disabled:opacity-50">
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </li>
  );
};

/** 自己添一条。几条参考一起用时，要说清是从哪条学的。 */
const Add: React.FC<{ hint: string; sources?: Recipe['references']; busy: boolean; onAdd: (text: string, source: string) => void }> = ({ hint, sources, busy, onAdd }) => {
  const [source, setSource] = useState(sources?.[0]?.id ?? '');
  const activeSource = sources?.some((s) => s.id === source) ? source : (sources?.[0]?.id ?? '');
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        onAdd(String(form.get('text')).trim(), activeSource);
        e.currentTarget.reset();
      }}
    >
      <input name="text" required pattern=".*\S.*" aria-label={hint} placeholder={hint} className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
      {sources && sources.length > 1 && (
        <StudioSelect
          ariaLabel="从哪条学的"
          value={activeSource}
          onValueChange={setSource}
          options={sources.map((s) => ({ value: s.id, label: s.title }))}
          className="max-w-[130px]"
        />
      )}
      <button type="submit" aria-label="加上" disabled={busy} className="p-1.5 text-[var(--accent)] disabled:opacity-50">
        <Plus className="h-4 w-4" />
      </button>
    </form>
  );
};

/** 配方：能学的手法和不能搬的内容分开放，都能改。写稿时只照这里来。 */
export const RecipeBoard: React.FC<{ recipe: Recipe; busy: boolean; onChange: (recipe: Recipe) => void; onBlend: () => void }> = ({ recipe, busy, onChange, onBlend }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [elsewhere, setElsewhere] = useState('');
  const { traits, originality_constraints: leave, conflicts } = recipe;
  const title = (id: string) => recipe.references.find((r) => r.id === id)?.title ?? '';
  const edit = async (change: Parameters<typeof narralumeApi.editRecipe>[2]) => {
    setSaving(true);
    try {
      onChange(await narralumeApi.editRecipe(recipe.recipe_id, recipe.revision, change));
      await cache.invalidateQueries({ queryKey: ['old', recipe.recipe_id] });
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const swap = (list: string[], at: number, text?: string) => list.flatMap((x, i) => (i === at ? (text ? [text] : []) : [x]));
  const off = busy || saving;
  return (
    <section data-testid="recipe" className="space-y-4 rounded-2xl border border-[var(--border)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-[15px] font-semibold text-[var(--text)]">写稿就照这份来</h2>
        {recipe.references.length > 1 && (
          <>
            <button type="button" data-testid="blend" disabled={off} onClick={onBlend} className={PILL}>
              <Shuffle className="h-3.5 w-3.5" />
              让 AI 重新取舍
            </button>
            <button type="button" disabled={off} onClick={() => void narralumeApi.blendRecipe(recipe.recipe_id, { handoff: true }).then((r) => setElsewhere(r.prompt!), (err: Error) => setToast(err.message))} className={PILL}>
              <MessageSquareShare className="h-3.5 w-3.5" />
              我自己找 AI 问
            </button>
          </>
        )}
        <OldDrafts<RecipeParts>
          ownerId={recipe.recipe_id}
          busy={off}
          lines={(old) => [
            { name: '能学的手法', was: old.traits.map((t) => t.trait).join('\n'), now: traits.map((t) => t.trait).join('\n') },
            { name: '不能搬的内容', was: old.originality_constraints.join('\n'), now: leave.join('\n') },
            { name: '怎么取舍', was: old.conflicts.join('\n'), now: conflicts.join('\n') },
          ]}
          onRestore={(old) => edit({ ...old, restored: true })}
        />
      </div>
      {elsewhere && <AskElsewhere prompt={elsewhere} onAnswer={async (answer) => (onChange(await narralumeApi.blendRecipe(recipe.recipe_id, { answer })), setElsewhere(''))} />}
      {conflicts.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-[13px] text-[var(--warning)]">几条参考打架的地方，这样取舍</h3>
          <ul className="space-y-1">
            {conflicts.map((c, i) => (
              <Row key={c} text={c} label="取舍" busy={off} onSave={(x) => void edit({ conflicts: swap(conflicts, i, x) })} onDrop={() => void edit({ conflicts: swap(conflicts, i) })} />
            ))}
          </ul>
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <h3 className="text-[13px] text-[var(--muted)]">能学的手法</h3>
          <ul className="max-h-[42vh] space-y-2 overflow-y-auto">
            {traits.map((t, i) => (
              <Row key={`${t.source_reference_id}${t.trait}`} text={t.trait} from={title(t.source_reference_id)} label="能学的手法" busy={off} onSave={(x) => void edit({ traits: traits.map((y, n) => (n === i ? { ...y, trait: x } : y)) })} onDrop={() => void edit({ traits: traits.filter((_, n) => n !== i) })} />
            ))}
          </ul>
          <Add hint="再学一样什么" sources={recipe.references} busy={off} onAdd={(trait, source_reference_id) => void edit({ learn: { source_reference_id, trait } })} />
        </div>
        <div className="min-w-0 space-y-2">
          <h3 className="text-[13px] text-[var(--muted)]">不能搬的内容</h3>
          <ul className="max-h-[42vh] space-y-2 overflow-y-auto">
            {leave.map((x, i) => (
              <Row key={x} text={x} label="不能搬的内容" busy={off} onSave={(y) => void edit({ originality_constraints: swap(leave, i, y) })} onDrop={() => void edit({ originality_constraints: swap(leave, i) })} />
            ))}
          </ul>
          <Add hint="还有什么不能照搬" busy={off} onAdd={(x) => void edit({ originality_constraints: [...leave, x] })} />
        </div>
      </div>
    </section>
  );
};

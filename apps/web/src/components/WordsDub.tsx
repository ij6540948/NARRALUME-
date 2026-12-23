import React, { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Languages, Mic, Play } from 'lucide-react';

import { narralumeApi } from '@/lib/api';
import { formatSeconds } from '@/lib/time';
import type { TouchupTool, WordLine } from '@/lib/types';
import { Choice, Option, PILL, PRIMARY, Spin } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

const CELL = 'w-full resize-none rounded-lg border border-transparent bg-transparent px-2 py-1 text-[13.5px] leading-relaxed text-[var(--text)] hover:border-[var(--border)] focus:border-[var(--border)] focus:bg-[var(--bg)]';

/** 译成别的语言：AI 先逐句翻译，原文译文对照着改，改好再配音。 */
export const WordsDub: React.FC<{ tool: TouchupTool; lines: WordLine[]; where: Record<string, unknown>; onStarted: () => void; onSeek: (from: number, to: number) => void }> = ({ tool, lines, where, onStarted, onSeek }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [rows, setRows] = useState(() => lines.map((s) => ({ ...s, to: '' })));
  const [want, setWant] = useState('');
  const failed = { onError: (err: Error) => setToast(err.message) };
  const nameOf = (id: string) => tool.choices!.find((c) => c.id === id)!.items[choices[id] ?? 0].name;
  const same = nameOf('to') === nameOf('from');
  const translate = useMutation({ mutationFn: () => narralumeApi.translate({ language: nameOf('to'), lines: rows, want }), onSuccess: (r) => setRows((now) => now.map((x, i) => ({ ...x, to: r.lines[i] }))), ...failed });
  const dub = useMutation({ mutationFn: () => narralumeApi.touchUp({ id: tool.id, ...where, shot_id: '', choices, lines: rows, title: `${nameOf('to')}版` }), onSuccess: onStarted, ...failed });
  const edit = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((now) => now.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const ready = rows.every((x) => x.to.trim());
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {tool.choices!.map((c) => (
          <Choice key={c.id} label={c.name} value={nameOf(c.id)}>
            {(close) => c.items.map((x, i) => <Option key={x.name} on={i === (choices[c.id] ?? 0)} onClick={() => (setChoices({ ...choices, [c.id]: i }), c.id === 'to' && setRows(rows.map((r) => ({ ...r, to: '' }))), close())}>{x.name}</Option>)}
          </Choice>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <input value={want} onChange={(e) => setWant(e.target.value)} aria-label="翻译有什么要求" placeholder="有什么要求？比如：古装腔，主角叫 Shen" className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
        <button type="button" data-testid="translate" disabled={translate.isPending || same} onClick={() => translate.mutate()} className={ready ? PILL : PRIMARY}>
          {translate.isPending ? <Spin /> : <Languages className="h-4 w-4" />}
          {translate.isPending ? '正在翻译' : ready ? '重新翻译' : '翻译'}
        </button>
      </div>
      <ul data-testid="dub-lines" className="min-h-0 flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto">
        {rows.map((x, i) => (
          <li key={i} className="grid grid-cols-[52px_minmax(0,1fr)_minmax(0,1fr)] items-start gap-2 py-1.5">
            <button type="button" aria-label={`从 ${formatSeconds(x.start)} 播放`} onClick={() => onSeek(x.start, x.end)} className="timecode mt-1.5 flex items-center gap-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]">
              <Play className="h-3 w-3" />
              {formatSeconds(x.start)}
            </button>
            <textarea rows={2} value={x.text} aria-label={`第 ${i + 1} 句原文`} onChange={(e) => edit(i, { text: e.target.value })} className={CELL} />
            <textarea rows={2} value={x.to} aria-label={`第 ${i + 1} 句译文`} placeholder="译文" onChange={(e) => edit(i, { to: e.target.value })} className={`${CELL} placeholder:text-[var(--muted-dim)]`} />
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-4">
        <p className="text-[12.5px] text-[var(--muted)]">{same ? '译成的语言和原来的一样，换一个。' : '听错的字直接改。原片画面上本来就有字幕的，先用“去掉画面上的字幕”。'}</p>
        <button type="button" data-testid="dub" disabled={!ready || same || dub.isPending} onClick={() => dub.mutate()} className={`${PRIMARY} shrink-0`}>
          {dub.isPending ? <Spin /> : <Mic className="h-4 w-4" />}
          配音
        </button>
      </div>
    </>
  );
};

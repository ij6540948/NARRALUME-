import React, { useState } from 'react';
import { BookOpen, Download, ListChecks, X } from 'lucide-react';
import { Link } from 'react-router-dom';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { formatShortDuration } from '@/lib/time';
import type { Chapter, ProjectRecord, ShotItem } from '@/lib/types';
import { PILL, Spin } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

/** 长片分章：AI 先分，名字和从哪开始都能改；一章里只拍还没画面的，别的章不动。 */
export const Chapters: React.FC<{ project: ProjectRecord; fps: number; onPick: (shotIds: string[]) => void; drawable: (s: ShotItem) => boolean }> = ({ project, fps, onPick, drawable }) => {
  const { selectProject, setToast } = useStudioStore();
  const [busy, setBusy] = useState(false);
  const shots = project.shots ?? [];
  const at = (c: Chapter) => shots.findIndex((s) => s.id === c.shot_id);
  const chapters = (project.settings.chapters ?? []).filter((c) => at(c) >= 0);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work().then(() => selectProject(project.id), (err: Error) => setToast(err.message));
    setBusy(false);
  };
  const keep = (next: Chapter[]) => void act(() => narralumeApi.keepChapters(project.id, next));
  const change = (i: number, patch: Partial<Chapter>) => keep(chapters.map((c, x) => (x === i ? { ...c, ...patch } : c)));
  if (!shots.length) return null;
  return (
    <section data-testid="chapters" aria-label="分章" className="space-y-1.5">
      <div className="flex items-center gap-3 px-1">
        <p className="text-[13px] text-[var(--muted)]">{chapters.length ? `分成 ${chapters.length} 章。改哪一章只动哪一章，成片还是连着的一条。` : '片子长的话，可以分成几章，一章一章地拍。'}</p>
        <button type="button" data-testid="chapters-ask" disabled={busy} onClick={() => void act(() => narralumeApi.splitChapters(project.id))} className={`${PILL} ml-auto shrink-0`}>
          {busy ? <Spin /> : <BookOpen className="h-3.5 w-3.5" />}
          {chapters.length ? '重新分章' : '让 AI 分章'}
        </button>
      </div>
      {chapters.map((c, i) => {
        const mine = shots.slice(at(c), i + 1 < chapters.length ? at(chapters[i + 1]) : undefined);
        const left = mine.filter((s) => !s.preview_url);
        const ready = left.filter(drawable);
        return (
          <div key={c.shot_id} data-testid="chapter" className="flex items-center gap-3 border-t border-[var(--border-subtle)] px-1 py-2 text-[13px]">
            <span className="shrink-0 text-[var(--muted)]">第 {i + 1} 章</span>
            <input
              defaultValue={c.name}
              aria-label={`第 ${i + 1} 章叫什么`}
              onBlur={(e) => {
                const name = e.target.value.trim();
                if (name && name !== c.name) change(i, { name });
              }}
              className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-[14px] text-[var(--text)] hover:border-[var(--border)] focus:border-[var(--accent)]"
            />
            {i > 0 && (
              <StudioSelect
                ariaLabel={`第 ${i + 1} 章从哪个镜头开始`}
                value={c.shot_id}
                onValueChange={(shot_id) => change(i, { shot_id })}
                options={shots.slice(at(chapters[i - 1]) + 1, i + 1 < chapters.length ? at(chapters[i + 1]) : undefined).map((s) => ({ value: s.id, label: `从 ${shots.indexOf(s) + 1}. ${s.title} 开始` }))}
                className="max-w-[240px]"
              />
            )}
            <span className="shrink-0 tabular-nums text-[var(--muted)]">
              {formatShortDuration(mine.reduce((n, s) => n + s.duration_frames, 0), fps)}，{left.length ? `${mine.length} 个镜头里还差 ${left.length} 个` : '画面齐了'}
            </span>
            {left.length > 0 && (
              <button type="button" disabled={!ready.length} onClick={() => onPick(ready.map((s) => s.id))} className={PILL}>
                <ListChecks className="h-3.5 w-3.5" />
                选中还差的
              </button>
            )}
            <Link to={`/projects/${project.id}/manual?chapter=${encodeURIComponent(c.shot_id)}`} data-testid="chapter-export" className={PILL}>
              <Download className="h-3.5 w-3.5" />
              导这一章
            </Link>
            {i > 0 && (
              <button type="button" disabled={busy} aria-label={`把“${c.name}”并进上一章`} title="并进上一章" onClick={() => keep(chapters.filter((x) => x !== c))} className="rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--text)]">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
};

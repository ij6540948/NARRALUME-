import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Box, Check, Download, Film, GripHorizontal, Loader2, Lock, Pencil, Plus, RotateCcw, Sparkles, Trash2, Unlock, Upload, Waypoints } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';

import { AppShell } from '@/components/AppShell';
import { ExportModal } from '@/components/ExportModal';
import { Frame } from '@/components/Frame';
import { jobText, RunControls, RunPanel } from '@/components/RunPanel';
import { StageKit } from '@/components/StageKit';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { formatShortDuration, fpsOf } from '@/lib/time';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, RUN_ENDED, useStudioStore } from '@/store/useStudioStore';
import { useProject } from '@/components/ProjectRoute';
import type { DirectorTip, JobRecord, ProjectRecord, ShotItem } from '@/lib/types';

const STEPS = ['创意', '剧本', '分镜', '生成', '成片'];
const SHEET_NAMES = { character: '角色', scene: '场景', prop: '道具' };

const DraggableShotCard: React.FC<{
  shot: ShotItem;
  index: number;
  editing: boolean;
  onToggleEdit: () => void;
  onUpdate: (patch: Partial<ShotItem>) => void;
  onDropReorder: (fromId: string, toId: string) => void;
  onDelete: () => void;
  fps: number;
}> = ({ shot, index, fps, editing, onToggleEdit, onUpdate, onDropReorder, onDelete }) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [over, setOver] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const cleanDrag = draggable({
      element: el,
      getInitialData: () => ({ shotId: shot.id }),
    });
    const cleanDrop = dropTargetForElements({
      element: el,
      onDragEnter: () => setOver(true),
      onDragLeave: () => setOver(false),
      onDrop: ({ source }) => {
        setOver(false);
        const fromId = String(source.data.shotId || '');
        if (fromId && fromId !== shot.id) {
          onDropReorder(fromId, shot.id);
        }
      },
    });
    return () => {
      cleanDrag();
      cleanDrop();
    };
  }, [shot.id, onDropReorder]);

  return (
    <div
      ref={cardRef}
      className={`overflow-hidden rounded-2xl border bg-[var(--surface)] transition-all ${
        over
          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40'
          : shot.locked
            ? 'border-[var(--accent)]/70'
            : 'border-[var(--border-subtle)]'
      }`}
    >
      <div className="relative aspect-[16/9] w-full bg-[#151515]">
        <Frame
          src={shot.preview_url}
          empty="出片后显示画面"
          alt={shot.title}
          className="h-full w-full object-cover"
        />
        {shot.locked && (
          <span className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] text-[#A7B8F8] backdrop-blur-sm">
            <Lock className="h-3 w-3" />
            <span>已锁定</span>
          </span>
        )}
      </div>

      {editing ? (
        <form
          className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            onUpdate({ title: String(f.get('title')), prompt: String(f.get('prompt')), duration_frames: Math.max(1, Math.round(Number(f.get('seconds')) * fps)) });
            onToggleEdit();
          }}
        >
          <div className="flex gap-2">
            <input name="title" defaultValue={shot.title} aria-label="镜头名称" className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] text-[var(--text)]" />
            <label className="flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
              <input name="seconds" type="number" min="0.5" step="0.1" defaultValue={Number((shot.duration_frames / fps).toFixed(1))} aria-label="镜头时长" className="w-16 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[13px] text-[var(--text)]" />
              秒
            </label>
          </div>
          <textarea name="prompt" rows={4} defaultValue={shot.prompt} aria-label="画面描述" placeholder="这个镜头拍什么" className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12.5px] leading-relaxed text-[var(--text)]" />
          <div className="flex justify-between">
            <button type="button" onClick={onDelete} className="flex items-center gap-1 rounded-full px-3 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--warning)]">
              <Trash2 className="h-3.5 w-3.5" />
              <span>删除镜头</span>
            </button>
            <button type="submit" className="btn-iris rounded-full px-3.5 py-1 text-[12px] font-medium">
              完成
            </button>
          </div>
        </form>
      ) : (
        <div className="flex items-center justify-between gap-2 px-4 py-3 text-[13px]">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[12px] font-semibold text-[var(--text)]">
              {index + 1}
            </span>
            <span className="truncate font-medium text-[var(--text)]">{shot.title}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2.5 text-[12px] text-[var(--muted)]">
            <span className="timecode">{formatShortDuration(shot.duration_frames, fps)}</span>
            <span className="h-3.5 w-px bg-[var(--border-subtle)]" />
            <button
              type="button"
              onClick={() => onUpdate({ locked: !shot.locked })}
              title={shot.locked ? '解锁镜头' : '锁定满意镜头，防误改'}
              className={`flex items-center gap-1 ${shot.locked ? 'text-[var(--accent)]' : 'hover:text-[var(--text)]'}`}
            >
              {shot.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
              <span>{shot.locked ? '已锁' : '锁定'}</span>
            </button>
            <button
              type="button"
              onClick={onToggleEdit}
              className="flex items-center gap-1 hover:text-[var(--text)]"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>编辑</span>
            </button>
            <span
              title="拖拽镜头卡片调整排序"
              className="flex cursor-grab items-center gap-1 hover:text-[var(--text)]"
            >
              <GripHorizontal className="h-3.5 w-3.5" />
              <span>排序</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

/** 选一张本机文件。 */
const PickFile: React.FC<{ accept: string; label: string; onPick: (file: File) => void }> = ({ accept, label, onPick }) => (
  <label className="flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] focus-within:border-[var(--accent)] hover:text-[var(--text)]">
    <Upload className="h-3 w-3" />
    <span>{label}</span>
    <input
      type="file"
      accept={accept}
      className="sr-only"
      onChange={(e) => {
        const file = e.target.files?.[0];
        if (file) onPick(file);
        e.target.value = '';
      }}
    />
  </label>
);

const Chip: React.FC<{ active: boolean; title?: string; onClick: () => void; children: React.ReactNode }> = ({ active, title, onClick, children }) => (
  <button
    type="button"
    aria-pressed={active}
    title={title}
    onClick={onClick}
    className={`rounded-full px-4 py-1.5 text-[13px] ${active ? 'btn-iris text-white' : 'border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--muted)] hover:text-[var(--text)]'}`}
  >
    {children}
  </button>
);

export interface Idea {
  prompt: string;
  production_type: string;
  style_skill: string;
  aspect: string;
  duration_seconds: number;
  episodes: number;
}

const ideaOf = (p: ProjectRecord): Idea => ({
  prompt: p.prompt,
  production_type: String(p.settings.production_type),
  style_skill: String(p.settings.style_skill ?? ''),
  aspect: String(p.settings.aspect),
  duration_seconds: Number(p.settings.duration_seconds),
  episodes: Number(p.settings.episodes),
});

const IdeaStep: React.FC<{ idea: Idea; onChange: (patch: Partial<Idea>) => void }> = ({ idea, onChange }) => {
  const types = useQuery({ queryKey: ['production-types'], queryFn: narralumeApi.listProductionTypes });
  const styles = useQuery({ queryKey: ['styles'], queryFn: narralumeApi.listStyles });
  const options = usePlatformOptions();
  const chosen = types.data?.items.find((t) => t.id === idea.production_type);
  const style = styles.data?.items.find((s) => s.skill_id === idea.style_skill);
  const field = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)]';
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="surface-card space-y-5 p-6">
        <textarea
          rows={7}
          data-testid="guided-idea"
          value={idea.prompt}
          onChange={(e) => onChange({ prompt: e.target.value })}
          aria-label="你的想法"
          placeholder="一句话想法、故事梗概，或者整篇小说、剧本、资料，都可以放在这里"
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 text-[14.5px] leading-relaxed text-[var(--text)]"
        />
        <div>
          <div className="mb-2 text-[13px] font-medium text-[var(--text)]">想做哪种片子</div>
          <div className="flex flex-wrap gap-2">
            <Chip active={idea.production_type === 'auto'} onClick={() => onChange({ production_type: 'auto' })}>
              让 AI 判断
            </Chip>
            {types.data?.items.map((t) => (
              <Chip key={t.id} active={idea.production_type === t.id} title={t.description} onClick={() => onChange({ production_type: t.id })}>
                {t.name}
              </Chip>
            ))}
          </div>
          <p className="mt-2 text-[12.5px] text-[var(--muted)]">{chosen?.description ?? 'AI 会按你的想法选最合适的一种。'}</p>
        </div>
        <div className="flex flex-wrap items-end gap-4 text-[12.5px] text-[var(--muted)]">
          <div className="w-32 space-y-1">
            <span>画幅</span>
            <StudioSelect ariaLabel="画幅" value={idea.aspect} onValueChange={(aspect) => onChange({ aspect })} className="w-full" options={(options.data?.aspects ?? [{ id: idea.aspect }]).map((a) => ({ value: a.id, label: a.id }))} />
          </div>
          <label className="w-32 space-y-1">
            <span>每集时长（秒）</span>
            <input type="number" min={5} value={idea.duration_seconds} onChange={(e) => onChange({ duration_seconds: Number(e.target.value) })} className={field} />
          </label>
          <label className="w-24 space-y-1">
            <span>集数</span>
            <input type="number" min={1} value={idea.episodes} onChange={(e) => onChange({ episodes: Number(e.target.value) })} className={field} />
          </label>
        </div>
      </div>

      <aside className="surface-card flex max-h-[560px] flex-col gap-3 p-5">
        <div>
          <h2 className="text-[15px] font-semibold text-[var(--text)]">成片风格</h2>
          <p className="mt-1 line-clamp-2 text-[12.5px] text-[var(--muted)]">{style ? `${style.display_name}：${style.description}` : '不选就由 AI 按内容挑。'}</p>
        </div>
        <Chip active={!idea.style_skill} onClick={() => onChange({ style_skill: '' })}>
          让 AI 挑
        </Chip>
        <div className="grid min-h-0 grid-cols-2 gap-2 overflow-y-auto pr-1">
          {styles.data?.items.map((s) => (
            <button
              key={s.skill_id}
              type="button"
              aria-pressed={idea.style_skill === s.skill_id}
              onClick={() => onChange({ style_skill: s.skill_id })}
              className={`overflow-hidden rounded-xl border text-left ${idea.style_skill === s.skill_id ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border)]'}`}
            >
              {s.has_preview && <img src={`/api/v1/director/styles/${s.skill_id}/preview`} alt="" loading="lazy" className="aspect-[16/10] w-full object-cover" />}
              <span className="block truncate px-2 py-1.5 text-[12px] text-[var(--text)]">{s.display_name}</span>
            </button>
          ))}
        </div>
      </aside>
    </div>
  );
};

const ScriptStep: React.FC<{ project: ProjectRecord; edits: Record<string, string>; onEdit: (key: string, text: string) => void }> = ({ project, edits, onEdit }) => {
  const { workflowRuns, restartFromStep } = useStudioStore();
  const run = workflowRuns[project.id];
  const written = run?.steps.find((s) => s.step_id === 'script')?.state;
  const script = useQuery({ queryKey: ['script', project.id, project.current_revision, written], queryFn: () => narralumeApi.directorScript(project.id) });
  const scenes = script.data?.scenes ?? [];
  if (run && written !== 'SUCCEEDED') return <RunPanel project={project} title="AI 正在写剧本" hint="先定故事，再写角色、场景和台词。写完会停下来等你看。" />;
  if (scenes.length === 0)
    return (
      <p className="surface-card p-10 text-center text-[13.5px] text-[var(--muted)]">
        {script.error ? script.error.message : written ? '这种片子不用写剧本，直接看分镜。' : '还没有剧本。回到“创意”让 AI 写，或者直接到“分镜”自己排镜头。'}
      </p>
    );
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_270px]">
      <div className="space-y-3.5">
        {scenes.map((sc) => (
          <section key={sc.id} className="surface-card space-y-2 p-5">
            <h3 className="text-[15px] font-semibold text-[var(--text)]">{sc.title}</h3>
            {sc.blocks.map((b) => (
              <div key={b.key} className={b.kind === 'line' ? 'grid gap-2 sm:grid-cols-[96px_minmax(0,1fr)]' : ''}>
                {b.kind === 'line' && <span className="pt-2 text-[13px] font-medium text-[var(--accent)]">{b.speaker}</span>}
                <textarea
                  rows={Math.max(1, Math.ceil((edits[b.key] ?? b.text).length / 52))}
                  value={edits[b.key] ?? b.text}
                  onChange={(e) => onEdit(b.key, e.target.value)}
                  aria-label={b.kind === 'line' ? `${b.speaker}的台词` : '动作和画面'}
                  className={`w-full resize-none rounded-lg border border-transparent bg-transparent px-2.5 py-1.5 text-[13.5px] leading-relaxed hover:border-[var(--border-subtle)] focus:border-[var(--accent)] ${b.kind === 'line' ? 'text-[var(--text)]' : 'text-[var(--muted)]'}`}
                />
              </div>
            ))}
          </section>
        ))}
      </div>
      <aside className="surface-card h-fit space-y-3 p-5 text-[13px] text-[var(--muted)]">
        <h2 className="text-[15px] font-semibold text-[var(--text)]">这一版剧本</h2>
        {script.data?.production && <p>类型：{script.data.production}</p>}
        {script.data?.style && <p>风格：{script.data.style}</p>}
        <p>{scenes.length} 场，点任意一句就能改。</p>
        {project.script_data?.logline && <p className="leading-relaxed">{project.script_data.logline}</p>}
        <button type="button" onClick={() => void restartFromStep(project.id, 'script')} className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]">
          <RotateCcw className="h-3.5 w-3.5" />
          <span>换一版剧本</span>
        </button>
      </aside>
    </div>
  );
};

const StoryboardStep: React.FC<{ project: ProjectRecord; fps: number }> = ({ project, fps }) => {
  const { workflowRuns, addShot, updateShot, deleteShot, reorderShots, setToast } = useStudioStore();
  const [editing, setEditing] = useState<string | null>(null);
  const [tip, setTip] = useState<DirectorTip | null>(null);
  const [asking, setAsking] = useState(false);
  const shots = project.shots ?? [];
  const run = workflowRuns[project.id];
  const drawing = run && !RUN_ENDED.includes(run.state) && ['QUEUED', 'RUNNING', 'PAUSED'].includes(run.steps.find((s) => s.step_id === 'storyboard')?.state ?? '');

  if (drawing || (shots.length === 0 && run?.state === 'FAILED')) return <RunPanel project={project} title="AI 正在排分镜" hint="按剧本拆成一个个镜头，排好会停下来等你看。" />;

  const drop = (fromId: string, toId: string) => {
    const ids = shots.map((s) => s.id);
    const to = ids.indexOf(toId);
    ids.splice(ids.indexOf(fromId), 1);
    ids.splice(to, 0, fromId);
    void reorderShots(project.id, ids);
  };
  const ask = async () => {
    setAsking(true);
    try {
      setTip(await narralumeApi.directorTip(project.id));
    } catch (err) {
      setToast(err instanceof Error ? err.message : '导演没有回应');
    } finally {
      setAsking(false);
    }
  };
  const addButton = (
    <div className="w-full space-y-2.5">
      <Link to={`/projects/${project.id}/stage`} data-testid="open-stage" className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]">
        <Box className="h-4 w-4" />
        <span>先预演走位和镜头</span>
      </Link>
      <Link to={`/projects/${project.id}/canvas`} data-testid="open-canvas" className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]">
        <Waypoints className="h-4 w-4" />
        <span>铺到画布上改</span>
      </Link>
      <button type="button" data-testid="add-shot" onClick={() => void addShot(project.id)} className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]">
        <Plus className="h-4 w-4" />
        <span>添加镜头</span>
      </button>
    </div>
  );
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_270px]">
      <div className="grid grid-cols-1 content-start gap-4 md:grid-cols-2">
        {shots.map((shot, idx) => (
          <DraggableShotCard
            key={shot.id}
            shot={shot}
            index={idx}
            fps={fps}
            editing={editing === shot.id}
            onToggleEdit={() => setEditing(editing === shot.id ? null : shot.id)}
            onUpdate={(patch) => void updateShot(project.id, shot.id, patch)}
            onDelete={() => void deleteShot(project.id, shot.id)}
            onDropReorder={drop}
          />
        ))}
        {shots.length === 0 && <p className="surface-card col-span-full p-10 text-center text-[13.5px] text-[var(--muted)]">还没有镜头。回到“创意”让 AI 来排，或者自己一个个加。</p>}
      </div>
      <aside className="surface-card flex h-fit flex-col gap-4 p-5">
        <h2 className="text-[16px] font-semibold text-[var(--text)]">导演提示</h2>
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-4">
          <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">{tip ? tip.advice : '排好镜头后，可以请导演通看一遍，指出最值得改的一处。'}</p>
          {tip ? (
            <button
              type="button"
              onClick={() => {
                void updateShot(project.id, tip.shot_id, tip.change);
                setTip(null);
              }}
              className="btn-iris mt-4 w-full rounded-xl py-2 text-[13.5px] font-medium"
            >
              应用建议
            </button>
          ) : (
            <button type="button" disabled={asking || shots.length === 0} onClick={() => void ask()} className="btn-iris mt-4 flex w-full items-center justify-center gap-2 rounded-xl py-2 text-[13.5px] font-medium disabled:opacity-50">
              {asking && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
              <span>{asking ? '导演正在看' : '请导演看一遍'}</span>
            </button>
          )}
        </div>
        {addButton}
      </aside>
    </div>
  );
};

const GenerateStep: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const { jobs, videoWorkersOnline, submitShotGenerate, updateShot, useOwnMedia, useOwnSheet } = useStudioStore();
  const shots = project.shots ?? [];
  const sheets = Object.entries(project.script_data?.sheets ?? {});
  const latest = (match: (j: JobRecord) => boolean) => (jobs[project.id] ?? []).find(match);
  const done = shots.filter((s) => s.preview_url).length;
  return (
    <div className="space-y-4">
      <RunPanel project={project} board={false} title={`镜头 ${done} / ${shots.length} 已有画面`} hint={videoWorkersOnline > 0 ? `${videoWorkersOnline} 台显卡机在线` : '现在没有显卡机在线，任务会排队，上线后自动开始。'} />
      {sheets.length > 0 && (
        <section className="surface-card space-y-3 p-5">
          <h2 className="text-[15px] font-semibold text-[var(--text)]">角色与场景</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            {sheets.map(([name, sheet]) => (
              <div key={name} className="space-y-1.5">
                <Frame src={sheet.asset_id ? `/api/v1/assets/${sheet.asset_id}/content` : null} alt={name} empty={jobText(latest((j) => j.params.sheet === name)) || '还没画'} className="aspect-[16/9] w-full rounded-lg object-cover" />
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12.5px] text-[var(--text)]" title={SHEET_NAMES[sheet.kind]}>
                    {name}
                  </span>
                  <PickFile accept="image/*" label="换图" onPick={(f) => void useOwnSheet(project.id, name, f)} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {shots.map((shot, idx) => {
          const job = latest((j) => j.params.shot_id === shot.id);
          const busy = Boolean(job && !JOB_ENDED.includes(job.state));
          const own = shot.status === 'needs_media' || shot.status === 'needs_design';
          const text = shot.locked ? '已锁定' : (busy || job?.state === 'failed') ? jobText(job) : shot.preview_url ? '已有画面' : own ? '需要你的素材' : '还没出片';
          return (
            <div key={shot.id} className="surface-card flex items-start gap-4 p-3.5">
              <Frame src={shot.preview_url} alt={shot.title} className="h-20 w-36 shrink-0 rounded-xl object-cover" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-[var(--text)]">
                    {idx + 1}. {shot.title}
                  </span>
                  <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11.5px] text-[var(--muted)]">{text}</span>
                </div>
                <p className="line-clamp-2 text-[12px] text-[var(--muted)]">{job?.state === 'failed' ? job.wait_reason : String(shot.camera.summary ?? shot.prompt)}</p>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={shot.locked || busy || own}
                    onClick={() => void submitShotGenerate(project.id, shot.id)}
                    className="flex items-center gap-1 rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-1 text-[12px] text-[var(--text)] disabled:opacity-40"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>{shot.preview_url ? '再出一版' : '出片'}</span>
                  </button>
                  <PickFile accept="video/*,image/*" label="用我的素材" onPick={(f) => void useOwnMedia(project.id, shot.id, f)} />
                  <button type="button" onClick={() => void updateShot(project.id, shot.id, { locked: !shot.locked })} className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]">
                    {shot.locked ? <Lock className="h-3 w-3 text-[var(--accent)]" /> : <Unlock className="h-3 w-3" />}
                    <span>{shot.locked ? '已锁定' : '锁定'}</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const FilmStep: React.FC<{ project: ProjectRecord; onExport: () => void }> = ({ project, onExport }) => {
  const navigate = useNavigate();
  const jobs = useStudioStore((s) => s.jobs[project.id]);
  const film = jobs?.find((j) => j.kind === 'render.final');
  const output = jobs?.find((j) => j.kind === 'render.final' && j.state === 'succeeded')?.outputs?.[0];
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="surface-card overflow-hidden p-4">
        {output ? (
          <video data-testid="film" controls src={`/api/v1/assets/${output}/content`} className="max-h-[62vh] w-full rounded-xl bg-black" />
        ) : (
          <div className="flex aspect-video w-full items-center justify-center rounded-xl bg-[var(--surface-raised)] text-[13.5px] text-[var(--muted)]">{film?.state === 'failed' ? film.wait_reason : jobText(film) || '还没有成片'}</div>
        )}
      </div>
      <div className="surface-card flex h-fit flex-col gap-3 p-6">
        <h2 className="text-[18px] font-semibold text-[var(--text)]">{output ? '成片做好了' : '成片'}</h2>
        <p className="text-[13px] leading-relaxed text-[var(--muted)]">想调整剪辑、字幕和声音，可以进专业剪辑；改完再导出一次。</p>
        <button type="button" onClick={onExport} className="btn-iris flex items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-medium">
          <Download className="h-4 w-4" />
          <span>导出</span>
        </button>
        <button type="button" onClick={() => navigate(`/projects/${project.id}/manual`)} className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[14px] text-[var(--text)] hover:border-[var(--accent)]">
          <Film className="h-4 w-4" />
          <span>进入专业剪辑</span>
        </button>
        <RunControls projectId={project.id} />
      </div>
    </div>
  );
};

/** 每一步用到哪些环节；剧情片和其他片型写稿的路子不同。 */
const kitsOf = (step: number, type: string) => {
  const drama = ['auto', 'drama'].includes(type);
  const other = drama && type !== 'auto' ? [] : ['montage'];
  return [
    [...(drama ? ['story', 'outline'] : []), ...other],
    [...(drama ? ['characters', 'art', 'script'] : []), ...other],
    [...(drama ? ['storyboard'] : []), ...other, 'tip'],
    ['image.generate', 'image.edit', 'video.generate', 'video.retake', 'audio.tts'],
    ['audio.music', 'enhance.video'],
  ][step - 1];
};

export const GuidedPage: React.FC = () => {
  const navigate = useNavigate();
  const project = useProject();
  const { workflowRuns, updateGuidedStep, updateIdea, startRun, approveRunStep, restartFromStep, setToast } = useStudioStore();
  const [idea, setIdea] = useState<Idea>(() => ideaOf(project));
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const step = Math.min(STEPS.length, Math.max(1, project.guided_step));
  const fps = fpsOf(project);
  const run = workflowRuns[project.id];
  const active = Boolean(run && !RUN_ENDED.includes(run.state));
  const stateOf = (id: string) => run?.steps.find((s) => s.step_id === id)?.state;
  const waiting = run?.steps.find((s) => s.state === 'WAITING_APPROVAL')?.step_id;
  const shots = project.shots ?? [];
  const dirty = JSON.stringify(idea) !== JSON.stringify(ideaOf(project));
  const written = stateOf('script') === 'SUCCEEDED' || shots.length > 0;
  const go = (n: number) => updateGuidedStep(project.id, n);

  /** 每一步的主按钮：文字、能不能点、点了做什么。 */
  const main: { label: string; ready: boolean; act: () => Promise<unknown> } = [
    {
      label: !written && !active ? '让 AI 写剧本' : dirty ? '按新想法重写' : '下一步',
      ready: Boolean(idea.prompt.trim()),
      act: async () => {
        const { prompt, ...settings } = idea;
        if (dirty && !(await updateIdea(project.id, prompt, settings))) return;
        if ((dirty || !written) && !(active && !dirty) && !(await startRun(project.id, { mode: 'guided', rewrite: true }))) return;
        await go(2);
      },
    },
    {
      label: '确认剧本，去排分镜',
      ready: stateOf('script') === 'SUCCEEDED' || shots.length > 0 || !run,
      act: async () => {
        const changed = Object.keys(edits).length > 0;
        if (changed) {
          await narralumeApi.editDirectorScript(project.id, edits);
          setEdits({});
        }
        if (waiting === 'storyboard') await approveRunStep(project.id);
        else if (run && (changed || shots.length === 0)) await restartFromStep(project.id, 'storyboard');
        await go(3);
      },
    },
    {
      label: '确认分镜，开始生成',
      ready: shots.length > 0 && !['RUNNING', 'QUEUED'].includes(active ? (stateOf('storyboard') ?? '') : ''),
      act: async () => {
        if (waiting === 'references') await approveRunStep(project.id);
        else if (!(active && stateOf('storyboard') === 'SUCCEEDED') && !(await startRun(project.id, { mode: 'guided', confirmed: ['references'] }))) return;
        await go(4);
      },
    },
    {
      label: '合成影片',
      ready: shots.length > 0 && shots.every((s) => s.preview_url),
      act: async () => {
        if (waiting === 'export') await approveRunStep(project.id);
        else if (run && !active) await restartFromStep(project.id, 'export');
        await go(5);
      },
    },
    { label: '进入专业剪辑', ready: true, act: async () => navigate(`/projects/${project.id}/manual`) },
  ][step - 1];

  const next = async () => {
    setBusy(true);
    try {
      await main.act();
    } catch (err) {
      setToast(err instanceof Error ? err.message : '没有成功，请再试一次');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell inWorkspace>
      <div className="mx-auto flex min-h-full max-w-[1360px] flex-col gap-5 px-6 py-5">
        <ol className="surface-card flex items-center justify-between gap-2 px-8 py-4">
          {STEPS.map((label, idx) => {
            const n = idx + 1;
            const done = n < step;
            const current = n === step;
            return (
              <React.Fragment key={label}>
                <li>
                  <button
                    type="button"
                    data-testid={`guided-step-${n}`}
                    aria-current={current ? 'step' : undefined}
                    onClick={() => void go(n)}
                    className={`flex items-center gap-2.5 whitespace-nowrap rounded-full px-4 py-1.5 text-[14px] font-medium ${
                      current ? 'bg-[var(--accent-soft)] text-[var(--text)] ring-1 ring-[var(--accent)]' : done ? 'text-[var(--text)]' : 'text-[var(--muted-dim)] hover:text-[var(--muted)]'
                    }`}
                  >
                    <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-semibold ${current ? 'bg-[var(--accent)] text-white' : done ? 'border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border border-[var(--border)] text-[var(--muted-dim)]'}`}>
                      {done ? <Check className="h-3.5 w-3.5" /> : n}
                    </span>
                    <span>{label}</span>
                  </button>
                </li>
                {n < STEPS.length && <li aria-hidden="true" className={`h-px flex-1 ${done ? 'bg-[var(--accent)]' : 'bg-[var(--border-subtle)]'}`} />}
              </React.Fragment>
            );
          })}
        </ol>

        <div data-testid="guided-kits" className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">
          <span>这一步用</span>
          {kitsOf(step, idea.production_type).map((stage) => (
            <StageKit key={stage} stage={stage} projectId={project.id} />
          ))}
        </div>

        {step === 1 && <IdeaStep idea={idea} onChange={(patch) => setIdea((cur) => ({ ...cur, ...patch }))} />}
        {step === 2 && <ScriptStep project={project} edits={edits} onEdit={(key, text) => setEdits((cur) => ({ ...cur, [key]: text }))} />}
        {step === 3 && <StoryboardStep project={project} fps={fps} />}
        {step === 4 && <GenerateStep project={project} />}
        {step === 5 && <FilmStep project={project} onExport={() => setExportOpen(true)} />}

        <div className="mt-auto flex items-center justify-between border-t border-[var(--border-subtle)] pt-4">
          <button type="button" onClick={() => (step > 1 ? void go(step - 1) : navigate('/'))} className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2 text-[13.5px] font-medium text-[var(--text)] hover:bg-[var(--surface-raised)]">
            <ArrowLeft className="h-4 w-4" />
            <span>上一步</span>
          </button>
          <div className="flex items-center gap-3">
            {step === 1 && !written && (
              <button type="button" data-testid="guided-self" onClick={() => void go(3)} className="rounded-full px-4 py-2 text-[13.5px] text-[var(--muted)] hover:text-[var(--text)]">
                我自己排镜头
              </button>
            )}
            <button type="button" data-testid="guided-next" disabled={busy || !main.ready} onClick={() => void next()} className="btn-iris flex items-center gap-2 rounded-full px-6 py-2.5 text-[14px] font-medium disabled:opacity-50">
              <span>{main.label}</span>
              {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <ArrowRight className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={project} />
      </div>
    </AppShell>
  );
};

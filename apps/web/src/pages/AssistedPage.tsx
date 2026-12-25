import React, { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, AudioLines, BookOpen, History, Images, Layers2, ListChecks, Loader2, Lock, Pencil, Play, Plus, RotateCcw, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Unlock, User, WandSparkles } from 'lucide-react';

import { Better } from '@/components/Better';
import { AppShell } from '@/components/AppShell';
import { Blind } from '@/components/Blind';
import { Compare, Differences, type Side } from '@/components/Compare';
import { Continuity } from '@/components/Continuity';
import { Director } from '@/components/Director';
import { NeedsYou, ShotLive } from '@/components/LiveStage';
import { Frame } from '@/components/Frame';
import { useProject } from '@/components/ProjectRoute';
import { RevisionList } from '@/components/RevisionList';
import { AssetTray, useDropOn } from '@/components/ShotBoard';
import { ShotPlayer } from '@/components/ShotPlayer';
import { ShotClips } from '@/components/ShotClips';
import { OutOfDate, ShotWords } from '@/components/ShotWords';
import { StageKit } from '@/components/StageKit';
import { narralumeApi } from '@/lib/api';
import { formatShortDuration, fpsOf } from '@/lib/time';
import { StudioSelect } from '@/components/StudioControls';
import { useActivity } from '@/lib/useActivity';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { DirectorTip, ProjectRecord, ShotItem, ShotTake } from '@/lib/types';

const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40';
const Spin = () => <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />;

/** 用一句话改这个镜头：导演给出改好的样子，用户点了才换。 */
const EditShot: React.FC<{ project: ProjectRecord; shot: ShotItem; onClose: () => void }> = ({ project, shot, onClose }) => {
  const { updateShot, submitShotGenerate, setToast } = useStudioStore();
  const [request, setRequest] = useState('');
  const [prompt, setPrompt] = useState(shot.prompt);
  const [references, setReferences] = useState((shot.camera.references as string[] | undefined) ?? []);
  const [tip, setTip] = useState<DirectorTip | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = async () => {
    setAsking(true);
    try {
      const res = await narralumeApi.directorTip(project.id, shot.id, request);
      setTip(res);
      setPrompt(res.change.prompt ?? shot.prompt);
      setReferences((res.change.camera?.references as string[] | undefined) ?? references);
    } catch (err) {
      setToast(err instanceof Error ? err.message : '导演没有回应');
    } finally {
      setAsking(false);
    }
  };
  const save = async (again: boolean) => {
    await updateShot(project.id, shot.id, { ...tip?.change, prompt, camera: { ...shot.camera, ...tip?.change.camera, references } });
    if (again) await submitShotGenerate(project.id, shot.id);
    onClose();
  };
  return (
    <div className="mt-3 space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3.5">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <input value={request} onChange={(e) => setRequest(e.target.value)} aria-label="想怎么改" placeholder="想怎么改？比如：换成深蓝雨衣，镜头再近一点" className={FIELD} />
        <button type="submit" disabled={asking || !request.trim()} className={`${PILL} shrink-0`}>
          {asking ? <Spin /> : <Sparkles className="h-3.5 w-3.5" />}
          <span>{asking ? '导演在改' : '让导演改'}</span>
        </button>
      </form>
      {tip && <p className="text-[12.5px] leading-relaxed text-[var(--text)]">{tip.advice}</p>}
      <ShotWords project={project} prompt={prompt} references={references} onChange={(p, r) => (setPrompt(p), setReferences(r))} />
      <ShotClips projectId={project.id} shot={shot} />
      <Better kind="video" text={prompt} shotId={shot.id} onChange={setPrompt} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => void save(false)} className={PILL}>
          只保存
        </button>
        <button type="button" onClick={() => void save(true)} className="btn-iris rounded-full px-4 py-1.5 text-[12.5px] font-medium">
          保存并重拍
        </button>
      </div>
    </div>
  );
};

const side = (t: ShotTake, label: string): Side => ({ asset: t.asset_id!, url: t.preview_url!, video: Boolean(t.mime?.startsWith('video/')), label });

/** 这个镜头出过的每一版：点一版就和在用的并着看，满意了再换。 */
const CompareTakes: React.FC<{ project: ProjectRecord; shot: ShotItem }> = ({ project, shot }) => {
  const { jobs, selectTake } = useStudioStore();
  const [look, setLook] = useState('');
  const states = (jobs[project.id] ?? []).filter((j) => j.params.shot_id === shot.id).map((j) => j.state);
  const { data } = useQuery({ queryKey: ['takes', shot.id, shot.selected_take_id, ...states], queryFn: () => narralumeApi.listTakes(project.id, shot.id) });
  const ready = data?.items.filter((t) => t.preview_url) ?? [];
  const now = ready.find((t) => t.selected);
  const other = ready.find((t) => t.id === look && !t.selected) ?? ready.find((t) => !t.selected);
  const sheets = project.script_data?.sheets ?? {};
  const names = ((shot.camera.references as string[] | undefined) ?? []).filter((n) => sheets[n]?.asset_id);
  const [base, setBase] = useState('');
  const basis = names.includes(base) ? sheets[base].asset_id! : '';
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
      <Blind key={shot.id} project={project} shot={shot} />
      {ready.length === 0 && <p className="text-[12.5px] text-[var(--muted)]">这个镜头还没有出过画面。</p>}
      {ready.length === 1 && <p className="text-[12.5px] text-[var(--muted)]">只有这一版。再出一版就能并着比。</p>}
      {now && names.length > 0 && (
        <div data-testid="against-basis" className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
            <span className="text-[var(--muted)]">和基准图比：</span>
            {names.map((n) => (
              <button key={n} type="button" aria-pressed={n === base} onClick={() => setBase(n === base ? '' : n)} className={`${PILL} aria-pressed:border-[var(--accent)]`}>
                {n}
              </button>
            ))}
          </div>
          {basis && <Compare key={`${basis}${now.id}`} left={{ asset: basis, url: `/api/v1/assets/${basis}/content`, video: false, label: `${base}的基准图` }} right={side(now, '在用的')} />}
        </div>
      )}
      {now && other && !basis && (
        <Compare key={`${now.id}${other.id}`} left={side(now, '在用的')} right={side(other, '选中的')}>
          <button type="button" data-testid="use-take" disabled={shot.locked} onClick={() => void selectTake(project.id, shot.id, other.id)} className="btn-iris rounded-full px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-50">
            换成右边这版
          </button>
        </Compare>
      )}
      {now?.job_id && other?.job_id && <Differences left={now.job_id} right={other.job_id} />}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {ready.map((t, i) => (
          <button key={t.id} type="button" aria-pressed={t === other} onClick={() => setLook(t.id)} className={`overflow-hidden rounded-xl border text-left ${t.selected || t === other ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border)]'}`}>
            <Frame src={t.preview_url} alt={`第 ${ready.length - i} 版`} className="aspect-video w-full object-cover" />
            <span className="flex items-center justify-between px-2.5 py-1.5 text-[12px] text-[var(--text)]">
              <span className="min-w-0 truncate">
                {t.own_media ? '我的素材' : `第 ${ready.length - i} 版`}
                {t.made_with && <span className="ml-1.5 text-[var(--muted)]">{t.made_with}</span>}
              </span>
              {t.selected && <span className="text-[var(--accent)]">在用</span>}
            </span>
            {t.checks.length > 0 && (
              <span title={t.checks.map((c) => `${c.name}：${c.value !== undefined ? c.value : c.ok ? '没有问题' : c.detail || '有问题'}`).join('\n')} className="block truncate px-2.5 pb-2 text-[12px] text-[var(--muted)]">
                {t.passed ? '检查过了' : t.checks.filter((c) => !c.ok).map((c) => c.name).join('、')}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};

const Characters: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const queryKey = ['characters', project.id, project.current_revision];
  const { data } = useQuery({ queryKey, queryFn: () => narralumeApi.listCharacters(project.id) });
  const save = async (e: React.FormEvent<HTMLFormElement>, id?: string) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const body = { name: String(f.get('name')).trim(), appearance: String(f.get('appearance')), costume: String(f.get('costume')) };
    if (!body.name) return;
    try {
      await (id ? narralumeApi.updateCharacter(id, body) : narralumeApi.createCharacter({ ...body, project_id: project.id, role: '' }));
      if (!id) form.reset();
      await cache.invalidateQueries({ queryKey });
      setToast('角色已保存');
    } catch (err) {
      setToast(`角色没有保存：${(err as Error).message}`);
    }
  };
  const rows = [...(data?.items ?? []), null];
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
      <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">导演写镜头时会照着这里的人物来，前后保持一个样子。</p>
      {rows.map((c) => (
        <form key={c ? String(c.id) : 'new'} onSubmit={(e) => void save(e, c ? String(c.id) : undefined)} className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <div className="flex gap-2">
            <input name="name" defaultValue={String(c?.name ?? '')} aria-label="名字" placeholder="新角色的名字" className={FIELD} />
            <button type="submit" className={`${PILL} shrink-0`}>
              {c ? '保存' : '添加'}
            </button>
          </div>
          <textarea name="appearance" rows={c ? 3 : 1} defaultValue={String(c?.appearance ?? '')} aria-label="长相" placeholder="长相、年龄、气质" className={FIELD} />
          <input name="costume" defaultValue={String(c?.costume ?? '')} aria-label="服装" placeholder="服装" className={FIELD} />
        </form>
      ))}
    </div>
  );
};

const TABS = [
  { id: 'chat', label: 'AI 导演', icon: Sparkles },
  { id: 'people', label: '角色', icon: BookOpen },
  { id: 'match', label: '前后', icon: ListChecks },
  { id: 'assets', label: '素材', icon: Images },
  { id: 'history', label: '版本', icon: History },
] as const;

export const AssistedPage: React.FC = () => {
  const project = useProject();
  const { addShot, updateShot, submitShotGenerate, putAssetOnShot, useOwnMedia, setTouching, jobs } = useStudioStore();
  const platform = usePlatformOptions().data;
  const [params] = useSearchParams();
  const [shotId, setShotId] = useState(params.get('shot') ?? '');
  const stage = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('chat');
  const [drawer, setDrawer] = useState<'edit' | 'takes' | null>(null);
  const [rolling, setRolling] = useState(false);
  const activity = useActivity(project.id);
  const shots = project.shots ?? [];
  const fps = fpsOf(project);
  const at = Math.max(0, shots.findIndex((s) => s.id === shotId));
  const shot = shots[at];
  const job = jobs[project.id]?.find((j) => j.params.shot_id === shot?.id && !JOB_ENDED.includes(j.state));
  const total = shots.reduce((n, s) => n + s.duration_frames, 0);
  const over = useDropOn(stage, shot && !shot.locked ? { onAsset: (id) => void putAssetOnShot(project.id, shot.id, id), onFiles: (f) => f[0] && void useOwnMedia(project.id, shot.id, f[0]) } : {});
  const go = (i: number) => {
    const next = shots[Math.min(shots.length - 1, Math.max(0, i))];
    if (next) setShotId(next.id);
  };
  const strip = (s: ShotItem, i: number, className: string, time: boolean) => (
    <button key={s.id} type="button" aria-label={`第 ${i + 1} 个镜头，${s.title}`} aria-current={i === at} onClick={() => setShotId(s.id)} className={`relative shrink-0 overflow-hidden rounded-lg border ${className} ${i === at ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]' : 'border-[var(--border-subtle)]'}`}>
      <Frame src={s.preview_url} alt={s.title} empty="" className="h-full w-full object-cover" />
      <span className="timecode absolute bottom-1 left-1.5 rounded bg-black/55 px-1.5 text-[11px] text-white">
        {String(i + 1).padStart(2, '0')}
        {time && <span className="ml-2">{formatShortDuration(s.duration_frames, fps)}</span>}
      </span>
    </button>
  );

  return (
    <AppShell inWorkspace>
      <div className="mx-auto flex h-full min-h-[620px] max-w-[1440px] flex-col gap-3.5 px-6 py-4">
        <div>
          <h1 className="text-[22px] font-semibold text-[var(--text)]">AI 导演，对话式创作</h1>
          <p className="mt-0.5 text-[13px] text-[var(--muted)]">基于项目《{project.title}》，与 AI 导演协作，延续故事并生成下一镜头。</p>
        </div>

        <NeedsYou project={project} items={activity?.attention ?? []} />
        <OutOfDate project={project} />

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[136px_minmax(0,1fr)_386px]">
          <aside className="surface-card flex min-h-0 flex-col gap-2.5 overflow-y-auto p-3">
            <h2 className="text-[13px] font-medium text-[var(--text)]">镜头列表</h2>
            {shots.map((s, i) => strip(s, i, 'aspect-video w-full', false))}
            <button type="button" onClick={() => void addShot(project.id)} className={`${PILL} justify-center`}>
              <Plus className="h-3.5 w-3.5" />
              <span>新增镜头</span>
            </button>
          </aside>

          <section className="surface-card flex min-h-0 flex-col overflow-y-auto p-3">
            {shot && drawer === 'takes' && <CompareTakes project={project} shot={shot} />}
            <div ref={stage} data-testid="ai-stage" className={`relative flex min-h-[260px] flex-1 rounded-xl ${over ? 'ring-2 ring-[var(--accent)]' : ''} ${drawer === 'takes' ? 'hidden' : ''}`}>
            <ShotPlayer
              shot={shot}
              autoPlay={rolling}
              onEnded={() => (rolling && at < shots.length - 1 ? go(at + 1) : setRolling(false))}
              empty={shot ? (job ? (job.state === 'WAITING_DEVICE' ? '已排队，等显卡机上线' : '正在出片') : '这个镜头还没有画面') : '还没有镜头，跟导演说说想拍什么'}
              className="min-h-[260px] w-full flex-1 rounded-xl"
            />
            <ShotLive item={activity?.items.find((i) => i.shot_id === shot?.id)} />
            </div>
            {shot && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-semibold text-[var(--text)]">{shot.title}</div>
                  <p className="line-clamp-1 max-w-[520px] text-[12px] text-[var(--muted)]">{String(shot.camera.summary ?? shot.prompt)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <StageKit stage="video.generate" projectId={project.id} />
                  <button type="button" data-testid="ai-quick-edit-btn" aria-expanded={drawer === 'edit'} disabled={shot.locked} onClick={() => setDrawer(drawer === 'edit' ? null : 'edit')} className={PILL}>
                    <Pencil className="h-3.5 w-3.5" />
                    <span>改这个镜头</span>
                  </button>
                  {shot.preview_url && !shot.locked && (
                    <button type="button" data-testid="ai-touchup" title="变清楚、补帧、擦掉东西、换人演、去停顿、转文字" onClick={() => setTouching({ title: shot.title, assets: [{ id: shot.preview_url!.split('/').at(-2)!, mime: shot.preview_mime ?? 'image/png' }], projectId: project.id, shotId: shot.id })} className={PILL}>
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>处理画面</span>
                    </button>
                  )}
                  <Link to={`/projects/${project.id}/sound`} data-testid="ai-sound" title="对白配音、音效、配乐" className={PILL}>
                    <AudioLines className="h-3.5 w-3.5" />
                    <span>配声音</span>
                  </Link>
                  {shot.preview_url && !shot.locked && (
                    <Link to={`/projects/${project.id}/canvas?shot=${shot.id}`} data-testid="ai-retouch" title="抠掉、替换、重画一块，换背景、调光、变速、去字幕" className={PILL}>
                      <WandSparkles className="h-3.5 w-3.5" />
                      <span>到画布上改</span>
                    </Link>
                  )}
                  <button type="button" data-testid="ai-takes-compare-btn" aria-expanded={drawer === 'takes'} onClick={() => setDrawer(drawer === 'takes' ? null : 'takes')} className={PILL}>
                    <Layers2 className="h-3.5 w-3.5" />
                    <span>对比各版</span>
                  </button>
                  {platform && !shot.locked && (
                    <StudioSelect
                      ariaLabel="这个镜头的清晰度"
                      testId="shot-size"
                      value={String(shot.camera.size ?? platform.shot_size_unset.id)}
                      onValueChange={(size) => void updateShot(project.id, shot.id, { camera: { ...shot.camera, size: size === platform.shot_size_unset.id ? undefined : size } })}
                      options={[platform.shot_size_unset, ...platform.shot_sizes].map((x) => ({ value: x.id, label: x.name }))}
                    />
                  )}
                  <button type="button" aria-pressed={shot.locked} onClick={() => void updateShot(project.id, shot.id, { locked: !shot.locked })} className={PILL}>
                    {shot.locked ? <Lock className="h-3.5 w-3.5 text-[var(--accent)]" /> : <Unlock className="h-3.5 w-3.5" />}
                    <span>{shot.locked ? '已锁定' : '锁定'}</span>
                  </button>
                </div>
              </div>
            )}
            {shot && drawer === 'edit' && <EditShot key={shot.id} project={project} shot={shot} onClose={() => setDrawer(null)} />}
          </section>

          <aside className="surface-card flex min-h-0 flex-col overflow-hidden p-4">
            <div role="tablist" className="mb-3 flex gap-1 rounded-xl bg-[var(--bg)] p-1 text-[13px]">
              {TABS.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" role="tab" data-testid={`ai-right-tab-${id}`} aria-selected={tab === id} onClick={() => setTab(id)} className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium ${tab === id ? 'bg-[var(--accent-soft)] text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}>
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            {tab === 'chat' && <Director project={project} shot={shot} fps={fps} writing={activity?.writing ?? null} />}
            {tab === 'people' && <Characters project={project} />}
            {tab === 'match' && <Continuity project={project} />}
            {tab === 'assets' && (
              <>
                <p className="mb-3 text-[12.5px] text-[var(--muted)]">拖到中间的画面上，这个镜头就用它。</p>
                <AssetTray projectId={project.id} className="flex-1" />
              </>
            )}
            {tab === 'history' && (
              <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                <RevisionList project={project} />
              </div>
            )}
          </aside>
        </div>

        <div className="surface-card flex flex-wrap items-center gap-4 px-5 py-3">
          <div className="flex items-center gap-3">
            <button type="button" data-testid="ai-play-btn" aria-label="从这里连着看" disabled={!shot} onClick={() => setRolling(!rolling)} className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40">
              <Play className={`h-4 w-4 ${rolling ? 'text-[var(--accent)]' : ''}`} />
            </button>
            <button type="button" aria-label="上一个镜头" onClick={() => go(at - 1)} className="text-[var(--muted)] hover:text-[var(--text)]">
              <SkipBack className="h-4 w-4" />
            </button>
            <button type="button" aria-label="下一个镜头" onClick={() => go(at + 1)} className="text-[var(--muted)] hover:text-[var(--text)]">
              <SkipForward className="h-4 w-4" />
            </button>
            <span data-testid="ai-total" className="timecode text-[12.5px] text-[var(--muted)]">共 {formatShortDuration(total, fps)}</span>
          </div>
          <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-x-auto p-1">{shots.map((s, i) => strip(s, i, 'h-[60px] w-[112px]', true))}</div>
          <button type="button" data-testid="ai-generate" disabled={!shot || shot.locked || Boolean(job)} onClick={() => shot && void submitShotGenerate(project.id, shot.id)} className="btn-iris flex shrink-0 items-center gap-2 rounded-full px-5 py-2.5 text-[13.5px] font-medium disabled:opacity-50">
            <Sparkles className="h-4 w-4" />
            <span>{job ? '正在出片' : '生成当前镜头'}</span>
          </button>
        </div>
      </div>
    </AppShell>
  );
};

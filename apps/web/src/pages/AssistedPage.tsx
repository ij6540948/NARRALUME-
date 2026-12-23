import React, { useEffect, useRef, useState } from 'react';
import { ImgComparisonSlider } from '@img-comparison-slider/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, BookOpen, History, Images, Layers2, Loader2, Lock, Pencil, Play, Plus, RotateCcw, SkipBack, SkipForward, Sparkles, Unlock, User, WandSparkles } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { FlowingNMark } from '@/components/BrandLogo';
import { NeedsYou, ShotLive } from '@/components/LiveStage';
import { Frame } from '@/components/Frame';
import { useProject } from '@/components/ProjectRoute';
import { RevisionList } from '@/components/RevisionList';
import { AssetTray, useDropOn } from '@/components/ShotBoard';
import { ShotPlayer } from '@/components/ShotPlayer';
import { StageKit } from '@/components/StageKit';
import { narralumeApi } from '@/lib/api';
import { formatShortDuration, fpsOf } from '@/lib/time';
import { useActivity } from '@/lib/useActivity';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { DirectorProposal, DirectorTip, LiveWriting, ProjectRecord, ShotItem, ShotTake } from '@/lib/types';

const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40';
const Spin = () => <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />;

/** 用一句话改这个镜头：导演给出改好的样子，用户点了才换。 */
const EditShot: React.FC<{ project: ProjectRecord; shot: ShotItem; onClose: () => void }> = ({ project, shot, onClose }) => {
  const { updateShot, submitShotGenerate, setToast } = useStudioStore();
  const [request, setRequest] = useState('');
  const [prompt, setPrompt] = useState(shot.prompt);
  const [tip, setTip] = useState<DirectorTip | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = async () => {
    setAsking(true);
    try {
      const res = await narralumeApi.directorTip(project.id, shot.id, request);
      setTip(res);
      setPrompt(res.change.prompt ?? shot.prompt);
    } catch (err) {
      setToast(err instanceof Error ? err.message : '导演没有回应');
    } finally {
      setAsking(false);
    }
  };
  const save = async (again: boolean) => {
    await updateShot(project.id, shot.id, { ...tip?.change, prompt });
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
      <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="画面描述" className={FIELD} />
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

/** 滑杆两边各放一版：图片直接比，视频两边同时放、对着同一刻。 */
const Compare: React.FC<{ now: ShotTake; other: ShotTake; children: React.ReactNode }> = ({ now, other, children }) => {
  const left = useRef<HTMLVideoElement>(null);
  const right = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const sync = () => {
    if (left.current && right.current && Math.abs(left.current.currentTime - right.current.currentTime) > 0.08) right.current.currentTime = left.current.currentTime;
  };
  const toggle = () => {
    for (const v of [left.current, right.current]) if (v) void (playing ? v.pause() : v.play());
    setPlaying(!playing);
  };
  const side = (t: ShotTake, slot: string, ref: React.RefObject<HTMLVideoElement | null>) =>
    t.mime?.startsWith('video/') ? <video ref={ref} slot={slot} src={t.preview_url!} muted loop playsInline onTimeUpdate={sync} className="block aspect-video w-full bg-black object-contain" /> : <img slot={slot} src={t.preview_url!} alt="" className="block aspect-video w-full bg-black object-contain" />;
  const moving = [now, other].some((t) => t.mime?.startsWith('video/'));
  return (
    <div data-testid="compare" className="space-y-2">
      <ImgComparisonSlider className="mx-auto block w-full max-w-[calc((100vh-470px)*16/9)] overflow-hidden rounded-xl outline-none">
        {side(now, 'first', left)}
        {side(other, 'second', right)}
      </ImgComparisonSlider>
      <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
        <span>左边：在用的</span>
        <span className="flex gap-2">
          {moving && (
            <button type="button" onClick={toggle} className={PILL}>
              {playing ? '停' : '两边一起放'}
            </button>
          )}
          {children}
        </span>
        <span>右边：选中的</span>
      </div>
    </div>
  );
};

/** 这个镜头出过的每一版：点一版就和在用的并着看，满意了再换。 */
const CompareTakes: React.FC<{ project: ProjectRecord; shot: ShotItem }> = ({ project, shot }) => {
  const { jobs, selectTake } = useStudioStore();
  const [look, setLook] = useState('');
  const states = (jobs[project.id] ?? []).filter((j) => j.params.shot_id === shot.id).map((j) => j.state);
  const { data } = useQuery({ queryKey: ['takes', shot.id, shot.selected_take_id, ...states], queryFn: () => narralumeApi.listTakes(project.id, shot.id) });
  const ready = data?.items.filter((t) => t.preview_url) ?? [];
  const now = ready.find((t) => t.selected);
  const other = ready.find((t) => t.id === look && !t.selected) ?? ready.find((t) => !t.selected);
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
      {ready.length === 0 && <p className="text-[12.5px] text-[var(--muted)]">这个镜头还没有出过画面。</p>}
      {ready.length === 1 && <p className="text-[12.5px] text-[var(--muted)]">只有这一版。再出一版就能并着比。</p>}
      {now && other && (
        <Compare key={`${now.id}${other.id}`} now={now} other={other}>
          <button type="button" data-testid="use-take" disabled={shot.locked} onClick={() => void selectTake(project.id, shot.id, other.id)} className="btn-iris rounded-full px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-50">
            换成右边这版
          </button>
        </Compare>
      )}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {ready.map((t, i) => (
          <button key={t.id} type="button" aria-pressed={t === other} onClick={() => setLook(t.id)} className={`overflow-hidden rounded-xl border text-left ${t.selected || t === other ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border)]'}`}>
            <Frame src={t.preview_url} alt={`第 ${ready.length - i} 版`} className="aspect-video w-full object-cover" />
            <span className="flex items-center justify-between px-2.5 py-1.5 text-[12px] text-[var(--text)]">
              {t.own_media ? '我的素材' : `第 ${ready.length - i} 版`}
              {t.selected && <span className="text-[var(--accent)]">在用</span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

const Proposal: React.FC<{ project: ProjectRecord; planId: string; proposal: DirectorProposal; index: number; fps: number; active: boolean; onPick: () => void }> = ({ project, planId, proposal, index, fps, active, onPick }) => {
  const { jobs, sketchProposal } = useStudioStore();
  const key = `${planId}:${proposal.option_id}`;
  const job = jobs[project.id]?.find((j) => j.params.proposal === key);
  const drawing = Boolean(job && !JOB_ENDED.includes(job.state));
  const sketch = job?.outputs?.[0];
  return (
    <div className={`rounded-xl border p-2.5 ${active ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)]/50'}`}>
      <button type="button" aria-pressed={active} onClick={onPick} className="flex w-full items-start gap-3 text-left">
        <Frame src={sketch ? `/api/v1/assets/${sketch}/content` : null} alt={proposal.title} empty={drawing ? (job?.state === 'WAITING_DEVICE' ? '等显卡机' : '正在画') : '没画草图'} className="aspect-video w-28 shrink-0 rounded-lg object-cover" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[13.5px] font-semibold text-[var(--text)]">
              方案{'一二三四五'[index]}&ensp;{proposal.title}
            </span>
            <span className="timecode shrink-0 text-[11.5px] text-[var(--muted)]">{formatShortDuration(proposal.duration_frames, fps)}</span>
          </span>
          <span className="mt-1 block text-[12px] leading-relaxed text-[var(--muted)]">{proposal.description}</span>
        </span>
      </button>
      {active && !sketch && !drawing && (
        <button type="button" onClick={() => void sketchProposal(project.id, key, proposal.description)} className="mt-2 text-[12px] text-[var(--accent)] underline underline-offset-2">
          先画张草图看看
        </button>
      )}
    </div>
  );
};

const Director: React.FC<{ project: ProjectRecord; shot?: ShotItem; fps: number; writing: LiveWriting | null }> = ({ project, shot, fps, writing }) => {
  const { directorMessages, directorBusy, loadDirector, sendDirectorPrompt, applyDirectorProposal } = useStudioStore();
  const [text, setText] = useState('');
  const [picked, setPicked] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const messages = directorMessages[project.id] ?? [];
  const busy = Boolean(directorBusy[project.id]);
  const latest = [...messages].reverse().find((m) => m.proposals?.length);
  const lastAsk = [...messages].reverse().find((m) => m.role === 'user')?.text;
  const choice = latest?.proposals?.find((p) => p.option_id === picked) ?? latest?.proposals?.[0];

  useEffect(() => void loadDirector(project.id), [project.id, loadDirector]);
  useEffect(() => void endRef.current?.scrollIntoView({ block: 'nearest' }), [messages.length, busy, writing?.count]);

  const send = (message: string) => {
    setText('');
    void sendDirectorPrompt(project.id, message, shot?.id);
  };
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
        {messages.length === 0 && !busy && <p className="py-6 text-center text-[13px] leading-relaxed text-[var(--muted)]">告诉导演接下来想拍什么，它会按前后镜头给你两个方案。</p>}
        {messages.map((m, i) => (
          <div key={i} className="space-y-2.5">
            <div className={`flex items-start gap-2.5 ${m.role === 'user' ? 'flex-row-reverse' : ''}`}>
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)]">{m.role === 'user' ? <User className="h-3.5 w-3.5" /> : <FlowingNMark size={15} />}</span>
              <p className={`whitespace-pre-wrap rounded-xl px-3 py-2 text-[13px] leading-relaxed text-[var(--text)] ${m.role === 'user' ? 'bg-[var(--accent-soft)]' : 'bg-[var(--surface-raised)]'}`}>{m.text}</p>
            </div>
            {m === latest &&
              m.proposals?.map((p, n) => <Proposal key={p.option_id} project={project} planId={m.plan_id ?? ''} proposal={p} index={n} fps={fps} active={p === choice} onPick={() => setPicked(p.option_id)} />)}
          </div>
        ))}
        {busy && (
          <div role="status" className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)]">
              <FlowingNMark size={15} />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5 rounded-xl bg-[var(--surface-raised)] px-3 py-2 text-[13px] leading-relaxed text-[var(--text)]">
              {writing?.lines.map((line, i) => <p key={i}>{line}</p>)}
              <p className="flex items-center gap-2 text-[var(--muted)]">
                <Spin /> {writing?.count ? '还在往下写' : '导演正在看你的片子'}
              </p>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>
      {latest && choice && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" data-testid="ai-apply-proposal-btn" disabled={busy} onClick={() => void applyDirectorProposal(project.id, latest.plan_id, choice.option_id)} className="btn-iris rounded-full py-2 text-[13px] font-medium disabled:opacity-50">
            采用方案
          </button>
          <button type="button" disabled={busy || !lastAsk} onClick={() => send(`这两个都不合适，换两个不一样的。${lastAsk}`)} className={`${PILL} justify-center py-2`}>
            <RotateCcw className="h-3.5 w-3.5" />
            <span>再试一次</span>
          </button>
        </div>
      )}
      <div className="mt-3 flex">
        <StageKit stage="assist" projectId={project.id} name="导演" />
      </div>
      <form
        className="mt-2 flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)]/60 py-1.5 pl-4 pr-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) send(text);
        }}
      >
        <input data-testid="ai-chat-input" value={text} onChange={(e) => setText(e.target.value)} aria-label="告诉导演" placeholder="告诉我你想怎样修改…" className="min-w-0 flex-1 bg-transparent text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
        <button type="submit" disabled={busy || !text.trim()} aria-label="发送" className="btn-iris flex h-8 w-8 items-center justify-center rounded-full disabled:opacity-50">
          <ArrowRight className="h-4 w-4" />
        </button>
      </form>
    </>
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
  { id: 'assets', label: '素材', icon: Images },
  { id: 'history', label: '版本', icon: History },
] as const;

export const AssistedPage: React.FC = () => {
  const project = useProject();
  const { addShot, updateShot, submitShotGenerate, putAssetOnShot, useOwnMedia, jobs } = useStudioStore();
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
            <div ref={stage} data-testid="ai-stage" className={`relative flex min-h-0 flex-1 rounded-xl ${over ? 'ring-2 ring-[var(--accent)]' : ''} ${drawer === 'takes' ? 'hidden' : ''}`}>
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
                    <Link to={`/projects/${project.id}/canvas?shot=${shot.id}`} data-testid="ai-retouch" title="抠掉、替换、重画一块，换背景、调光、变速、去字幕" className={PILL}>
                      <WandSparkles className="h-3.5 w-3.5" />
                      <span>修改画面</span>
                    </Link>
                  )}
                  <button type="button" data-testid="ai-takes-compare-btn" aria-expanded={drawer === 'takes'} onClick={() => setDrawer(drawer === 'takes' ? null : 'takes')} className={PILL}>
                    <Layers2 className="h-3.5 w-3.5" />
                    <span>对比各版</span>
                  </button>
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

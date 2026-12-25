import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ExternalLink, ListChecks, Lock, LockOpen, MessageSquareShare, Plus, RotateCcw, ScanSearch, ShieldAlert, Sparkles, Square, Undo2, WandSparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { AskElsewhere } from '@/components/HandoffDialog';
import { NowWriting } from '@/components/LiveStage';
import { PlainHint } from '@/components/PlainHint';
import { StageKit } from '@/components/StageKit';
import { StudioSelect } from '@/components/StudioControls';
import { Mic } from '@/components/Voice';
import { AdaptationBlueprintView, getOriginalityTrafficLight } from '@/components/viral/AdaptationBlueprintView';
import { ApiError, narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import { useWriting } from '@/lib/useActivity';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { AdaptRecipePayload, BatchCost, Recipe, ReferenceVideo, Variant, VariantDraft, ViralOptions } from '@/lib/types';
import { Breakdown } from './Breakdown';
import { OldDrafts } from './OldDrafts';
import { growth, type StudioSeed } from './Radar';
import { RecipeBoard } from './Recipe';
import { Script } from './Script';
import { Amount, Choice, compact, Option, PILL, PRIMARY, Ring, Spin } from './ui';

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
const youtubeId = (url?: string | null) => url?.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1];
const DEF_KEEP = ['钩子节奏', '情绪曲线', '反转时机', '悬念兑现'].map((x) => ({ id: x, name: x }));
const DEF_REINVENT = ['时代世界观', '行业赌注', '人物动机与关系网', '反转因果', '台词风格'].map((x) => ({ id: x, name: x }));
const DEF_ROLES = [
  { id: 'hook_rhythm', name: '借钩子节奏' },
  { id: 'character_conflict', name: '借人物冲突' },
  { id: 'visual_mood', name: '借视觉氛围' },
];
const normChips = (raw: ViralOptions['keep_locks'], fb: Array<{ id: string; name: string }>) =>
  raw?.length ? raw.map((x) => (typeof x === 'string' ? { id: x, name: x } : { id: x.id, name: x.name })) : fb;

/** 还没拆完时：能先看原片，同时看得到取片、拆解走到哪。 */
const Waiting: React.FC<{ item?: ReferenceVideo; url?: string; title: string; onRetry: () => void; onStop: () => void }> = ({ item, url, title, onRetry, onStop }) => {
  const id = youtubeId(url ?? item?.url);
  const job = item?.job;
  const stuck = job && ['failed', 'cancelled'].includes(job.state);
  return (
    <div className="space-y-4">
      {id ? (
        <iframe title={title} src={`https://www.youtube-nocookie.com/embed/${id}`} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen className="aspect-video w-full rounded-2xl border-0 bg-black" />
      ) : item?.asset_id ? (
        <video controls src={`/api/v1/assets/${item.asset_id}/content`} className="aspect-video w-full rounded-2xl bg-black" />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center rounded-2xl bg-[var(--surface-raised)] text-[13.5px] text-[var(--muted)]">取回来就能在这里看</div>
      )}
      {job && !item.ready && (
        <div role="status" className="flex items-center gap-4 rounded-2xl bg-[var(--surface)] px-5 py-4">
          {!stuck && <Ring value={job.progress === null ? null : Math.round(job.progress * 100)} label="进度" />}
          <div className="min-w-0 flex-1 text-[13.5px] text-[var(--text)]">
            <p className="font-medium">{stuck ? (job.state === 'cancelled' ? '已经停下' : '没有拆成') : job.kind === 'media.ingest' ? '正在把片子取回来' : '正在一个镜头一个镜头地拆'}</p>
            <p className="mt-0.5 line-clamp-2 break-words text-[12.5px] text-[var(--muted)]">{stuck ? job.detail : job.state === 'WAITING_DEVICE' ? '等能做这件事的电脑上线，上线后自动开始' : job.kind === 'media.ingest' ? '取回来以后自动开始拆' : '镜头、台词、字幕、音乐都会拆出来。右边可以先写你想拍什么'}</p>
          </div>
          <button type="button" onClick={stuck ? onRetry : onStop} className={PILL}>
            {stuck ? <RotateCcw className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
            {stuck ? '再试一次' : '停下'}
          </button>
        </div>
      )}
    </div>
  );
};

/** 审稿人对这一版的意见：先看总分和最弱的一处，想细看再展开。 */
const Verdict: React.FC<{ variant: Variant; picked: string; busy: boolean; onImprove: () => void }> = ({ variant, picked, busy, onImprove }) => {
  const j = variant.judge!;
  return (
    <div data-testid="verdict" className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3 text-[13px] leading-[1.55] text-[var(--text)]">
      <p className="flex items-baseline gap-2.5">
        <strong className="metric-num text-[19px] font-semibold">{j.total}</strong>
        <span className="text-[12.5px] text-[var(--muted)]">满分 5 分{picked && `。审稿人会先拍这个：${picked}`}</span>
      </p>
      <p>
        <span className="text-[var(--muted)]">最弱的地方：</span>
        {j.weakest}
      </p>
      <p>
        <span className="text-[var(--muted)]">怎么改：</span>
        {j.fix}
      </p>
      {j.close && (
        <p className="text-[var(--warning)]">和参考片撞了：{j.close}</p>
      )}
      <details className="studio-disclosure">
        <summary>每一项的分数</summary>
        <div className="border-t border-[var(--border-subtle)] px-3.5 pb-3 pt-2">
          <table className="w-full text-left text-[12.5px]">
            <tbody>
              {j.scores.map((s) => (
                <tr key={s.item} className="border-t border-[var(--border-subtle)] first:border-t-0 align-baseline">
                  <th scope="row" className="w-[34%] py-1.5 pr-3 font-normal text-[var(--muted)]">{s.item}</th>
                  <td className={`metric-num w-8 py-1.5 font-semibold ${s.score < 3 ? 'text-[var(--warning)]' : ''}`}>{s.score}</td>
                  <td className="py-1.5">{s.why}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-[12.5px]"><span className="text-[var(--muted)]">最值得留的：</span>{j.best}</p>
        </div>
      </details>
      <button type="button" data-testid="improve" disabled={busy} onClick={onImprove} className={PILL}>
        <WandSparkles className="h-3.5 w-3.5" aria-hidden="true" />
        照这个意见改
      </button>
    </div>
  );
};

type Draft = { id: string; summary: string; variants: Variant[]; chosen: string[]; pick?: string | null; pickWhy?: string };
type DraftContent = { alternatives: Variant[]; script: { summary?: string; pick?: string | null; pick_why?: string } };

/** 同款工作室：左边看懂它，右边写你的。拆解没完也能先写要求，拆完自动接着写方案。 */
export const MakeStudio: React.FC<{ seed: StudioSeed; options: ViralOptions; onClose: () => void; onStarted: () => void }> = ({ seed, options, onClose, onStarted }) => {
  const { t } = useTranslation();
  const { setToast, bootstrap } = useStudioStore();
  const cache = useQueryClient();
  const platformOpts = usePlatformOptions().data;
  const aspects = platformOpts?.aspects ?? [];
  const [ids, setIds] = useState(seed.references);
  const [shown, setShown] = useState(seed.references[0] ?? '');
  const [request, setRequest] = useState(seed.idea ?? '');
  const [mode, setMode] = useState(seed.references.length > 1 ? 'multi_reference' : options.modes[0].id);
  const [market, setMarket] = useState(options.markets[0].id);
  const [aspect, setAspect] = useState(options.start.aspect);
  const [seconds, setSeconds] = useState(options.start.seconds);
  const [quantity, setQuantity] = useState(options.start.quantity);
  const [vary, setVary] = useState<string[]>([options.vary[0].id]);
  const keepOpts = useMemo(() => normChips(options.keep_lock_options ?? options.keep_locks, DEF_KEEP), [options.keep_lock_options, options.keep_locks]);
  const reinventOpts = useMemo(() => normChips(options.reinvent_target_options ?? options.reinvent_targets, DEF_REINVENT), [options.reinvent_target_options, options.reinvent_targets]);
  const roleOpts = useMemo(() => normChips(options.multi_ref_role_options ?? options.multi_ref_roles, DEF_ROLES), [options.multi_ref_role_options, options.multi_ref_roles]);
  const genreOpts = useMemo(
    () => [{ value: '__auto__', label: '跟随创意自动定题材' }, ...(options.adaptation_genres ?? []).map((g) => (typeof g === 'string' ? { value: g, label: g } : { value: g.id, label: g.name }))],
    [options.adaptation_genres],
  );
  const [targetGenre, setTargetGenre] = useState('__auto__');
  const [keepLocks, setKeepLocks] = useState<string[]>(() => keepOpts.map((x) => x.id));
  const [reinventTargets, setReinventTargets] = useState<string[]>(() => reinventOpts.map((x) => x.id));
  const [multiRefRoles, setMultiRefRoles] = useState<Record<string, string>>({});
  const [reskinBlock, setReskinBlock] = useState<{ message: string; variantId?: string; directives: string } | null>(null);
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [showRecipe, setShowRecipe] = useState(false);
  const [stage, setStage] = useState<'idle' | 'queued' | 'studying' | 'blending' | 'writing' | 'judging' | 'checking' | 'improving' | 'scripting' | 'starting'>('idle');
  const [elsewhere, setElsewhere] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const now = useRef<Draft | null>(null); // 几批连着写时，随时拿得到眼前这份
  const revision = useRef(1);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const dirty = useRef(false);
  const goal = useRef<'write' | 'recipe' | 'more'>('write');
  const [reading, setReading] = useState('');
  const [plan, setPlan] = useState<{ id: string; revision: number; cost: BatchCost } | null>(null);
  const [script, setScript] = useState<{ draft: string; prompt: string } | null>(null);
  const writing = useWriting(stage === 'studying' ? reading : ['blending', 'writing', 'judging', 'checking', 'improving', 'scripting'].includes(stage) ? (recipe?.recipe_id ?? '') : '');
  const all = useQuery({
    queryKey: ['references'],
    queryFn: narralumeApi.listReferences,
    refetchInterval: (q) => (q.state.data?.items.some((r) => r.job && !JOB_ENDED.includes(r.job.state)) ? 2000 : false),
  }).data?.items;
  const refs = ids.map((id) => all?.find((r) => r.id === id)).filter((r): r is ReferenceVideo => Boolean(r));
  const current = refs.find((r) => r.id === shown) ?? refs[0];
  const ready = refs.length === ids.length && refs.every((r) => r.ready);
  const candidate = seed.candidate;
  const watching = Boolean(candidate || ids.length);
  const title = current?.title ?? candidate?.title ?? '写一条新的';
  const place = options.markets.find((m) => m.id === market)!;
  const before = useQuery({ queryKey: ['drafts', ids], queryFn: () => narralumeApi.listDrafts(ids), enabled: !(candidate && !ids.length) }).data?.items ?? [];
  const allAuthorizedRemake = refs.length > 0 && refs.every((r) => r.permission === 'owned' || r.permission === 'licensed');
  const needsOriginalityGate = ids.length > 0 && !allAuthorizedRemake;
  const brief: AdaptRecipePayload = {
    request, target_market: place.name, language: place.language, aspect, seconds, quantity, vary, mode,
    ...(watching && targetGenre !== '__auto__' ? { target_genre: targetGenre } : {}),
    ...(watching ? { keep_locks: keepLocks, reinvent_targets: reinventTargets } : {}),
    ...(ids.length > 1 ? { multi_ref_roles: multiRefRoles } : {}),
  };

  const fail = (err: unknown) => { setStage('idle'); setToast(sanitizeVisibleText((err as Error).message)); };
  const reload = () => cache.invalidateQueries({ queryKey: ['references'] });
  /** 需要的参考片还没拆就先拆上。 */
  const prepare = async (): Promise<string[]> => {
    if (ids.length || !candidate) return ids;
    const id = await narralumeApi.addReference(
      { url: candidate.provenance.source_receipt, title: candidate.title, summary: candidate.provenance.text || candidate.provenance.story || candidate.category || undefined, tags: [candidate.platform, candidate.category].filter(Boolean) },
      'public_reference_abstract_only',
    );
    setIds([id]);
    setShown(id);
    await reload();
    return [id];
  };
  const put = (next: Draft | null) => {
    now.current = next;
    setDraft(next);
  };
  /** 主控交回来的稿子摆上来。等的时候用户手改过的那几个，以用户的为准，再存一次。 */
  const show = async (alternatives: Variant[], more: Partial<Draft> = {}, rewritten = '') => {
    const old = now.current;
    let mine = false;
    const variants = alternatives.map((a) => {
      const v = old?.variants.find((x) => x.variant_id === a.variant_id);
      if (!dirty.current || !v || a.variant_id === rewritten || (v.title === a.title && v.idea === a.idea)) return a;
      mine = true;
      return v;
    });
    const known = old?.variants.map((v) => v.variant_id) ?? [];
    put({ id: '', summary: '', ...old, ...more, variants, chosen: variants.map((v) => v.variant_id).filter((id) => !known.includes(id) || old!.chosen.includes(id)) });
    if (mine) await save();
  };
  /** 存一份，主控会把改之前的留下来。 */
  const save = (more: { script?: Record<string, unknown>; restored?: boolean } = {}) => {
    dirty.current = false;
    const { id, variants } = now.current!;
    return (saving.current = saving.current.catch(() => undefined).then(async () => {
      revision.current = (await narralumeApi.saveVariants(id, revision.current, variants, more)).revision;
    }));
  };
  const accept = async (res: VariantDraft) => {
    setPlan(null);
    setScript(null);
    setElsewhere('');
    if (now.current?.id !== res.adaptation_id) put(null);
    revision.current = res.revision;
    await show(res.alternatives, { id: res.adaptation_id, summary: res.summary, pick: res.pick, pickWhy: res.pick_why });
    void cache.invalidateQueries({ queryKey: ['drafts'] });
  };
  /** 另找一次 AI 当审稿人。没审成不耽误用稿子。 */
  const judge = async () => {
    setStage('judging');
    const res = await narralumeApi.judgeVariants(now.current!.id, now.current!.variants);
    await show(res.alternatives, { pick: res.pick, pickWhy: res.pick_why });
  };
  /** 和参考片逐项比，没比过的都比完。 */
  const compare = async () => {
    setStage('checking');
    do await show((await narralumeApi.checkOriginal(now.current!.id, now.current!.variants)).alternatives);
    while (now.current!.variants.some((v) => !v.original));
  };
  const run = async (work: () => Promise<void>) => {
    try {
      await saving.current;
      await work();
      setStage('idle');
    } catch (err) {
      fail(err);
    }
  };
  const improve = (variantId: string) =>
    run(async () => {
      setStage('improving');
      setPlan(null);
      setReskinBlock(null);
      await show((await narralumeApi.improveVariant(now.current!.id, now.current!.variants, variantId)).alternatives, {}, variantId);
    });
  const deepRewrite = (variantId: string, directives: string) =>
    run(async () => {
      setPlan(null);
      setReskinBlock(null);
      if (!now.current?.variants.find((v) => v.variant_id === variantId)?.judge) await judge();
      setStage('improving');
      const prompt = `请按防洗稿诊断彻底推倒重造此版本，严禁仅换名或微调措辞，重点重构世界观赌注、人物动机与反转因果：${directives}`;
      await show((await narralumeApi.improveVariant(now.current!.id, now.current!.variants, variantId, prompt)).alternatives, {}, variantId);
      if (ids.length) await compare();
    });
  /** 一批一批写：写完一批就审一批，写好的先摆出来，停下也不丢。 */
  const fill = async (from: Recipe, into: string, redo: boolean) => {
    for (let again = redo, id = into; ; again = false) {
      setStage('writing');
      const got = await narralumeApi.writeVariants(from.recipe_id, { ...brief, into: id, redo: again });
      id = got.adaptation_id;
      await accept(got);
      await judge();
      if (got.alternatives.length >= quantity) break;
    }
    if (ids.length) await compare();
  };
  /** 拆透参考片，列出能学什么、不能搬什么；几条一起用就先让 AI 说清怎么取舍。改过的配方照旧用。 */
  const learn = async (): Promise<Recipe> => {
    const unread = refs.filter((x) => !x.studied);
    for (const r of unread) {
      setReading(r.id);
      setStage('studying');
      await narralumeApi.studyScript(r.id);
      await reload();
    }
    if (recipe && (recipe.revision > 1 || !unread.length) && (recipe.revision > 1 || refs.length < 2)) return recipe;
    let made = await narralumeApi.createRecipe(ids);
    setRecipe(made);
    if (refs.length > 1) {
      setStage('blending');
      made = await narralumeApi.blendRecipe(made.recipe_id, { ...(targetGenre !== '__auto__' ? { target_genre: targetGenre } : {}), keep_locks: keepLocks, reinvent_targets: reinventTargets, multi_ref_roles: multiRefRoles });
      setRecipe(made);
    }
    return made;
  };
  const begin = async (what: typeof goal.current) => {
    goal.current = what;
    setElsewhere('');
    setPlan(null);
    setStage('queued');
    try {
      await prepare();
    } catch (err) {
      fail(err);
    }
  };
  const reopen = (id: string) =>
    run(async () => {
      const old = await narralumeApi.getDraft(id);
      setRecipe(await narralumeApi.getRecipe(old.recipe_id));
      setQuantity(old.alternatives.length);
      dirty.current = false;
      await accept(old);
    });
  /** 换回旧稿：锁住的版本不跟着变。 */
  const restore = (old: DraftContent) =>
    run(async () => {
      const held = now.current!.variants.filter((v) => v.locked);
      const variants = [...held, ...old.alternatives.filter((a) => !held.some((v) => v.variant_id === a.variant_id))].sort((a, b) => a.variant_id.localeCompare(b.variant_id));
      setPlan(null);
      put({ ...now.current!, variants, chosen: variants.map((v) => v.variant_id), pick: old.script.pick, pickWhy: old.script.pick_why });
      await save({ script: old.script, restored: true });
      await cache.invalidateQueries({ queryKey: ['old', now.current!.id] });
    });
  useEffect(() => {
    if (stage !== 'queued' || !ready) return;
    void run(async () => {
      const from = await learn();
      if (goal.current === 'recipe') return setShowRecipe(true);
      const same = now.current && from.recipe_id === recipe?.recipe_id ? now.current.id : '';
      await fill(from, same, goal.current === 'write' && Boolean(same));
    });
  }, [stage, ready]);
  const ask = async () => {
    try {
      const from = recipe ?? (await narralumeApi.createRecipe(ids));
      setRecipe(from);
      setElsewhere((await narralumeApi.adaptPrompt(from.recipe_id, brief)).prompt);
    } catch (err) {
      fail(err);
    }
  };
  /** 勾好、改好的版本先定稿，再说怎么做；非自有/授权参考片先自动补跑 8 维原创体检。 */
  const settle = async () => {
    setReskinBlock(null);
    await saving.current;
    if (dirty.current) await save();
    if (needsOriginalityGate && now.current) {
      if (now.current.variants.some((v) => now.current!.chosen.includes(v.variant_id) && !v.original)) await compare();
      const redOne = now.current.variants.find((v) => now.current!.chosen.includes(v.variant_id) && getOriginalityTrafficLight(v.original).level === 'red');
      if (redOne) {
        const tl = getOriginalityTrafficLight(redOne.original);
        setReskinBlock({ message: `《${redOne.title}》${tl.label}`, variantId: redOne.variant_id, directives: tl.directives });
        throw new ApiError(409, `《${redOne.title}》疑似浅层换名洗稿，已拦截开拍`, '', { code: 'shallow_reskin_blocked' });
      }
    }
    const exclusions = (now.current?.variants ?? draft!.variants).map((v) => v.variant_id).filter((id) => !draft!.chosen.includes(id));
    return narralumeApi.settleVariants(draft!.id, revision.current, exclusions);
  };
  const handleApproveError = (err: unknown) => {
    if (err instanceof ApiError && err.status === 409) {
      const code = String(err.detail?.code ?? '');
      if (code === 'originality_check_required' && ids.length) {
        setStage('idle');
        setToast('开拍前需完成 8 维原创度体检，正在自动为你补跑');
        return void run(compare);
      }
      if (code === 'shallow_reskin_blocked') {
        const chosenFirst = now.current?.variants.find((v) => now.current!.chosen.includes(v.variant_id) && getOriginalityTrafficLight(v.original).level !== 'green') ?? now.current?.variants.find((v) => now.current!.chosen.includes(v.variant_id));
        const tl = getOriginalityTrafficLight(chosenFirst?.original);
        const rawDirs = err.detail?.rewrite_directives ?? err.detail?.directives;
        const detailDirs = Array.isArray(rawDirs) ? rawDirs.map(String).join('；') : '';
        const detailVid = Array.isArray(err.detail?.variant_ids) ? err.detail.variant_ids[0] : err.detail?.variant_id;
        setReskinBlock({ message: sanitizeVisibleText(err.message || '疑似浅层换名洗稿，已拦截开拍'), variantId: String(detailVid || chosenFirst?.variant_id || ''), directives: detailDirs || tl.directives });
        return setStage('idle');
      }
    }
    fail(err);
  };
  const planned = (res: { plan_id: string; revision: number; cost_estimate: BatchCost }) => { setPlan({ id: res.plan_id, revision: res.revision, cost: res.cost_estimate }); setScript(null); setStage('idle'); };
  /** 写成一套稿子，共用的镜头只做一次；写完先把要做多少摆出来。 */
  const together = async (elsewhereToo = false) => {
    setStage(elsewhereToo ? 'starting' : 'scripting');
    setPlan(null);
    try {
      const id = await settle();
      const res = await narralumeApi.planVariants(id, { variant_ids: draft!.chosen, together: true, handoff: elsewhereToo });
      if (!elsewhereToo) return planned(res);
      setScript({ draft: id, prompt: res.prompt! });
      setStage('idle');
    } catch (err) { handleApproveError(err); }
  };
  const start = async (ready?: { plan_id: string; revision: number }) => {
    setStage('starting');
    try {
      const agreed = ready ?? (await narralumeApi.planVariants(await settle(), { variant_ids: draft!.chosen }));
      await narralumeApi.startBatch(agreed.plan_id, agreed.revision);
      await bootstrap();
      onStarted();
    } catch (err) { handleApproveError(err); }
  };
  const change = (id: string, patch: Partial<Variant>) => {
    setPlan(null);
    dirty.current = true;
    const reset = 'idea' in patch ? { judge: undefined, original: undefined } : {};
    put({ ...now.current!, variants: now.current!.variants.map((v) => (v.variant_id === id ? { ...v, ...reset, ...patch } : v)) });
  };
  /** 等 AI 的时候先不存，等它交回来一起存。 */
  const keep = () => void (dirty.current && stage === 'idle' && save().catch(fail));
  const tick = (id: string, patch: Partial<Variant>) => (change(id, patch), keep());
  const up = candidate ? growth(candidate) : null;
  const busy = stage !== 'idle';

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Content data-testid="make-studio" aria-describedby={undefined} className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
          <header className="flex h-[58px] shrink-0 items-center gap-4 border-b border-[var(--border-subtle)] px-6">
            <Dialog.Close className="flex items-center gap-2 text-[13.5px] text-[var(--muted)] hover:text-[var(--text)]">
              <ArrowLeft className="h-4 w-4" />
              {t('makeStudio.backToRadar', { defaultValue: '回到灵感' })}
            </Dialog.Close>
            <Dialog.Title className="min-w-0 truncate text-[15px] font-medium">{title}</Dialog.Title>
            {(candidate?.provenance.source_receipt ?? current?.url) && (
              <a href={candidate?.provenance.source_receipt ?? current?.url ?? ''} target="_blank" rel="noreferrer" className="ml-auto flex shrink-0 items-center gap-1.5 text-[12.5px] text-[var(--muted)] hover:text-[var(--text)]">
                <ExternalLink className="h-3.5 w-3.5" />
                {t('makeStudio.viewSource', { defaultValue: '看原帖' })}
              </a>
            )}
          </header>
          <div className={`grid min-h-0 flex-1 overflow-y-auto lg:overflow-hidden ${watching ? 'lg:grid-cols-[minmax(0,1.35fr)_minmax(400px,1fr)]' : ''}`}>
            {watching && (
              <section aria-label="看懂它" className="space-y-4 px-6 py-5 lg:overflow-y-auto">
                {refs.length > 1 && (
                  <div className="flex gap-2 overflow-x-auto">
                    {refs.map((r) => (
                      <button key={r.id} type="button" aria-pressed={r.id === current?.id} onClick={() => setShown(r.id)} className={`${PILL} max-w-[260px]`}>
                        {!r.ready && <Spin className="h-3 w-3" />}
                        <span className="truncate">{r.title}</span>
                      </button>
                    ))}
                  </div>
                )}
                {candidate && (
                  <p className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[13px] text-[var(--muted)]">
                    {candidate.metrics.views != null && (
                      <span>
                        <strong className="text-[18px] font-semibold text-[var(--text)]">{compact(candidate.metrics.views)}</strong> 播放
                      </span>
                    )}
                    {up !== null && (
                      <span>
                        每小时涨 <strong className="text-[18px] font-semibold text-[var(--text)]">{compact(up)}</strong>
                      </span>
                    )}
                    <span>{candidate.provenance.author}</span>
                    <span>{new Date(candidate.observed_at).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}看到的数据</span>
                  </p>
                )}
                {current?.text || (current?.ready && !current.asset_id) ? (
                  <Script key={current.id} item={current} />
                ) : current?.ready ? (
                  <Breakdown key={current.id} item={current} />
                ) : (
                  <Waiting
                    item={current}
                    url={candidate?.provenance.source_receipt}
                    title={title}
                    onRetry={() => current && void (current.permission === 'public_reference_abstract_only' && !current.asset_id ? narralumeApi.publicStudyPrep(current.id, { title: current.title, source_url: current.url ?? undefined }) : narralumeApi.analyzeReference(current.id)).then(reload, fail)}
                    onStop={() => current?.job && void narralumeApi.cancelJob(current.job.id).then(reload, fail)}
                  />
                )}
                {!ids.length && candidate && (
                  <button type="button" data-testid="study" onClick={() => void prepare().catch(fail)} className={PILL}>
                    只拆开看看它怎么拍的
                  </button>
                )}
              </section>
            )}
            <section aria-label="写你的" className={`flex min-h-0 flex-col ${watching ? 'border-l border-[var(--border-subtle)] bg-[var(--surface)]' : 'mx-auto w-full max-w-[820px]'}`}>
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
                <div data-speak className="space-y-4">
                  {watching && (
                    <div className="space-y-3 border-b border-[var(--border-subtle)] pb-4">
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[12.5px] font-medium text-[var(--muted)]">改编深度</span>
                          <div className="flex items-center gap-2">
                            <span className="text-[12px] text-[var(--muted)]">目标题材</span>
                            <StudioSelect testId="adapt-target-genre" ariaLabel="跨题材移植目标题材" value={targetGenre} onValueChange={setTargetGenre} options={genreOpts} className="min-w-[168px]" />
                          </div>
                        </div>
                        <div role="group" aria-label="改编深度" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {options.modes.map((m) => {
                            const needMore = (m.needs ?? 1) > Math.max(1, ids.length);
                            const needAuth = Boolean(m.requires_authorized_remake) && !allAuthorizedRemake;
                            const disabled = needMore || needAuth;
                            const on = m.id === mode;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                aria-pressed={on}
                                disabled={disabled}
                                onClick={() => setMode(m.id)}
                                className={`rounded-xl border px-3 py-2 text-left transition-colors disabled:opacity-45 ${
                                  on
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                    : 'border-transparent bg-[var(--surface-well)] hover:bg-[var(--surface-hover)]'
                                }`}
                              >
                                <span className="block text-[12.5px] font-semibold text-[var(--text)]">{m.name}</span>
                                <span className="mt-0.5 line-clamp-1 block text-[11.5px] text-[var(--muted)]">{needAuth ? '仅限自有或正式授权素材' : needMore ? `需先选 ${m.needs} 条参考` : m.hint}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <details data-testid="adapt-bone-skin-details" className="studio-disclosure">
                        <summary>微调「留骨换肉」规则（默认已锁强防洗稿）</summary>
                        <div className="space-y-2.5 border-t border-[var(--border-subtle)] px-3.5 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[12px] font-medium text-[var(--muted)]">留「骨」</span>
                            {keepOpts.map((item) => <button key={item.id} type="button" aria-pressed={keepLocks.includes(item.id)} onClick={() => setKeepLocks((cur) => toggle(cur, item.id))} className={PILL}>{item.name}</button>)}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[12px] font-medium text-[var(--muted)]">换「肉」</span>
                            {reinventOpts.map((item) => <button key={item.id} type="button" aria-pressed={reinventTargets.includes(item.id)} onClick={() => setReinventTargets((cur) => toggle(cur, item.id))} className={PILL}>{item.name}</button>)}
                          </div>
                          {refs.length > 1 && refs.map((r) => (
                            <div key={r.id} className="flex flex-wrap items-center gap-1.5">
                              <span className="max-w-[150px] truncate text-[12px] text-[var(--text)]">{r.title}</span>
                              {roleOpts.map((role) => <button key={role.id} type="button" aria-pressed={(multiRefRoles[r.id] ?? roleOpts[0]?.id) === role.id} onClick={() => setMultiRefRoles((cur) => ({ ...cur, [r.id]: role.id }))} className={PILL}>{role.name}</button>)}
                            </div>
                          ))}
                        </div>
                      </details>
                    </div>
                  )}

                  <div className="space-y-3">
                    <label htmlFor="make-request" className="sr-only">
                      你想拍什么
                    </label>
                    <textarea
                      id="make-request"
                      data-testid="make-request"
                      rows={4}
                      value={request}
                      onChange={(e) => setRequest(e.target.value)}
                      placeholder={watching ? '照着它的路子，你想讲什么、卖什么？比如：我家的手冲咖啡壶，想让上班族觉得早上也能很从容' : '想讲什么、卖什么、想让看的人有什么感觉？'}
                      className="studio-well w-full resize-none px-4 py-3 text-[14px] leading-[1.55] text-[var(--text)] placeholder:text-[var(--muted)] transition-colors focus:border-[var(--accent)] focus:outline-none"
                    />

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Mic />
                      <Choice label={t('makeStudio.market', { defaultValue: '给谁看' })} value={place.name}>
                        {(close) => (
                          <>
                            <p className="px-3 pb-1.5 pt-1 text-[11.5px] leading-[1.45] text-[var(--muted)]">
                              {t('makeStudio.marketHint', { defaultValue: '按观众所在地区自动定语言习惯与表达节奏。' })}
                            </p>
                            {options.markets.map((m) => (
                              <Option key={m.id} on={m.id === market} onClick={() => (setMarket(m.id), close())}>
                                {m.name}
                              </Option>
                            ))}
                          </>
                        )}
                      </Choice>
                      <Choice label={t('makeStudio.aspect', { defaultValue: '画面' })} value={aspect}>
                        {(close) =>
                          aspects.map((a) => (
                            <Option key={a.id} on={a.id === aspect} hint={a.why} onClick={() => (setAspect(a.id), close())}>
                              <span className="flex h-7 w-8 items-center justify-center">
                                <span className="rounded-[3px] border-2 border-[var(--muted)]" style={{ aspectRatio: `${a.width}/${a.height}`, [a.width >= a.height ? 'width' : 'height']: '26px' }} />
                              </span>
                              <span>{a.id}</span>
                              {a.recommended && <PlainHint recommended />}
                            </Option>
                          ))
                        }
                      </Choice>
                      <Choice label={t('makeStudio.duration', { defaultValue: '多长' })} value={seconds < 60 ? `${seconds} 秒` : `${seconds / 60} 分钟`}>
                        {(close) => (
                          <>
                            <p className="px-3 pb-1.5 pt-1 text-[11.5px] leading-[1.45] text-[var(--muted)]">
                              {t('makeStudio.durationHint', { defaultValue: '越短越容易完播，也出片更快；先按推荐时长试跑最稳。' })}
                            </p>
                            {options.start.lengths.map((n) => (
                              <Option key={n} on={n === seconds} onClick={() => (setSeconds(n), close())}>
                                <span>{n < 60 ? `${n} 秒` : `${n / 60} 分钟`}</span>
                                {n === options.start.seconds && <PlainHint recommended />}
                              </Option>
                            ))}
                          </>
                        )}
                      </Choice>
                      <Amount label={t('makeStudio.quantity', { defaultValue: '写几个版本' })} unit="个" value={quantity} max={options.max_variants} onPick={setQuantity} />
                      {quantity > 1 && (
                        <Choice label={t('makeStudio.vary', { defaultValue: '版本之间换' })} value={options.vary.filter((v) => vary.includes(v.id)).map((v) => v.name).join('、') || '由 AI 决定'}>
                          {() => (
                            <>
                              <p className="px-3 pb-1.5 pt-1 text-[11.5px] leading-[1.45] text-[var(--muted)]">
                                {t('makeStudio.varyHint', { defaultValue: '决定几个版本主要拉开哪些差别，例如开头钩子、节奏或结尾。' })}
                              </p>
                              {options.vary.map((v) => (
                                <Option key={v.id} on={vary.includes(v.id)} onClick={() => setVary(toggle(vary, v.id))}>
                                  {v.name}
                                </Option>
                              ))}
                            </>
                          )}
                        </Choice>
                      )}
                    </div>

                    <details className="studio-disclosure">
                      <summary>
                        各环节 AI 与历史版本（默认自动{before.length > 0 ? `，含 ${before.length} 份历史稿` : ''}）
                      </summary>
                      <div className="flex flex-wrap gap-2 border-t border-[var(--border-subtle)] px-3.5 py-3">
                        <StageKit stage="adapt" name="写稿" className={PILL} />
                        <StageKit stage="judge" name="审稿" className={PILL} />
                        <StageKit stage="improve" name="改稿" className={PILL} />
                        {watching && <StageKit stage="original" name="原创检查" className={PILL} />}
                        {ids.length > 1 && <StageKit stage="blend" name="取舍" className={PILL} />}
                        {before.length > 0 && (
                          <Choice label="以前写的" value={`${before.length} 份`} wide>
                            {(close) =>
                              before.map((d) => (
                                <Option key={d.adaptation_id} on={d.adaptation_id === draft?.id} disabled={busy} hint={new Date(d.created_at).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })} onClick={() => (void reopen(d.adaptation_id), close())}>
                                  {d.alternatives.map((v) => v.title).join('、')}
                                </Option>
                              ))
                            }
                          </Choice>
                        )}
                      </div>
                    </details>

                    <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                      <button type="button" data-testid="make-elsewhere" disabled={busy || (ids.length > 0 && !ready)} title={ids.length > 0 && !ready ? '拆完才能拿去问' : undefined} onClick={() => void ask()} className="flex items-center gap-1.5 text-[12.5px] text-[var(--muted)] transition-colors hover:text-[var(--text)] disabled:opacity-50">
                        <MessageSquareShare className="h-3.5 w-3.5" aria-hidden="true" />
                        {t('makeStudio.askElsewhere', { defaultValue: '我自己找 AI 写' })}
                      </button>
                      <div className="ml-auto flex items-center gap-2">
                        {watching && (
                          <button type="button" data-testid="make-recipe" disabled={busy} onClick={() => (recipe && recipe.references.length ? setShowRecipe(!showRecipe) : void begin('recipe'))} className={PILL} aria-pressed={showRecipe}>
                            <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('makeStudio.recipe', { defaultValue: '能学什么' })}
                          </button>
                        )}
                        <button type="button" data-testid="make-write" disabled={busy || !(request.trim() || watching)} onClick={() => void begin('write')} className={`${PRIMARY} h-10 px-5 text-[13.5px]`}>
                          {busy ? <Spin /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
                          {watching ? (draft ? '重新生成蓝图' : 'AI 深度重造蓝图') : draft ? t('makeStudio.rewrite', { defaultValue: '换一批' }) : t('makeStudio.writeMine', { defaultValue: '写出我的版本' })}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {stage === 'queued' && (
                  <p role="status" className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]">
                    <Spin /> 要求记下了。参考片一拆完就开始写，不用守着。
                    <button type="button" onClick={() => setStage('idle')} className="text-[var(--accent)] underline underline-offset-2">
                      先不写
                    </button>
                  </p>
                )}
                {recipe && showRecipe && !['studying', 'blending'].includes(stage) && (
                  <RecipeBoard key={recipe.recipe_id} recipe={recipe} busy={busy} onChange={setRecipe} onBlend={() => void run(async () => (setStage('blending'), setRecipe(await narralumeApi.blendRecipe(recipe.recipe_id))))} />
                )}
                {['studying', 'blending', 'writing', 'judging', 'checking', 'improving'].includes(stage) && (
                  <div data-testid="writing-now" className="space-y-3">
                    <p role="status" className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]">
                      <Spin />
                      {{ studying: '先把参考片的剧本拆透，再动笔', blending: '几条参考放在一起看，说清各学什么、哪里打架', writing: draft ? `已经写好 ${draft.variants.length} 个，接着写，一共 ${quantity} 个` : '拆透了，正在写你的版本', checking: '正在和参考片逐项比，看有没有太像的地方', judging: '写好了，换一个没参与写的来审稿打分。稿子已经能看能改', improving: '正在照意见改，原稿会留着' }[stage as 'studying' | 'blending' | 'writing' | 'judging' | 'checking' | 'improving']}
                      <button type="button" onClick={() => void narralumeApi.stopWriting(stage === 'studying' ? reading : recipe!.recipe_id)} className={`${PILL} ml-auto`}>
                        <Square className="h-3.5 w-3.5" />
                        停下
                      </button>
                    </p>
                    {writing && <NowWriting writing={writing} className={['judging', 'checking'].includes(stage) ? 'h-[22vh]' : 'h-[46vh]'} />}
                  </div>
                )}
                {elsewhere && (
                  <section className="space-y-3 rounded-2xl border border-[var(--border)] p-4">
                    <h2 className="text-[14px] font-medium">复制下面的内容，发给你常用的 AI，再把它的完整回答贴回来</h2>
                    <AskElsewhere prompt={elsewhere} onAnswer={async (answer) => accept(await narralumeApi.writeVariants(recipe!.recipe_id, { ...brief, answer }))} />
                  </section>
                )}
                {draft && (
                  <div className="space-y-4">
                    <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">{draft.summary}</p>
                    <div className="flex flex-wrap gap-2">
                      {quantity > draft.variants.length && (
                        <button type="button" data-testid="write-more" disabled={busy} onClick={() => void begin('more')} className={PILL}>
                          <Plus className="h-3.5 w-3.5" />
                          再写 {quantity - draft.variants.length} 个
                        </button>
                      )}
                      {draft.variants.some((v) => !v.judge) && (
                        <button type="button" data-testid="judge" disabled={busy} onClick={() => void run(judge)} className={PILL}>
                          <Check className="h-3.5 w-3.5" />
                          {draft.variants.some((v) => v.judge) ? '改过了，再审一遍' : '找人审稿打分'}
                        </button>
                      )}
                      {ids.length > 0 && draft.variants.some((v) => !v.original) && (
                        <button type="button" data-testid="compare" disabled={busy} onClick={() => void run(compare)} className={PILL}>
                          <ScanSearch className="h-3.5 w-3.5" />
                          查查像不像参考片
                        </button>
                      )}
                      <OldDrafts<DraftContent>
                        ownerId={draft.id}
                        busy={busy}
                        lines={(old) => old.alternatives.map((a) => ({ name: a.title, was: a.idea, now: draft.variants.find((v) => v.variant_id === a.variant_id)?.idea ?? '' }))}
                        onRestore={restore}
                      />
                    </div>
                    {draft.variants.some((v) => v.judge) && <p className="text-[12.5px] text-[var(--muted)]">分数是审稿意见，不是播放量预测。发布后把真实数据填回来，下次审稿会对照着看。</p>}
                    {draft.variants.map((v) => {
                      const on = draft.chosen.includes(v.variant_id);
                      return (
                        <article key={v.variant_id} data-testid="variant" className={`space-y-2.5 rounded-2xl border p-4 transition-colors ${on ? 'border-[var(--accent)] bg-[var(--bg)]' : 'border-[var(--border-subtle)] bg-[var(--surface-well)] opacity-75'}`}>
                          <div className="flex items-center gap-3">
                            <input value={v.title} readOnly={v.locked} onBlur={keep} onChange={(e) => change(v.variant_id, { title: e.target.value })} aria-label="名字" className="min-w-0 flex-1 bg-transparent text-[15.5px] font-semibold text-[var(--text)] focus:outline-none" />
                            <button type="button" aria-pressed={Boolean(v.locked)} aria-label={v.locked ? `松开《${v.title}》` : `锁住《${v.title}》`} title={v.locked ? '锁住了，换一批、改稿都不动它。点一下松开' : '满意就锁住，换一批、改稿都不动它'} disabled={busy} onClick={() => tick(v.variant_id, { locked: !v.locked })} className={`shrink-0 disabled:opacity-50 ${v.locked ? 'text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}>
                              {v.locked ? <Lock className="h-4 w-4" /> : <LockOpen className="h-4 w-4" />}
                            </button>
                            <button type="button" role="checkbox" aria-checked={on} aria-label={`要做《${v.title}》`} onClick={() => (setPlan(null), put({ ...draft, chosen: toggle(draft.chosen, v.variant_id) }))} className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${on ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]' : 'border-[var(--border)]'}`}>
                              {on && <Check className="h-3.5 w-3.5" />}
                            </button>
                          </div>
                          <p className="text-[13px] text-[var(--accent)]">{v.change}</p>
                          <textarea value={v.idea} readOnly={v.locked} onBlur={keep} onChange={(e) => change(v.variant_id, { idea: e.target.value })} aria-label="内容" className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--text)] focus:outline-none" style={{ fieldSizing: 'content', minHeight: '2lh' } as React.CSSProperties} />
                          {v.before && !v.locked && (
                            <p className="flex items-baseline justify-between gap-3 text-[13px] text-[var(--muted)]">
                              <span>这次改了：{v.changed}</span>
                              <button type="button" disabled={busy} onClick={() => tick(v.variant_id, { ...v.before!, before: undefined, changed: undefined })} className="flex shrink-0 items-center gap-1 text-[var(--accent)]">
                                <Undo2 className="h-3.5 w-3.5" />
                                换回原稿
                              </button>
                            </p>
                          )}
                          {v.judge && <Verdict variant={v} picked={draft.pick === v.variant_id ? (draft.pickWhy ?? '') : ''} busy={busy || Boolean(v.locked)} onImprove={() => void improve(v.variant_id)} />}
                          <AdaptationBlueprintView variant={v} busy={busy || Boolean(v.locked)} onDeepRewrite={(directives) => void deepRewrite(v.variant_id, directives)} onSeenOriginal={() => tick(v.variant_id, { original: { ...v.original!, seen: true } })} />
                        </article>
                      );
                    })}
                  </div>
                )}
                {stage === 'scripting' && (writing ? <NowWriting writing={writing} className="h-[46vh]" /> : <p role="status" className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]"><Spin /> 正在把这几个版本写成一套稿子，写完会先检查一遍</p>)}
                {script && (
                  <section className="space-y-3 rounded-2xl border border-[var(--border)] p-4">
                    <h2 className="text-[14px] font-medium">复制下面的内容，发给你常用的 AI，再把它的完整回答贴回来</h2>
                    <AskElsewhere prompt={script.prompt} onAnswer={async (answer) => planned(await narralumeApi.planVariants(script.draft, { variant_ids: draft!.chosen, together: true, answer }))} />
                  </section>
                )}
                {plan && (
                  <section data-testid="batch-plan" className="space-y-3 rounded-2xl border border-[var(--accent)] p-4">
                    <h2 className="text-[15px] font-semibold">稿子写好了，也检查过了</h2>
                    <p className="text-[13.5px] leading-relaxed">
                      {plan.cost.variant_count} 个版本一共要做 {plan.cost.requests} 件：{Object.entries(plan.cost.kinds).map(([name, n]) => `${name} ${n}`).join('，')}。镜头合计 {plan.cost.video_seconds} 秒。
                    </p>
                    {plan.cost.shared > 0 && <p className="text-[13.5px] leading-relaxed text-[var(--success)]">有 {plan.cost.shared} 件是几个版本共用的，只做一次，少拍 {plan.cost.video_seconds_without_sharing - plan.cost.video_seconds} 秒。</p>}
                    {plan.cost.over && <p className="text-[13.5px] leading-relaxed text-[var(--error)]">超过了一批的上限（镜头 {plan.cost.limits.video_seconds} 秒、{plan.cost.limits.requests} 件），少选几个版本，或者把片子改短一点。</p>}
                  </section>
                )}
                {!draft && !busy && !elsewhere && <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">{options.originality.join('；')}。</p>}
              </div>
              {draft && (() => {
                const redVar = needsOriginalityGate ? draft.variants.find((v) => draft.chosen.includes(v.variant_id) && getOriginalityTrafficLight(v.original).level === 'red') : undefined;
                const activeBlock = reskinBlock ?? (redVar ? { message: `《${redVar.title}》${getOriginalityTrafficLight(redVar.original).label}`, variantId: redVar.variant_id, directives: getOriginalityTrafficLight(redVar.original).directives } : null);
                const blockedStart = Boolean(activeBlock);
                return (
                <footer className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] px-6 py-3.5">
                  {activeBlock && (
                    <div data-testid="shallow-reskin-block-banner" className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--error-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--error)]">
                      <span className="flex items-center gap-1.5 font-medium"><ShieldAlert className="h-4 w-4 shrink-0" />{activeBlock.message}</span>
                      {activeBlock.variantId && <button type="button" disabled={busy} onClick={() => void deepRewrite(activeBlock.variantId!, activeBlock.directives)} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium text-[var(--on-accent)] disabled:opacity-50"><Sparkles className="h-3.5 w-3.5" />按诊断意见推倒深改</button>}
                    </div>
                  )}
                  {!activeBlock && draft.variants.some((v) => draft.chosen.includes(v.variant_id) && v.original && !v.original.seen && v.original.findings.some((f) => f.fix)) && <p className="w-full text-[13px] text-[var(--warning)]">有的版本和参考片太像，你还没看过。先看一眼再开做，稳一点。</p>}
                  {plan ? (
                    <button type="button" data-testid="batch-start" disabled={busy || plan.cost.over || blockedStart} onClick={() => void start({ plan_id: plan.id, revision: plan.revision })} className={PRIMARY}>
                      {stage === 'starting' && <Spin />}
                      开做这 {plan.cost.variant_count} 条
                    </button>
                  ) : (
                    <>
                      <button type="button" disabled={busy || !draft.chosen.length || blockedStart} onClick={() => void together(true)} className="mr-auto text-[12.5px] text-[var(--muted)] underline underline-offset-2 hover:text-[var(--text)] disabled:opacity-50">
                        稿子拿去别的 AI 写
                      </button>
                      <button type="button" data-testid="make-start" title="每个版本开成一部单独的片子，排好分镜会先给你看" disabled={busy || !draft.chosen.length || blockedStart} onClick={() => void start()} className={PILL}>
                        {stage === 'starting' && <Spin />}
                        {t('makeStudio.startIndividually', { defaultValue: '每条单独精做' })}
                      </button>
                      <button type="button" data-testid="make-together" title="几个版本共用的镜头只做一次，开做前先告诉你要做多少" disabled={busy || !draft.chosen.length || blockedStart} onClick={() => void together()} className={PRIMARY}>
                        {stage === 'scripting' && <Spin />}
                        {t('makeStudio.startTogether', { defaultValue: '一起批量做这 {{count}} 条', count: draft.chosen.length })}
                      </button>
                    </>
                  )}
                </footer>
                );
              })()}
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

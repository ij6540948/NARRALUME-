import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, History, Loader2, RotateCcw, ShieldCheck, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { StudioSelect, StudioSlider } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { KitItem, LoraFound } from '@/lib/types';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const PLAIN = 'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const MAIN = 'btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13px] font-medium disabled:opacity-50';
const RIGHTS: Record<string, string> = { self_created: '本人原创素材', licensed: '已获书面授权', model_release: '已签署肖像授权书', company_owned: '公司自有版权' };

interface TrainOpts {
  engine?: { min_vram_gb?: number };
  consent?: { allowed_rights_basis?: string[] };
  limits?: { min_samples?: number; max_samples?: number; min_steps?: number; max_steps?: number; min_rank?: number; max_rank?: number; min_lr?: number; max_lr?: number };
  defaults?: { network_rank?: number; learning_rate?: number };
  families?: Array<{ id: string; name: string; default_steps: number }>;
  ready_workers?: Array<{ id: string }>;
  gpu_16gb_ready?: boolean;
}

export interface LoraTrainDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  castId?: string;
  characterId?: string;
  projectId?: string;
  defaultName?: string;
  initialAssetIds?: string[];
  existingLoraItemId?: string;
  initialJobId?: string;
  onDone?: (loraItemId?: string | null) => void;
}

/** 人物专属模型训练弹窗：底模超参、参考图、强制授权确认、检查点与清理。 */
export const LoraTrainDialog: React.FC<LoraTrainDialogProps> = ({ open, onOpenChange, castId = '', characterId = '', projectId = '', defaultName = '', initialAssetIds = [], existingLoraItemId = '', initialJobId = '', onDone }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const key = `narralume-lora-job:${castId || existingLoraItemId || 'global'}`;
  const [name, setName] = useState(defaultName);
  const [triggerWord, setTriggerWord] = useState('');
  const [family, setFamily] = useState('');
  const [steps, setSteps] = useState('');
  const [rank, setRank] = useState('');
  const [learningRate, setLearningRate] = useState('');
  const [strength, setStrength] = useState(0.85);
  const [selectedIds, setSelectedIds] = useState<string[]>(initialAssetIds);
  const [ownerConfirmed, setOwnerConfirmed] = useState(false);
  const [rightsBasis, setRightsBasis] = useState('__unset__');
  const [rightsNote, setRightsNote] = useState('');
  const [jobId, setJobId] = useState(() => initialJobId || (typeof window !== 'undefined' ? window.sessionStorage.getItem(key) ?? '' : ''));
  const uploadRef = useRef<HTMLInputElement>(null);

  const optsQuery = useQuery({ queryKey: ['lora-train-options'], queryFn: () => narralumeApi.loraTrainingOptions() as Promise<TrainOpts>, enabled: open });
  const assetsQuery = useQuery({ queryKey: ['lora-train-assets', projectId], queryFn: () => narralumeApi.listAssets(projectId || undefined), enabled: open });
  const statusQuery = useQuery({ queryKey: ['lora-train-status', jobId], queryFn: () => narralumeApi.getLoraTraining(jobId), enabled: open && Boolean(jobId), refetchInterval: (q) => (q.state.data && !JOB_ENDED.includes(q.state.data.job.state) ? 3000 : false) });

  const opts = optsQuery.data;
  const families = opts?.families ?? [];
  const basisList = opts?.consent?.allowed_rights_basis ?? Object.keys(RIGHTS);
  const minS = opts?.limits?.min_samples ?? 3;
  const maxS = opts?.limits?.max_samples ?? 50;
  const famId = family || families[0]?.id || '';
  const fam = families.find((f) => f.id === famId);

  useEffect(() => {
    if (!open) return;
    if (defaultName && !name) setName(defaultName);
    if (initialJobId) setJobId(initialJobId);
    if (initialAssetIds.length > 0 && selectedIds.length === 0) setSelectedIds(Array.from(new Set(initialAssetIds)));
  }, [open, defaultName, initialJobId, initialAssetIds]);

  const uploadExtra = useMutation({
    mutationFn: async (files: File[]) => Promise.all(files.map((f) => narralumeApi.uploadAssetFile(f, projectId || undefined).then((a) => a.id))),
    onSuccess: (added) => { setSelectedIds((p) => Array.from(new Set([...p, ...added]))); void cache.invalidateQueries({ queryKey: ['lora-train-assets'] }); },
    onError: (err: Error) => setToast(err.message),
  });
  const startTrain = useMutation({
    mutationFn: (resumeFrom?: string) => narralumeApi.startLoraTraining({ name: name.trim(), family: famId, trigger_word: triggerWord.trim(), asset_ids: selectedIds, consent: { owner_confirmed: ownerConfirmed, rights_basis: rightsBasis, note: rightsNote.trim() }, cast_id: castId || undefined, character_id: characterId || undefined, project_id: projectId || undefined, steps: steps ? Number(steps) : fam?.default_steps ?? null, learning_rate: learningRate ? Number(learningRate) : opts?.defaults?.learning_rate ?? null, rank: rank ? Number(rank) : opts?.defaults?.network_rank ?? null, strength, existing_lora_item_id: existingLoraItemId || undefined, resume_from_job_id: resumeFrom || undefined }),
    onSuccess: (res) => { setJobId(res.job.id); window.sessionStorage.setItem(key, res.job.id); void cache.invalidateQueries({ queryKey: ['cast-item', castId] }); setToast('训练任务已提交'); },
    onError: (err: Error) => setToast(err.message),
  });
  const cleanup = useMutation({
    mutationFn: () => narralumeApi.cleanupLoraTraining(jobId),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['lora-train-status', jobId] }); setToast('训练任务已取消并清理'); },
    onError: (err: Error) => setToast(err.message),
  });

  const candidateIds = Array.from(new Set([...initialAssetIds, ...(assetsQuery.data?.items ?? []).filter((a) => a.mime.startsWith('image/')).map((a) => a.id)]));
  const canSubmit = Boolean(name.trim() && triggerWord.trim().length >= 2 && famId && ownerConfirmed && rightsBasis !== '__unset__' && basisList.includes(rightsBasis) && selectedIds.length >= minS && selectedIds.length <= maxS && !startTrain.isPending);
  const st = statusQuery.data;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[85] bg-black/60" />
        <Dialog.Content data-testid="lora-train-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[86] flex max-h-[88vh] w-[min(760px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
          <header className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
            <Dialog.Title className="flex items-center gap-2 text-[17px] font-semibold"><Sparkles className="h-4 w-4 text-[var(--accent)]" />训练人物专属模型</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="rounded-full p-2 text-[var(--muted)] hover:bg-[var(--surface-hover)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5 text-[13px]">
            {optsQuery.error && <p role="alert" className="text-[var(--error)]">{(optsQuery.error as Error).message}</p>}
            <p className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--muted)]">单卡 {opts?.engine?.min_vram_gb ?? 15}GB 显存门槛路由：{opts ? (opts.gpu_16gb_ready ? `当前在线可用 ${opts.ready_workers?.length ?? 0} 台高显存节点` : '暂无在线 16GB 节点，提交后将排队等待上线') : '正在读取算力节点…'}</p>
            {st && (
              <div data-testid="lora-train-status" className="space-y-2 rounded-2xl border border-[var(--accent)] bg-[var(--bg)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">任务 {st.job.id.slice(0, 10)} · {st.job.state}</span>
                  <div className="flex gap-2">
                    {st.resumable && <button type="button" disabled={startTrain.isPending} onClick={() => startTrain.mutate(st.job.id)} className={PLAIN}><RotateCcw className="h-3.5 w-3.5" />续训</button>}
                    <button type="button" data-testid="lora-train-cleanup" disabled={cleanup.isPending} onClick={() => cleanup.mutate()} className={PLAIN}><Trash2 className="h-3.5 w-3.5" />取消/清理</button>
                  </div>
                </div>
                {st.job.progress != null && <progress max={1} value={st.job.progress} className="block h-1.5 w-full accent-[var(--accent)]" />}
                {st.job.wait_reason && <p className="text-[12px] text-[var(--warning)]">{st.job.wait_reason}</p>}
                {st.lora_item_id && <button type="button" onClick={() => { onDone?.(st.lora_item_id); onOpenChange(false); }} className="text-[12.5px] text-[var(--success)] underline">训练完成并已入库，去查看</button>}
                {st.checkpoints.length > 0 && (
                  <div data-testid="train-checkpoints" className="space-y-1 text-[12px] text-[var(--muted)]">
                    <p>检查点（{st.checkpoints.length}）：</p>
                    <ul className="space-y-1">
                      {st.checkpoints.map((cp, i) => {
                        const filename = cp.filename ? String(cp.filename) : '';
                        const stepText = cp.step != null && cp.step !== '' ? `第 ${String(cp.step)} 步` : `检查点 #${i + 1}`;
                        const sha = cp.sha256 ? String(cp.sha256).slice(0, 12) : '';
                        return (
                          <li key={filename || sha || i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--surface)] px-2.5 py-1">
                            <span className="truncate text-[var(--text)]">{filename || stepText}</span>
                            <span className="flex shrink-0 items-center gap-2 font-mono text-[11.5px] text-[var(--muted)]">
                              <span>{stepText}</span>
                              {sha && <span title={String(cp.sha256)}>校验 {sha}</span>}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input value={name} onChange={(e) => setName(e.target.value)} aria-label="画风/人物模型名称" placeholder="画风/人物模型名称，如：主角阿青" className={FIELD} />
              <input value={triggerWord} onChange={(e) => setTriggerWord(e.target.value)} aria-label="触发词" placeholder="触发词（2–48 字符）" className={FIELD} />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {families.length > 0 && <StudioSelect ariaLabel="底模族" value={famId} onValueChange={setFamily} options={families.map((f) => ({ value: f.id, label: `${f.name}（${f.default_steps} 步）` }))} />}
              <input type="number" min={opts?.limits?.min_steps ?? 100} max={opts?.limits?.max_steps ?? 6000} value={steps} onChange={(e) => setSteps(e.target.value)} aria-label="训练步数" placeholder={`步数（推荐 ${fam?.default_steps ?? 1000}）`} className={FIELD} />
              <input type="number" min={opts?.limits?.min_lr ?? 0.00001} max={opts?.limits?.max_lr ?? 0.01} step="0.0001" data-testid="train-learning-rate" value={learningRate} onChange={(e) => setLearningRate(e.target.value)} aria-label="学习率" placeholder={`学习率（推荐 ${opts?.defaults?.learning_rate ?? 0.0001}）`} className={FIELD} />
              <input type="number" min={opts?.limits?.min_rank ?? 4} max={opts?.limits?.max_rank ?? 64} value={rank} onChange={(e) => setRank(e.target.value)} aria-label="模型维度" placeholder={`维度（推荐 ${opts?.defaults?.network_rank ?? 16}）`} className={FIELD} />
            </div>
            <Strength value={strength} onChange={setStrength} />
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] text-[var(--muted)]">参考图片（已选 {selectedIds.length} 张，需 {minS}–{maxS} 张）</span>
                <button type="button" disabled={uploadExtra.isPending} onClick={() => uploadRef.current?.click()} className={PLAIN}><Upload className="h-3.5 w-3.5" />上传图片</button>
                <input ref={uploadRef} type="file" hidden multiple accept="image/*" onChange={(e) => { const list = Array.from(e.target.files ?? []); e.target.value = ''; if (list.length) uploadExtra.mutate(list); }} />
              </div>
              <ul className="grid max-h-[150px] grid-cols-4 gap-2 overflow-y-auto sm:grid-cols-6">
                {candidateIds.slice(0, 60).map((aid) => {
                  const on = selectedIds.includes(aid);
                  return <li key={aid}><button type="button" aria-pressed={on} onClick={() => setSelectedIds((p) => (p.includes(aid) ? p.filter((x) => x !== aid) : [...p, aid]))} className={`relative block aspect-square w-full overflow-hidden rounded-xl border-2 ${on ? 'border-[var(--accent)]' : 'border-transparent'}`}><img src={`/api/v1/assets/${aid}/thumbnail`} alt="" loading="lazy" className="h-full w-full object-cover" />{on && <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]"><Check className="h-3 w-3" /></span>}</button></li>;
                })}
              </ul>
            </div>
            <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
              <p className="flex items-center gap-1.5 font-medium"><ShieldCheck className="h-4 w-4 text-[var(--accent)]" />肖像/人物权利授权确认（必选）</p>
              <label className="flex items-start gap-2 text-[12.5px]"><input data-testid="lora-consent-confirm" type="checkbox" checked={ownerConfirmed} onChange={(e) => setOwnerConfirmed(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" /><span>我已确认拥有上述参考图的肖像与人物合法授权，仅用于授权创作。</span></label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <StudioSelect ariaLabel="权利依据" testId="lora-rights-basis" value={rightsBasis} onValueChange={setRightsBasis} options={[{ value: '__unset__', label: '请选择权利依据…' }, ...basisList.map((b) => ({ value: b, label: RIGHTS[b] ?? b }))]} />
                <input value={rightsNote} onChange={(e) => setRightsNote(e.target.value)} aria-label="授权备注" placeholder="权利备注或编号（可选）" className={FIELD} />
              </div>
            </div>
          </div>
          <footer className="flex shrink-0 justify-end gap-2 border-t border-[var(--border-subtle)] px-6 py-3.5">
            <Dialog.Close className={PLAIN}>取消</Dialog.Close>
            <button type="button" data-testid="lora-train-submit" disabled={!canSubmit} onClick={() => startTrain.mutate(undefined)} className={MAIN}>{startTrain.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}开始训练</button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

const Strength: React.FC<{ value: number; onChange: (v: number) => void }> = ({ value, onChange }) => (
  <div className="space-y-1.5 text-[13px]">
    <span className="flex justify-between text-[var(--muted)]">
      用多重
      <output className="tabular-nums text-[var(--text)]">{Math.round(value * 100)}%</output>
    </span>
    <StudioSlider ariaLabel="用多重" min={0.1} max={1.5} step={0.05} value={value} onValueChange={onChange} />
    <span className="flex justify-between text-[12px] text-[var(--muted)]">
      <span>淡淡一点</span>
      <span>很浓</span>
    </span>
  </div>
);

/** 导入自己的画风或人物模型：贴链接，或者从本机选文件。先给你看是什么，再存。 */
export const LoraImport: React.FC<{ stage: string; onDone: (id: string) => void }> = ({ stage, onDone }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [link, setLink] = useState('');
  const [trainOpen, setTrainOpen] = useState(false);
  const [found, setFound] = useState<(LoraFound & { asset_id?: string }) | null>(null);
  const [draft, setDraft] = useState({ name: '', family: '', words: '', sha256: '', strength: 0.8 });
  const file = useRef<HTMLInputElement>(null);
  const show = (f: LoraFound & { asset_id?: string }) => {
    setFound(f);
    setDraft({ name: f.name, family: f.family, words: f.words, sha256: f.files[0]?.sha256 ?? '', strength: 0.8 });
  };
  const onError = (err: Error) => setToast(err.message);
  const look = useMutation({ mutationFn: () => narralumeApi.lookAtModel(link), onSuccess: show, onError });
  const send = useMutation({
    mutationFn: async (picked: File) => {
      const asset = await narralumeApi.uploadAssetFile(picked);
      return { name: picked.name.replace(/\.safetensors$/, ''), base: '', words: '', family: '', page: '', files: [], asset_id: asset.id, families: await narralumeApi.loraFamilies() };
    },
    onSuccess: show,
    onError,
  });
  const keep = useMutation({ mutationFn: () => narralumeApi.importModel({ stage, ...draft, link: found?.asset_id ? '' : link, asset_id: found?.asset_id ?? '' }), onSuccess: (item) => (setFound(null), setLink(''), onDone(item.id)), onError });
  return (
    <div data-testid="lora-import" className="space-y-5 text-[13.5px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 leading-relaxed text-[var(--muted)]">把别人练好的画风、人物模型拿来用。贴 huggingface.co 或 civitai.com 的链接，或者选本机下好的文件。显卡电脑第一次用到时自己下载。</p>
        <button type="button" data-testid="lora-open-train" onClick={() => setTrainOpen(true)} className={PLAIN}>
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
          训练人物专属模型
        </button>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          look.mutate();
        }}
      >
        <input value={link} onChange={(e) => setLink(e.target.value)} aria-label="模型的链接" placeholder="粘贴模型页面的链接" className={FIELD} />
        <button type="submit" disabled={!link.trim() || look.isPending} className={PLAIN}>
          {look.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
          看看
        </button>
        <button type="button" disabled={send.isPending} onClick={() => file.current?.click()} className={PLAIN}>
          {send.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Upload className="h-3.5 w-3.5" />}
          本机文件
        </button>
        <input ref={file} type="file" hidden accept=".safetensors" data-testid="lora-file" onChange={(e) => (e.target.files?.[0] && send.mutate(e.target.files[0]), (e.target.value = ''))} />
      </form>
      {found && (
        <div data-testid="lora-found" className="space-y-4 border-t border-[var(--border-subtle)] pt-4">
          <label className="block space-y-1.5">
            <span className="block text-[13px] text-[var(--muted)]">叫什么</span>
            <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={FIELD} />
          </label>
          {found.files.length > 1 && (
            <div className="space-y-1.5">
              <span className="block text-[13px] text-[var(--muted)]">要哪个文件</span>
              <StudioSelect ariaLabel="要哪个文件" value={draft.sha256} onValueChange={(sha256) => setDraft({ ...draft, sha256 })} options={found.files.map((f) => ({ value: f.sha256, label: `${f.filename}（${Math.round(f.size / 1048576)} 兆）` }))} />
            </div>
          )}
          <div className="space-y-1.5">
            <span className="block text-[13px] text-[var(--muted)]">给哪个模型用{found.base && `（页面上写的是 ${found.base}）`}</span>
            <StudioSelect ariaLabel="给哪个模型用" value={draft.family} onValueChange={(family) => setDraft({ ...draft, family })} options={found.families.map((f) => ({ value: f.id, label: f.name }))} />
          </div>
          <label className="block space-y-1.5">
            <span className="block text-[13px] text-[var(--muted)]">触发词，用的时候自动加进描述</span>
            <input value={draft.words} onChange={(e) => setDraft({ ...draft, words: e.target.value })} placeholder="没有就空着" className={FIELD} />
          </label>
          <Strength value={draft.strength} onChange={(strength) => setDraft({ ...draft, strength })} />
          <button type="button" disabled={!draft.name.trim() || !draft.family || keep.isPending} onClick={() => keep.mutate()} className={`${MAIN} ml-auto`}>
            存进来
          </button>
        </div>
      )}
      <LoraTrainDialog open={trainOpen} onOpenChange={setTrainOpen} onDone={(id) => id && onDone(id)} />
    </div>
  );
};

/** 已经存下的一个：改触发词和轻重，并查看历史版本与一键回滚。 */
export const LoraTune: React.FC<{ item: KitItem; onSaved: () => void }> = ({ item, onSaved }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [words, setWords] = useState(item.lora!.words);
  const [strength, setStrength] = useState(item.lora!.strength);
  const [trainOpen, setTrainOpen] = useState(false);
  const save = useMutation({ mutationFn: () => narralumeApi.editKitItem(item.id, { words, strength }), onSuccess: () => (setToast('存好了'), onSaved()), onError: (err: Error) => setToast(err.message) });
  const restore = useMutation({
    mutationFn: (version: number) => narralumeApi.restoreKitItem(item.id, version),
    onSuccess: () => { setToast('已回滚到所选模型版本'); onSaved(); },
    onError: (err: Error) => setToast(err.message),
  });
  return (
    <div className="space-y-5 text-[13.5px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-all text-[13px] text-[var(--muted)]">
          {item.lora!.filename}
          {item.lora!.page && (
            <a href={item.lora!.page} target="_blank" rel="noreferrer" className="ml-3 text-[var(--accent)] hover:underline">
              打开来源页面
            </a>
          )}
        </p>
        <button type="button" onClick={() => setTrainOpen(true)} className={PLAIN}>
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />重新训练一版
        </button>
      </div>
      <label className="block space-y-1.5">
        <span className="block text-[13px] text-[var(--muted)]">触发词，用的时候自动加进描述</span>
        <input value={words} onChange={(e) => setWords(e.target.value)} className={FIELD} />
      </label>
      <Strength value={strength} onChange={setStrength} />
      <button type="button" disabled={save.isPending || (words === item.lora!.words && strength === item.lora!.strength)} onClick={() => save.mutate()} className={`${MAIN} ml-auto`}>
        存下来
      </button>
      {item.history.length > 0 && (
        <section data-testid="lora-history" className="space-y-2 border-t border-[var(--border-subtle)] pt-4 text-[13px]">
          <h3 className="flex items-center gap-1.5 font-medium text-[var(--text)]"><History className="h-4 w-4 text-[var(--accent)]" />历史版本与一键回滚（{item.history.length}）</h3>
          <ul className="space-y-1.5">
            {[...item.history].reverse().map((h) => (
              <li key={h.version} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg)] px-3 py-2">
                <span>第 {h.version + 1} 版 · {h.note}</span>
                <span className="flex items-center gap-3 text-[12px] text-[var(--muted)]">
                  {new Date(h.at).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}
                  {h.version === item.current ? <span className="text-[var(--accent)]">当前使用</span> : <button type="button" data-testid={`lora-restore-${h.version}`} disabled={restore.isPending} onClick={() => restore.mutate(h.version)} className="text-[var(--accent)] hover:underline">一键回滚</button>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <LoraTrainDialog open={trainOpen} onOpenChange={setTrainOpen} defaultName={item.name} existingLoraItemId={item.id} onDone={() => onSaved()} />
    </div>
  );
};

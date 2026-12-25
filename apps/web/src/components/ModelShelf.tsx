import React, { useDeferredValue, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Search, ShieldCheck, X } from 'lucide-react';

import { useConfirm } from '@/components/ConfirmDialog';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import type { KitCard, KitStage, ModelEntry } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

type ModelEntryEx = ModelEntry & {
  dynamic?: boolean;
  official?: boolean;
  ready?: boolean;
  vbench_score?: number | null;
  vbench?: number | Record<string, number> | null;
  trust_status?: string;
  trusted?: boolean;
  verified?: boolean;
};

const formatVbench = (m: ModelEntryEx): string | null => {
  if (typeof m.vbench_score === 'number' && Number.isFinite(m.vbench_score)) return `评测 ${m.vbench_score.toFixed(2)}`;
  if (typeof m.vbench === 'number' && Number.isFinite(m.vbench)) return `评测 ${m.vbench.toFixed(2)}`;
  if (m.vbench && typeof m.vbench === 'object') {
    const first = Object.values(m.vbench).find((v) => typeof v === 'number' && Number.isFinite(v));
    if (first != null) return `评测 ${first.toFixed(2)}`;
  }
  return null;
};

const BUTTON = 'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const LIST = 'divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border)] bg-[var(--surface)]';

/** 做一件事，做完说一声，把用到模型的地方都刷新。 */
const useAct = () => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (act: () => Promise<string>) => act(),
    onSuccess: (said) => {
      setToast(said);
      for (const key of ['models', 'model-library', 'kit', 'kit-stages', 'kit-item', 'cluster']) void cache.invalidateQueries({ queryKey: [key] });
    },
    onError: (err) => setToast(err.message),
  });
};

/** 官方模型库：选环节、搜、看图、加进来。 */
const Library: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [stage, setStage] = useState('video.generate');
  const [words, setWords] = useState('');
  const query = useDeferredValue(words.trim());
  const act = useAct();
  const { data, error, isFetching } = useQuery({ queryKey: ['model-library', stage, query], queryFn: () => narralumeApi.modelLibrary(stage, query), placeholderData: keepPreviousData, retry: false });
  const stageName = data?.stages.find((s) => s.id === stage)?.name ?? '';
  return (
    <Dialog.Root open onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/60" />
        <Dialog.Content data-testid="model-library" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] flex h-[min(760px,92vh)] w-[min(1040px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
          <header className="flex shrink-0 items-center gap-4 px-6 pb-3 pt-5">
            <Dialog.Title className="text-[18px] font-semibold">从官方模型库加</Dialog.Title>
            <Dialog.Close aria-label="关上" className="ml-auto rounded-full p-2 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </header>
          <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] px-6 pb-4">
            <StudioSelect ariaLabel="加到哪个环节" testId="library-stage" className="min-w-[180px]" value={stage} onValueChange={setStage} options={data?.stages.map((s) => ({ value: s.id, label: s.name })) ?? []} />
            <label className="flex min-w-[240px] flex-1 items-center gap-2 rounded-full border border-[var(--border)] px-4 py-1.5 focus-within:border-[var(--accent)]">
              <Search className="h-4 w-4 shrink-0 text-[var(--muted)]" />
              <input value={words} onChange={(e) => setWords(e.target.value)} aria-label="搜模型" placeholder="搜名字或用途，比如：首尾帧" className="min-w-0 flex-1 bg-transparent text-[13px] placeholder:text-[var(--muted-dim)] focus-visible:!outline-none" />
              {isFetching && <Loader2 aria-label="正在找" className="h-4 w-4 animate-spin text-[var(--muted)] motion-reduce:animate-none" />}
            </label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {error && <p role="alert" className="text-[13.5px]">{(error as Error).message}</p>}
            {!error && data?.items.length === 0 && <p className="text-[13.5px] text-[var(--muted)]">没有找到，换个词试试。</p>}
            <ul className="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
              {!error && data?.items.map((m) => (
                <li key={m.template} data-testid="library-item" className="flex min-w-0 flex-col text-[13px]">
                  <img src={m.picture} alt="" loading="lazy" className="aspect-video w-full rounded-xl bg-[var(--bg)] object-cover" />
                  <h3 className="mt-3 text-[14px] font-medium leading-snug">{m.title}</h3>
                  <p className="mt-1 line-clamp-3 leading-relaxed text-[var(--muted)]" title={m.about}>{m.about}</p>
                  <div className="mt-auto flex items-center justify-between gap-3 pt-3">
                    <span className="text-[12.5px] text-[var(--muted)]">{m.size ? `要下载约 ${Math.max(1, Math.round(m.size / 2 ** 30))} G` : '官方没写大小'}</span>
                    {m.added ? (
                      <span className="text-[12.5px] text-[var(--success)]">已经加了</span>
                    ) : (
                      <button type="button" aria-label={`加上 ${m.title}`} disabled={act.isPending} onClick={() => act.mutate(async () => (await narralumeApi.addFromLibrary(stage, m.template), `已加到“${stageName}”`))} className={BUTTON}>
                        <Plus className="h-3.5 w-3.5" />
                        加上
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

/** 自己加进来的一份：能不能用、还缺什么，更新、退回、删文件、去掉。 */
const Added: React.FC<{ stage: KitStage; item: KitCard; act: ReturnType<typeof useAct> }> = ({ stage, item, act }) => {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const used = stage.choice.workflow === item.id;
  const lacking = item.missing ?? [];
  const ready = item.recognized && lacking.length === 0;
  const button = (label: string, run: () => Promise<string>, off = false) => (
    <button type="button" disabled={off || act.isPending} onClick={() => act.mutate(run)} className={BUTTON}>
      {label}
    </button>
  );
  return (
    <li data-testid="added-model" className="space-y-2.5 px-5 py-4 text-[13.5px] text-[var(--text)]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="min-w-0">
          {item.name}
          <span className="ml-2 text-[12.5px] text-[var(--muted)]">{stage.name}</span>
          {used && <span className="ml-2 rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] text-[var(--accent)]">已显式指定，不静默替换</span>}
        </span>
        <span className={`text-[12.5px] ${ready ? 'text-[var(--success)]' : 'text-[var(--muted)]'}`}>
          {!item.recognized ? '等显卡电脑检查过才能用' : lacking.length ? `还缺 ${lacking.length} 个文件` : used ? '正在用' : '能用'}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {!item.recognized && button('检查一遍', async () => (await narralumeApi.recognizeKitItem(item.id), '已经让显卡电脑去检查了'))}
        {lacking.some((f) => f.url) && button('下载', async () => (await narralumeApi.downloadForKitItem(item.id), '开始下载了，进度在下面那台电脑里看'))}
        {(ready || used) && button(used ? '不用它了' : '这个环节就用它', async () => (await narralumeApi.chooseKit(stage.id, '', { ...stage.choice, workflow: used ? '' : item.id }), used ? `“${stage.name}”换回自动挑` : `“${stage.name}”以后都用它`))}
        {button('更新', async () => ((await narralumeApi.renewKitItem(item.id)).changed ? '更新好了，旧的一版还留着' : '已经是最新的'))}
        {item.current > 0 && button('退回上一版', async () => (await narralumeApi.restoreKitItem(item.id, item.current - 1), '退回去了'))}
        {(item.files ?? 0) > 0 && button('删掉文件', async () => {
          if (!(await confirm({ title: '删掉模型文件', description: `从显卡电脑上删掉“${item.name}”的模型文件？别的模型也要用的会留下。以后想用要重新下载。`, confirmLabel: '删掉文件', danger: true }))) return '没有删';
          await narralumeApi.removeModel({ item: item.id });
          return '开始删了';
        })}
        {button('去掉', async () => {
          if (!(await confirm({ title: '移出当前环节', description: `把“${item.name}”从“${stage.name}”里去掉？已经下载的模型文件不会删，想腾地方请先点“删掉文件”。`, confirmLabel: '去掉', danger: true }))) return '没有去掉';
          await narralumeApi.deleteKitItem(item.id);
          return '去掉了';
        })}
      </div>
      {confirmDialog}
    </li>
  );
};

/** 平台能用哪些模型：开关、从官方库加新的、管自己加的。 */
export const ModelShelf: React.FC = () => {
  const [adding, setAdding] = useState(false);
  const act = useAct();
  const models = useQuery({ queryKey: ['models'], queryFn: narralumeApi.listModels });
  const stages = useQuery({ queryKey: ['kit-stages', ''], queryFn: () => narralumeApi.listStages(), refetchInterval: 10_000 });
  const allStages = (stages.data?.groups ?? []).flatMap((g) => g.stages);
  const added = allStages.flatMap((stage) => stage.items.filter((i) => i.official).map((item) => ({ stage, item })));
  const explicitStages = allStages.filter((s) => Boolean(s.choice.engine || s.choice.model || s.choice.workflow));
  const modelItems = (models.data?.items ?? []) as ModelEntryEx[];
  const error = models.error ?? stages.error;
  return (
    <div className="space-y-8 pb-4">
      {error && <p role="alert" className="text-[13.5px]">{(error as Error).message}</p>}
      {explicitStages.length > 0 && (
        <section data-testid="explicit-model-notice" className="space-y-2 rounded-2xl border border-[var(--accent)] bg-[var(--accent-soft)] px-5 py-3.5 text-[13px] text-[var(--text)]">
          <p className="font-medium">已显式指定，不静默替换；环境不兼容时会直接提示</p>
          <ul className="space-y-1 text-[12.5px] text-[var(--muted)]">
            {explicitStages.map((s) => {
              const wfName = s.items.find((i) => i.id === s.choice.workflow)?.name;
              const modelName = s.models.find((m) => m.id === s.choice.model)?.name ?? s.choice.model;
              const engineName = s.engines.find((e) => e.id === s.choice.engine)?.name ?? s.choice.engine;
              const picked = [engineName && `引擎：${engineName}`, modelName && `模型：${modelName}`, wfName && `工作流：${wfName}`].filter(Boolean).join(' · ');
              return <li key={s.id}>{s.name}：{picked}</li>;
            })}
          </ul>
        </section>
      )}
      {added.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-[15px] font-medium text-[var(--text)]">从官方模型库加的</h3>
          <ul className={LIST}>
            {added.map(({ stage, item }) => (
              <Added key={item.id} stage={stage} item={item} act={act} />
            ))}
          </ul>
        </section>
      )}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-[15px] font-medium text-[var(--text)]">能用的模型</h3>
          <button type="button" data-testid="open-library" onClick={() => setAdding(true)} className={BUTTON}>
            <Plus className="h-3.5 w-3.5" />
            从官方模型库加
          </button>
        </div>
        <p className="text-[13px] text-[var(--muted)]">关掉的模型，自动挑选时不再用它。文件还在，随时能再打开。</p>
        <ul className={LIST}>
          {modelItems.map((m) => {
            const scoreLabel = formatVbench(m);
            const trustLabel = m.trusted || m.verified || m.trust_status === 'verified' ? '校验通过' : m.ready === true ? '已检查可用' : m.ready === false ? '待补文件' : null;
            return (
              <li key={m.id} data-testid={`model-${m.id}`} className="flex items-center justify-between gap-4 px-5 py-3.5 text-[13.5px] text-[var(--text)]">
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <span>{m.family}</span>
                  <span className="text-[12.5px] text-[var(--muted)]">{m.tasks.map((x) => JOB_NAMES[x] ?? x).join('、')}</span>
                  {(m.dynamic || m.id.startsWith('workflow:')) && <span className="rounded-md bg-[var(--bg)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">官方模型库</span>}
                  {trustLabel && (
                    <span className={`inline-flex items-center gap-1 rounded-md bg-[var(--bg)] px-1.5 py-0.5 text-[11px] ${m.ready === false ? 'text-[var(--warning)]' : 'text-[var(--success)]'}`}>
                      <ShieldCheck className="h-3 w-3" />{trustLabel}
                    </span>
                  )}
                  {scoreLabel && <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] text-[var(--accent)]">{scoreLabel}</span>}
                </span>
                <StudioSwitch ariaLabel={`使用 ${m.family}`} checked={m.on} onCheckedChange={(on) => act.mutate(async () => (await narralumeApi.switchModel(m.id, on), on ? `${m.family} 打开了` : `${m.family} 关掉了`))} />
              </li>
            );
          })}
        </ul>
      </section>
      {adding && <Library onClose={() => setAdding(false)} />}
    </div>
  );
};

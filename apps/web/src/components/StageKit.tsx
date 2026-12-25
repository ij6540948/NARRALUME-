import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, Eye, History, Loader2, Plus, SlidersHorizontal, Trash2, Upload, WandSparkles, X } from 'lucide-react';

import { useConfirm } from '@/components/ConfirmDialog';
import { LoraImport, LoraTune } from '@/components/LoraKit';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { KitChoice, KitItem, KitKind, KitStage, KitStageDetail } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const TAB: Record<KitKind, string> = { model: '模型', prompt: '提示词', skill: '技能', workflow: '工作流', lora: '画风与人物' };
const BUTTON = 'flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const MAIN = 'btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13px] font-medium disabled:opacity-50';
const TEXT = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 text-[13.5px] leading-relaxed text-[var(--text)]';
const BUILTIN = 'builtin';
const NONE = 'none';

type Attempt = (action: () => Promise<unknown>, done?: string) => Promise<boolean>;

/** 旧版本：看得到什么时候改的，支持先预览该版内容再决定是否回滚。 */
const Versions: React.FC<{ item: KitItem; onRestore: (version: number) => void }> = ({ item, onRestore }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [previewVer, setPreviewVer] = useState<number | null>(null);
  const [previewBody, setPreviewBody] = useState('');
  const [loadingVer, setLoadingVer] = useState<number | null>(null);
  const openPreview = async (version: number) => {
    if (previewVer === version) return setPreviewVer(null);
    setLoadingVer(version);
    try {
      const res = await narralumeApi.getKitItemVersion(item.id, version);
      setPreviewVer(version);
      setPreviewBody(res.body);
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setLoadingVer(null);
    }
  };
  return (
    <details className="border-t border-[var(--border-subtle)] pt-3 text-[13px]">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[var(--muted)] hover:text-[var(--text)]">
        <History className="h-4 w-4" />
        改过的每一版（{item.history.length}）
      </summary>
      <ul className="mt-2 max-h-[220px] space-y-1 overflow-y-auto">
        {[...item.history].reverse().map((h) => (
          <li key={h.version} className="space-y-1.5 rounded-lg px-2 py-1.5 hover:bg-[var(--surface-hover)]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[var(--text)]">{h.note}</span>
              <span className="flex items-center gap-3 text-[12px] text-[var(--muted)]">
                {new Date(h.at).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}
                {item.kind !== 'workflow' && (
                  <button type="button" data-testid={`kit-preview-ver-${h.version}`} disabled={loadingVer === h.version} onClick={() => void openPreview(h.version)} className="inline-flex items-center gap-1 text-[var(--muted)] hover:text-[var(--text)]">
                    <Eye className="h-3.5 w-3.5" />
                    {previewVer === h.version ? '收起预览' : '预览此版内容'}
                  </button>
                )}
                {h.version === item.current ? '现在用的' : (
                  <button type="button" onClick={() => onRestore(h.version)} className="text-[var(--accent)]">
                    回到这版
                  </button>
                )}
              </span>
            </div>
            {previewVer === h.version && (
              <pre data-testid="kit-version-preview" className="max-h-[160px] overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] p-2.5 font-[inherit] text-[12px] leading-relaxed text-[var(--text)]">
                {previewBody || '（空内容）'}
              </pre>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
};

/** 改文字的地方：能直接改，也能说一句让 AI 改，改完先给你看。 */
const Words: React.FC<{ stage: string; item: KitItem; attempt: Attempt; reload: () => void }> = ({ stage, item, attempt, reload }) => {
  const [text, setText] = useState(item.body ?? '');
  const [want, setWant] = useState('');
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(item.body ?? ''), [item.body]);
  const polish = async () => {
    setBusy(true);
    await attempt(async () => {
      const made = await narralumeApi.polishPrompt(stage, text, want);
      setText(made.text);
      setWhy(made.why);
      setWant('');
    });
    setBusy(false);
  };
  return (
    <>
      <textarea data-testid="kit-text" value={text} onChange={(e) => setText(e.target.value)} aria-label={item.name} className={`${TEXT} min-h-[240px] flex-1 resize-none`} />
      {why && <p role="status" className="text-[13px] text-[var(--muted)]">{why}　觉得合适就存下来，不合适点“不要了”。</p>}
      <div className="flex items-center gap-2 rounded-full border border-[var(--border)] py-1 pl-4 pr-1 focus-within:border-[var(--accent)]">
        <WandSparkles className="h-4 w-4 shrink-0 text-[var(--accent)]" />
        <input value={want} onChange={(e) => setWant(e.target.value)} aria-label="让 AI 帮你改" placeholder="让 AI 帮你改，比如：节奏更快，多用特写" className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
        <button type="button" disabled={busy || !want.trim()} onClick={() => void polish()} className={BUTTON}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
          改
        </button>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" disabled={text === item.body} onClick={() => (setText(item.body ?? ''), setWhy(''))} className={BUTTON}>
          不要了
        </button>
        <button type="button" data-testid="kit-save" disabled={text === item.body || !text.trim()} onClick={() => void attempt(() => narralumeApi.editKitItem(item.id, { body: text, note: why ? 'AI 帮着改的' : '改了内容' }), '存好了，旧的一版也留着').then((ok) => ok && (setWhy(''), reload()))} className={MAIN}>
          存下来
        </button>
      </div>
    </>
  );
};

/** 工作流：平台给的内容往哪里填、图片从哪里进、还缺什么模型。 */
const Flow: React.FC<{ item: KitItem; attempt: Attempt; reload: () => void }> = ({ item, attempt, reload }) => {
  const [slots, setSlots] = useState(item.fill?.slots ?? {});
  const [inputs, setInputs] = useState(item.fill?.inputs ?? {});
  useEffect(() => {
    setSlots(item.fill?.slots ?? {});
    setInputs(item.fill?.inputs ?? {});
  }, [item.fill]);
  if (!item.recognized) {
    const failed = item.checking?.state === 'failed';
    return (
      <div className="space-y-4 text-[13.5px] leading-relaxed text-[var(--text)]">
        <p>{item.checking && !failed ? '显卡电脑正在认这份工作流，认完会告诉你往哪里填内容、还缺哪些模型。' : failed ? `没认出来：${item.checking?.detail}` : '还没有认过。要有一台能做这个环节的显卡电脑在线，认一遍才能用。'}</p>
        <button type="button" onClick={() => void attempt(() => narralumeApi.recognizeKitItem(item.id)).then(reload)} className={BUTTON}>
          {item.checking && !failed && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
          认一遍
        </button>
      </div>
    );
  }
  const name = (s: NonNullable<KitItem['slots']>[number]) => `${s.node_type} ${s.address}${s.current_value ? `（${String(s.current_value).slice(0, 18)}）` : ''}`;
  const changed = JSON.stringify([slots, inputs]) !== JSON.stringify([item.fill?.slots, item.fill?.inputs]);
  return (
    <div className="space-y-5 text-[13.5px] text-[var(--text)]">
      <p className="text-[var(--muted)]">做的时候，系统会把下面这些内容填进你的工作流。已经按名字对好了，不对就改。</p>
      <ul className="space-y-2.5">
        {Object.entries(item.fields ?? {}).map(([key, label]) => (
          <li key={key} className="flex items-center justify-between gap-4">
            <span>{label}</span>
            <StudioSelect
              ariaLabel={label}
              className="w-[300px]"
              value={slots[key] ?? NONE}
              onValueChange={(v) => setSlots((now) => Object.fromEntries(Object.entries({ ...now, [key]: v }).filter(([, a]) => a !== NONE)))}
              options={[{ value: NONE, label: '不填，用工作流里写好的' }, ...(item.slots ?? []).map((s) => ({ value: s.address, label: name(s) }))]}
            />
          </li>
        ))}
        {Object.entries(inputs).map(([kind, list]) => (
          <li key={kind} className="flex items-start justify-between gap-4">
            <span>{item.media?.[kind]}</span>
            <span className="space-y-1.5">
              {list.map((address, i) => (
                <span key={address} className="flex w-[300px] items-center justify-between rounded-lg border border-[var(--border)] px-3 py-1.5 text-[12.5px]">
                  第 {i + 1} 个：{address}
                  <button type="button" aria-label={`不用第 ${i + 1} 个`} onClick={() => setInputs({ ...inputs, [kind]: list.filter((a) => a !== address) })} className="text-[var(--muted)] hover:text-[var(--error)]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
      {changed && (
        <button type="button" onClick={() => void attempt(() => narralumeApi.editKitItem(item.id, { slots, inputs }), '存好了').then(reload)} className={`${MAIN} ml-auto`}>
          存下来
        </button>
      )}
      {item.missing!.length > 0 ? (
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
          <p className="text-[var(--warning)]">还缺 {item.missing!.length} 个模型，下好才能用：</p>
          <ul className="space-y-1 text-[12.5px] text-[var(--muted)]">
            {item.missing!.map((m) => (
              <li key={m.filename} className="break-all">
                {m.folder}/{m.filename}
                {!m.url && '（工作流里没写下载地址，要自己放进去）'}
              </li>
            ))}
          </ul>
          {item.missing!.some((m) => m.url) && (
            <button type="button" onClick={() => void attempt(() => narralumeApi.downloadForKitItem(item.id), '开始下载了，在设置的电脑和显卡里能看到进度')} className={BUTTON}>
              <Download className="h-3.5 w-3.5" />
              下载缺的模型
            </button>
          )}
        </div>
      ) : (
        <p className="border-t border-[var(--border-subtle)] pt-4 text-[var(--success)]">需要的模型都齐了，可以直接用。</p>
      )}
    </div>
  );
};

const Kit: React.FC<{ stage: string; projectId?: string; title?: string; onClose: () => void }> = ({ stage, projectId, title, onClose }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const [mine, setMine] = useState<boolean | null>(null); // 只给这部片子设置
  const [tab, setTab] = useState<KitKind>('model');
  const [open, setOpen] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const { data, error } = useQuery({ queryKey: ['kit', stage, projectId ?? ''], queryFn: () => narralumeApi.getStage(stage, projectId) });
  const shared = useQuery({ queryKey: ['kit', stage, ''], queryFn: () => narralumeApi.getStage(stage), enabled: Boolean(projectId) }).data;
  const single = mine ?? data?.own ?? false;
  const view: KitStageDetail | undefined = !projectId || single ? data : shared;
  const item = useQuery({
    queryKey: ['kit-item', open],
    queryFn: () => narralumeApi.getKitItem(open),
    enabled: Boolean(open && open !== BUILTIN),
    refetchInterval: (q) => (q.state.data?.checking && q.state.data.checking.state !== 'failed' ? 3000 : false),
  }).data;
  const reload = () => {
    void cache.invalidateQueries({ queryKey: ['kit'] });
    void cache.invalidateQueries({ queryKey: ['kit-stages'] });
    void cache.invalidateQueries({ queryKey: ['kit-item'] });
  };
  const attempt: Attempt = async (action, done) => {
    try {
      await action();
      if (done) setToast(done);
      return true;
    } catch (err) {
      setToast((err as Error).message);
      return false;
    }
  };
  const save = (choice: KitChoice | null) => {
    const target = single || !choice ? (projectId ?? '') : '';
    return attempt(async () => {
      const updated = await narralumeApi.chooseKit(stage, target, choice);
      cache.setQueryData(['kit', stage, target], updated);
    }).then((ok) => {
      if (ok) {
        void cache.invalidateQueries({ queryKey: ['kit', stage] });
        void cache.invalidateQueries({ queryKey: ['kit-stages'] });
      }
    });
  };
  const pick = (patch: Partial<KitChoice>) => view && void save({ ...view.choice, ...patch });
  const bring = (made: KitItem) => (reload(), setTab(made.kind), setOpen(made.id));
  const add = () =>
    view &&
    void attempt(async () => {
      const name = `我的${TAB[tab]} ${view.items.filter((i) => i.kind === tab).length + 1}`;
      bring(await narralumeApi.newKitItem(stage, tab === 'workflow' ? { kind: tab, name, template: view.builtin.workflows[0].template } : { kind: tab, name, body: tab === 'prompt' ? view.builtin.prompt : '# 这个技能要做到的事\n\n' }));
    });
  const used = (id: string) => (tab === 'prompt' ? view?.choice.prompt === id : tab === 'workflow' ? view?.choice.workflow === id : tab === 'lora' ? view?.choice.loras.includes(id) : view?.choice.skills.includes(id));
  const use = (id: string) => {
    if (tab === 'skill') pick({ skills: used(id) ? view!.choice.skills.filter((s) => s !== id) : [...view!.choice.skills, id] });
    else if (tab === 'lora') pick({ loras: used(id) ? view!.choice.loras.filter((s) => s !== id) : [...view!.choice.loras, id].slice(-3) });
    else pick({ [tab]: used(id) ? '' : id });
  };
  const line = 'flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13.5px] hover:bg-[var(--surface-hover)] aria-[current=true]:bg-[var(--accent-soft)]';
  const { confirm, dialog: confirmDialog } = useConfirm();

  return (
    <Dialog.Root open onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/60" />
        <Dialog.Content data-testid="stage-kit" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] flex h-[min(760px,92vh)] w-[min(1040px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
          <header className="flex shrink-0 items-center gap-4 px-6 pb-3 pt-5">
            <Dialog.Title className="text-[18px] font-semibold">{title ?? data?.name}</Dialog.Title>
            {projectId && (
              <div role="radiogroup" aria-label="用在哪里" className="flex rounded-full bg-[var(--bg)] p-1 text-[12.5px]">
                {([[false, '所有片子'], [true, '只这部片子']] as const).map(([v, label]) => (
                  <button key={label} type="button" role="radio" aria-checked={single === v} onClick={() => (setMine(v), !v && data?.own && void save(null))} className={`rounded-full px-3.5 py-1 ${single === v ? 'bg-[var(--accent-soft)]' : 'text-[var(--muted)]'}`}>
                    {label}
                  </button>
                ))}
              </div>
            )}
            <Dialog.Close aria-label="关上" className="ml-auto rounded-full p-2 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </header>
          {error && <p role="alert" className="px-6">{(error as Error).message}</p>}
          {view && (
            <Tabs.Root value={tab} onValueChange={(v) => { setTab(v as KitKind); setOpen(''); }} className="flex min-h-0 flex-1 flex-col">
              <Tabs.List className="flex shrink-0 gap-6 border-b border-[var(--border-subtle)] px-6 text-[14px]">
                {view.kinds.map((k) => (
                  <Tabs.Trigger key={k} value={k} data-testid={`kit-tab-${k}`} className="-mb-px border-b-2 border-transparent py-2.5 text-[var(--muted)] hover:text-[var(--text)] data-[state=active]:border-[var(--accent)] data-[state=active]:text-[var(--text)]">
                    {TAB[k]}
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
              {tab === 'model' ? (
                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-6 py-5">
                  {view.engines.length > 1 && (
                    <section className="space-y-3 pb-4">
                      <h3 className="text-[14px] font-medium">用哪个本地引擎</h3>
                      <div role="radiogroup" aria-label="用哪个本地引擎" className="grid grid-cols-3 gap-2.5">
                        {[{ id: '', name: '按情况自动分', good_for: ['平常的镜头给主引擎，它做不了或没开着时给第二引擎'] }, ...view.engines].map((e) => (
                          <button key={e.id} type="button" role="radio" data-testid={`kit-engine-${e.id || 'auto'}`} aria-checked={view.choice.engine === e.id} onClick={() => pick({ engine: e.id, ...(e.id && !view.models.find((m) => m.id === view.choice.model)?.engines?.includes(e.id) ? { model: '' } : {}) })} className="flex flex-col rounded-2xl border border-[var(--border)] px-4 py-3 text-left hover:border-[var(--accent)] aria-checked:border-[var(--accent)] aria-checked:bg-[var(--accent-soft)]">
                            <span className="block text-[14px]">{e.name}</span>
                            <span className="mt-1 block text-[12.5px] leading-relaxed text-[var(--muted)]">{e.good_for.join('；')}</span>
                          </button>
                        ))}
                      </div>
                      <h3 className="pt-3 text-[14px] font-medium">用哪个模型</h3>
                    </section>
                  )}
                  {[{ id: '', name: view.writing ? '用 AI 自己默认的' : '自动挑合适的' }, ...view.models.filter((m) => !view.choice.engine || !m.engines || m.engines.includes(view.choice.engine))].map((m) => (
                    <button key={m.id} type="button" data-testid={`kit-model-${m.id || 'auto'}`} aria-pressed={view.choice.model === m.id} onClick={() => pick({ model: m.id })} className="flex w-full items-center justify-between rounded-2xl border border-[var(--border)] px-5 py-3.5 text-left text-[14px] hover:border-[var(--accent)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]">
                      {m.name}
                      {view.choice.model === m.id && <Check className="h-4 w-4 text-[var(--accent)]" />}
                    </button>
                  ))}
                  {view.writing && (
                    <label className="block pt-3 text-[13px] text-[var(--muted)]">
                      别的型号，填它的全名
                      <input key={view.choice.model} defaultValue={view.models.some((m) => m.id === view.choice.model) ? '' : view.choice.model} onBlur={(e) => e.target.value.trim() && pick({ model: e.target.value.trim() })} className={`${TEXT} mt-1.5`} />
                    </label>
                  )}
                  {view.choice.workflow && <p className="pt-2 text-[13px] text-[var(--muted)]">现在用的是你自己的工作流，模型以工作流里的为准。</p>}
                </div>
              ) : (
                <div className="grid min-h-0 flex-1 grid-cols-[290px_minmax(0,1fr)]">
                  <div className="flex min-h-0 flex-col border-r border-[var(--border-subtle)] p-3">
                    <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
                      <button type="button" aria-current={open === BUILTIN || !open} onClick={() => setOpen(BUILTIN)} className={line}>
                        <span className="min-w-0 flex-1 truncate">{tab === 'lora' ? '导入一个' : '自带的'}</span>
                        {tab !== 'lora' && (tab === 'skill' ? !view.choice.only_mine : !view.choice[tab]) && <Check className="h-4 w-4 text-[var(--accent)]" />}
                      </button>
                      {view.items.filter((i) => i.kind === tab).map((i) => (
                        <button key={i.id} type="button" data-testid="kit-item" aria-current={open === i.id} onClick={() => setOpen(i.id)} className={line}>
                          <span className="min-w-0 flex-1 truncate">{i.name}</span>
                          {used(i.id) && <Check aria-label="在用" className="h-4 w-4 text-[var(--accent)]" />}
                        </button>
                      ))}
                    </div>
                    <div className={tab === 'lora' ? 'hidden' : 'flex gap-2 pt-3'}>
                      <button type="button" data-testid="kit-new" onClick={add} className={BUTTON}>
                        <Plus className="h-3.5 w-3.5" />
                        新建
                      </button>
                      <button type="button" onClick={() => file.current?.click()} className={BUTTON}>
                        <Upload className="h-3.5 w-3.5" />
                        上传
                      </button>
                      <input
                        ref={file}
                        type="file"
                        hidden
                        data-testid="kit-upload"
                        accept={tab === 'workflow' ? '.json' : tab === 'skill' ? '.md,.txt,.zip,.json' : '.txt,.md,.json'}
                        onChange={(e) => {
                          const picked = e.target.files?.[0];
                          e.target.value = '';
                          if (picked) void attempt(async () => bring(await narralumeApi.uploadKitItem(stage, tab, picked)));
                        }}
                      />
                    </div>
                  </div>
                  <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-6 py-4">
                    {open && open !== BUILTIN ? (
                      item?.id === open && (
                        <>
                          <div className="flex items-center gap-2">
                            <input key={item.name} defaultValue={item.name} aria-label="名字" onBlur={(e) => e.target.value.trim() && e.target.value !== item.name && void attempt(() => narralumeApi.editKitItem(item.id, { name: e.target.value })).then(reload)} className="min-w-0 flex-1 rounded-lg bg-transparent px-2 py-1 text-[16px] font-medium hover:bg-[var(--surface-hover)]" />
                            <a href={`/api/v1/toolbox/items/${item.id}/export`} download aria-label="导出" title="导出" className="rounded-full p-2 text-[var(--muted)] hover:text-[var(--text)]">
                              <Download className="h-4 w-4" />
                            </a>
                            <button
                              type="button"
                              aria-label="删掉"
                              title="删掉"
                              onClick={() => void confirm({ title: '删掉配置项', description: `删掉“${item.name}”？连同改过的每一版都会删掉，找不回来。`, confirmLabel: '删掉', danger: true }).then((ok) => { if (ok) void attempt(() => narralumeApi.deleteKitItem(item.id)).then((done) => done && (setOpen(''), reload())); })}
                              className="rounded-full p-2 text-[var(--muted)] hover:text-[var(--error)]"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                            <button type="button" data-testid="kit-use" aria-pressed={used(item.id)} disabled={item.kind === 'workflow' && !item.recognized} onClick={() => use(item.id)} className={used(item.id) ? BUTTON : MAIN}>
                              {used(item.id) ? '不用它了' : '用这个'}
                            </button>
                          </div>
                          {item.kind === 'workflow' ? <Flow item={item} attempt={attempt} reload={reload} /> : item.lora ? <LoraTune key={`${item.id}-${item.current}`} item={item} onSaved={reload} /> : <Words key={`${item.id}-${item.current}`} stage={stage} item={item} attempt={attempt} reload={reload} />}
                          <Versions item={item} onRestore={(version) => void attempt(() => narralumeApi.restoreKitItem(item.id, version)).then(reload)} />
                        </>
                      )
                    ) : tab === 'lora' ? (
                      <LoraImport stage={stage} onDone={(id) => (reload(), setOpen(id))} />
                    ) : tab === 'prompt' ? (
                      <>
                        <pre className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap font-[inherit] text-[13.5px] leading-relaxed">{view.builtin.prompt === '{prompt}' ? '原样使用你写的画面描述，不加别的。想每次都带上固定的画风或要求，点“新建”，在 {prompt} 前后写上就行。' : view.builtin.prompt}</pre>
                        {view.choice.prompt && <button type="button" onClick={() => pick({ prompt: '' })} className={`${MAIN} self-end`}>用回自带的</button>}
                      </>
                    ) : tab === 'skill' ? (
                      <>
                        <label className="flex items-center justify-between gap-4 text-[13.5px]">
                          自带的方法也一起用
                          <StudioSwitch ariaLabel="自带的方法也一起用" checked={!view.choice.only_mine} onCheckedChange={(on) => pick({ only_mine: !on })} />
                        </label>
                        {view.builtin.skills.map((s) => (
                          <details key={s.name} className="border-t border-[var(--border-subtle)] pt-3 text-[13px]">
                            <summary className="cursor-pointer">{s.name}</summary>
                            <pre className="mt-2 max-h-[320px] overflow-y-auto whitespace-pre-wrap font-[inherit] leading-relaxed text-[var(--muted)]">{s.body}</pre>
                          </details>
                        ))}
                        {view.builtin.skills.length === 0 && <p className="text-[13.5px] text-[var(--muted)]">这个环节没有自带方法，可以放进你自己的。</p>}
                      </>
                    ) : (
                      <>
                        <p className="text-[13.5px] text-[var(--muted)]">自带的都是官方默认工作流，按你给的素材自动挑一份。想改，就复制一份成自己的。</p>
                        <ul className="space-y-2">
                          {view.builtin.workflows.map((w) => (
                            <li key={w.template} className="flex items-center justify-between gap-4 rounded-2xl border border-[var(--border)] px-4 py-3 text-[13.5px]">
                              <span className="min-w-0">
                                {w.model}
                                <span className="block truncate text-[12px] text-[var(--muted)]">{w.template}</span>
                              </span>
                              <button type="button" onClick={() => void attempt(async () => bring(await narralumeApi.newKitItem(stage, { kind: 'workflow', name: `${w.model}（我的）`, template: w.template })))} className={BUTTON}>
                                复制成我的
                              </button>
                            </li>
                          ))}
                        </ul>
                        {view.choice.workflow && <button type="button" onClick={() => pick({ workflow: '' })} className={`${MAIN} self-end`}>用回自带的</button>}
                      </>
                    )}
                  </div>
                </div>
              )}
            </Tabs.Root>
          )}
        </Dialog.Content>
      </Dialog.Portal>
      {confirmDialog}
    </Dialog.Root>
  );
};

/** 每个环节旁边的小按钮：现在用什么一眼看到，点开只管这一个环节的模型、提示词、技能和工作流。 */
export const StageKit: React.FC<{ stage: string; projectId?: string; name?: string; className?: string; summary?: KitStage }> = ({ stage, projectId, name, className = BUTTON, summary }) => {
  const [open, setOpen] = useState(false);
  const { data: fetched } = useQuery({ queryKey: ['kit', stage, projectId ?? ''], queryFn: () => narralumeApi.getStage(stage, projectId), enabled: !summary });
  const data = summary ?? fetched;
  const c = data?.choice;
  const named = (id?: string) => data?.items.find((i) => i.id === id)?.name;
  const now = c && (named(c.workflow) ?? data.models.find((m) => m.id === c.model)?.name ?? (c.model || '自动'));
  const extra = c ? [named(c.prompt), ...c.skills.map(named), ...c.loras.map(named)].filter(Boolean).length : 0;
  return (
    <>
      <button type="button" data-testid={`kit-${stage}`} title={`${name ?? data?.name ?? ''}用什么模型、提示词${data?.writing ? '和技能' : '和工作流'}`} onClick={() => setOpen(true)} className={className}>
        <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--muted)]" />
        <span className="text-[var(--muted)]">{name ?? data?.name}</span>
        <span className="max-w-[140px] truncate">{now ?? '…'}</span>
        {extra > 0 && <span aria-label={`另外用了 ${extra} 份自己的`} className="rounded-full bg-[var(--accent-soft)] px-1.5 text-[11px]">+{extra}</span>}
      </button>
      {open && <Kit stage={stage} projectId={projectId} title={name} onClose={() => setOpen(false)} />}
    </>
  );
};

/** 全部环节一览，按写作、造型、图片、视频、声音分开。 */
export const StageList: React.FC<{ projectId?: string; className?: string }> = ({ projectId, className = 'space-y-6' }) => {
  const { data, error } = useQuery({ queryKey: ['kit-stages', projectId ?? ''], queryFn: () => narralumeApi.listStages(projectId) });
  if (error) return <p role="alert">{(error as Error).message}</p>;
  return (
    <div className={className}>
      {data?.groups.map((g) => (
        <section key={g.id} className="space-y-2">
          <h3 className="text-[13px] text-[var(--muted)]">{g.name}</h3>
          <div className="flex flex-wrap gap-2">
            {g.stages.map((s) => (
              <StageKit key={s.id} stage={s.id} projectId={projectId} summary={s} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};

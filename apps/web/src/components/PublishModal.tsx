import React, { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Check, Plus, QrCode, Send, Sparkles, Trash2, X } from 'lucide-react';

import { DeliveryNote } from '@/components/LiveStage';

import { ApiError, narralumeApi } from '@/lib/api';
import type { PublishAccount, PublishPlatform } from '@/lib/types';
import { Choice, Option, PILL, PRIMARY, Spin } from '@/pages/media/ui';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[14px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const KEY = ['publish'];
const STATE = { new: '没登录', waiting: '等你扫码', ready: '已登录', expired: '要重新登录' };

/** 一个账号：点一下选上；没登录就在这里扫码。 */
const Account: React.FC<{ account: PublishAccount; platform: PublishPlatform; on: boolean; onToggle: () => void }> = ({ account, platform, on, onToggle }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const again = { onSuccess: () => cache.invalidateQueries({ queryKey: KEY }), onError: (err: Error) => setToast(err.message) };
  const login = useMutation({ mutationFn: () => narralumeApi.publishLogin(account.id), ...again });
  const remove = useMutation({ mutationFn: () => narralumeApi.removePublishAccount(account.id), ...again });
  const ready = account.state === 'ready';
  return (
    <li data-testid={`account-${account.platform}`} className="border-b border-[var(--border-subtle)] py-2.5 last:border-0">
      <div className="flex items-center gap-3">
        <input id={`to-${account.id}`} type="checkbox" checked={on && ready} disabled={!ready} onChange={onToggle} className="h-4 w-4 accent-[var(--accent)]" />
        <label htmlFor={`to-${account.id}`} className="min-w-0 flex-1 truncate text-[14px]">
          {platform.name}
          <span className="ml-2 text-[var(--muted)]">{account.name}</span>
        </label>
        {ready ? (
          <span className="flex items-center gap-1 text-[12.5px] text-[var(--muted)]">
            <Check className="h-3.5 w-3.5" />
            {STATE.ready}
          </span>
        ) : account.state === 'waiting' ? (
          <span className="flex items-center gap-1.5 text-[12.5px] text-[var(--muted)]">
            <Spin className="h-3.5 w-3.5" />
            {platform.login === 'headed' ? '在电脑弹出的窗口里登录' : account.code ? STATE.waiting : '正在取二维码'}
          </span>
        ) : (
          <button type="button" disabled={login.isPending} onClick={() => login.mutate()} className={PILL}>
            <QrCode className="h-3.5 w-3.5" />
            {account.state === 'expired' ? '重新登录' : platform.login === 'headed' ? '打开窗口登录' : '扫码登录'}
          </button>
        )}
        <button type="button" aria-label={`移除${platform.name}账号 ${account.name}`} title="移除账号，登录状态一起删掉" disabled={remove.isPending} onClick={() => remove.mutate()} className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      {account.code && (
        <figure className="mt-3 flex items-center gap-4 pl-7">
          <img src={account.code} alt={`${platform.name}登录二维码`} className="h-[150px] w-[150px] rounded-xl bg-white object-contain p-2" />
          <figcaption className="text-[13px] leading-relaxed text-[var(--muted)]">打开手机上的{platform.app}扫一扫，在手机上点确认。二维码过期会自动换新的。</figcaption>
        </figure>
      )}
    </li>
  );
};

/** 发布到平台：封面、文案、账号、时间都看过，再由用户点发布。 */
export const PublishModal: React.FC = () => {
  const { publishing, setPublishing, setToast } = useStudioStore();
  const cache = useQueryClient();
  const player = useRef<HTMLVideoElement>(null);
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: narralumeApi.publishOverview,
    enabled: Boolean(publishing),
    refetchInterval: (q) => (q.state.data?.accounts.some((a) => a.state === 'waiting') || q.state.data?.posts.some((p) => !JOB_ENDED.includes(p.state)) ? 2000 : false),
  });
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [tags, setTags] = useState('');
  const [perAccount, setPerAccount] = useState<Record<string, { title?: string; desc?: string; tags?: string; locale?: string; subtitle_language?: string }>>({});
  const [receiptJobId, setReceiptJobId] = useState('');
  const [receiptDraft, setReceiptDraft] = useState({ platform_post_id: '', locale: '', subtitle_language: '', receipt_note: '' });
  const [cover, setCover] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [when, setWhen] = useState('');
  const [adding, setAdding] = useState<PublishPlatform | null>(null);
  const [name, setName] = useState('');
  const [sure, setSure] = useState(false);
  const submitKeyRef = useRef('');
  const clearSubmitKey = () => { submitKeyRef.current = ''; };
  const refresh = () => cache.invalidateQueries({ queryKey: KEY });
  const failed = { onError: (err: Error) => setToast(err.message) };

  const platformOf = (id: string) => data!.platforms.find((p) => p.id === id)!;
  const chosen = (data?.accounts ?? []).filter((a) => picked.includes(a.id) && a.state === 'ready');
  const postDraftOf = (accountId: string) => {
    const custom = perAccount[accountId] ?? {};
    return {
      title: custom.title !== undefined ? custom.title : title,
      desc: custom.desc !== undefined ? custom.desc : desc,
      tags: custom.tags !== undefined ? custom.tags : tags,
      locale: custom.locale ?? '',
      subtitle_language: custom.subtitle_language ?? '',
    };
  };
  const setAccountPatch = (accountId: string, patch: Partial<{ title: string; desc: string; tags: string; locale: string; subtitle_language: string }>) => {
    clearSubmitKey();
    setPerAccount((prev) => ({ ...prev, [accountId]: { ...prev[accountId], ...patch } }));
  };
  const tooLongAccount = chosen.find((a) => {
    const lim = platformOf(a.platform).title;
    return lim !== null && postDraftOf(a.id).title.trim().length > lim;
  });
  const missingTitleAccount = chosen.find((a) => !postDraftOf(a.id).title.trim());
  const untimed = when ? chosen.filter((a) => !platformOf(a.platform).schedule) : [];
  const wrong = !chosen.length
    ? '还没有选发到哪里'
    : missingTitleAccount
      ? `${platformOf(missingTitleAccount.platform).name}还没有标题`
      : tooLongAccount
        ? `${platformOf(tooLongAccount.platform).name}标题最多 ${platformOf(tooLongAccount.platform).title} 个字`
        : untimed.length
          ? `${untimed.map((a) => platformOf(a.platform).name).join('、')}不能定时`
          : '';

  const write = useMutation({
    mutationFn: () => narralumeApi.publishCopy({ project_id: publishing!.projectId!, account_ids: chosen.map((a) => a.id) }),
    onSuccess: (r) => {
      clearSubmitKey();
      setTitle(r.title);
      setDesc(r.desc);
      setTags(r.tags.join(' '));
    },
    ...failed,
  });
  const shoot = useMutation({
    mutationFn: () => narralumeApi.publishCover(publishing!.assetId, player.current?.currentTime ?? 0),
    onSuccess: (r) => {
      clearSubmitKey();
      setCover(r.asset_id);
    },
    ...failed,
  });
  const add = useMutation({
    mutationFn: () => narralumeApi.addPublishAccount({ platform: adding!.id, name: name.trim() || '我的账号' }),
    onSuccess: async () => {
      setAdding(null);
      setName('');
      await refresh();
    },
    ...failed,
  });
  const [agreed, setAgreed] = useState<Record<string, true>>({});
  const [doubt, setDoubt] = useState<ApiError | null>(null); // 主控拿不准、要用户自己看一眼的
  const saveReceipt = useMutation({
    mutationFn: () =>
      narralumeApi.updatePublishReceipt(receiptJobId, {
        platform_post_id: receiptDraft.platform_post_id.trim() || null,
        locale: receiptDraft.locale.trim() || null,
        subtitle_language: receiptDraft.subtitle_language.trim() || null,
        receipt_note: receiptDraft.receipt_note.trim(),
      }),
    onSuccess: async () => {
      setReceiptJobId('');
      setToast('平台发布回执已回填，可供效果回流精确绑定');
      await refresh();
    },
    ...failed,
  });
  const send = useMutation({
    mutationFn: (more: Record<string, true>) => {
      if (!submitKeyRef.current) submitKeyRef.current = crypto.randomUUID();
      return narralumeApi.publish({
        ...more,
        asset_id: publishing!.assetId,
        project_id: publishing!.projectId ?? '',
        cover_id: cover,
        schedule: when || null,
        ...(publishing!.runId ? { run_id: publishing!.runId } : {}),
        ...(publishing!.variantId ? { variant_id: publishing!.variantId } : {}),
        idempotency_key: submitKeyRef.current,
        posts: chosen.map((a) => {
          const d = postDraftOf(a.id);
          return {
            account_id: a.id,
            title: d.title,
            desc: d.desc,
            tags: d.tags.split(/[\s,，#]+/).filter(Boolean),
            ...(publishing!.runId ? { run_id: publishing!.runId } : {}),
            ...(publishing!.variantId ? { variant_id: publishing!.variantId } : {}),
            ...(d.locale.trim() ? { locale: d.locale.trim() } : {}),
            ...(d.subtitle_language.trim() ? { subtitle_language: d.subtitle_language.trim() } : {}),
          };
        }),
      });
    },
    onSuccess: (res) => {
      clearSubmitKey();
      stopAsking();
      if (res?.idempotent_replay) {
        setToast('检测到相同发布单已提交，已复用原发布任务防止重复发送');
      }
      return refresh();
    },
    onError: (err: Error) => {
      if (err instanceof ApiError && err.agree) return setDoubt(err);
      stopAsking();
      setToast(err.message);
    },
  });
  const stopAsking = () => {
    setSure(false);
    setDoubt(null);
    setAgreed({});
  };
  const confirm = () => {
    const more: Record<string, true> = doubt ? { ...agreed, [doubt.agree]: true } : agreed;
    setAgreed(more);
    setDoubt(null);
    send.mutate(more);
  };
  const close = () => {
    clearSubmitKey();
    setPublishing(null);
    setTitle('');
    setDesc('');
    setTags('');
    setPerAccount({});
    setReceiptJobId('');
    setCover('');
    setWhen('');
    stopAsking();
  };
  if (!publishing) return null;
  const sent = (data?.posts ?? []).filter((p) => p.asset_id === publishing.assetId);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content data-testid="publish-modal" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 grid h-[min(780px,92vh)] w-[calc(100%-32px)] max-w-[1080px] -translate-x-1/2 -translate-y-1/2 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
          <div className="min-h-0 space-y-4 overflow-y-auto bg-[var(--surface-raised)] p-5">
            <Dialog.Title className="text-[17px] font-semibold">发布《{publishing.title}》</Dialog.Title>
            {(publishing.runId || publishing.variantId) && (
              <p data-testid="publish-attribution-badge" className="rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2 text-[12px] text-[var(--accent)]">
                已自动绑定归因：{publishing.runId ? `批次 ${publishing.runId.slice(0, 10)}` : ''}{publishing.runId && publishing.variantId ? ' / ' : ''}{publishing.variantId ? `版本 ${publishing.variantId.slice(0, 10)}` : ''}（防重提交保护已开启）
              </p>
            )}
            {publishing.projectId && <DeliveryNote projectId={publishing.projectId} assetId={publishing.assetId} />}
            <video ref={player} controls playsInline src={`/api/v1/assets/${publishing.assetId}/content`} className="max-h-[360px] w-full rounded-xl bg-black" />
            <div className="flex items-center gap-3">
              {cover && <img src={`/api/v1/assets/${cover}/content`} alt="封面" className="h-[72px] rounded-lg object-cover" />}
              <button type="button" data-testid="take-cover" disabled={shoot.isPending} onClick={() => shoot.mutate()} className={PILL}>
                {shoot.isPending ? <Spin className="h-3.5 w-3.5" /> : <Camera className="h-3.5 w-3.5" />}
                {cover ? '换成现在这一帧' : '用现在这一帧当封面'}
              </button>
              {cover && (
                <button type="button" onClick={() => (clearSubmitKey(), setCover(''))} className="text-[12.5px] text-[var(--muted)] hover:text-[var(--text)]">
                  不要封面
                </button>
              )}
            </div>
            {sent.length > 0 && (
              <ul data-testid="sent" className="divide-y divide-[var(--border-subtle)] text-[13px]">
                {sent.map((p) => {
                  const params = (p.params ?? {}) as Record<string, unknown>;
                  const existingReceipt = String(params.platform_post_id ?? '');
                  const editingThis = receiptJobId === p.id;
                  return (
                    <li key={p.id} className="space-y-2 py-2.5">
                      <p className="flex items-center gap-2">
                        {!JOB_ENDED.includes(p.state) && <Spin className="h-3.5 w-3.5" />}
                        <span className="flex-1 truncate">
                          {platformOf(p.platform).name}
                          <span className="ml-2 text-[var(--muted)]">{p.account_name}</span>
                        </span>
                        <span className="text-[var(--muted)]">{p.state === 'succeeded' ? (p.schedule ? `定在 ${p.schedule}` : '已提交给平台') : p.state === 'failed' ? '没有发成' : p.state === 'cancelled' ? '取消了' : '正在上传'}</span>
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--muted)]">
                        <span>{existingReceipt ? `平台回执：${existingReceipt}` : '尚未回填平台作品链接/编号'}</span>
                        <button
                          type="button"
                          data-testid={`publish-receipt-btn-${p.id}`}
                          onClick={() => {
                            if (editingThis) return setReceiptJobId('');
                            setReceiptJobId(p.id);
                            setReceiptDraft({
                              platform_post_id: existingReceipt,
                              locale: String(params.locale ?? ''),
                              subtitle_language: String(params.subtitle_language ?? ''),
                              receipt_note: String(params.receipt_note ?? ''),
                            });
                          }}
                          className="text-[var(--accent)] hover:underline"
                        >
                          {editingThis ? '收起回执' : '回填平台回执'}
                        </button>
                      </div>
                      {editingThis && (
                        <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-[12.5px]">
                          <input value={receiptDraft.platform_post_id} onChange={(e) => setReceiptDraft((r) => ({ ...r, platform_post_id: e.target.value }))} aria-label="平台作品链接或编号" placeholder="平台作品链接或作品编号" className={FIELD} />
                          <div className="grid grid-cols-2 gap-2">
                            <input value={receiptDraft.locale} onChange={(e) => setReceiptDraft((r) => ({ ...r, locale: e.target.value }))} aria-label="发布语种" placeholder="发布语种（如 zh-CN）" className={FIELD} />
                            <input value={receiptDraft.subtitle_language} onChange={(e) => setReceiptDraft((r) => ({ ...r, subtitle_language: e.target.value }))} aria-label="字幕语种" placeholder="字幕语种（可选）" className={FIELD} />
                          </div>
                          <input value={receiptDraft.receipt_note} onChange={(e) => setReceiptDraft((r) => ({ ...r, receipt_note: e.target.value }))} aria-label="回执备注" placeholder="回执说明（可选）" className={FIELD} />
                          <button type="button" disabled={saveReceipt.isPending} onClick={() => saveReceipt.mutate()} className={PILL}>
                            {saveReceipt.isPending ? <Spin className="h-3.5 w-3.5" /> : null}保存回执
                          </button>
                        </div>
                      )}
                      {p.state === 'failed' && <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">先到{platformOf(p.platform).name}里看看有没有发出去，没有再重发。</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="flex min-h-0 flex-col">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[15px] font-semibold">文案</h3>
                  {publishing.projectId && (
                    <button type="button" data-testid="write-copy" disabled={write.isPending} onClick={() => write.mutate()} className={PILL}>
                      {write.isPending ? <Spin className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
                      {write.isPending ? '正在写' : 'AI 写一份'}
                    </button>
                  )}
                </div>
                <input value={title} onChange={(e) => (clearSubmitKey(), setTitle(e.target.value))} aria-label="标题" placeholder="标题（默认同步到全部勾选平台）" className={FIELD} />
                <textarea rows={3} value={desc} onChange={(e) => (clearSubmitKey(), setDesc(e.target.value))} aria-label="正文" placeholder="正文" className={`${FIELD} resize-none`} />
                <input value={tags} onChange={(e) => (clearSubmitKey(), setTags(e.target.value))} aria-label="话题" placeholder="话题，用空格隔开" className={FIELD} />
                {chosen.length > 0 && (
                  <div className="space-y-2 pt-1">
                    {chosen.map((acc) => {
                      const plat = platformOf(acc.platform);
                      const d = postDraftOf(acc.id);
                      const customized = Boolean(perAccount[acc.id]);
                      return (
                        <details key={acc.id} data-testid={`publish-override-${acc.id}`} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-2 text-[12.5px]">
                          <summary className="flex cursor-pointer items-center justify-between gap-2">
                            <span className="font-medium">{plat.name} · {acc.name} 独立文案</span>
                            <span className="text-[11.5px] text-[var(--muted)]">{customized ? '已单独改写' : '同步主文案'}{plat.title ? `（上限 ${plat.title} 字）` : ''}</span>
                          </summary>
                          <div className="mt-2.5 space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                            <input value={d.title} onChange={(e) => setAccountPatch(acc.id, { title: e.target.value })} aria-label={`${plat.name} 独立标题`} placeholder="该平台独立标题" className={FIELD} />
                            <textarea rows={2} value={d.desc} onChange={(e) => setAccountPatch(acc.id, { desc: e.target.value })} aria-label={`${plat.name} 独立简介`} placeholder="该平台独立简介" className={`${FIELD} resize-none`} />
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                              <input value={d.tags} onChange={(e) => setAccountPatch(acc.id, { tags: e.target.value })} aria-label={`${plat.name} 独立话题`} placeholder="独立话题" className={FIELD} />
                              <input value={d.locale} onChange={(e) => setAccountPatch(acc.id, { locale: e.target.value })} aria-label={`${plat.name} 语种`} placeholder="语种（可选）" className={FIELD} />
                              <input value={d.subtitle_language} onChange={(e) => setAccountPatch(acc.id, { subtitle_language: e.target.value })} aria-label={`${plat.name} 字幕语种`} placeholder="字幕语种（可选）" className={FIELD} />
                            </div>
                          </div>
                        </details>
                      );
                    })}
                  </div>
                )}
              </section>
              <section>
                <div className="flex items-center justify-between">
                  <h3 className="text-[15px] font-semibold">发到哪里</h3>
                  {data && (
                    <Choice label="加账号" value="">
                      {(done) => data.platforms.map((p) => <Option key={p.id} on={false} onClick={() => (setAdding(p), done())}>{p.name}</Option>)}
                    </Choice>
                  )}
                </div>
                {adding && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      add.mutate();
                    }}
                    className="mt-3 flex items-center gap-2"
                  >
                    <input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="账号叫什么" placeholder={`这个${adding.name}账号叫什么，自己认得就行`} className={FIELD} />
                    <button type="submit" disabled={add.isPending} className={`${PILL} py-2.5`}>
                      {add.isPending ? <Spin className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                      {adding.login === 'headed' ? '打开窗口登录' : '去扫码'}
                    </button>
                    <button type="button" aria-label="不加了" onClick={() => setAdding(null)} className="rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--text)]">
                      <X className="h-4 w-4" />
                    </button>
                  </form>
                )}
                {!data ? (
                  <Spin className="mt-4 h-4 w-4" />
                ) : data.accounts.length ? (
                  <ul className="mt-2">
                    {data.accounts.map((a) => (
                      <Account key={a.id} account={a} platform={platformOf(a.platform)} on={picked.includes(a.id)} onToggle={() => (clearSubmitKey(), setPicked((now) => (now.includes(a.id) ? now.filter((x) => x !== a.id) : [...now, a.id])))} />
                    ))}
                  </ul>
                ) : (
                  !adding && <p className="mt-3 text-[13.5px] text-[var(--muted)]">还没有账号。点“加账号”登录一次，以后就不用再登。</p>
                )}
              </section>
              <section className="space-y-3">
                <h3 className="text-[15px] font-semibold">什么时候发</h3>
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" aria-pressed={!when} onClick={() => (clearSubmitKey(), setWhen(''))} className={PILL}>
                    现在就发
                  </button>
                  {(when || chosen.every((a) => platformOf(a.platform).schedule)) && (
                    <label className="flex items-center gap-2 text-[13px] text-[var(--muted)]">
                      定时
                      <input type="datetime-local" value={when} onChange={(e) => (clearSubmitKey(), setWhen(e.target.value))} className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[13px] text-[var(--text)]" />
                    </label>
                  )}
                </div>
              </section>
            </div>
            <div className="flex items-center justify-end gap-3 border-t border-[var(--border-subtle)] px-6 py-4">
              {sure ? (
                <>
                  <p data-testid="publish-summary" className="mr-auto text-[13.5px]">
                    {doubt ? doubt.message : <>{when ? `${when.replace('T', ' ')} 公开发到` : '现在公开发到'} {chosen.map((a) => `${platformOf(a.platform).name}“${a.name}”`).join('、')}</>}
                  </p>
                  <button type="button" onClick={stopAsking} className={PILL}>
                    再看看
                  </button>
                  <button type="button" data-testid="publish-confirm" disabled={send.isPending} onClick={confirm} className={`${PRIMARY} shrink-0`}>
                    {send.isPending ? <Spin /> : <Send className="h-4 w-4" />}
                    {doubt ? '看过了，还是要发' : '确认发布'}
                  </button>
                </>
              ) : (
                <>
                  <p className="mr-auto text-[13px] text-[var(--muted)]">{wrong}</p>
                  <button type="button" onClick={close} className={PILL}>
                    先不发
                  </button>
                  <button type="button" data-testid="publish-go" disabled={Boolean(wrong)} onClick={() => { if (!submitKeyRef.current) submitKeyRef.current = crypto.randomUUID(); setSure(true); }} className={PRIMARY}>
                    <Send className="h-4 w-4" />
                    发布
                  </button>
                </>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

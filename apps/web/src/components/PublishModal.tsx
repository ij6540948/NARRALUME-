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
  const [cover, setCover] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [when, setWhen] = useState('');
  const [adding, setAdding] = useState<PublishPlatform | null>(null);
  const [name, setName] = useState('');
  const [sure, setSure] = useState(false);
  const refresh = () => cache.invalidateQueries({ queryKey: KEY });
  const failed = { onError: (err: Error) => setToast(err.message) };

  const platformOf = (id: string) => data!.platforms.find((p) => p.id === id)!;
  const chosen = (data?.accounts ?? []).filter((a) => picked.includes(a.id) && a.state === 'ready');
  const limit = Math.min(...chosen.map((a) => platformOf(a.platform).title).filter((n): n is number => n !== null)); // null 是配置里写明没有上限的平台
  const untimed = when ? chosen.filter((a) => !platformOf(a.platform).schedule) : [];
  const wrong = !title.trim() ? '还没有标题' : !chosen.length ? '还没有选发到哪里' : title.trim().length > limit ? `标题最多 ${limit} 个字，现在 ${title.trim().length} 个` : untimed.length ? `${untimed.map((a) => platformOf(a.platform).name).join('、')}不能定时` : '';

  const write = useMutation({
    mutationFn: () => narralumeApi.publishCopy({ project_id: publishing!.projectId!, account_ids: chosen.map((a) => a.id) }),
    onSuccess: (r) => {
      setTitle(r.title);
      setDesc(r.desc);
      setTags(r.tags.join(' '));
    },
    ...failed,
  });
  const shoot = useMutation({ mutationFn: () => narralumeApi.publishCover(publishing!.assetId, player.current?.currentTime ?? 0), onSuccess: (r) => setCover(r.asset_id), ...failed });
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
  const send = useMutation({
    mutationFn: (more: Record<string, true>) =>
      narralumeApi.publish({
        ...more,
        asset_id: publishing!.assetId,
        project_id: publishing!.projectId ?? '',
        cover_id: cover,
        schedule: when || null,
        posts: chosen.map((a) => ({ account_id: a.id, title, desc, tags: tags.split(/[\s,，#]+/).filter(Boolean) })),
      }),
    onSuccess: () => {
      stopAsking();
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
    setPublishing(null);
    setTitle('');
    setDesc('');
    setTags('');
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
            {publishing.projectId && <DeliveryNote projectId={publishing.projectId} assetId={publishing.assetId} />}
            <video ref={player} controls playsInline src={`/api/v1/assets/${publishing.assetId}/content`} className="max-h-[360px] w-full rounded-xl bg-black" />
            <div className="flex items-center gap-3">
              {cover && <img src={`/api/v1/assets/${cover}/content`} alt="封面" className="h-[72px] rounded-lg object-cover" />}
              <button type="button" data-testid="take-cover" disabled={shoot.isPending} onClick={() => shoot.mutate()} className={PILL}>
                {shoot.isPending ? <Spin className="h-3.5 w-3.5" /> : <Camera className="h-3.5 w-3.5" />}
                {cover ? '换成现在这一帧' : '用现在这一帧当封面'}
              </button>
              {cover && (
                <button type="button" onClick={() => setCover('')} className="text-[12.5px] text-[var(--muted)] hover:text-[var(--text)]">
                  不要封面
                </button>
              )}
            </div>
            {sent.length > 0 && (
              <ul data-testid="sent" className="divide-y divide-[var(--border-subtle)] text-[13px]">
                {sent.map((p) => (
                  <li key={p.id} className="py-2.5">
                    <p className="flex items-center gap-2">
                      {!JOB_ENDED.includes(p.state) && <Spin className="h-3.5 w-3.5" />}
                      <span className="flex-1 truncate">
                        {platformOf(p.platform).name}
                        <span className="ml-2 text-[var(--muted)]">{p.account_name}</span>
                      </span>
                      <span className="text-[var(--muted)]">{p.state === 'succeeded' ? (p.schedule ? `定在 ${p.schedule}` : '已提交给平台') : p.state === 'failed' ? '没有发成' : p.state === 'cancelled' ? '取消了' : '正在上传'}</span>
                    </p>
                    {p.state === 'failed' && <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--muted)]">先到{platformOf(p.platform).name}里看看有没有发出去，没有再重发。</p>}
                  </li>
                ))}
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
                <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="标题" placeholder="标题" className={FIELD} />
                <textarea rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} aria-label="正文" placeholder="正文" className={`${FIELD} resize-none`} />
                <input value={tags} onChange={(e) => setTags(e.target.value)} aria-label="话题" placeholder="话题，用空格隔开" className={FIELD} />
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
                      <Account key={a.id} account={a} platform={platformOf(a.platform)} on={picked.includes(a.id)} onToggle={() => setPicked((now) => (now.includes(a.id) ? now.filter((x) => x !== a.id) : [...now, a.id]))} />
                    ))}
                  </ul>
                ) : (
                  !adding && <p className="mt-3 text-[13.5px] text-[var(--muted)]">还没有账号。点“加账号”登录一次，以后就不用再登。</p>
                )}
              </section>
              <section className="space-y-3">
                <h3 className="text-[15px] font-semibold">什么时候发</h3>
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" aria-pressed={!when} onClick={() => setWhen('')} className={PILL}>
                    现在就发
                  </button>
                  {(when || chosen.every((a) => platformOf(a.platform).schedule)) && (
                    <label className="flex items-center gap-2 text-[13px] text-[var(--muted)]">
                      定时
                      <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[13px] text-[var(--text)]" />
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
                  <button type="button" data-testid="publish-go" disabled={Boolean(wrong)} onClick={() => setSure(true)} className={PRIMARY}>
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

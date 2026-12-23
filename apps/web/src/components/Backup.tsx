import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { narralumeApi } from '@/lib/api';

const BUTTON = 'rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[13px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { dateStyle: 'long', timeStyle: 'short' });
const size = (bytes: number | null) => (bytes == null ? '' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

/** 备份：选存到哪、现在备一份、回到某一天。 */
export const Backup: React.FC = () => {
  const cache = useQueryClient();
  const { data } = useQuery({ queryKey: ['backup'], queryFn: narralumeApi.backup, refetchInterval: (q) => (q.state.data?.doing ? 2000 : false) });
  const [sure, setSure] = useState('');
  const again = () => cache.invalidateQueries({ queryKey: ['backup'] });
  const choose = useMutation({ mutationFn: narralumeApi.chooseBackup, onSuccess: again });
  const run = useMutation({ mutationFn: narralumeApi.runBackup, onSuccess: again });
  const restore = useMutation({ mutationFn: narralumeApi.restoreBackup, onSuccess: () => (setSure(''), again()) });
  if (!data) return <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />;
  const wrong = [choose.error, run.error, restore.error].find(Boolean)?.message ?? data.error;
  return (
    <div data-testid="backup" className="space-y-7 text-[14px] text-[var(--text)]">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          choose.mutate(String(new FormData(e.currentTarget).get('place')));
        }}
      >
        <label htmlFor="backup-place" className="block">
          存到哪
        </label>
        <div className="flex flex-wrap gap-2.5">
          <input id="backup-place" name="place" required key={data.place} defaultValue={data.place} placeholder="\\文件服务器\叙光备份" className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-transparent px-3 text-[13.5px]" />
          <button type="submit" disabled={choose.isPending} className={BUTTON}>
            {choose.isPending ? '正在试' : '就存这里'}
          </button>
        </div>
        <p className="text-[13px] leading-relaxed text-[var(--muted)]">选另一块硬盘，或者文件服务器上的共享文件夹。跟叙光放在同一块硬盘上，硬盘坏了会一起没。</p>
      </form>

      {wrong && (
        <p role="alert" className="text-[13.5px] leading-relaxed text-[var(--error)]">
          {wrong}
        </p>
      )}

      {data.place && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{data.doing ? <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />{data.doing}</span> : `每天 ${data.hour} 点自动备份，没开机就开机后补`}</span>
            <button type="button" data-testid="backup-now" disabled={Boolean(data.doing) || run.isPending} onClick={() => run.mutate()} className={BUTTON}>
              现在备一份
            </button>
          </div>
          {!data.items.length && !data.doing && <p className="text-[13.5px] text-[var(--muted)]">还没有备份。</p>}
          <ol className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] empty:hidden">
            {data.items.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-2.5 text-[13.5px]">
                <span className="min-w-[190px]">{when(b.at)}</span>
                <span className="text-[var(--muted)]">{size(b.bytes)}</span>
                {sure === b.id ? (
                  <span className="ml-auto flex flex-wrap items-center gap-2.5">
                    <span className="text-[var(--warning)]">这之后做的会从平台里消失</span>
                    <button type="button" disabled={restore.isPending} onClick={() => restore.mutate(b.id)} className={BUTTON}>
                      确定恢复
                    </button>
                    <button type="button" onClick={() => setSure('')} className="px-2 text-[var(--muted)]">
                      算了
                    </button>
                  </span>
                ) : (
                  <button type="button" disabled={Boolean(data.doing)} onClick={() => setSure(b.id)} className="ml-auto text-[var(--accent)] disabled:opacity-50">
                    回到这一天
                  </button>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useConfirm } from '@/components/ConfirmDialog';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import type { JobRecord } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const BUTTON = 'rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[13px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { dateStyle: 'long', timeStyle: 'short' });
const size = (bytes: number | null) => (bytes == null ? '' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }));

/** 备份：选存到哪、每日钟点、校验记录、恢复后人工核实与回到某一天。 */
export const Backup: React.FC = () => {
  const { t } = useTranslation();
  const setToast = useStudioStore((s) => s.setToast);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const cache = useQueryClient();
  const { data } = useQuery({ queryKey: ['backup'], queryFn: narralumeApi.backup, refetchInterval: (q) => (q.state.data?.doing ? 2000 : false) });
  const verifyLog = useQuery({ queryKey: ['backup-verify-log'], queryFn: narralumeApi.backupVerifyLog });
  const jobsQuery = useQuery({ queryKey: ['backup-verify-jobs'], queryFn: narralumeApi.pendingConfirmJobs, refetchInterval: 10_000 });
  const [sure, setSure] = useState('');
  const [hour, setHour] = useState('4');
  useEffect(() => {
    if (data?.hour != null) setHour(String(data.hour));
  }, [data?.hour]);
  const again = () => {
    void cache.invalidateQueries({ queryKey: ['backup'] });
    void cache.invalidateQueries({ queryKey: ['backup-verify-log'] });
    void cache.invalidateQueries({ queryKey: ['backup-verify-jobs'] });
  };
  const choose = useMutation({
    mutationFn: async ({ place, nextHour }: { place: string; nextHour: number }) => {
      const saved = await narralumeApi.chooseBackup(place, nextHour);
      void narralumeApi.savePreferences({ defaults: { backup_hour: nextHour } }).catch(() => undefined);
      return saved;
    },
    onSuccess: () => {
      again();
      setToast(t('backup.saved', { defaultValue: '备份位置与每日自动备份时间已保存' }));
    },
  });
  const run = useMutation({ mutationFn: narralumeApi.runBackup, onSuccess: again });
  const restore = useMutation({ mutationFn: narralumeApi.restoreBackup, onSuccess: () => (setSure(''), again()) });
  const confirmJob = useMutation({
    mutationFn: ({ jobId, decision }: { jobId: string; decision: 'rerun' | 'skip' }) =>
      narralumeApi.confirmBackupJob(jobId, decision, crypto.randomUUID()),
    onSuccess: (_res, vars) => {
      again();
      setToast(vars.decision === 'rerun' ? t('backup.jobRerun', { defaultValue: '已确认继续重跑该任务' }) : t('backup.jobSkipped', { defaultValue: '已取消并跳过该挂起任务' }));
    },
    onError: (err: Error) => setToast(err.message),
  });
  const confirmRestoreSecondary = useMutation({
    mutationFn: ({ jobId, decision }: { jobId: string; decision: 'rerun' | 'skip' }) =>
      narralumeApi.confirmAfterRestore(jobId, decision, crypto.randomUUID()),
    onSuccess: () => {
      again();
      setToast(t('backup.secondaryConfirmed', { defaultValue: '已完成恢复后二次确认，任务状态已安全更新' }));
    },
    onError: (err: Error) => setToast(err.message),
  });
  const handleSecondaryConfirm = async (jobId: string, label: string) => {
    const ok = await confirm({
      title: t('backup.secondaryConfirmTitle', { defaultValue: '恢复后二次确认' }),
      description: t('backup.secondaryConfirmDesc', { label, defaultValue: '请先核实“{{label}}”在外部平台的真实状态，确认未重复执行后再放行重跑。' }),
      confirmLabel: t('backup.secondaryConfirmBtn', { defaultValue: '已核实，二次确认放行' }),
    });
    if (ok) confirmRestoreSecondary.mutate({ jobId, decision: 'rerun' });
  };
  if (!data) return <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />;
  const wrong = [choose.error, run.error, restore.error].find(Boolean)?.message ?? data.error;
  const waitingJobs = jobsQuery.data?.items ?? [];
  const vlog = verifyLog.data;
  return (
    <div data-testid="backup" className="space-y-6 text-[14px] text-[var(--text)]">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          choose.mutate({ place: String(new FormData(e.currentTarget).get('place')), nextHour: Number(hour) });
        }}
      >
        <label htmlFor="backup-place" className="block">
          {t('backup.destination', { defaultValue: '存到哪' })}
        </label>
        <div className="flex flex-wrap items-center gap-2.5">
          <input id="backup-place" name="place" required key={data.place} defaultValue={data.place} placeholder="\\文件服务器\叙光备份" className="h-9 min-w-[220px] flex-1 rounded-lg border border-[var(--border)] bg-transparent px-3 text-[13.5px]" />
          <div className="flex items-center gap-2 text-[13px] text-[var(--muted)]">
            <span>{t('backup.dailyHour', { defaultValue: '每日备份钟点' })}</span>
            <StudioSelect testId="backup-hour-select" ariaLabel={t('backup.dailyHour', { defaultValue: '每日备份钟点' })} value={hour} onValueChange={setHour} options={HOURS} className="min-w-[96px]" />
          </div>
          <button type="submit" disabled={choose.isPending} className={BUTTON}>
            {choose.isPending ? t('backup.testing', { defaultValue: '正在试' }) : t('backup.savePlace', { defaultValue: '就存这里' })}
          </button>
        </div>
        <p className="text-[13px] leading-relaxed text-[var(--muted)]">{t('backup.placeHint', { defaultValue: '选另一块硬盘，或者文件服务器上的共享文件夹。跟叙光放在同一块硬盘上，硬盘坏了会一起没。' })}</p>
      </form>

      {wrong && (
        <p role="alert" className="text-[13.5px] leading-relaxed text-[var(--error)]">
          {wrong}
        </p>
      )}

      <section data-testid="backup-verify-log" className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-medium">
            {vlog?.ok ? <ShieldCheck className="h-4 w-4 text-[var(--success)]" /> : <CheckCircle2 className="h-4 w-4 text-[var(--muted)]" />}
            {t('backup.verifyLogTitle', { defaultValue: '最近一次备份还原校验记录' })}
          </span>
          <span className={vlog?.ok ? 'text-[var(--success)]' : 'text-[var(--muted)]'}>
            {vlog?.verified_at ? (vlog.ok ? t('backup.verifyPassed', { defaultValue: '校验全部通过' }) : t('backup.verifyFailed', { defaultValue: '存在校验异常' })) : t('backup.verifyNone', { defaultValue: '尚无独立还原验证记录' })}
          </span>
        </div>
        {vlog && (
          <p className="text-[12.5px] text-[var(--muted)]">
            {vlog.verified_at ? `${t('backup.verifiedAt', { defaultValue: '验证时间' })}：${when(vlog.verified_at)}` : t('backup.verifyHint', { defaultValue: '执行备份或恢复后会自动做完整性校验并记录耗时与文件数。' })}
            {vlog.verify_seconds != null && ` · ${t('backup.verifyDuration', { defaultValue: '耗时' })} ${Number(vlog.verify_seconds).toFixed(2)} 秒`}
            {vlog.assets_checked != null && ` · ${t('backup.checkedAssets', { defaultValue: '已核验文件' })} ${vlog.assets_checked} 个`}
          </p>
        )}
        {vlog && ((vlog.missing?.length ?? 0) > 0 || (vlog.corrupted?.length ?? 0) > 0) && (
          <p role="alert" className="text-[12px] text-[var(--warning)]">
            {t('backup.verifyIssues', { missing: vlog.missing?.length ?? 0, corrupted: vlog.corrupted?.length ?? 0, defaultValue: '缺失 {{missing}} 项，校验不符 {{corrupted}} 项，请尽快补备或检查硬盘。' })}
          </p>
        )}
      </section>

      <section data-testid="backup-waiting-verify" className={`space-y-2.5 rounded-2xl border bg-[var(--surface)] p-4 text-[13px] ${waitingJobs.length > 0 ? 'border-[var(--warning)]/60' : 'border-[var(--border)]'}`}>
        <h3 className={`flex items-center gap-1.5 font-medium ${waitingJobs.length > 0 ? 'text-[var(--warning)]' : 'text-[var(--text)]'}`}>
          {waitingJobs.length > 0 ? <ShieldAlert className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4 text-[var(--success)]" />}
          {t('backup.waitingVerifyTitle', { count: waitingJobs.length, defaultValue: '恢复后待人工核实的挂起任务（{{count}}）' })}
        </h3>
        {waitingJobs.length > 0 ? (
          <>
            <p className="text-[12.5px] text-[var(--muted)]">{t('backup.waitingVerifyHint', { defaultValue: '以下任务涉及外部副作用，恢复后已自动挂起。请先核实外部状态，再决定继续重跑或取消跳过。' })}</p>
            <ul className="divide-y divide-[var(--border-subtle)]">
              {waitingJobs.map((j) => {
                const jid = (j as JobRecord & { job_id?: string }).job_id ?? j.id;
                const label = JOB_NAMES[j.kind] ?? j.kind;
                return (
                  <li key={jid} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0 flex-1">
                      <span className="font-medium">{label}</span>
                      <span className="ml-2 text-[12px] text-[var(--muted)]">{jid.slice(0, 10)}</span>
                      {j.wait_reason && <p className="text-[12px] text-[var(--muted)]">{j.wait_reason}</p>}
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <button type="button" data-testid={`confirm-restore-secondary-${jid}`} disabled={confirmRestoreSecondary.isPending} onClick={() => void handleSecondaryConfirm(jid, label)} className={BUTTON}>
                        {t('backup.secondaryConfirmAction', { defaultValue: '恢复后二次确认' })}
                      </button>
                      <button type="button" data-testid={`confirm-restore-rerun-${jid}`} disabled={confirmJob.isPending} onClick={() => confirmJob.mutate({ jobId: jid, decision: 'rerun' })} className={BUTTON}>
                        {t('backup.confirmContinue', { defaultValue: '确认继续' })}
                      </button>
                      <button type="button" data-testid={`confirm-restore-skip-${jid}`} disabled={confirmJob.isPending} onClick={() => confirmJob.mutate({ jobId: jid, decision: 'skip' })} className={BUTTON}>
                        {t('backup.cancelSkip', { defaultValue: '取消跳过' })}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p className="text-[12.5px] text-[var(--muted)]">{t('backup.waitingVerifyEmpty', { defaultValue: '当前没有恢复后待人工核实的挂起任务；若从备份恢复了含外部发布或写操作的历史任务，将在此暂停并等待逐条确认。' })}</p>
        )}
      </section>

      {data.place && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{data.doing ? <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />{data.doing}</span> : t('backup.scheduleNote', { hour: data.hour, defaultValue: '每天 {{hour}} 点自动备份，没开机就开机后补' })}</span>
            <button type="button" data-testid="backup-now" disabled={Boolean(data.doing) || run.isPending} onClick={() => run.mutate()} className={BUTTON}>
              {t('backup.backupNow', { defaultValue: '现在备一份' })}
            </button>
          </div>
          {!data.items.length && !data.doing && <p className="text-[13.5px] text-[var(--muted)]">{t('backup.empty', { defaultValue: '还没有备份。' })}</p>}
          <ol className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] empty:hidden">
            {data.items.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-2.5 text-[13.5px]">
                <span className="min-w-[190px]">{when(b.at)}</span>
                <span className="text-[var(--muted)]">{size(b.bytes)}</span>
                {sure === b.id ? (
                  <span className="ml-auto flex flex-wrap items-center gap-2.5">
                    <span className="text-[var(--warning)]">{t('backup.restoreWarning', { defaultValue: '这之后做的会从平台里消失' })}</span>
                    <button type="button" disabled={restore.isPending} onClick={() => restore.mutate(b.id)} className={BUTTON}>
                      {t('backup.confirmRestore', { defaultValue: '确定恢复' })}
                    </button>
                    <button type="button" onClick={() => setSure('')} className="px-2 text-[var(--muted)]">
                      {t('backup.cancelRestore', { defaultValue: '算了' })}
                    </button>
                  </span>
                ) : (
                  <button type="button" disabled={Boolean(data.doing)} onClick={() => setSure(b.id)} className="ml-auto text-[var(--accent)] disabled:opacity-50">
                    {t('backup.restoreToDay', { defaultValue: '回到这一天' })}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {confirmDialog}
    </div>
  );
};

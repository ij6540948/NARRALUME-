import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2, Moon, RefreshCw, Sun } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { useStudioStore } from '@/store/useStudioStore';
import type { ClusterWorker, JobRecord, Preferences } from '@/lib/types';

/** 一件正在做的事：做到哪、卡在哪，说清楚。 */
const JobLine: React.FC<{ job: Pick<JobRecord, 'state' | 'progress' | 'wait_reason'>; name: string }> = ({ job, name }) => (
  <div className="space-y-1.5 text-[13px] text-[var(--text)]">
    <div className="flex justify-between gap-4">
      <span>{name}</span>
      <span className="text-[var(--muted)]">{job.state === 'succeeded' ? '好了' : (job.wait_reason ?? '正在做')}</span>
    </div>
    {job.progress != null && !['succeeded', 'failed', 'cancelled'].includes(job.state) && <progress max={1} value={job.progress} aria-label={`${name}的进度`} className="h-1.5 w-full accent-[var(--accent)]" />}
  </div>
);

const BUTTON = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[13px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const AUTO = 'auto';

const Section: React.FC<{ title: string; hint: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section className="grid grid-cols-1 gap-5 border-t border-[var(--border-subtle)] py-8 lg:grid-cols-[240px_minmax(0,1fr)]">
    <div>
      <h2 className="text-[16px] font-semibold text-[var(--text)]">{title}</h2>
      <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--muted)]">{hint}</p>
    </div>
    <div className="min-w-0 space-y-4">{children}</div>
  </section>
);

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex flex-wrap items-center justify-between gap-3 text-[14px] text-[var(--text)]">
    <span>{label}</span>
    {children}
  </div>
);

const AiChoice: React.FC<{ prefs: Preferences; save: (change: Parameters<typeof narralumeApi.savePreferences>[0]) => void }> = ({ prefs, save }) => {
  const active = prefs.ai.find((c) => c.active);
  const test = useMutation({ mutationFn: narralumeApi.checkAi });
  return (
    <>
      <div role="radiogroup" aria-label="写内容的 AI" className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {prefs.ai.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={c.active} data-testid={`ai-${c.id}`} onClick={() => save({ ai: c.id })} className={`rounded-xl border p-4 text-left ${c.active ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'}`}>
            <span className="flex items-center justify-between text-[15px] font-medium text-[var(--text)]">
              {c.name}
              {c.active && <Check className="h-4 w-4 text-[var(--accent)]" />}
            </span>
            <span className="mt-1.5 block text-[12.5px] text-[var(--muted)]">{c.installed ? '这台电脑上装好了' : '还没有装'}</span>
          </button>
        ))}
      </div>
      {active && (
        <>
          <Row label="指定型号">
            <input
              key={`${active.id}${active.model}`}
              defaultValue={active.model}
              aria-label="AI 型号"
              placeholder="不填就用它自己的默认"
              onBlur={(e) => e.target.value.trim() !== active.model && save({ ai_model: e.target.value.trim() })}
              className="w-[260px] rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px]"
            />
          </Row>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" data-testid="ai-check" disabled={test.isPending} onClick={() => test.mutate()} className={BUTTON}>
              {test.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
              <span>试一下能不能用</span>
            </button>
            {test.data && <span role="status" className="text-[13px] text-[var(--muted)]">能用，它回答：{test.data.answer}</span>}
          </div>
          {(test.error || !active.installed) && (
            <p role="alert" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[13px] leading-relaxed">
              {test.error ? (test.error as Error).message : `${active.login_help}。不想装也可以：制作时点“自己找 AI 写”，把内容拿去别处问，再贴回来。`}
            </p>
          )}
        </>
      )}
    </>
  );
};

const Machine: React.FC<{ worker: ClusterWorker; job?: JobRecord }> = ({ worker, job }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const command = useMutation({
    mutationFn: async () => void (job ? await narralumeApi.cancelJob(job.id) : await narralumeApi.downloadModels(worker.id)),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['cluster'] }),
    onError: (err) => setToast(err.message),
  });
  return (
  <li className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-[15px] font-medium text-[var(--text)]">{worker.vram_bytes ? worker.gpu_name.replace('NVIDIA GeForce ', '') : '没有独立显卡'}</span>
      <span className={worker.health === 'online' ? 'text-[var(--success)]' : 'text-[var(--muted)]'}>{worker.health === 'online' ? '在线' : '不在线'}</span>
    </div>
    <p className="mt-1 text-[var(--muted)]">{worker.role}</p>
    <p className="mt-1 truncate text-[12px] text-[var(--muted-dim)]" title={worker.id}>
      {worker.id}
    </p>
    {worker.missing_models.length > 0 && (
      <details className="mt-3 border-t border-[var(--border-subtle)] pt-3">
        <summary className="cursor-pointer text-[var(--text)]">还有 {worker.missing_models.length} 套模型没备齐</summary>
        <ul className="mt-2 space-y-2 text-[12px] text-[var(--muted)]">
          {worker.missing_models.map((m) => (
            <li key={m.template}>
              <span className="text-[var(--text)]">{m.template}</span>
              {m.files.map((f, i) => (
                <span key={i} className="block break-all">
                  {f.filename ? `缺 ${f.folder}/${f.filename}` : f.error}
                </span>
              ))}
            </li>
          ))}
        </ul>
      </details>
    )}
    {(job || (worker.health === 'online' && worker.missing_models.some((m) => m.files.some((f) => f.url)))) && (
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="min-w-0">{job && <JobLine name="下载模型" job={job} />}</span>
        <button type="button" disabled={command.isPending} onClick={() => command.mutate()} className={BUTTON}>
          {job ? '停止' : '下载缺的模型'}
        </button>
      </div>
    )}
  </li>
  );
};

export const SettingsComputePage: React.FC = () => {
  const { theme, setTheme, setToast } = useStudioStore();
  const cache = useQueryClient();
  const options = usePlatformOptions().data;
  const prefs = useQuery({ queryKey: ['preferences'], queryFn: narralumeApi.preferences });
  const machines = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, refetchInterval: 10_000 });
  const pairing = useQuery({ queryKey: ['pairing'], queryFn: () => narralumeApi.pairingCode() });
  const save = useMutation({
    mutationFn: narralumeApi.savePreferences,
    onSuccess: (data) => {
      cache.setQueryData(['preferences'], data);
      void cache.invalidateQueries({ queryKey: ['platform-options'] });
    },
    onError: (err) => setToast(`没有保存：${err.message}`),
  });
  const [renewing, setRenewing] = useState(false);
  const renew = async () => {
    setRenewing(true);
    try {
      cache.setQueryData(['pairing'], await narralumeApi.pairingCode(true));
      setToast('已换成新的配对码，已经接入的电脑不受影响');
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setRenewing(false);
    }
  };
  const d = prefs.data?.defaults ?? {};
  const setDefault = (defaults: Record<string, unknown>) => save.mutate({ defaults });
  const workers = machines.data?.workers ?? [];
  const offline = prefs.error ?? machines.error;
  return (
    <AppShell>
      <div className="mx-auto max-w-[1080px] px-8 py-8">
        <h1 className="mb-7 text-[24px] font-semibold text-[var(--text)]">设置</h1>
        {offline && <p role="alert" className="mb-6 text-[13.5px]">{(offline as Error).message}</p>}

        <Section title="写内容的 AI" hint="剧本、分镜和建议由你自己订阅的 AI 来写，同时只用一家，随时可以换。">
          {prefs.data && <AiChoice prefs={prefs.data} save={(c) => save.mutate(c)} />}
        </Section>

        <Section title="电脑和显卡" hint="在别的电脑上装“叙光算力机”，填上主控地址和配对码，就会出现在这里，任务自动分配。">
          <Row label="配对码">
            <span className="flex items-center gap-2">
              <code data-testid="settings-pairing-code" className="timecode rounded-lg bg-[var(--surface-raised)] px-4 py-1.5 text-[15px] text-[var(--text)]">
                {pairing.data?.pairing_code ?? '…'}
              </code>
              <button type="button" aria-label="复制配对码" onClick={() => void navigator.clipboard.writeText(pairing.data?.pairing_code ?? '').then(() => setToast('复制好了'))} className={BUTTON}>
                <Copy className="h-3.5 w-3.5" />
              </button>
              <button type="button" data-testid="settings-generate-pair-btn" disabled={renewing} onClick={() => void renew()} className={BUTTON}>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>换一个</span>
              </button>
            </span>
          </Row>
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {workers.map((w) => (
              <Machine key={w.id} worker={w} job={machines.data?.active_jobs.find((j) => j.kind === 'model.download' && j.params.worker_id === w.id)} />
            ))}
          </ul>
          {machines.data && workers.length === 0 && <p className="text-[13.5px] text-[var(--muted)]">还没有接入电脑。</p>}
        </Section>

        <Section title="新项目默认" hint="只影响以后新建的项目，每个项目里还可以单独改。">
          {options && prefs.data && (
            <>
              <Row label="画幅">
                <StudioSelect ariaLabel="默认画幅" testId="default-aspect" value={String(d.aspect)} onValueChange={(aspect) => setDefault({ aspect })} options={options.aspects.map((a) => ({ value: a.id, label: a.id }))} />
              </Row>
              <Row label="成片规格">
                <StudioSelect ariaLabel="默认成片规格" value={String(d.render_preset)} onValueChange={(render_preset) => setDefault({ render_preset })} options={options.render_presets.map((p) => ({ value: p.id, label: p.name }))} />
              </Row>
              <Row label="出片模型">
                <StudioSelect
                  ariaLabel="默认出片模型"
                  testId="default-video-model"
                  value={String(d.video_model || AUTO)}
                  onValueChange={(v) => setDefault({ video_model: v === AUTO ? '' : v })}
                  options={[{ value: AUTO, label: '自动挑合适的' }, ...prefs.data.video_models.map((m) => ({ value: m.id, label: m.name }))]}
                />
              </Row>
            </>
          )}
        </Section>

        <Section title="外观" hint="深色和浅色随时切换。">
          <div role="radiogroup" aria-label="外观" className="flex gap-3">
            {(
              [
                ['dark', '深色', Moon],
                ['light', '浅色', Sun],
              ] as const
            ).map(([id, label, Icon]) => (
              <button key={id} type="button" role="radio" aria-checked={theme === id} onClick={() => setTheme(id)} className={`${BUTTON} ${theme === id ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : ''}`}>
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </Section>
      </div>
    </AppShell>
  );
};

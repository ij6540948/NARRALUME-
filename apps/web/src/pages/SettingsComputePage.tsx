import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Copy, Keyboard, Languages, Loader2, Moon, RefreshCw, RotateCcw, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { AppShell } from '@/components/AppShell';
import { Backup } from '@/components/Backup';
import { useConfirm } from '@/components/ConfirmDialog';
import { ModelShelf } from '@/components/ModelShelf';
import { PlainHint } from '@/components/PlainHint';
import { AgentCapabilitiesPanel } from '@/components/settings/AgentCapabilitiesPanel';
import { ClusterProvidersPanel } from '@/components/settings/ClusterProvidersPanel';
import { DirectorRolesPanel } from '@/components/settings/DirectorRolesPanel';
import { GovernanceAuditPanel } from '@/components/settings/GovernanceAuditPanel';
import { ModelCachePanel } from '@/components/settings/ModelCachePanel';
import { OpsStoragePanel } from '@/components/settings/OpsStoragePanel';
import { ShortcutsDialog } from '@/components/ShortcutsDialog';
import { StageList } from '@/components/StageKit';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { useStudioStore } from '@/store/useStudioStore';
import type { ClusterWorker, JobRecord, Preferences } from '@/lib/types';

/** 一件正在做的事：做到哪、卡在哪，说清楚。 */
const JobLine: React.FC<{ job: Pick<JobRecord, 'state' | 'progress' | 'wait_reason'>; name: string }> = ({ job, name }) => {
  const pct = job.progress == null ? null : Math.max(0, Math.min(1, job.progress));
  const active = pct != null && !['succeeded', 'failed', 'cancelled'].includes(job.state);
  return (
    <div className="space-y-1.5 text-[13px] text-[var(--text)]">
      <div className="flex items-baseline justify-between gap-4">
        <span className="font-medium">{name}</span>
        <span className="metric-num text-[12.5px] text-[var(--muted)]">
          {job.state === 'succeeded' ? '好了' : active ? `${Math.round(pct * 100)}%` : (job.wait_reason ?? '正在做')}
        </span>
      </div>
      {active && (
        <div
          role="progressbar"
          aria-label={`${name}的进度`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pct * 100)}
          className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-well)]"
        >
          <div className="h-full w-full origin-left rounded-full bg-[var(--accent)] transition-transform duration-200" style={{ transform: `scaleX(${pct})` }} />
        </div>
      )}
    </div>
  );
};

const BUTTON = 'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const ENGINE_LABELS: Record<string, string> = {
  comfyui_wangp: '本地视频双引擎',
  aux_media_audio: '辅助影音引擎',
  controller_cpu: '主控本机处理',
};
const POOL_LABELS: Record<string, string> = {
  video: '出片显卡',
  aux_amd: '可选辅助池（AMD）',
  cpu: '主控与常规处理',
  audio: '音频处理',
  image: '生图显卡',
};
const formatPool = (pool: string) => POOL_LABELS[pool] ?? pool;
const PLACE_GROUPS = [
  {
    id: 'creative',
    label: '创作与 AI 导演设定',
    items: [
      ['ai', 'settings.ai', '写内容的 AI'],
      ['roles', 'settings.directorRoles', '岗位与职责配置'],
      ['agent-tools', 'settings.agentCapabilities', '智能调度与安全边界'],
      ['stages', 'settings.stages', '各环节的模型和方法'],
      ['defaults', 'settings.defaults', '新项目默认'],
      ['look', 'settings.appearanceAndLanguage', '外观与语言'],
    ] as const,
  },
  {
    id: 'compute',
    label: '算力集群与模型库',
    items: [
      ['machines', 'settings.machines', '电脑和显卡'],
      ['cluster', 'settings.cluster', '算力与集群'],
      ['models', 'settings.models', '模型'],
    ] as const,
  },
  {
    id: 'ops',
    label: '备份、运维与审计',
    items: [
      ['backup', 'settings.backup', '备份和恢复'],
      ['ops', 'settings.opsStorage', '存储与运维'],
      ['governance', 'settings.governance', '审计与基准'],
      ['capabilities', 'settings.capabilities', '能力状态'],
    ] as const,
  },
] as const;

const Section: React.FC<{ title: string; hint: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section className="space-y-5">
    <div className="border-b border-[var(--border-subtle)] pb-4">
      <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--text)]">{title}</h2>
      <p className="mt-1.5 max-w-[68ch] text-[13px] leading-[1.55] text-[var(--muted)]">{hint}</p>
    </div>
    <div className="min-w-0 space-y-5">{children}</div>
  </section>
);

const Row: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
  <div className="flex flex-wrap items-center justify-between gap-4 py-4 text-[13.5px] text-[var(--text)]">
    <div className="min-w-0 space-y-0.5">
      <span className="block font-medium text-[var(--text)]">{label}</span>
      {hint && <span className="block text-[12px] leading-[1.45] text-[var(--muted)]">{hint}</span>}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
);

const AiChoice: React.FC<{ prefs: Preferences; save: (change: Parameters<typeof narralumeApi.savePreferences>[0]) => void }> = ({ prefs, save }) => {
  const active = prefs.ai.find((c) => c.active);
  const test = useMutation({ mutationFn: narralumeApi.checkAi });
  return (
    <>
      <div role="radiogroup" aria-label="写内容的 AI" className="grid grid-cols-1 gap-3 md:grid-cols-[repeat(3,minmax(0,1fr))]">
        {prefs.ai.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={c.active}
            data-testid={`ai-${c.id}`}
            onClick={() => save({ ai: c.id })}
            className={`cursor-pointer rounded-xl border p-4 text-left transition-colors ${
              c.active
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                : 'border-[var(--border-subtle)] bg-[var(--surface)] hover:bg-[var(--surface-raised)]'
            }`}
          >
            <span className="flex items-center justify-between text-[14.5px] font-semibold text-[var(--text)]">
              <span>{c.name}</span>
              {c.active && <Check className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />}
            </span>
            <span className="mt-1.5 block text-[12.5px] text-[var(--muted)]">{c.installed ? '这台电脑上装好了' : '还没有装'}</span>
          </button>
        ))}
      </div>
      {active && (
        <div className="surface-card divide-y divide-[var(--border-subtle)] px-5">
          <Row label="指定型号" hint="留空则沿用该服务商当前默认主力模型">
            <input
              key={`${active.id}${active.model}`}
              defaultValue={active.model}
              aria-label="AI 型号"
              placeholder="不填就用它自己的默认"
              onBlur={(e) => e.target.value.trim() !== active.model && save({ ai_model: e.target.value.trim() })}
              className="h-8 w-[260px] rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] px-3 text-[13px] text-[var(--text)] placeholder:text-[var(--muted)] transition-colors focus:border-[var(--accent)] focus:outline-none"
            />
          </Row>
          <Row label="连通性检测" hint="发送一条极短测试消息，确认本机授权与响应正常">
            <div className="flex flex-wrap items-center gap-3">
              {test.data && <span role="status" className="text-[12.5px] text-[var(--success)]">能用，它回答：{test.data.answer}</span>}
              <button type="button" data-testid="ai-check" disabled={test.isPending} onClick={() => test.mutate()} className={BUTTON}>
                {test.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
                <span>试一下能不能用</span>
              </button>
            </div>
          </Row>
          {(test.error || !active.installed) && (
            <div className="py-4">
              <p role="alert" className="rounded-xl bg-[var(--surface-well)] px-4 py-3 text-[13px] leading-[1.55] text-[var(--text)]">
                {test.error ? (test.error as Error).message : `${active.login_help}。不想装也可以：制作时点“自己找 AI 写”，把内容拿去别处问，再贴回来。`}
              </p>
            </div>
          )}
        </div>
      )}
    </>
  );
};

const Machine: React.FC<{ worker: ClusterWorker; job?: JobRecord }> = ({ worker, job }) => (
  <li className="surface-card space-y-2.5 p-4 text-[13px]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-[14.5px] font-semibold text-[var(--text)]">{worker.vram_bytes ? worker.gpu_name.replace('NVIDIA GeForce ', '') : '没有独立显卡'}</span>
      <span className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium ${worker.health === 'online' ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--surface-well)] text-[var(--muted)]'}`}>
        {worker.health === 'online' ? '在线' : '不在线'}
      </span>
    </div>
    <p className="text-[12.5px] text-[var(--muted)]">{worker.role}</p>
    <p className="truncate text-[12px] text-[var(--muted)]" title={worker.id}>
      {worker.id}
    </p>
    <p className="metric-num pt-1 text-[12.5px] text-[var(--muted)]">
      {[worker.vram_bytes > 0 && `显存 ${Math.round(worker.vram_bytes / 2 ** 30)} G`, worker.ram_bytes > 0 && `内存 ${Math.round(worker.ram_bytes / 2 ** 30)} G`, worker.disk_free_bytes > 0 && `硬盘还空 ${Math.round(worker.disk_free_bytes / 2 ** 30)} G`].filter(Boolean).join('，')}
    </p>
    {worker.compat_status && worker.compat_status !== 'compatible' && (
      <p role="alert" data-testid={`worker-compat-${worker.id}`} className="rounded-lg bg-[var(--error-soft)] px-3 py-2 text-[12px] text-[var(--error)]">
        版本或驱动不兼容：{worker.incompatible_reason || '请升级该节点客户端与驱动'}
      </p>
    )}
    {worker.throttle_reason && (
      <p role="status" data-testid={`worker-throttle-${worker.id}`} className="rounded-lg bg-[var(--warning-soft)] px-3 py-2 text-[12px] text-[var(--warning)]">
        已触发限流保护：{worker.throttle_reason}
      </p>
    )}
    {worker.amd_status && worker.amd_status.status !== 'not_applicable' && (
      <div data-testid={`worker-amd-gate-${worker.id}`} className="space-y-1 rounded-lg bg-[var(--surface-well)] px-3 py-2 text-[12px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-[var(--text)]">
            可选独立显卡档位：{worker.amd_status.amd_tier === 'rx6700_10gb' ? 'RX 6700（10GB 辅助）' : worker.amd_status.amd_tier === 'rx6600_8gb' ? 'RX 6600（8GB 仅轻型任务）' : 'AMD 辅助节点'}
          </span>
          <span className={worker.amd_status.admitted ? 'text-[var(--success)]' : 'text-[var(--warning)]'}>
            {worker.amd_status.admitted ? '已通过探针并启用' : worker.amd_status.status === 'awaiting_probe' ? '等待后端探针通过' : '默认关闭（未显式启用）'}
          </span>
        </div>
        {!worker.amd_status.admitted && (
          <p className="text-[var(--muted)]">{worker.amd_status.reason || '需先通过本机后端探针，再到“算力与集群”策略里显式批准启用。'}</p>
        )}
      </div>
    )}
    {job && (
      <div className="border-t border-[var(--border-subtle)] pt-3">
        <JobLine name={JOB_NAMES[job.kind] ?? job.kind} job={job} />
      </div>
    )}
  </li>
);

/** 一台电脑上的两个本地视频引擎：各管什么、装好没有，没装的点一下就装。 */
const Engines: React.FC<{ worker: ClusterWorker; jobs: JobRecord[] }> = ({ worker, jobs }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const command = useMutation({
    mutationFn: async (what: string | JobRecord) => void (typeof what === 'string' ? await narralumeApi.installEngine(worker.id, what) : await narralumeApi.cancelJob(what.id)),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['cluster'] }),
    onError: (err) => setToast(err.message),
  });
  const jobOf = (engine: string) => jobs.find((j) => j.params.engine === engine);
  return (
    <ul data-testid="engines" className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {worker.engines.map((e) => (
        <li key={e.id} className="surface-card p-5 text-[13.5px]">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[14.5px] font-semibold text-[var(--text)]" title={e.upstream}>
              {e.name}
            </span>
            {e.installed && !e.problem ? (
              <span className="rounded-md bg-[var(--success-soft)] px-2 py-0.5 text-[12px] font-medium text-[var(--success)]">能用</span>
            ) : (
              <button type="button" disabled={command.isPending || worker.health !== 'online'} onClick={() => command.mutate(jobOf(e.id) ?? e.id)} className={BUTTON}>
                {jobOf(e.id) ? '停下' : e.problem ? '重新装' : '装上'}
              </button>
            )}
          </div>
          <ul className="mt-2.5 list-disc space-y-0.5 pl-5 text-[12.5px] leading-[1.55] text-[var(--muted)]">
            {e.good_for.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          {e.problem && <p className="mt-3 break-words text-[12.5px] leading-[1.5] text-[var(--error)]">{e.problem}</p>}
          {jobOf(e.id) && (
            <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
              <JobLine name="装引擎" job={jobOf(e.id)!} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
};

/** 一台电脑上的模型：哪套备齐了、哪套还缺，缺的一键下。 */
const Models: React.FC<{ worker: ClusterWorker; job?: JobRecord; removing?: JobRecord; installing: JobRecord[] }> = ({ worker, job, removing, installing }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const cache = useQueryClient();
  const command = useMutation({
    mutationFn: async (templates: string[] | null) => void (templates ? await narralumeApi.downloadModels(worker.id, templates) : await narralumeApi.cancelJob(job!.id)),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['cluster'] }),
    onError: (err) => setToast(err.message),
  });
  const remove = useMutation({
    mutationFn: (model: string) => narralumeApi.removeModel({ worker_id: worker.id, model }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['cluster'] }),
    onError: (err) => setToast(err.message),
  });
  const lacking = worker.models.filter((m) => m.missing.some((f) => f.url));
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[15px] font-semibold text-[var(--text)]">{worker.gpu_name.replace(/NVIDIA GeForce |AMD Radeon /, '')}
          <span className="ml-2 text-[12.5px] font-normal text-[var(--muted)]">{worker.id.replace(`worker-${worker.pool}-`, '')}</span>
        </h3>
        {job ? (
          <button type="button" disabled={command.isPending} onClick={() => command.mutate(null)} className={BUTTON}>
            停止下载
          </button>
        ) : (
          lacking.length > 0 && (
            <button type="button" disabled={command.isPending || worker.health !== 'online'} onClick={() => command.mutate([])} className={BUTTON}>
              把缺的全下齐
            </button>
          )
        )}
      </div>
      {worker.engines.length > 0 && <Engines worker={worker} jobs={installing} />}
      {job && <JobLine name="正在下载" job={job} />}
      {removing && <JobLine name="正在删模型" job={removing} />}
      {worker.models.length === 0 && <p className="text-[13.5px] text-[var(--muted)]">这台电脑还没有报告过模型。装好“叙光算力机”并开着，就能看到。</p>}
      <ul className="surface-card divide-y divide-[var(--border-subtle)] overflow-hidden">
        {worker.models.map((m) => (
          <li key={m.id} className="px-5 py-3.5 text-[13.5px] text-[var(--text)]">
            <div className="flex items-center justify-between gap-4">
              <span className="min-w-0">
                <span className="font-medium">{m.name}</span>
                <span className="ml-2 text-[12.5px] text-[var(--muted)]">{m.stages.join('、')}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2.5">
              {m.missing.length === 0 ? (
                <span className="rounded-md bg-[var(--success-soft)] px-2 py-0.5 text-[12px] font-medium text-[var(--success)]">能用</span>
              ) : m.missing.some((f) => f.url) ? (
                <button type="button" disabled={Boolean(job) || command.isPending || worker.health !== 'online'} onClick={() => command.mutate(m.templates)} className={BUTTON}>
                  下载
                </button>
              ) : (
                <span className="shrink-0 text-[12.5px] text-[var(--muted)]">不能自动下</span>
              )}
              {m.files > 0 && (
                <button
                  type="button"
                  aria-label={`删掉 ${m.name}`}
                  disabled={Boolean(job ?? removing) || remove.isPending || worker.health !== 'online'}
                  onClick={() => void confirm({ title: '删掉模型文件', description: `从这台电脑上删掉“${m.name}”的模型文件？别的模型也要用的会留下。以后想用要重新下载。`, confirmLabel: '删掉', danger: true }).then((ok) => { if (ok) remove.mutate(m.id); })}
                  className={BUTTON}
                >
                  删掉
                </button>
              )}
              </span>
            </div>
            {m.missing.length > 0 && (
              <details className="studio-disclosure mt-2.5">
                <summary>还缺 {m.missing.length} 个文件</summary>
                <div className="space-y-1 border-t border-[var(--border-subtle)] px-3.5 py-2.5 text-[12px] text-[var(--muted)]">
                  {m.missing.map((f, i) => (
                    <span key={i} className="block break-all">
                      {f.filename ? `${f.folder}/${f.filename}` : f.error}
                    </span>
                  ))}
                </div>
              </details>
            )}
          </li>
        ))}
      </ul>
      {confirmDialog}
    </section>
  );
};

export const SettingsComputePage: React.FC = () => {
  const { t } = useTranslation();
  const { theme, setTheme, locale, setLocale, triggerResetLayout, capabilities: cachedCaps, backendOnline, setToast } = useStudioStore();
  const cache = useQueryClient();
  const options = usePlatformOptions().data;
  const [params, setParams] = useSearchParams();
  const at = params.get('at') ?? 'ai';
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const prefs = useQuery({ queryKey: ['preferences'], queryFn: narralumeApi.preferences });
  const machines = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, refetchInterval: 10_000 });
  const pairing = useQuery({ queryKey: ['pairing'], queryFn: () => narralumeApi.pairingCode(), enabled: at === 'machines' });
  const capsQuery = useQuery({
    queryKey: ['capabilities'],
    queryFn: narralumeApi.getCapabilities,
    enabled: at === 'capabilities',
    initialData: cachedCaps ?? undefined,
  });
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
  const onlinePools = new Set(workers.filter((w) => w.health === 'online').map((w) => w.pool));
  const jobOf = (w: ClusterWorker, kind = '') => machines.data?.active_jobs.find((j) => (j.worker_id === w.id || j.params.worker_id === w.id) && (!kind || j.kind === kind));
  const offline = prefs.error ?? machines.error;
  const fpsObj = (d.fps && typeof d.fps === 'object' ? d.fps : null) as { num?: number; den?: number } | null;
  const fpsValue = fpsObj?.num ? `${fpsObj.num}/${fpsObj.den ?? 1}` : options?.fps_options?.[0] ? `${options.fps_options[0].num}/${options.fps_options[0].den}` : '24/1';
  const currentAspect = options?.aspects.find((a) => a.id === String(d.aspect));
  const currentShotSize = options?.shot_sizes.find((s) => s.id === String(d.shot_size));
  const currentPreset = options?.render_presets.find((p) => p.id === String(d.render_preset));
  const currentFps = options?.fps_options?.find((f) => `${f.num}/${f.den}` === fpsValue);

  return (
    <AppShell>
      <div className="mx-auto grid max-w-[1180px] grid-cols-1 gap-8 px-6 py-7 lg:grid-cols-[220px_minmax(0,920px)] xl:gap-10 xl:px-8">
        <nav aria-label={t('settings.navLabel', { defaultValue: '设置分类' })} className="space-y-4 lg:sticky lg:top-6 lg:h-fit lg:border-r lg:border-[var(--border-subtle)] lg:pr-5">
          <h1 className="px-2.5 text-[20px] font-semibold tracking-[-0.02em] text-[var(--text)]">{t('settings.title', { defaultValue: '设置' })}</h1>
          {PLACE_GROUPS.map((group, gi) => (
            <div
              key={group.id}
              role="group"
              aria-labelledby={`settings-group-heading-${group.id}`}
              data-testid={`settings-group-${group.id}`}
              className={gi > 0 ? 'space-y-0.5 border-t border-[var(--border-subtle)] pt-3.5' : 'space-y-0.5'}
            >
              <p id={`settings-group-heading-${group.id}`} className="px-2.5 pb-1 text-[11.5px] font-medium text-[var(--muted)]">
                {group.label}
              </p>
              {group.items.map(([id, key, fallback]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`settings-${id}`}
                  aria-current={at === id ? 'page' : undefined}
                  onClick={() => setParams({ at: id })}
                  className="block w-full cursor-pointer rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] aria-[current=page]:bg-[var(--accent-soft)] aria-[current=page]:text-[var(--text)]"
                >
                  {t(key, { defaultValue: fallback })}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="min-w-0 max-w-[920px]">
        {offline && <p role="alert" className="mb-6 rounded-xl bg-[var(--error-soft)] px-4 py-3 text-[13px] text-[var(--error)]">{(offline as Error).message}</p>}

        {at === 'ai' && (
        <Section title="写内容的 AI" hint="剧本、分镜和建议由你自己订阅的 AI 来写，同时只用一家，随时可以换。">
          {prefs.data && <AiChoice prefs={prefs.data} save={(c) => save.mutate(c)} />}
        </Section>
        )}

        {at === 'roles' && (
          <Section
            title={t('settings.directorRoles', { defaultValue: '岗位与职责配置' })}
            hint={t('settings.directorRolesHint', { defaultValue: '导演、编剧、分镜师、连续性场记、审片员、总导演与市场分析均由纯配置驱动，支持在线修改或新增自定义岗位。' })}
          >
            <DirectorRolesPanel />
          </Section>
        )}

        {at === 'agent-tools' && (
          <Section
            title={t('settings.agentCapabilities', { defaultValue: '智能调度与安全边界' })}
            hint={t('settings.agentCapabilitiesHint', { defaultValue: '统一管控素材事实理解、场景参考、智能选模与画质红线内调参、默认关闭的联网检索与只读沙箱、以及单订阅会话角色路由与额度保护。' })}
          >
            <AgentCapabilitiesPanel />
          </Section>
        )}

        {at === 'stages' && (
          <Section title="各环节的模型和方法" hint="每个环节单独存自己的模型、提示词、技能和工作流。这里改的对所有片子有效；只想改一部，到那部片子里点同样的按钮。">
            <StageList />
          </Section>
        )}

        {at === 'models' && (
          <Section title="引擎和模型" hint="出片有两个本地引擎，按镜头的情况自动分着用，也可以在各环节里指定。模型装在各台显卡电脑上，从官方地址下载，断了会接着下，不经过主控。">
            <ModelShelf />
            {workers.filter((w) => w.vram_bytes > 0).map((w) => (
              <Models key={w.id} worker={w} job={jobOf(w, 'model.download')} removing={jobOf(w, 'model.remove')} installing={(machines.data?.active_jobs ?? []).filter((j) => j.kind === 'engine.install' && j.params.worker_id === w.id)} />
            ))}
            {machines.data && !workers.some((w) => w.vram_bytes > 0) && <p className="text-[13.5px] text-[var(--muted)]">还没有接入带显卡的电脑。</p>}
            <ModelCachePanel />
          </Section>
        )}

        {at === 'machines' && (
        <Section title="电脑和显卡" hint="在别的电脑上装“叙光算力机”，填上主控地址和配对码，就会出现在这里，任务自动分配。">
          <div className="surface-card divide-y divide-[var(--border-subtle)] px-5">
            <Row label="谁在做什么、谁在等" hint="实时查看全部排产项目、排队优先级与显卡负载">
              <Link to="/floor" className={BUTTON}>
                打开制作现场
              </Link>
            </Row>
            <Row label="配对码" hint="新接入算力机时输入该配对码即可完成双向认证">
              <span className="flex items-center gap-2">
                <code data-testid="settings-pairing-code" className="timecode rounded-lg bg-[var(--surface-well)] px-3.5 py-1.5 text-[14.5px] text-[var(--text)]">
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
          </div>
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {workers.map((w) => (
              <Machine key={w.id} worker={w} job={jobOf(w)} />
            ))}
          </ul>
          {machines.data && workers.length === 0 && <p className="surface-card py-10 text-center text-[13px] text-[var(--muted)]">还没有接入电脑。</p>}
        </Section>
        )}

        {at === 'cluster' && (
          <Section title={t('settings.cluster', { defaultValue: '算力与集群' })} hint="查看各硬件池准入状态、节点测速、模型目录切换、调度策略以及外部单订阅和人工交接。">
            <ClusterProvidersPanel workers={workers} />
          </Section>
        )}

        {at === 'defaults' && (
        <Section title="新项目默认" hint="只影响以后新建的项目，每个项目里还可以单独改。">
          {options && prefs.data && (
            <div className="surface-card divide-y divide-[var(--border-subtle)] px-5">
              <Row label="画幅" hint={currentAspect?.why ?? '竖屏适合手机短视频，横屏适合影视宽屏播放'}>
                <div className="flex flex-wrap items-center gap-2">
                  <PlainHint why={currentAspect?.why} recommended={currentAspect?.recommended} />
                  <StudioSelect ariaLabel="默认画幅" testId="default-aspect" value={String(d.aspect)} onValueChange={(aspect) => setDefault({ aspect })} options={options.aspects.map((a) => ({ value: a.id, label: a.id }))} />
                </div>
              </Row>
              <Row label="镜头清晰度" hint={currentShotSize?.why ?? '清晰度越高细节越锐利，单镜头耗时也随之增加'}>
                <div className="flex flex-wrap items-center gap-2">
                  <PlainHint why={currentShotSize?.why} recommended={currentShotSize?.recommended} />
                  <StudioSelect ariaLabel="默认镜头清晰度" testId="default-shot-size" value={String(d.shot_size)} onValueChange={(shot_size) => setDefault({ shot_size })} options={options.shot_sizes.map((x) => ({ value: x.id, label: x.name }))} />
                </div>
              </Row>
              {options.fps_options && options.fps_options.length > 0 && (
                <Row label={t('settings.defaultFps', { defaultValue: '默认帧率' })} hint={currentFps?.why ?? '影视常见 24 帧，短视频与流畅动作可选 30 帧'}>
                  <div className="flex flex-wrap items-center gap-2">
                    <PlainHint why={currentFps?.why} recommended={currentFps?.recommended} />
                    <StudioSelect
                      ariaLabel="默认帧率"
                      testId="default-fps"
                      value={fpsValue}
                      onValueChange={(val) => {
                        const [numStr, denStr] = val.split('/');
                        setDefault({ fps: { num: Number(numStr) || 24, den: Number(denStr) || 1 } });
                      }}
                      options={options.fps_options.map((f) => ({ value: `${f.num}/${f.den}`, label: f.label }))}
                    />
                  </div>
                </Row>
              )}
              <Row label="成片规格" hint={currentPreset?.why ?? '成片导出时的默认封装格式与画质档位'}>
                <div className="flex flex-wrap items-center gap-2">
                  <PlainHint why={currentPreset?.why} recommended={currentPreset?.recommended} />
                  <StudioSelect ariaLabel="默认成片规格" value={String(d.render_preset)} onValueChange={(render_preset) => setDefault({ render_preset })} options={options.render_presets.filter((p) => p.kind === 'film').map((p) => ({ value: p.id, label: p.name }))} />
                </div>
              </Row>
            </div>
          )}
        </Section>
        )}

        {at === 'backup' && (
          <Section title="备份和恢复" hint="项目、剧本、素材、成片和设置每天存一份到别处，只存有变化的部分。主控坏了，在另一台电脑装好叙光，选同一个位置，就能回到最近一天接着做。">
            <Backup />
          </Section>
        )}

        {at === 'ops' && (
          <Section title={t('settings.opsStorage', { defaultValue: '存储与运维' })} hint="查看服务健康、分级存储配额、安全垃圾回收、一键自检修复、发行快照回滚与插件登记。">
            <OpsStoragePanel />
          </Section>
        )}

        {at === 'governance' && (
          <Section title={t('settings.governance', { defaultValue: '审计与基准' })} hint={t('settings.governanceHint', { defaultValue: '助手日志脱敏自检、各环节耗时统计、视觉模型与人工盲评对比台账、精度与显卡预检、外发授权与发行前自检。' })}>
            <GovernanceAuditPanel />
          </Section>
        )}

        {at === 'capabilities' && (
          <Section title={t('settings.capabilities', { defaultValue: '能力状态' })} hint="按当前真实在线硬件与主控连接状态列明每项能力的就绪情况，不会虚报可用。">
            {capsQuery.error && <p role="alert" className="text-[13px] text-[var(--error)]">{(capsQuery.error as Error).message}</p>}
            {capsQuery.data && (
              <ul data-testid="capabilities-list" className="surface-card divide-y divide-[var(--border-subtle)] overflow-hidden">
                {capsQuery.data.items.map((cap) => {
                  const EXTRA_CAP_LABELS: Record<string, string> = {
                    'lora.train': '训练人物专属模型',
                    'model.cache_evict': '模型缓存自动清理',
                    'trend.normalize': '热点数据整理',
                    'trend.rank': '热点榜单聚合',
                    'scene.detect': '自动切分场景镜头',
                    'asr.diarize': '多说话人语音分离',
                    'ocr.extract': '画面字幕提取',
                    'vision.light': '画面快速识别',
                    'vision.deep': '深度逐镜拉片',
                    'market.interpret': '市场选题解读',
                    'script.adapt': '爆款剧本改写',
                    'director.plan': '导演统筹编排',
                    'agent.plan': '智能导演规划',
                    'agent.review': '智能导演审片',
                    'embedding.light': '素材语义索引',
                    'image.keyframe': '关键帧生图',
                    'video.condition': '条件控制出片',
                    'video.required_keyframe': '首尾帧定向出片',
                    'video.required_enhance': '成片画质增强',
                    'color.grade': '画面调色',
                    'quality.semantic': '画面语义质检',
                    'orchestration.control': '主控流程调度',
                    'llm.light': '轻量文本整理',
                    'variant.build': '批量生成多版本',
                    'variant.subtitle': '多语言字幕版本',
                  };
                  const label = JOB_NAMES[cap.id] ?? EXTRA_CAP_LABELS[cap.id] ?? cap.id.replace(/lora/gi, '专属模型');
                  const localOnly = cap.engine_id === 'controller_cpu';
                  const hasBackendReady = typeof cap.ready === 'boolean';
                  const ready = backendOnline && (hasBackendReady ? Boolean(cap.ready) : localOnly || cap.allowed_pools.some((p) => onlinePools.has(p)));
                  const cleanReason = (raw: string) =>
                    raw
                      .replace(/lora\.train/gi, '人物专属模型训练')
                      .replace(/lora/gi, '专属模型')
                      .replace(/aux_amd/gi, '可选辅助池（AMD）');
                  const reason = !backendOnline
                    ? '主控离线'
                    : hasBackendReady && cap.ready_reason
                      ? cleanReason(cap.ready_reason)
                      : ready
                        ? localOnly
                          ? '已就绪（主控本机执行）'
                          : `已就绪（在线节点池：${cap.allowed_pools.filter((p) => onlinePools.has(p)).map(formatPool).join('、')}）`
                        : `未就绪（需接入并认证 ${cap.allowed_pools.map(formatPool).join(' / ')} 节点池）`;
                  return (
                    <li key={cap.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-[13px]">
                      <div className="min-w-0">
                        <span className="font-medium text-[var(--text)]">{label}</span>
                        <span className="ml-2 text-[12px] text-[var(--muted)]">{ENGINE_LABELS[cap.engine_id] ?? '执行引擎'}</span>
                      </div>
                      <span className={`rounded-md px-2 py-0.5 text-[12px] font-medium ${ready ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>{reason}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        )}

        {at === 'look' && (
        <Section title={t('settings.appearanceAndLanguage', { defaultValue: '外观与语言' })} hint="深浅外观、界面语言、自定义快捷键与面板布局随时可调。">
          <div className="surface-card divide-y divide-[var(--border-subtle)] px-5">
          <Row label={t('topbar.appearance', { defaultValue: '外观' })} hint="暗房剪辑适合暗环境审片，浅色纸感适合日间文稿校对">
            <div role="radiogroup" aria-label="外观" className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] p-0.5">
              {(
                [
                  ['dark', '深色', Moon],
                  ['light', '浅色', Sun],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={theme === id}
                  onClick={() => setTheme(id)}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-checked:bg-[var(--surface)] aria-checked:text-[var(--text)] aria-checked:shadow-[var(--shadow-tab-active)]"
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </Row>
          <Row label={t('topbar.language', { defaultValue: '界面语言' })} hint="无需刷新页面即可即时切换界面语种">
            <div role="radiogroup" aria-label={t('topbar.language', { defaultValue: '界面语言' })} className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] p-0.5">
              <button
                type="button"
                role="radio"
                data-testid="settings-locale-zh-CN"
                aria-checked={locale === 'zh-CN'}
                onClick={() => setLocale('zh-CN')}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-checked:bg-[var(--surface)] aria-checked:text-[var(--text)] aria-checked:shadow-[var(--shadow-tab-active)]"
              >
                <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                <span>中文</span>
              </button>
              <button
                type="button"
                role="radio"
                data-testid="settings-locale-en"
                aria-checked={locale === 'en'}
                onClick={() => setLocale('en')}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-checked:bg-[var(--surface)] aria-checked:text-[var(--text)] aria-checked:shadow-[var(--shadow-tab-active)]"
              >
                <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                <span>English</span>
              </button>
            </div>
          </Row>
          <Row label={t('settings.shortcuts', { defaultValue: '快捷键' })} hint="支持自由重绑播控、剪辑与全局检索组合键并自动冲突预警">
            <button type="button" data-testid="settings-open-shortcuts" onClick={() => setShortcutsOpen(true)} className={BUTTON}>
              <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('settings.customizeShortcuts', { defaultValue: '自定义快捷键' })}</span>
            </button>
          </Row>
          <Row label={t('settings.layout', { defaultValue: '工作区布局' })} hint="将折叠或拖拽后的侧栏与创作面板一键复位至默认比例">
            <button type="button" data-testid="settings-reset-layout" onClick={triggerResetLayout} className={BUTTON}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('settings.resetLayout', { defaultValue: '恢复默认布局' })}</span>
            </button>
          </Row>
          </div>
        </Section>
        )}
        </div>
      </div>
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </AppShell>
  );
};

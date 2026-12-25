import React, { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Clock, Cpu, FileSearch, GlobeLock, Loader2, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { EgressConsentCard } from '@/components/EgressConsentDialog';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { AgentLogAuditResponse } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { QUANT_OPTIONS, QuantAndOfflineTab, ReleaseVerifyTab } from './GovernanceExtraTabs';

const BTN = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FIELD = 'h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const STAGE_LABELS: Record<string, string> = { queue_ms: '排队等待', model_load_ms: '加载模型', inference_ms: '推理生成', encode_ms: '封装编码', total_ms: '全链路总耗时' };
const CATEGORY_OPTIONS = [
  { value: 'reference', label: '高精度参考基线' },
  { value: 'gguf', label: '轻量化通用压缩候选' },
  { value: 'fp8', label: '八位平衡精度候选' },
  { value: 'int4_int8', label: '整数压缩候选' },
  { value: 'distillation', label: '低步数蒸馏加速候选' },
  { value: 'accel_lora', label: '采样加速插件候选' },
];
const COVERAGE_LABELS: Record<string, string> = {
  motion_video: '标准运动视频',
  portrait: '人像参考图',
  product: '商品棚拍图',
  dialogue_audio: '标准对白音频',
  binary_mask: '二值遮罩图',
};

/** 审计与基准中心：接通 Wave 3 日志脱敏、阶段耗时、评委对比台账、精度预检、外发授权与发行自检。 */
export const GovernanceAuditPanel: React.FC = () => {
  const { t } = useTranslation();
  const { projects, setToast } = useStudioStore();
  const cache = useQueryClient();
  const [sub, setSub] = useState<'logs' | 'timings' | 'benchmarks' | 'quant' | 'egress' | 'release'>('logs');
  const [auditOut, setAuditOut] = useState<AgentLogAuditResponse | null>(null);
  const [egressProject, setEgressProject] = useState(projects[0]?.id ?? '');
  const [bm, setBm] = useState({ media_kind: 'video' as 'image' | 'video', preset_tier: 'balanced' as 'max_quality' | 'balanced', model_ref: '', dataset_version: 'narralume-bench-v1.0.0', seed: '42', gpu_name: '', quant_format: 'fp8', peak_vram_mb: '12000', ram_mb: '8192', total_s: '30', quality_score: '85', failed_attempts: '0', reviewer_kind: 'human' as 'vlm' | 'human', reviewer_id: '', candidate_category: 'fp8' as 'reference' | 'gguf' | 'fp8' | 'int4_int8' | 'distillation' | 'accel_lora', blind_pair_id: '', notes: '' });

  const logs = useQuery({ queryKey: ['agent-logs'], queryFn: () => narralumeApi.getAgentLogs({ limit: 80 }), enabled: sub === 'logs' });
  const timings = useQuery({ queryKey: ['platform-timings'], queryFn: () => narralumeApi.getPlatformTimings(), enabled: sub === 'timings' });
  const benchmarks = useQuery({ queryKey: ['platform-benchmarks'], queryFn: () => narralumeApi.listBenchmarks(), enabled: sub === 'benchmarks' });

  const runAudit = useMutation({
    mutationFn: () => narralumeApi.auditAgentLogs({ limit: 200 }),
    onSuccess: (res) => { setAuditOut(res); setToast(res.ok ? t('governance.auditPass', { defaultValue: '脱敏自检通过：零敏感泄露' }) : t('governance.auditWarn', { defaultValue: '脱敏自检发现疑似泄露项，请核查' })); },
    onError: (err: Error) => setToast(err.message),
  });
  const addBenchmark = useMutation({
    mutationFn: () => narralumeApi.recordBenchmark({ ...bm, model_ref: bm.model_ref.trim(), dataset_version: bm.dataset_version.trim() || 'narralume-bench-v1.0.0', seed: Number(bm.seed) || 0, gpu_name: bm.gpu_name.trim(), peak_vram_mb: Number(bm.peak_vram_mb) || 1, ram_mb: bm.ram_mb ? Number(bm.ram_mb) : null, total_s: Number(bm.total_s) || 1, quality_score: Number(bm.quality_score) || 0, failed_attempts: Number(bm.failed_attempts) || 0, reviewer_id: bm.reviewer_id.trim(), blind_pair_id: bm.blind_pair_id.trim(), notes: bm.notes.trim() }),
    onSuccess: () => { setBm((p) => ({ ...p, model_ref: '', notes: '' })); void cache.invalidateQueries({ queryKey: ['platform-benchmarks'] }); setToast(t('governance.benchmarkSaved', { defaultValue: '基准评测记录已写入台账' })); },
    onError: (err: Error) => setToast(err.message),
  });

  const activeEgressId = egressProject || projects[0]?.id || '';
  const activeEgressTitle = projects.find((p) => p.id === activeEgressId)?.title;
  const tabList = [
    ['logs', t('governance.tabLogs', { defaultValue: '助手日志与脱敏' }), FileSearch],
    ['timings', t('governance.tabTimings', { defaultValue: '环节耗时统计' }), Clock],
    ['benchmarks', t('governance.tabBenchmarks', { defaultValue: '评委对比台账' }), BarChart3],
    ['quant', t('governance.tabQuant', { defaultValue: '精度预检与离线包' }), Cpu],
    ['egress', t('governance.tabEgress', { defaultValue: '外发数据授权' }), GlobeLock],
    ['release', t('governance.tabRelease', { defaultValue: '发行前自检' }), ShieldCheck],
  ] as const;

  return (
    <Tabs.Root value={sub} onValueChange={(v) => setSub(v as typeof sub)} data-testid="governance-audit-panel" className="space-y-5 text-[13px] text-[var(--text)]">
      <Tabs.List aria-label={t('governance.tabs', { defaultValue: '审计与基准分区' })} className="studio-tabs-list">
        {tabList.map(([id, label, Icon]) => (
          <Tabs.Trigger key={id} value={id} data-testid={`governance-tab-${id}`} className="studio-tab-trigger">
            <Icon className="h-3.5 w-3.5" />{label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>

      <Tabs.Content value="logs" className="space-y-3">
        <div className="surface-card flex flex-wrap items-center justify-between gap-2 p-4">
          <span className="text-[12.5px] text-[var(--muted)]">{t('governance.logsSummary', { count: logs.data?.count ?? 0, defaultValue: '已展示最近 {{count}} 条脱敏后的助手与外发审计记录。' })}</span>
          <button type="button" data-testid="audit-logs-btn" disabled={runAudit.isPending} onClick={() => runAudit.mutate()} className={BTN}>
            {runAudit.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{t('governance.runAudit', { defaultValue: '一键执行脱敏泄露自检' })}
          </button>
        </div>
        {auditOut && (
          <p role="status" data-testid="audit-logs-result" className={`rounded-xl border px-3.5 py-2.5 text-[12.5px] ${auditOut.ok ? 'border-[var(--success)]/50 text-[var(--success)]' : 'border-[var(--error)]/60 text-[var(--error)]'}`}>
            {auditOut.ok ? `自检通过：已扫描 ${auditOut.checked_events ?? auditOut.scanned_count ?? 0} 条记录，未发现密钥、令牌或凭据泄露。` : `发现 ${auditOut.leaks?.length ?? 0} 处疑似未脱敏内容，请立即排查。`}
          </p>
        )}
        <ul className="surface-card divide-y divide-[var(--border-subtle)] overflow-hidden">
          {(logs.data?.items ?? []).slice(0, 30).map((entry) => (
            <li key={entry.id} className="space-y-1 px-4 py-2.5 text-[12.5px]">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-medium">{entry.event_type}</span>
                <span className="metric-num text-[var(--muted)]">{entry.created_at ? new Date(entry.created_at).toLocaleString('zh-CN') : ''}</span>
              </div>
              <p className="truncate text-[12px] text-[var(--muted)]">{Object.entries(entry.payload ?? {}).slice(0, 4).map(([k, v]) => `${k}: ${typeof v === 'object' ? '已记录' : String(v)}`).join(' · ')}</p>
            </li>
          ))}
          {logs.data && logs.data.items.length === 0 && <li className="px-4 py-3 text-[var(--muted)]">暂无助手操作审计记录。</li>}
        </ul>
      </Tabs.Content>

      <Tabs.Content value="timings" className="space-y-4">
        {timings.data && (
          <>
            <p className="metric-num text-[12.5px] text-[var(--muted)]">抽样任务 {timings.data.sample_jobs} 个，含有效耗时记录 {timings.data.jobs_with_timings} 个。</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(5,minmax(0,1fr))]">
              {Object.entries(timings.data.overall).map(([stage, stat]) => (
                <div key={stage} className="surface-card space-y-1 p-3.5">
                  <span className="text-[12px] text-[var(--muted)]">{STAGE_LABELS[stage] ?? stage}</span>
                  <p className="metric-num text-[15px] font-semibold">中位 {(stat.p50_ms / 1000).toFixed(2)}s</p>
                  <p className="metric-num text-[11.5px] text-[var(--muted)]">高分位 {(stat.p95_ms / 1000).toFixed(2)}s · 样本 {stat.count}</p>
                </div>
              ))}
            </div>
          </>
        )}
      </Tabs.Content>

      <Tabs.Content value="benchmarks" className="space-y-4">
        {benchmarks.data?.benchmark_pack && (
          <div data-testid="benchmark-pack-summary" className="surface-card space-y-2.5 p-4 text-[12.5px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-[var(--text)]">{t('governance.benchmarkPackTitle', { defaultValue: '固定多模态基准素材包' })}（{benchmarks.data.benchmark_pack.dataset_version || '未生成'}）</span>
              <span className={benchmarks.data.benchmark_pack.all_files_exist ? 'text-[var(--success)]' : 'text-[var(--warning)]'}>
                {benchmarks.data.benchmark_pack.all_files_exist ? `已就绪 · ${benchmarks.data.benchmark_pack.asset_count} 项校验完整` : '素材包待生成'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(benchmarks.data.benchmark_pack.coverage ?? []).map((cov) => (
                <span key={cov} className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11.5px] text-[var(--muted)]">{COVERAGE_LABELS[cov] ?? cov}</span>
              ))}
            </div>
            {(benchmarks.data.quant_candidates?.length ?? 0) > 0 && (
              <p className="text-[12px] text-[var(--muted)]">
                已登记评估候选（{benchmarks.data.quant_candidates!.length} 类）：{benchmarks.data.quant_candidates!.map((c) => c.label).join(' / ')}
              </p>
            )}
          </div>
        )}
        <div className="surface-card space-y-3 p-4">
          <h3 className="font-medium">{t('governance.addBenchmark', { defaultValue: '登记新评测记录（自动评委与人工盲评严格分离）' })}</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <StudioSelect ariaLabel="媒体类型" value={bm.media_kind} onValueChange={(v) => setBm((f) => ({ ...f, media_kind: v as 'image' | 'video' }))} options={[{ value: 'video', label: '视频评测' }, { value: 'image', label: '图像评测' }]} />
            <StudioSelect ariaLabel="质量档位" value={bm.preset_tier} onValueChange={(v) => setBm((f) => ({ ...f, preset_tier: v as 'max_quality' | 'balanced' }))} options={[{ value: 'balanced', label: '平衡档位' }, { value: 'max_quality', label: '最高画质档' }]} />
            <StudioSelect ariaLabel="评委类别" value={bm.reviewer_kind} onValueChange={(v) => setBm((f) => ({ ...f, reviewer_kind: v as 'vlm' | 'human' }))} options={[{ value: 'human', label: '人工盲评' }, { value: 'vlm', label: '视觉模型自动评委' }]} />
            <StudioSelect ariaLabel="精度格式" value={bm.quant_format} onValueChange={(v) => setBm((f) => ({ ...f, quant_format: v }))} options={QUANT_OPTIONS} />
            <StudioSelect ariaLabel="候选类别" value={bm.candidate_category} onValueChange={(v) => setBm((f) => ({ ...f, candidate_category: v as typeof bm.candidate_category }))} options={CATEGORY_OPTIONS} />
            <input value={bm.model_ref} onChange={(e) => setBm((f) => ({ ...f, model_ref: e.target.value }))} aria-label="模型标识" placeholder="模型编号/版本 *" className={FIELD} />
            <input value={bm.gpu_name} onChange={(e) => setBm((f) => ({ ...f, gpu_name: e.target.value }))} aria-label="显卡型号" placeholder="显卡型号 *" className={FIELD} />
            <input type="number" min={0} max={100} value={bm.quality_score} onChange={(e) => setBm((f) => ({ ...f, quality_score: e.target.value }))} aria-label="质量评分" placeholder="质量分 0-100" className={FIELD} />
            <input type="number" min={1} value={bm.total_s} onChange={(e) => setBm((f) => ({ ...f, total_s: e.target.value }))} aria-label="总耗时秒" placeholder="耗时秒" className={FIELD} />
            <input type="number" min={1} value={bm.peak_vram_mb} onChange={(e) => setBm((f) => ({ ...f, peak_vram_mb: e.target.value }))} aria-label="峰值显存 MB" placeholder="峰值显存 MB" className={FIELD} />
            <input type="number" min={0} value={bm.ram_mb} onChange={(e) => setBm((f) => ({ ...f, ram_mb: e.target.value }))} aria-label="内存占用 MB" placeholder="内存 MB" className={FIELD} />
            <input value={bm.blind_pair_id} onChange={(e) => setBm((f) => ({ ...f, blind_pair_id: e.target.value }))} aria-label="盲评对照编号" placeholder="盲评对照编号（可选）" className={FIELD} />
            <input value={bm.dataset_version} onChange={(e) => setBm((f) => ({ ...f, dataset_version: e.target.value }))} aria-label="测试集版本" placeholder="测试集版本" className={FIELD} />
            <input value={bm.reviewer_id} onChange={(e) => setBm((f) => ({ ...f, reviewer_id: e.target.value }))} aria-label="评审人编号" placeholder="评审人（可选）" className={FIELD} />
            <button type="button" data-testid="benchmark-submit-btn" disabled={!bm.model_ref.trim() || !bm.gpu_name.trim() || addBenchmark.isPending} onClick={() => addBenchmark.mutate()} className={BTN}>
              {addBenchmark.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}写入台账
            </button>
          </div>
        </div>
        {(benchmarks.data?.blind_pairs?.length ?? 0) > 0 && (
          <section data-testid="benchmarks-blind-pairs" className="surface-card space-y-2 p-4">
            <h4 className="font-medium">{t('governance.blindPairsTitle', { defaultValue: '同随机种子精度盲评对照' })}（{benchmarks.data!.blind_pairs!.length}）</h4>
            <ul className="divide-y divide-[var(--border-subtle)] text-[12px]">
              {benchmarks.data!.blind_pairs!.slice(0, 8).map((pair) => (
                <li key={pair.blind_pair_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="font-medium">{pair.blind_pair_id}（种子 {pair.seed ?? '-'}）</span>
                  <span className="text-[var(--muted)]">{pair.entries.map((e) => `${e.model_ref} ${e.quality_score}分 / ${e.total_s}s`).join(' 对照 ')}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {benchmarks.data && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {([['human', '人工盲评台账'], ['vlm', '视觉模型自动评委台账']] as const).map(([kind, title]) => (
              <section key={kind} data-testid={`benchmarks-${kind}`} className="surface-card space-y-2 p-4">
                <h4 className="font-medium">{title}（{benchmarks.data.by_reviewer_kind[kind].length}）</h4>
                <ul className="divide-y divide-[var(--border-subtle)] text-[12px]">
                  {benchmarks.data.by_reviewer_kind[kind].slice(0, 12).map((row) => (
                    <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="font-medium">{row.model_ref} · {row.gpu_name}</span>
                      <span className="tabular-nums text-[var(--muted)]">质量 {row.quality_score} 分 · {row.total_s}s · {Math.round(row.peak_vram_mb)} MB</span>
                    </li>
                  ))}
                  {benchmarks.data.by_reviewer_kind[kind].length === 0 && <li className="py-2 text-[var(--muted)]">暂无记录。</li>}
                </ul>
              </section>
            ))}
          </div>
        )}
      </Tabs.Content>

      <Tabs.Content value="quant"><QuantAndOfflineTab /></Tabs.Content>
      <Tabs.Content value="egress" className="space-y-3">
        {projects.length > 0 ? (
          <>
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] text-[var(--muted)]">选择项目：</span>
              <StudioSelect ariaLabel="选择外发授权项目" value={activeEgressId} onValueChange={setEgressProject} options={projects.map((p) => ({ value: p.id, label: p.title }))} />
            </div>
            <EgressConsentCard projectId={activeEgressId} projectTitle={activeEgressTitle} />
          </>
        ) : (
          <p className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--muted)]">暂无项目；新建项目后即可在此或创作页顶栏逐项目设置外发数据授权。</p>
        )}
      </Tabs.Content>
      <Tabs.Content value="release"><ReleaseVerifyTab /></Tabs.Content>
    </Tabs.Root>
  );
};

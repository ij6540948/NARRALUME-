import React, { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CheckCircle2, GitBranch, Layers, RotateCcw, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { StudioSelect, StudioSlider, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { FlowBatchRecord, FlowInvalidateResponse, FlowQualityGateResponse, ScheduleOverlapPolicy } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY, Spin } from '@/pages/media/ui';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const TZ_OPTIONS = [
  { value: 'Asia/Shanghai', label: 'Asia/Shanghai (北京时间)' },
  { value: 'UTC', label: 'UTC (世界协调时)' },
  { value: 'America/New_York', label: 'America/New_York' },
  { value: 'Europe/London', label: 'Europe/London' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo' },
];
const OVERLAP_OPTIONS: Array<{ value: ScheduleOverlapPolicy; label: string }> = [
  { value: 'skip', label: '跳过本次（Skip）' },
  { value: 'queue', label: '排队等待（Queue）' },
  { value: 'cancel_previous', label: '停旧启新（Cancel Previous）' },
];

export const FlowAdvancedPanel: React.FC = () => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { projects, setToast } = useStudioStore();
  const defaultPid = projects[0]?.id ?? 'library';
  const [tab, setTab] = useState<'quality' | 'batch' | 'invalidate' | 'schedule'>('quality');

  const [gatePid, setGatePid] = useState(defaultPid);
  const [gateRes, setGateRes] = useState<FlowQualityGateResponse | null>(null);

  const [batchPid, setBatchPid] = useState(defaultPid);
  const [batchWf, setBatchWf] = useState('film');
  const [concurrency, setConcurrency] = useState(4);
  const [batchLines, setBatchLines] = useState('镜头批次 A\n镜头批次 B\n镜头批次 C');
  const [batchLookupId, setBatchLookupId] = useState('');
  const [batchRes, setBatchRes] = useState<FlowBatchRecord | null>(null);

  const [invPid, setInvPid] = useState(defaultPid);
  const [changedNodes, setChangedNodes] = useState('');
  const [invReason, setInvReason] = useState('upstream_node_changed');
  const [markStale, setMarkStale] = useState(true);
  const [invRes, setInvRes] = useState<FlowInvalidateResponse | null>(null);

  const [schedPid, setSchedPid] = useState(defaultPid);
  const [schedWf, setSchedWf] = useState('film');
  const [schedName, setSchedName] = useState('');
  const [schedCron, setSchedCron] = useState('0 8 * * *');
  const [schedTz, setSchedTz] = useState('Asia/Shanghai');
  const [schedOverlap, setSchedOverlap] = useState<ScheduleOverlapPolicy>('skip');

  const projectOpts = projects.length > 0 ? projects.map((p) => ({ value: p.id, label: p.title })) : [{ value: 'library', label: '默认素材池（library）' }];
  const schedulesQuery = useQuery({ queryKey: ['flow-schedules'], queryFn: narralumeApi.listFlowSchedules, retry: 1 });

  const checkGate = useMutation({
    mutationFn: () => narralumeApi.getFlowQualityGate(gatePid || defaultPid),
    onSuccess: (res) => { setGateRes(res); setToast(res.passed ? '质量门槛检查通过，可继续下一步' : '发现待重试镜头，请按清单复核'); },
    onError: (err: Error) => setToast(err.message),
  });
  const submitBatch = useMutation({
    mutationFn: () => {
      const items = batchLines.split('\n').map((s) => s.trim()).filter(Boolean).map((label, i) => ({ item_id: `item-${String(i + 1).padStart(3, '0')}`, label }));
      return narralumeApi.createFlowBatch({ project_id: batchPid || defaultPid, workflow_id: batchWf.trim() || 'film', max_concurrency: concurrency, items, idempotency_key: crypto.randomUUID() });
    },
    onSuccess: (res) => { setBatchRes(res); setBatchLookupId(res.batch_id); setToast(`已提交批量任务（上限 ${res.max_concurrency} 并发）`); },
    onError: (err: Error) => setToast(err.message),
  });
  const fetchBatch = useMutation({
    mutationFn: () => narralumeApi.getFlowBatch(batchLookupId.trim()),
    onSuccess: (res) => setBatchRes(res),
    onError: (err: Error) => setToast(err.message),
  });
  const updateItem = useMutation({
    mutationFn: ({ batchId, itemId, state }: { batchId: string; itemId: string; state: 'succeeded' | 'failed' }) =>
      narralumeApi.updateFlowBatchItem(batchId, itemId, { state, error: state === 'failed' ? '人工标记为待重试' : null }),
    onSuccess: (res) => { setBatchRes(res); setToast('子项状态已更新并重新平衡并发队列'); },
    onError: (err: Error) => setToast(err.message),
  });
  const retryItem = useMutation({
    mutationFn: ({ batchId, itemId }: { batchId: string; itemId: string }) => narralumeApi.retryFlowBatchItem(batchId, itemId),
    onSuccess: (res) => { setBatchRes(res); setToast('已重新排队重试该失败子项'); },
    onError: (err: Error) => setToast(err.message),
  });
  const runInvalidate = useMutation({
    mutationFn: () => narralumeApi.invalidateFlowNodes({ project_id: invPid || defaultPid, changed_node_ids: changedNodes.split(/[\n,，\s]+/).map((s) => s.trim()).filter(Boolean), reason: invReason.trim() || 'upstream_node_changed', apply_stale_markers: markStale }),
    onSuccess: (res) => { setInvRes(res); setToast(`失效范围已计算：受影响 ${res.affected_assets.length} 项，哈希不变可跳过 ${res.reusable_assets.length} 项`); },
    onError: (err: Error) => setToast(err.message),
  });
  const addSchedule = useMutation({
    mutationFn: () => narralumeApi.createFlowSchedule({ project_id: schedPid || 'library', workflow_id: schedWf.trim() || 'film', name: schedName.trim(), cron: schedCron.trim(), timezone: schedTz, overlap_policy: schedOverlap, enabled: true }),
    onSuccess: async () => { setSchedName(''); await cache.invalidateQueries({ queryKey: ['flow-schedules'] }); setToast('定时执行计划已保存'); },
    onError: (err: Error) => setToast(err.message),
  });
  const removeSchedule = useMutation({
    mutationFn: (id: string) => narralumeApi.deleteFlowSchedule(id),
    onSuccess: async () => { await cache.invalidateQueries({ queryKey: ['flow-schedules'] }); setToast('已取消该定时执行计划'); },
    onError: (err: Error) => setToast(err.message),
  });

  return (
    <section data-testid="flow-advanced-panel" className="surface-card space-y-4 p-5 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text)]">{t('flowAdv.title', { defaultValue: '自动化高级控制' })}</h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">{t('flowAdv.subtitle', { defaultValue: '质量门槛分支、并发上限批处理、局部修改依赖失效计算与定时冲突策略。' })}</p>
        </div>
      </div>

      <Tabs.Root value={tab} onValueChange={(v) => setTab(v as typeof tab)} className="space-y-4">
        <Tabs.List className="studio-tabs-list">
          <Tabs.Trigger value="quality" data-testid="flow-adv-tab-quality" className="studio-tab-trigger"><ShieldCheck className="h-3.5 w-3.5" />质量门槛检查</Tabs.Trigger>
          <Tabs.Trigger value="batch" data-testid="flow-adv-tab-batch" className="studio-tab-trigger"><Layers className="h-3.5 w-3.5" />批量并发任务</Tabs.Trigger>
          <Tabs.Trigger value="invalidate" data-testid="flow-adv-tab-invalidate" className="studio-tab-trigger"><GitBranch className="h-3.5 w-3.5" />局部失效范围</Tabs.Trigger>
          <Tabs.Trigger value="schedule" data-testid="flow-adv-tab-schedule" className="studio-tab-trigger"><CalendarClock className="h-3.5 w-3.5" />定时与冲突策略</Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="quality" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <StudioSelect ariaLabel="选择质检项目" value={gatePid} onValueChange={setGatePid} options={projectOpts} className="min-w-[200px]" />
            <button type="button" data-testid="flow-quality-check-btn" disabled={checkGate.isPending} onClick={() => checkGate.mutate()} className={PRIMARY}>
              {checkGate.isPending ? <Spin /> : <ShieldCheck className="h-4 w-4" />}检查质量门槛
            </button>
          </div>
          {gateRes && (
            <div data-testid="flow-quality-result" className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-4">
              <div className="flex flex-wrap items-center gap-3">
                <span className={`rounded-full px-3 py-0.5 text-[12px] font-medium ${gateRes.passed ? 'bg-[var(--badge-done-bg)] text-[var(--badge-done-fg)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>
                  {gateRes.passed ? '达标 · 建议继续（proceed）' : '未全部达标 · 建议重试（retry）'}
                </span>
                <span className="metric-num text-[12px] text-[var(--muted)]">失败 {gateRes.failed_shot_ids.length} 镜 · 待检 {gateRes.unchecked_shot_ids.length} 镜 · 共 {gateRes.shots.length} 镜</span>
              </div>
              {gateRes.shots.length > 0 && (
                <ul className="divide-y divide-[var(--border-subtle)]">
                  {gateRes.shots.map((s) => (
                    <li key={s.shot_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12.5px]">
                      <span className="font-medium text-[var(--text)]">#{s.order} {s.title}</span>
                      <span className={s.passed === true ? 'text-[var(--success)]' : s.passed === false ? 'text-[var(--error)]' : 'text-[var(--muted)]'}>
                        {s.passed === true ? '已通过' : s.passed === false ? `待重试（${s.reasons.join('；') || '质检未过'}）` : '尚未检测'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Tabs.Content>

        <Tabs.Content value="batch" className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <StudioSelect ariaLabel="批次所属项目" value={batchPid} onValueChange={setBatchPid} options={projectOpts} className="w-full" />
            <input value={batchWf} onChange={(e) => setBatchWf(e.target.value)} aria-label="工作流编号" placeholder="工作流编号（如 film）" className={FIELD} />
            <div className="space-y-1">
              <div className="flex justify-between text-[12px] text-[var(--muted)]"><span>并发上限</span><span className="metric-num text-[var(--text)]">{concurrency}</span></div>
              <StudioSlider ariaLabel="并发上限" value={concurrency} min={1} max={16} step={1} onValueChange={setConcurrency} />
            </div>
          </div>
          <textarea rows={3} value={batchLines} onChange={(e) => setBatchLines(e.target.value)} aria-label="批量任务条目" placeholder="每行一个待处理条目名称" className={FIELD} />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" data-testid="flow-batch-submit-btn" disabled={!batchLines.trim() || submitBatch.isPending} onClick={() => submitBatch.mutate()} className={PRIMARY}>
              {submitBatch.isPending ? <Spin /> : <Layers className="h-4 w-4" />}提交并发批次
            </button>
            <input value={batchLookupId} onChange={(e) => setBatchLookupId(e.target.value)} aria-label="查询批次编号" placeholder="输入批次编号查逐项状态" className={`${FIELD} max-w-[260px]`} />
            <button type="button" disabled={!batchLookupId.trim() || fetchBatch.isPending} onClick={() => fetchBatch.mutate()} className={PILL}>刷新逐项状态</button>
          </div>
          {batchRes && (
            <div data-testid="flow-batch-result" className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className="font-medium text-[var(--text)]">批次 {batchRes.batch_id} · 状态 {batchRes.state}</span>
                <span className="metric-num text-[var(--muted)]">进行中 {batchRes.active_count}/{batchRes.max_concurrency} · 完成 {batchRes.progress.completed}/{batchRes.progress.total}（{batchRes.progress.percent}%）</span>
              </div>
              <ul className="divide-y divide-[var(--border-subtle)]">
                {batchRes.items.map((it) => (
                  <li key={it.item_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12.5px]">
                    <span className="text-[var(--text)]">{it.item_id} · {String(it.payload?.label ?? '')} <span className="text-[var(--muted)]">（{it.state}{it.error ? `：${it.error}` : ''}）</span></span>
                    <div className="flex items-center gap-1.5">
                      {it.state !== 'succeeded' && (
                        <button type="button" onClick={() => updateItem.mutate({ batchId: batchRes.batch_id, itemId: it.item_id, state: 'succeeded' })} className={PILL}><CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" />标为完成</button>
                      )}
                      {it.state !== 'failed' && it.state !== 'succeeded' && (
                        <button type="button" onClick={() => updateItem.mutate({ batchId: batchRes.batch_id, itemId: it.item_id, state: 'failed' })} className={PILL}><XCircle className="h-3.5 w-3.5 text-[var(--error)]" />标为失败</button>
                      )}
                      {it.state === 'failed' && (
                        <button type="button" onClick={() => retryItem.mutate({ batchId: batchRes.batch_id, itemId: it.item_id })} className={PILL}><RotateCcw className="h-3.5 w-3.5 text-[var(--accent)]" />重试</button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Tabs.Content>

        <Tabs.Content value="invalidate" className="space-y-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <StudioSelect ariaLabel="所属项目" value={invPid} onValueChange={setInvPid} options={projectOpts} className="w-full" />
            <input data-testid="flow-invalidate-nodes" value={changedNodes} onChange={(e) => setChangedNodes(e.target.value)} aria-label="变动节点或素材编号" placeholder="变动节点/镜头/素材编号（逗号分隔）" className={FIELD} />
            <input value={invReason} onChange={(e) => setInvReason(e.target.value)} aria-label="变更原因" placeholder="变更原因说明" className={FIELD} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
              <StudioSwitch ariaLabel="写入下游过期标记" checked={markStale} onCheckedChange={setMarkStale} />
              <span>同时为受影响素材写入过期标记</span>
            </label>
            <button type="button" data-testid="flow-invalidate-btn" disabled={!changedNodes.trim() || runInvalidate.isPending} onClick={() => runInvalidate.mutate()} className={PRIMARY}>
              {runInvalidate.isPending ? <Spin /> : <GitBranch className="h-4 w-4" />}计算失效范围
            </button>
          </div>
          {invRes && (
            <div data-testid="flow-invalidate-result" className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--bg)] p-3.5">
                <h3 className="mb-1.5 text-[12.5px] font-semibold text-[var(--warning)]">需重跑/受影响清单（{invRes.affected_assets.length} 素材 · {invRes.invalidated_node_ids.length} 节点）</h3>
                <p className="text-[12px] text-[var(--muted)]">{invRes.invalidated_node_ids.join('、') || '无'}</p>
                {invRes.affected_assets.map((a) => <p key={a.asset_id} className="mt-1 truncate text-[12px] text-[var(--text)]">{a.original_name}</p>)}
              </div>
              <div className="rounded-xl border border-[var(--success)]/40 bg-[var(--bg)] p-3.5">
                <h3 className="mb-1.5 text-[12.5px] font-semibold text-[var(--success)]">哈希不变直接跳过清单（{invRes.reusable_assets.length}）</h3>
                {invRes.reusable_assets.length === 0 ? <p className="text-[12px] text-[var(--muted)]">暂无可复用缓存素材</p> : invRes.reusable_assets.map((a) => <p key={a.asset_id} className="mt-1 truncate text-[12px] text-[var(--text)]">{a.original_name} <span className="metric-num text-[var(--muted)]">({a.sha256.slice(0, 8)})</span></p>)}
              </div>
            </div>
          )}
        </Tabs.Content>

        <Tabs.Content value="schedule" className="space-y-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <input data-testid="flow-schedule-name" value={schedName} onChange={(e) => setSchedName(e.target.value)} aria-label="计划名称" placeholder="定时计划名称（如每日早报短片）" className={FIELD} />
            <input data-testid="flow-schedule-cron" value={schedCron} onChange={(e) => setSchedCron(e.target.value)} aria-label="Cron 表达式" placeholder="5 段 Cron，如 0 8 * * *" className={`${FIELD} metric-num`} />
            <input value={schedWf} onChange={(e) => setSchedWf(e.target.value)} aria-label="目标工作流" placeholder="工作流编号（默认 film）" className={FIELD} />
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <StudioSelect ariaLabel="所属项目" value={schedPid} onValueChange={setSchedPid} options={projectOpts} className="min-w-[160px]" />
            <StudioSelect ariaLabel="时区" value={schedTz} onValueChange={setSchedTz} options={TZ_OPTIONS} className="min-w-[190px]" />
            <StudioSelect ariaLabel="冲突重叠策略" value={schedOverlap} onValueChange={(v) => setSchedOverlap(v as ScheduleOverlapPolicy)} options={OVERLAP_OPTIONS} className="min-w-[190px]" />
            <button type="button" data-testid="flow-schedule-create-btn" disabled={!schedCron.trim() || addSchedule.isPending} onClick={() => addSchedule.mutate()} className={PRIMARY}>
              {addSchedule.isPending ? <Spin /> : <CalendarClock className="h-4 w-4" />}创建定时计划
            </button>
          </div>
          <ul data-testid="flow-schedule-list" className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3.5">
            {(schedulesQuery.data?.items ?? []).length === 0 ? (
              <li className="py-3 text-[12.5px] text-[var(--muted)]">还没有已登记的定时执行计划。</li>
            ) : (schedulesQuery.data?.items ?? []).map((sc) => (
              <li key={sc.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[12.5px]">
                <div>
                  <span className="font-medium text-[var(--text)]">{sc.name}</span>
                  <span className="metric-num ml-2 text-[var(--muted)]">{sc.cron} · {sc.timezone} · 冲突：{sc.overlap_policy}</span>
                </div>
                <button type="button" data-testid={`flow-schedule-del-${sc.id}`} disabled={removeSchedule.isPending} onClick={() => removeSchedule.mutate(sc.id)} className={`${PILL} text-[var(--error)]`}>
                  <Trash2 className="h-3.5 w-3.5" />取消定时
                </button>
              </li>
            ))}
          </ul>
        </Tabs.Content>
      </Tabs.Root>
    </section>
  );
};

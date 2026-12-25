import React, { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2, Route, ShieldCheck } from 'lucide-react';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type CognitionRouteResponse, type ProjectRecord } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const COGNITION_ROLES = [
  { value: 'director', label: '高阶认知：导演统筹' },
  { value: 'screenwriter', label: '高阶认知：编剧创作' },
  { value: 'storyboard_artist', label: '高阶认知：分镜拆解' },
  { value: 'reviewer', label: '高阶认知：成片审片' },
  { value: 'asr.transcribe', label: '轻量重复：语音听写转文字' },
  { value: 'scene.detect', label: '轻量重复：自动切分镜头' },
  { value: 'media.proxy', label: '轻量重复：素材代理转码' },
  { value: 'subtitle.align', label: '轻量重复：字幕时间对齐' },
];
const QUOTA_STATUS: Record<string, string> = {
  ok: '正常可用', rate_limited_429: '触发限频等待', quota_exhausted: '额度已达上限', timeout: '会话超时', canceled: '已人工取消',
};
const ROUTE_LABELS: Record<string, string> = {
  external_single_subscription: '唯一激活外部单订阅', manual_handoff: '人工交接包模式', aux_pool: '本地辅助算力池',
};

/** Tab 4: Cognition role routing & single-subscription session quota guard (X02-05 / X02-06). */
export const AgentCognitionQuotaTab: React.FC<{ projects: ProjectRecord[] }> = ({ projects }) => {
  const { setToast } = useStudioStore();
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const activeProjectId = projectId || projects[0]?.id || '';

  const [role, setRole] = useState('director');
  const [taskKind, setTaskKind] = useState('director.plan');
  const [estimatedTokens, setEstimatedTokens] = useState('1200');
  const [summaryDelta, setSummaryDelta] = useState('');
  const [simStatus, setSimStatus] = useState<'ok' | 'rate_limited_429' | 'quota_exhausted' | 'timeout'>('ok');
  const [routeResult, setRouteResult] = useState<CognitionRouteResponse | null>(null);

  const quotaQuery = useQuery({
    queryKey: ['cognition-quota', activeProjectId],
    queryFn: () => narralumeApi.getCognitionQuota(activeProjectId),
    enabled: Boolean(activeProjectId),
  });

  const routeMutation = useMutation({
    mutationFn: () => narralumeApi.routeCognitionSession(activeProjectId, {
      role, task_kind: taskKind.trim() || role, estimated_tokens: Number(estimatedTokens) || 0,
      summary_delta: summaryDelta.trim(), simulated_status: simStatus === 'ok' ? null : simStatus,
    }),
    onSuccess: (res) => { setRouteResult(res); setSummaryDelta(''); void quotaQuery.refetch(); setToast('已完成角色路由演算并同步项目上下文摘要额度'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const quota = quotaQuery.data;
  const callsPct = quota && quota.calls_budget > 0 ? Math.min(100, Math.round((quota.calls_used / quota.calls_budget) * 100)) : 0;
  const tokensPct = quota && quota.tokens_budget > 0 ? Math.min(100, Math.round((quota.tokens_used / quota.tokens_budget) * 100)) : 0;

  return (
    <div className="space-y-4">
      <div data-testid="cognition-no-auto-paid-banner" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--success)]/45 bg-[var(--success-soft)] px-4 py-3 text-[12.5px]">
        <span className="flex items-center gap-2 font-medium text-[var(--success)]">
          <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>单订阅会话严格限额保护：限频或额度用尽时仅转人工交接，绝不自动切换付费渠道，绝不占用主力视频池。</span>
        </span>
        <span className="rounded-md bg-[var(--surface)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--text)]">自动切换付费渠道：关闭</span>
      </div>

      {projects.length === 0 ? (
        <p className="surface-card p-6 text-center text-[var(--muted)]">还没有项目，先创建项目即可查看上下文摘要版本与单订阅额度管控状态。</p>
      ) : (
        <>
          <div className="surface-card space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <StudioSelect ariaLabel="选择项目查看会话额度" testId="cognition-project-select" value={activeProjectId} onValueChange={setProjectId} options={projects.map((p) => ({ value: p.id, label: p.title }))} className="min-w-[220px]" />
              {quota && (
                <div className="flex flex-wrap gap-2 text-[12px]">
                  <span className="rounded-md bg-[var(--surface-raised)] px-2.5 py-1 text-[var(--muted)]">当前通道：{quota.active_provider ? sanitizeVisibleText(quota.active_provider) : '人工交接模式'}</span>
                  <span data-testid="cognition-quota-status" className={`rounded-md px-2.5 py-1 font-medium ${quota.status === 'ok' ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>
                    {QUOTA_STATUS[quota.status] ?? sanitizeVisibleText(quota.status)}
                  </span>
                </div>
              )}
            </div>
            {quota && (
              <div data-testid="cognition-quota-metrics" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3.5">
                  <span className="text-[12px] text-[var(--muted)]">集中上下文摘要版本</span>
                  <p className="metric-num mt-1 text-[18px] font-semibold text-[var(--text)]">v{quota.context_summary_version}</p>
                  <p className="metric-num mt-0.5 text-[11.5px] text-[var(--muted)]">增量摘要条目 {quota.incremental_summary_entries} 条</p>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3.5">
                  <span className="text-[12px] text-[var(--muted)]">会话调用次数额度</span>
                  <p className="metric-num mt-1 text-[16px] font-semibold text-[var(--text)]">{quota.calls_used} / {quota.calls_budget}</p>
                  <progress max={100} value={callsPct} aria-label="调用次数占比" className="mt-2 h-1.5 w-full accent-[var(--accent)]" />
                  <p className="metric-num mt-1 text-[11.5px] text-[var(--muted)]">剩余 {quota.remaining_calls} 次</p>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3.5">
                  <span className="text-[12px] text-[var(--muted)]">上下文字符预算</span>
                  <p className="metric-num mt-1 text-[16px] font-semibold text-[var(--text)]">{quota.tokens_used.toLocaleString()} / {quota.tokens_budget.toLocaleString()}</p>
                  <progress max={100} value={tokensPct} aria-label="字符预算占比" className="mt-2 h-1.5 w-full accent-[var(--accent)]" />
                  <p className="metric-num mt-1 text-[11.5px] text-[var(--muted)]">剩余 {quota.remaining_tokens.toLocaleString()}</p>
                </div>
              </div>
            )}
          </div>

          <div className="surface-card space-y-3 p-4">
            <div className="flex items-center gap-2"><Route className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" /><h3 className="text-[14.5px] font-semibold text-[var(--text)]">角色路由验证与增量摘要登记</h3></div>
            <p className="text-[12px] text-[var(--muted)]">高阶认知岗位走唯一激活单订阅或人工交接；听写、切镜、转码等轻量重复任务自动落辅助池，严禁占用主力视频显卡。</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <StudioSelect ariaLabel="选择角色路由岗位" testId="cognition-role-select" value={role} onValueChange={(next) => { setRole(next); setTaskKind(next); }} options={COGNITION_ROLES} className="w-full" />
              <StudioSelect ariaLabel="会话状态演练" testId="cognition-status-select" value={simStatus} onValueChange={(v) => setSimStatus(v as typeof simStatus)} options={[{ value: 'ok', label: '真实运行态' }, { value: 'rate_limited_429', label: '演练限频保护' }, { value: 'quota_exhausted', label: '演练额度耗尽保护' }, { value: 'timeout', label: '演练超时回退' }]} className="w-full" />
              <input type="number" min={0} max={500000} aria-label="预计消耗上下文量" value={estimatedTokens} onChange={(e) => setEstimatedTokens(e.target.value)} placeholder="预计消耗上下文量" className={FIELD} />
              <input aria-label="本次增量摘要" value={summaryDelta} onChange={(e) => setSummaryDelta(e.target.value)} placeholder="本次增量摘要记录（可选）" className={FIELD} />
            </div>
            <div className="flex justify-end">
              <button type="button" data-testid="cognition-route-btn" disabled={routeMutation.isPending || !activeProjectId} onClick={() => routeMutation.mutate()} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
                {routeMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}<span>执行路由检验</span>
              </button>
            </div>
            {routeResult && (
              <div data-testid="cognition-route-result" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3.5 text-[12.5px]">
                <div className="flex flex-wrap gap-2">
                  <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent)]">路由结果：{ROUTE_LABELS[routeResult.route] ?? sanitizeVisibleText(routeResult.route)}</span>
                  <span className="rounded-md bg-[var(--surface-raised)] px-2 py-0.5 text-[var(--text)]">目标池：{sanitizeVisibleText(routeResult.target_pool)}</span>
                  <span className="rounded-md bg-[var(--success-soft)] px-2 py-0.5 text-[var(--success)]">{routeResult.uses_video_pool ? '占用视频池' : '零占用主力视频池'}</span>
                  <span className="rounded-md bg-[var(--success-soft)] px-2 py-0.5 text-[var(--success)]">{routeResult.auto_switch_paid ? '自动切换付费' : '绝不自动切换付费渠道'}</span>
                </div>
                <p className="text-[var(--muted)]">{sanitizeVisibleText(routeResult.reason)}</p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

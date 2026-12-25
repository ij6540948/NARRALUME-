import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Globe, Loader2, Play, ShieldAlert, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useConfirm } from '@/components/ConfirmDialog';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type AgentSandboxExecResponse, type AssetRecord, type ProjectRecord, type WebSearchResponse } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const BTN = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const SANDBOX_COMMANDS = [
  { value: 'ffprobe', label: '媒体容器探针（只读查看编码与时长）' },
  { value: 'sha256sum', label: '素材校验指纹（只读核对完整性）' },
  { value: 'python-ast-check', label: '脚本语法静态检查（只读解析结构）' },
];
const DANGEROUS_FLAGS = new Set(['-o', '--output', '-w', '--write', '--in-place', '-i', '-y', '--delete', 'rm', 'del', 'mv']);

/** Tab 3: Optional Web Search (default OFF) & Restricted Read-only Sandbox with Radix confirm (A14-21 / A14-23). */
export const AgentWebSandboxTab: React.FC<{ projects: ProjectRecord[]; assets: AssetRecord[] }> = ({ projects, assets }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { setToast } = useStudioStore();
  const { confirm, dialog: confirmDialog } = useConfirm();

  const wsConfigQuery = useQuery({ queryKey: ['web-search-config'], queryFn: narralumeApi.getWebSearchConfig });
  const [providerUrl, setProviderUrl] = useState('');
  const [maxResults, setMaxResults] = useState('8');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResult, setSearchResult] = useState<WebSearchResponse | null>(null);

  const [sbCommand, setSbCommand] = useState('sha256sum');
  const [sbAssetId, setSbAssetId] = useState('__custom__');
  const [sbArgsRaw, setSbArgsRaw] = useState('narralume-check');
  const [sbProjectId, setSbProjectId] = useState(projects[0]?.id ?? '');
  const [sbOutput, setSbOutput] = useState<AgentSandboxExecResponse | null>(null);

  const wsEnabled = Boolean(wsConfigQuery.data?.enabled);
  const wsOffline = Boolean(wsConfigQuery.data?.offline_mode);

  const updateWsMutation = useMutation({
    mutationFn: (patch: { enabled?: boolean; provider_url?: string; max_results?: number }) => narralumeApi.updateWebSearchConfig(patch),
    onSuccess: (cfg) => { cache.setQueryData(['web-search-config'], cfg); setToast(cfg.enabled ? '已开启可选联网检索' : '已关闭联网检索（默认安全关闭）'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const runSearchMutation = useMutation({
    mutationFn: () => narralumeApi.runWebSearch({ query: searchQuery.trim(), max_results: Number(maxResults) || undefined, project_id: sbProjectId || null }),
    onSuccess: (res) => { setSearchResult(res); setToast(`检索完成，返回 ${res.count} 条可溯源结果`); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const runSandboxMutation = useMutation({
    mutationFn: (opts: { confirmed: boolean; confirmation_token?: string }) => {
      const parsedArgs = sbAssetId !== '__custom__'
        ? [sbAssetId, ...sbArgsRaw.trim().split(/\s+/).filter(Boolean)]
        : sbCommand === 'python-ast-check'
          ? [sbArgsRaw]
          : sbArgsRaw.trim().split(/\s+/).filter(Boolean);
      return narralumeApi.execAgentSandbox({ command: sbCommand, args: parsedArgs, confirmed: opts.confirmed, confirmation_token: opts.confirmation_token ?? '', project_id: sbProjectId || null });
    },
    onSuccess: (res) => { setSbOutput(res); setToast(res.ok ? '受限沙箱执行完成并写入审计' : '沙箱返回非零状态，请查看回执'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const handleExec = async (forceConfirm = false) => {
    const tokens = sbArgsRaw.trim().split(/\s+/).filter(Boolean);
    const risky = tokens.some((tok) => DANGEROUS_FLAGS.has(tok) || tok.includes('..'));
    if (forceConfirm || risky) {
      const ok = await confirm({
        title: t('agentCaps.sandboxConfirmTitle', { defaultValue: '沙箱执行人工二次确认' }),
        description: risky ? '检测到潜在写入或敏感参数，操作仅在隔离临时目录执行并记入脱敏审计。确认授权？' : '确认以人工显式授权方式在只读隔离沙箱中运行所选命令？',
        confirmLabel: '确认授权执行',
        danger: risky,
      });
      if (!ok) return;
      runSandboxMutation.mutate({ confirmed: true, confirmation_token: `human-confirm-${Date.now()}` });
      return;
    }
    try {
      await runSandboxMutation.mutateAsync({ confirmed: false });
    } catch (err) {
      if ((err as { status?: number })?.status === 409) {
        const ok = await confirm({ title: '主控要求人工二次确认', description: sanitizeVisibleText((err as Error).message), confirmLabel: '确认授权执行', danger: true });
        if (ok) runSandboxMutation.mutate({ confirmed: true, confirmation_token: `human-confirm-${Date.now()}` });
      }
    }
  };

  return (
    <div className="space-y-4">
      <div className="surface-card space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <div>
              <h3 className="text-[14.5px] font-semibold text-[var(--text)]">可选联网检索（默认关闭）</h3>
              <p className="text-[12px] text-[var(--muted)]">开启后才允许联网检索，结果强制附带来源链接与抓取时间；离线模式下自动阻断。</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`rounded-md px-2 py-0.5 text-[11.5px] ${wsEnabled && !wsOffline ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--surface-raised)] text-[var(--muted)]'}`}>
              {wsOffline ? '离线模式阻断' : wsEnabled ? '已开启' : '默认关闭'}
            </span>
            <StudioSwitch testId="web-search-enabled-switch" ariaLabel="开关可选联网检索" checked={wsEnabled} onCheckedChange={(enabled) => updateWsMutation.mutate({ enabled })} />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1fr)_120px_auto]">
          <input value={providerUrl || wsConfigQuery.data?.provider_url || ''} onChange={(e) => setProviderUrl(e.target.value)} aria-label="公开检索接口地址" placeholder="公开检索接口地址" className={FIELD} />
          <input type="number" min={1} max={50} value={maxResults} onChange={(e) => setMaxResults(e.target.value)} aria-label="最大返回条数" className={FIELD} />
          <button type="button" disabled={updateWsMutation.isPending} onClick={() => updateWsMutation.mutate({ enabled: wsEnabled, provider_url: (providerUrl || wsConfigQuery.data?.provider_url || '').trim() || undefined, max_results: Number(maxResults) || 8 })} className={BTN}>保存检索设置</button>
        </div>

        <form onSubmit={(e) => { e.preventDefault(); if (searchQuery.trim()) runSearchMutation.mutate(); }} className="flex flex-wrap gap-2">
          <input data-testid="web-search-query-input" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} disabled={!wsEnabled || wsOffline} aria-label="联网检索关键词" placeholder={wsEnabled ? '输入想查阅的背景资料或参考关键词…' : '联网检索已关闭，请先开启右上角开关'} className={`${FIELD} flex-1`} />
          <button type="submit" data-testid="web-search-run-btn" disabled={!wsEnabled || wsOffline || !searchQuery.trim() || runSearchMutation.isPending} className="btn-iris inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
            {runSearchMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}<span>执行检索</span>
          </button>
        </form>

        {searchResult && (
          <div data-testid="web-search-results" className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <p className="text-[12px] text-[var(--muted)]">抓取时间：{new Date(searchResult.fetched_at).toLocaleString('zh-CN')}，共 {searchResult.count} 条可溯源结果</p>
            <ul className="space-y-2">
              {searchResult.results.map((item, idx) => (
                <li key={`${item.url}-${idx}`} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
                  <a href={item.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-medium text-[var(--accent)] hover:underline">
                    <span>{sanitizeVisibleText(item.title)}</span><ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                  {item.snippet && <p className="mt-1 text-[12px] text-[var(--muted)]">{sanitizeVisibleText(item.snippet)}</p>}
                </li>
              ))}
              {searchResult.results.length === 0 && <li className="text-[12px] text-[var(--muted)]">该关键词暂无公开摘要返回。</li>}
            </ul>
          </div>
        )}
      </div>

      <div className="surface-card space-y-4 p-4">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <div>
            <h3 className="text-[14.5px] font-semibold text-[var(--text)]">受限白名单只读命令沙箱</h3>
            <p className="text-[12px] text-[var(--muted)]">仅开放白名单只读命令并运行于隔离临时目录，危险参数强制经人工二次确认并写入审计。</p>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StudioSelect ariaLabel="沙箱只读命令" testId="sandbox-command-select" value={sbCommand} onValueChange={setSbCommand} options={SANDBOX_COMMANDS} className="w-full" />
          <StudioSelect ariaLabel="沙箱关联素材" testId="sandbox-asset-select" value={sbAssetId} onValueChange={setSbAssetId} options={[{ value: '__custom__', label: '使用下方手动输入内容' }, ...assets.slice(0, 30).map((a) => ({ value: a.id, label: a.original_name || `素材 ${a.id.slice(0, 8)}` }))]} className="w-full" />
          <input data-testid="sandbox-args-input" aria-label="附加参数或代码片段" value={sbArgsRaw} onChange={(e) => setSbArgsRaw(e.target.value)} placeholder="参数或待检代码，例如 def ok(): return 1" className={FIELD} />
          {projects.length > 0 && <StudioSelect ariaLabel="沙箱所属项目" value={sbProjectId || projects[0].id} onValueChange={setSbProjectId} options={projects.map((p) => ({ value: p.id, label: p.title }))} className="w-full" />}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="sandbox-exec-btn" disabled={runSandboxMutation.isPending} onClick={() => void handleExec(false)} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
            {runSandboxMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Play className="h-3.5 w-3.5" />}<span>只读执行</span>
          </button>
          <button type="button" data-testid="sandbox-confirm-exec-btn" disabled={runSandboxMutation.isPending} onClick={() => void handleExec(true)} className={BTN}>
            <ShieldAlert className="h-3.5 w-3.5 text-[var(--warning)]" aria-hidden="true" /><span>二次确认后执行</span>
          </button>
        </div>
        {sbOutput && (
          <div data-testid="sandbox-exec-output" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-md px-2 py-0.5 font-medium ${sbOutput.ok ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--error-soft)] text-[var(--error)]'}`}>{sbOutput.ok ? '执行成功' : `退出码 ${sbOutput.exit_code}`}</span>
              {sbOutput.sandbox_isolated && <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--accent)]">沙箱隔离已验证</span>}
              {sbOutput.audit_event_id && <span className="metric-num text-[var(--muted)]">审计编号 #{sbOutput.audit_event_id}</span>}
            </div>
            {sbOutput.stdout && <pre className="max-h-40 overflow-auto rounded-lg bg-[var(--surface)] p-2.5 text-[11.5px] text-[var(--text)]">{sanitizeVisibleText(sbOutput.stdout)}</pre>}
            {sbOutput.stderr && <pre className="max-h-32 overflow-auto rounded-lg bg-[var(--error-soft)] p-2.5 text-[11.5px] text-[var(--error)]">{sanitizeVisibleText(sbOutput.stderr)}</pre>}
          </div>
        )}
      </div>
      {confirmDialog}
    </div>
  );
};

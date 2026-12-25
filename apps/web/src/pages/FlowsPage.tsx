import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, CheckCircle2, Download, KeyRound, Pencil, Play, Plus, ShieldCheck, Sparkles, Upload, Zap } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { FlowAdvancedPanel } from '@/components/FlowAdvancedPanel';
import { NowWriting } from '@/components/LiveStage';
import { StudioSelect } from '@/components/StudioControls';
import { Mic } from '@/components/Voice';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, translateSeriesRunState } from '@/lib/studioExtTypes';
import type { FlowDraft } from '@/lib/types';
import { useWriting } from '@/lib/useActivity';
import { editedAgo, useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY, Spin } from './media/ui';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const SAMPLE_PORTABLE_WORKFLOW = { name: 'sample_portable_flow', version: '1.0.0', nodes: [], edges: [] };

const summarizePortableExport = (res: Record<string, unknown>, label: string, fallbackName: string) => {
  const wf = (res.workflow && typeof res.workflow === 'object' ? res.workflow : {}) as Record<string, unknown>;
  const rawName = String(wf.name ?? wf.id ?? (fallbackName || '示例流程'));
  const wfName = rawName === 'sample_portable_flow' ? '示例便携流程' : sanitizeVisibleText(rawName);
  const nodesCount = Array.isArray(wf.nodes) ? wf.nodes.length : wf.nodes && typeof wf.nodes === 'object' ? Object.keys(wf.nodes).length : 0;
  const version = sanitizeVisibleText(String(res.version ?? wf.version ?? '1.0.0'));
  const modelsCount = Array.isArray(res.models) ? res.models.length : 0;
  return `${label}：流程「${wfName}」（版本 ${version}，${nodesCount} 个节点，关联模型 ${modelsCount} 项），已自动剔除密钥与本机路径`;
};

const summarizePortableImport = (res: Record<string, unknown>, dryRun: boolean, prefix: string) => {
  const checksumOk = res.checksum_ok !== false;
  const missingModels = Array.isArray(res.missing_models) ? res.missing_models.length : 0;
  const unapprovedNodes = Array.isArray(res.unapproved_custom_nodes) ? res.unapproved_custom_nodes.length : 0;
  const exists = Boolean(res.already_exists);
  const importedId = typeof res.imported_workflow_id === 'string' && res.imported_workflow_id ? res.imported_workflow_id : '';
  const parts = [
    `${prefix}${dryRun ? '预检' : '导入'}完成`,
    checksumOk ? '完整性校验通过' : '完整性校验未通过',
    missingModels > 0 ? `缺少模型 ${missingModels} 项` : '模型齐备',
    unapprovedNodes > 0 ? `存在未授权节点 ${unapprovedNodes} 项` : '节点合规',
    dryRun ? (exists ? '流程库已有同结构定义' : '可正式导入') : exists ? '已复用库中同结构流程' : '已写入流程库',
  ];
  if (importedId) parts.push(`流程编号 ${importedId.slice(0, 12)}`);
  return parts.join('，');
};

const summarizeRegression = (res: Record<string, unknown>) => {
  const ok = Boolean(res.ok);
  const total = Number(res.total ?? 0);
  const passed = Number(res.passed ?? 0);
  const drifted = Number(res.drifted ?? 0);
  const reports = Array.isArray(res.reports) ? (res.reports as Array<Record<string, unknown>>) : [];
  const issueCount = reports.reduce((acc, r) => acc + (Array.isArray(r.issues) ? r.issues.length : 0), 0);
  return `回归检查完成：共检查 ${total} 套流程，通过 ${passed} 套，异常 ${drifted} 套，发现兼容问题 ${issueCount} 项（${ok ? '全部节点兼容' : '存在缺失或不兼容节点，请更新或锁定对应节点版本'}）`;
};

/** 编辑器整个是 n8n，单独开一页：连线、分支、循环、试跑、版本、导入导出都在里面。先占住新页，免得被浏览器当成弹窗拦掉。 */
const inNewTab = async (flow: () => Promise<string>) => {
  const tab = window.open('about:blank', '_blank');
  try {
    const { url } = await narralumeApi.openFlow(await flow());
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (err) {
    tab?.close();
    throw err;
  }
};

/** 工作流：说一句话、挑个现成的，或者自己连。定好以后不用守着，它自己跑。 */
export const FlowsPage: React.FC = () => {
  const cache = useQueryClient();
  const { projects, setToast } = useStudioStore();
  const { data, error, isPending, refetch } = useQuery({ queryKey: ['flows'], queryFn: narralumeApi.listFlows, retry: 1 });
  const [want, setWant] = useState('');
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<FlowDraft | null>(null);
  const [exportWfId, setExportWfId] = useState('');
  const [portableText, setPortableText] = useState('');
  const [portableOut, setPortableOut] = useState<string>('');
  const [regWorkflowText, setRegWorkflowText] = useState('');
  const [regNodesText, setRegNodesText] = useState('');
  const [regOut, setRegOut] = useState<string>('');
  const [evtId, setEvtId] = useState(() => `evt-${Date.now()}`);
  const [evtTz, setEvtTz] = useState('Asia/Shanghai');
  const [evtSource, setEvtSource] = useState('inbox');
  const [evtOut, setEvtOut] = useState<string>('');
  const [wfDefText, setWfDefText] = useState('');
  const [wfRunProject, setWfRunProject] = useState(projects[0]?.id ?? '');
  const [wfIdInput, setWfIdInput] = useState('');
  const [runIdInput, setRunIdInput] = useState('');
  const [runStatusOut, setRunStatusOut] = useState<string>('');
  const writing = useWriting(busy ? 'flows' : '');

  const parseObj = (raw: string, label: string): Record<string, unknown> => {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return parsed as Record<string, unknown>;
    } catch {
      throw new Error(`${label}格式有误，请检查结构化内容`);
    }
  };
  const portableExportPayload = () =>
    exportWfId.trim()
      ? { workflow_id: exportWfId.trim() }
      : { workflow: SAMPLE_PORTABLE_WORKFLOW };
  const doPortableExport = useMutation({
    mutationFn: () => narralumeApi.exportPortableFlow(portableExportPayload()),
    onSuccess: (res) => { const txt = JSON.stringify(res, null, 2); setPortableText(txt); setPortableOut(summarizePortableExport(res, '已生成去密可移植工作流包', exportWfId.trim())); setToast('可移植工作流已导出'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  const doPortableImport = useMutation({
    mutationFn: (dryRun: boolean) => narralumeApi.importPortableFlow(parseObj(portableText, '工作流包'), dryRun),
    onSuccess: (res, dryRun) => { setPortableOut(summarizePortableImport(res, dryRun, '工作流包')); setToast(dryRun ? '预检完成' : '工作流包已导入'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  const doWorkflowPortableExport = useMutation({
    mutationFn: () => narralumeApi.exportPortableWorkflow(portableExportPayload()),
    onSuccess: (res) => { const txt = JSON.stringify(res, null, 2); setPortableText(txt); setPortableOut(summarizePortableExport(res, '已导出主流程便携包', exportWfId.trim())); setToast('便携流程包已导出'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  const doWorkflowPortableImport = useMutation({
    mutationFn: (dryRun: boolean) => narralumeApi.importPortableWorkflow(parseObj(portableText, '便携流程包'), dryRun),
    onSuccess: (res, dryRun) => { setPortableOut(summarizePortableImport(res, dryRun, '便携流程包')); setToast(dryRun ? '便携流程包预检完成' : '便携流程包已导入'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  const doRegression = useMutation({
    mutationFn: () => {
      const wf = parseObj(regWorkflowText || '{}', '工作流定义');
      const info = parseObj(regNodesText || '{}', '节点清单');
      return narralumeApi.checkWorkflowRegression({ workflows: [wf], object_info: info });
    },
    onSuccess: (res) => { setRegOut(summarizeRegression(res)); setToast('节点回归检查已完成'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  const doTriggerEvent = useMutation({
    mutationFn: () => narralumeApi.triggerFlowEvent({ event_id: evtId.trim() || `evt-${Date.now()}`, timezone: evtTz.trim() || 'UTC', source: evtSource.trim() || 'inbox', payload: { manual_test: true } }),
    onSuccess: (res) => { setEvtOut(`触发结果：${res.deduplicated ? '已去重忽略重复事件' : '已接收新事件'}，触发时间 ${String(res.triggered_at ?? '')}`); setToast('事件触发测试已完成'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  const doRegisterWf = useMutation({
    mutationFn: () => narralumeApi.createWorkflow({ schema: parseObj(wfDefText || '{}', '自定义流程定义'), idempotency_key: crypto.randomUUID() }),
    onSuccess: (res) => { setWfIdInput(res.id); setRunStatusOut(`已登记工作流定义：${res.id}（版本 ${res.version}）`); setToast('工作流定义已登记'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  const doRunWf = useMutation({
    mutationFn: () => narralumeApi.startCustomWorkflowRun(wfIdInput.trim() || 'film', { project_id: wfRunProject || projects[0]?.id || 'desk' }),
    onSuccess: (res) => { setRunIdInput(res.id); setRunStatusOut(`运行已启动：${res.id}，当前状态：${translateSeriesRunState(res.state)}`); setToast('工作流运行已启动'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  const doInspectRun = useMutation({
    mutationFn: () => narralumeApi.getWorkflowRun(runIdInput.trim()),
    onSuccess: (res) => setRunStatusOut(`实例 ${res.id}，当前状态：${translateSeriesRunState(res.state)}，共 ${res.steps.length} 项步骤`),
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setToast((err as Error).message);
    }
    setBusy(false);
  };
  const open = (body: { template?: string; flow?: FlowDraft['flow']; flow_id?: string }) =>
    inNewTab(async () => {
      const saved = await narralumeApi.saveFlow(body);
      await cache.invalidateQueries({ queryKey: ['flows'] });
      setDraft(null);
      setTarget(null);
      setWant('');
      return saved.id;
    });

  return (
    <AppShell>
      <div className="mx-auto max-w-[1180px] space-y-9 px-8 py-7">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold text-[var(--text)]">自动工作流</h1>
            <p className="mt-1.5 text-[14px] text-[var(--muted)]">到点就做、来了文件就做、别的软件来叫就做。定好以后不用守着。</p>
          </div>
          <button type="button" onClick={() => void run(() => inNewTab(async () => ''))} className={PILL}>
            <Plus className="h-4 w-4" />
            自己从头连
          </button>
        </header>

        <form
          data-speak
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 focus-within:border-[var(--accent)]"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => setDraft(await narralumeApi.writeFlow(want, target?.id)));
          }}
        >
          <label htmlFor="flow-want" className="text-[13.5px] font-medium text-[var(--text)]">
            {target ? `想把“${target.name}”改成什么样` : '说说你想让它自动做什么'}
          </label>
          <textarea id="flow-want" data-testid="flow-want" rows={2} value={want} onChange={(e) => setWant(e.target.value)} placeholder={target ? '比如：改成每周一早上做，做完再配一段音乐' : '比如：每天早上八点，从我写好的十个题目里挑一个，做一条三十秒的竖屏短片'} className="mt-2 w-full resize-none bg-transparent text-[14.5px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
          <div className="mt-2 flex items-center justify-end gap-2.5">
            <span className="mr-auto">
              <Mic />
            </span>
            {target && (
              <button type="button" onClick={() => (setTarget(null), setDraft(null))} className={PILL}>
                不改了
              </button>
            )}
            <button type="submit" data-testid="flow-write" disabled={busy || !want.trim()} className={PRIMARY}>
              {busy ? <Spin /> : <Sparkles className="h-4 w-4" />}
              {target ? '写出改法' : '写成流程'}
            </button>
          </div>
        </form>

        {busy && writing && <NowWriting writing={writing} className="h-[36vh]" />}
        {draft && !busy && (
          <section data-testid="flow-draft" className="space-y-4 rounded-2xl border border-[var(--accent)] p-5">
            <p className="text-[14.5px] leading-relaxed text-[var(--text)]">{draft.say}</p>
            <ul className="space-y-1.5 text-[13.5px]">
              {draft.changes.map((c) => (
                <li key={`${c.do}${c.step}`} className="flex gap-3">
                  <span className={`w-10 shrink-0 ${c.do === '去掉' ? 'text-[var(--error)]' : c.do === '加上' ? 'text-[var(--success)]' : 'text-[var(--accent)]'}`}>{c.do}</span>
                  <span className="text-[var(--text)]">{c.step}</span>
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2.5">
              <button type="button" onClick={() => setDraft(null)} className={PILL}>
                不要
              </button>
              <button type="button" data-testid="flow-keep" onClick={() => void run(() => open({ flow: draft.flow, flow_id: target?.id }))} className={PRIMARY}>
                {target ? '就这样改' : '存下来看看'}
              </button>
            </div>
          </section>
        )}

        {error && (
          <div role="alert" className="flex items-center gap-4 text-[14px] text-[var(--muted)]">
            {error.message}
            <button type="button" onClick={() => void refetch()} className={PILL}>
              再试一次
            </button>
          </div>
        )}
        {isPending && <Spin className="h-5 w-5" />}

        {data && data.items.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-[17px] font-semibold text-[var(--text)]">我的流程</h2>
            <ul className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
              {data.items.map((f) => (
                <li key={f.id} data-testid="flow" className="flex items-center gap-4 py-3.5">
                  <button type="button" title="在新页里打开编辑" onClick={() => void run(() => inNewTab(async () => f.id))} className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[14.5px] font-medium text-[var(--text)] hover:text-[var(--accent)]">
                    <span className="truncate">{f.name}</span>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                  </button>
                  <span className={`text-[13px] ${f.on ? 'text-[var(--success)]' : 'text-[var(--muted)]'}`}>{f.on ? '自动跑着' : '没有打开'}</span>
                  <span className="w-28 text-right text-[13px] text-[var(--muted)]">{editedAgo(f.updated_at)}</span>
                  <button type="button" aria-label={`说一句话改“${f.name}”`} title="说一句话改它" onClick={() => (setTarget(f), setDraft(null), document.getElementById('flow-want')?.focus())} className="rounded-full p-2 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                    <Pencil className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {data && (
          <button type="button" data-testid="flow-door" onClick={() => void run(async () => {
            const { header, key } = await narralumeApi.flowDoor();
            await navigator.clipboard.writeText(`${header}: ${key}`);
            setToast('口令已复制。别的软件来叫时，把它放在请求头里；地址在流程的第一步里');
          })} className={PILL}>
            <KeyRound className="h-4 w-4" />
            复制给别的软件用的口令
          </button>
        )}

        {data && (
          <section className="space-y-3">
            <h2 className="text-[17px] font-semibold text-[var(--text)]">现成的，拿来就能用</h2>
            <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {data.templates.map((t) => (
                <li key={t.id}>
                  <button type="button" data-testid={`flow-template-${t.id}`} disabled={busy} onClick={() => void run(() => open({ template: t.id }))} className="h-full w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-4 text-left hover:border-[var(--accent)] disabled:opacity-60">
                    <span className="block text-[14.5px] font-medium text-[var(--text)]">{t.name}</span>
                    <span className="mt-1.5 block text-[13px] leading-relaxed text-[var(--muted)]">{t.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <FlowAdvancedPanel />

        <details data-testid="flows-portable-tools" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[13px]">
          <summary className="cursor-pointer font-semibold text-[var(--text)]">高级运维：去密可移植导出/导入、节点回归检查、手动事件触发与运行查询</summary>
          <div className="mt-4 grid grid-cols-1 gap-4 border-t border-[var(--border-subtle)] pt-4 lg:grid-cols-2">
            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
              <h3 className="flex items-center gap-1.5 font-medium"><Download className="h-4 w-4 text-[var(--accent)]" />去密可移植工作流导出与导入</h3>
              <div className="flex flex-wrap gap-2">
                <input value={exportWfId} onChange={(e) => setExportWfId(e.target.value)} aria-label="要导出的工作流编号" placeholder="工作流编号（留空导出示例）" className={`${FIELD} flex-1`} />
                <button type="button" data-testid="flow-portable-export" disabled={doPortableExport.isPending} onClick={() => doPortableExport.mutate()} className={PILL}>去密导出</button>
                <button type="button" data-testid="workflow-portable-export" disabled={doWorkflowPortableExport.isPending} onClick={() => doWorkflowPortableExport.mutate()} className={PILL}>导出便携流程包</button>
              </div>
              <textarea rows={3} value={portableText} onChange={(e) => setPortableText(e.target.value)} aria-label="可移植工作流包内容" placeholder="粘贴可移植工作流包或便携流程包内容用于预检或导入" className={FIELD} />
              <div className="flex flex-wrap gap-2">
                <button type="button" data-testid="flow-portable-dryrun" disabled={!portableText.trim() || doPortableImport.isPending} onClick={() => doPortableImport.mutate(true)} className={PILL}><Upload className="h-3.5 w-3.5" />试运行校验</button>
                <button type="button" data-testid="flow-portable-import" disabled={!portableText.trim() || doPortableImport.isPending} onClick={() => doPortableImport.mutate(false)} className={PILL}>正式导入</button>
                <button type="button" data-testid="workflow-portable-dryrun" disabled={!portableText.trim() || doWorkflowPortableImport.isPending} onClick={() => doWorkflowPortableImport.mutate(true)} className={PILL}>便携包预检</button>
                <button type="button" data-testid="workflow-portable-import" disabled={!portableText.trim() || doWorkflowPortableImport.isPending} onClick={() => doWorkflowPortableImport.mutate(false)} className={PILL}>导入便携流程包</button>
              </div>
              {portableOut && <p role="status" className="break-all text-[12px] text-[var(--muted)]">{portableOut}</p>}
            </div>

            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
              <h3 className="flex items-center gap-1.5 font-medium"><ShieldCheck className="h-4 w-4 text-[var(--accent)]" />工作流节点回归检查</h3>
              <textarea rows={2} value={regWorkflowText} onChange={(e) => setRegWorkflowText(e.target.value)} aria-label="待检工作流定义" placeholder="粘贴待检查的工作流定义内容" className={FIELD} />
              <textarea rows={2} value={regNodesText} onChange={(e) => setRegNodesText(e.target.value)} aria-label="当前节点清单" placeholder="粘贴当前执行机节点能力清单（可选，留空按空表检查）" className={FIELD} />
              <button type="button" data-testid="flow-regression-check" disabled={doRegression.isPending} onClick={() => doRegression.mutate()} className={PILL}><CheckCircle2 className="h-3.5 w-3.5" />执行节点回归检查</button>
              {regOut && <p role="status" className="break-all text-[12px] text-[var(--muted)]">{regOut}</p>}
            </div>

            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
              <h3 className="flex items-center gap-1.5 font-medium"><Zap className="h-4 w-4 text-[var(--accent)]" />手动事件触发测试（时区与去重）</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input value={evtId} onChange={(e) => setEvtId(e.target.value)} aria-label="事件去重编号" placeholder="事件编号" className={FIELD} />
                <input value={evtTz} onChange={(e) => setEvtTz(e.target.value)} aria-label="时区" placeholder="时区（Asia/Shanghai）" className={FIELD} />
                <input value={evtSource} onChange={(e) => setEvtSource(e.target.value)} aria-label="事件来源" placeholder="来源（inbox）" className={FIELD} />
              </div>
              <button type="button" data-testid="flow-trigger-event" disabled={doTriggerEvent.isPending} onClick={() => doTriggerEvent.mutate()} className={PILL}>发送测试事件</button>
              {evtOut && <p role="status" className="text-[12px] text-[var(--muted)]">{evtOut}</p>}
            </div>

            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
              <h3 className="flex items-center gap-1.5 font-medium"><Play className="h-4 w-4 text-[var(--accent)]" />工作流定义登记与运行状态查询</h3>
              <textarea rows={2} value={wfDefText} onChange={(e) => setWfDefText(e.target.value)} aria-label="流程定义" placeholder="可选：粘贴自定义流程结构登记新版本" className={FIELD} />
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={doRegisterWf.isPending} onClick={() => doRegisterWf.mutate()} className={PILL}>登记定义</button>
                <input value={wfIdInput} onChange={(e) => setWfIdInput(e.target.value)} aria-label="工作流标识" placeholder="工作流 ID（默认 film）" className={`${FIELD} max-w-[160px]`} />
                {projects.length > 0 && <StudioSelect ariaLabel="运行所属项目" value={wfRunProject || projects[0].id} onValueChange={setWfRunProject} options={projects.map((p) => ({ value: p.id, label: p.title }))} />}
                <button type="button" disabled={doRunWf.isPending} onClick={() => doRunWf.mutate()} className={PILL}>启动运行</button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input value={runIdInput} onChange={(e) => setRunIdInput(e.target.value)} aria-label="运行实例编号" placeholder="运行实例编号" className={`${FIELD} flex-1`} />
                <button type="button" disabled={!runIdInput.trim() || doInspectRun.isPending} onClick={() => doInspectRun.mutate()} className={PILL}>查询运行状态</button>
              </div>
              {runStatusOut && <p role="status" className="text-[12px] text-[var(--muted)]">{runStatusOut}</p>}
            </div>
          </div>
        </details>
      </div>
    </AppShell>
  );
};

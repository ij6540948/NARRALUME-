import React, { useCallback, useEffect, useState } from 'react';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Clock, FolderSearch, Play, Plus, RefreshCw, Save, Sparkles, Wand2 } from 'lucide-react';

import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { WorkflowRunState } from '@/lib/types';

interface DagNodeData extends Record<string, unknown> {
  label: string;
  kind: string;
  state?: string;
  config?: Record<string, unknown>;
}

const NODE_KIND_PALETTE: Array<{ kind: string; title: string; defaultCfg: Record<string, unknown> }> = [
  { kind: 'script', title: '剧本与分镜', defaultCfg: {} },
  { kind: 'cognition', title: 'AI 岗位分析', defaultCfg: { role: 'scriptwriter', prompt: '输出分场创意与前3秒钩子评估' } },
  { kind: 'condition', title: '条件分支', defaultCfg: { expression: "inputs.quality == 'high'" } },
  { kind: 'loop', title: '批量并行循环', defaultCfg: { over: 'inputs.items', capability: '' } },
  { kind: 'approval', title: '人工审批门禁', defaultCfg: {} },
  { kind: 'video_gen', title: '视频批量生成', defaultCfg: {} },
  { kind: 'ai_adapt', title: '跨文化改编', defaultCfg: { role: 'adaptation', target_market: 'US', target_language: 'en' } },
  { kind: 'ai_review', title: 'AI 语义复审', defaultCfg: { role: 'originality_compliance_auditor' } },
  { kind: 'qc', title: '自动质量审核', defaultCfg: {} },
  { kind: 'export', title: '母版合成导出', defaultCfg: { preset: '1080p_h264' } },
  { kind: 'plugin', title: '外部插件扩展', defaultCfg: { plugin_id: '' } },
];

const INITIAL_NODES: Node<DagNodeData>[] = [
  { id: 'n_script', position: { x: 40, y: 120 }, data: { label: '剧本与分镜', kind: 'script', state: 'QUEUED', config: {} } },
  { id: 'n_cond', position: { x: 260, y: 120 }, data: { label: '画质条件分支', kind: 'condition', state: 'QUEUED', config: { expression: "inputs.mode == 'pro'" } } },
  { id: 'n_video', position: { x: 490, y: 60 }, data: { label: '视频批量生成', kind: 'video_gen', state: 'QUEUED', config: {} } },
  { id: 'n_qc', position: { x: 720, y: 60 }, data: { label: '自动质量审核', kind: 'qc', state: 'QUEUED', config: {} } },
  { id: 'n_export', position: { x: 940, y: 60 }, data: { label: '成片合成导出', kind: 'export', state: 'QUEUED', config: { preset: '1080p_h264' } } },
];

const INITIAL_EDGES: Edge[] = [
  { id: 'e1', source: 'n_script', target: 'n_cond', animated: true },
  { id: 'e2', source: 'n_cond', target: 'n_video', label: '命中主路', data: { when: 'nodes.n_cond.matched == True' } },
  { id: 'e3', source: 'n_video', target: 'n_qc' },
  { id: 'e4', source: 'n_qc', target: 'n_export' },
];

const LEGACY_ROLE_REMAP: Record<string, string> = {
  storyboard_director: 'storyboard',
  cross_cultural_adapter: 'adaptation',
  viral_analyst: 'viral_breakdown',
};

const FALLBACK_AGENT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'scriptwriter', label: '首席编剧与台词架构' },
  { value: 'storyboard', label: '分镜与电影运镜导演' },
  { value: 'director', label: '总导演与意图调度' },
  { value: 'adaptation', label: '跨文化原创改编与多语本土化' },
  { value: 'originality_compliance_auditor', label: '原创度查重与平台合规风控' },
  { value: 'viral_breakdown', label: '爆款视频多模态逆向拆解' },
  { value: 'qc_inspector', label: '成片视觉质检与好坏片分流官' },
  { value: 'workflow_architect', label: '工作流自然语言架构师' },
];

const CONDITION_PRESETS: Array<{ value: string; label: string }> = [
  { value: "inputs.mode == 'pro'", label: '专业画质模式时走主分支' },
  { value: "inputs.quality == 'high'", label: '高规格清晰度时走主分支' },
  { value: 'True', label: '始终走主分支（无条件放行）' },
];

function normalizeAgentRoleId(raw: unknown): string {
  const key = String(raw || 'scriptwriter').trim();
  return LEGACY_ROLE_REMAP[key] || key || 'scriptwriter';
}

function humanizeDagTitle(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '流程步骤';
  return s
    .replace(/条件路由判断/g, '流程条件分支')
    .replace(/React\s*Flow/gi, '可视化编排画布');
}

function humanizeEdgeLabel(raw?: string): string | undefined {
  if (!raw) return undefined;
  const s = String(raw).trim();
  if (!s) return undefined;
  if (/matched\s*==\s*True/i.test(s) || /条件\s*=\s*True/i.test(s)) return '命中主路';
  if (/matched\s*==\s*False/i.test(s) || /条件\s*=\s*False/i.test(s)) return '备选分支';
  if (/inputs\.mode\s*==\s*['"]?pro['"]?/i.test(s)) return '专业画质主路';
  if (/inputs\.quality\s*==\s*['"]?high['"]?/i.test(s)) return '高规格画质主路';
  return s.replace(/条件=False/g, '未命中条件分支').replace(/条件=True/g, '命中条件分支');
}

function stateBorder(st?: string): string {
  if (st === 'SUCCEEDED') return '#45A978';
  if (st === 'FAILED') return '#E0607E';
  if (st === 'WAITING_APPROVAL' || st === 'WAITING_DEVICE') return '#5B7CFA';
  if (st === 'RUNNING') return '#6D85F7';
  return '#3B4252';
}

function formatNodeStateLabel(st?: string): string {
  const map: Record<string, string> = {
    QUEUED: '等待执行',
    RUNNING: '执行中',
    SUCCEEDED: '已完成',
    FAILED: '执行失败',
    WAITING_APPROVAL: '待人工审批',
    WAITING_DEVICE: '等待算力上线',
    WAITING_MANUAL: '人工接管暂停',
    SKIPPED: '条件跳过',
  };
  return map[st || 'QUEUED'] || st || '等待执行';
}

function buildDagNodeStyle(themeMode: string, st?: string): React.CSSProperties {
  const isDark = themeMode === 'dark';
  const hasActiveBorder = Boolean(st && st !== 'QUEUED');
  const borderColor = hasActiveBorder ? stateBorder(st) : isDark ? '#3B4252' : '#CBD5E1';
  return {
    border: `${hasActiveBorder ? '2px' : '1.5px'} solid ${borderColor}`,
    borderRadius: 12,
    background: isDark ? '#1B1F27' : '#FFFFFF',
    color: isDark ? '#ECEEF2' : '#111827',
    fontSize: 12,
  };
}

export const WorkflowDagCanvas: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { backendOnline, theme, projects, setToast } = useStudioStore();
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<DagNodeData>>(
    INITIAL_NODES.map((n) => ({ ...n, style: buildDagNodeStyle(theme, n.data.state) })),
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(INITIAL_EDGES);

  useEffect(() => {
    setNodes((prev) => prev.map((n) => ({ ...n, style: buildDagNodeStyle(theme, n.data.state) })));
  }, [theme, setNodes]);

  const [workflowId, setWorkflowId] = useState<string | null>(null);
  const [workflowName, setWorkflowName] = useState('短剧工业化编排图');
  const [nlPrompt, setNlPrompt] = useState('先生成剧本和分镜，按画质条件分支生成视频，执行自动质检后导出 1080p 母版');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>('n_cond');
  const [activeDagRun, setActiveDagRun] = useState<WorkflowRunState | null>(null);
  const syncDagRun = useCallback(
    (nextRun: WorkflowRunState) => {
      setActiveDagRun(nextRun);
      useStudioStore.setState((s) => ({
        workflowRuns: { ...s.workflowRuns, [projectId]: nextRun },
      }));
    },
    [projectId],
  );
  const [busy, setBusy] = useState(false);
  const [autoApprove, setAutoApprove] = useState(true);
  const [presetTemplates, setPresetTemplates] = useState<Array<Record<string, unknown>>>([]);
  const [savedWorkflows, setSavedWorkflows] = useState<Array<Record<string, unknown>>>([]);
  const [agentOptions, setAgentOptions] = useState<Array<{ value: string; label: string }>>(FALLBACK_AGENT_OPTIONS);
  const [showRawConditionExpr, setShowRawConditionExpr] = useState(false);

  const refreshSavedWorkflows = useCallback(() => {
    if (!backendOnline) return;
    narralumeApi
      .listWorkflows()
      .then((res) => setSavedWorkflows((res.items || []).filter((w) => String(w.id || '') !== 'auto-film-v1')))
      .catch((err) => setToast(`加载已保存编排失败：${formatApiError(err)}`, 'warning'));
  }, [backendOnline, setToast]);

  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi
      .listDagPresetTemplates()
      .then((res) => setPresetTemplates(res.items || []))
      .catch((err) => setToast(`加载预置编排模板失败：${formatApiError(err)}`, 'warning'));
    narralumeApi
      .listSpecialistAgents()
      .then((res) => {
        const mapped = (res.items || [])
          .map((item) => {
            const role = String(item.role || '').trim();
            if (!role) return null;
            const title = String(item.title || role).replace(/\s*Agent$/i, '').trim();
            const dept = String(item.department_label || '').trim();
            return { value: role, label: dept ? `${title}（${dept}）` : title };
          })
          .filter((x): x is { value: string; label: string } => Boolean(x));
        if (mapped.length > 0) setAgentOptions(mapped);
      })
      .catch((err) => setToast(`加载 AI 岗位列表失败（已使用内置岗位）：${formatApiError(err)}`, 'warning'));
    refreshSavedWorkflows();
  }, [backendOnline, refreshSavedWorkflows, setToast]);

  // Real Cron / File-Watch Triggers
  const [triggerType, setTriggerType] = useState<'cron' | 'file_watch'>('cron');
  const [triggerValue, setTriggerValue] = useState('0 9 * * *');
  const [triggers, setTriggers] = useState<Array<Record<string, unknown>>>([]);

  const onConnect = useCallback(
    (conn: Connection) => setEdges((eds) => addEdge({ ...conn, id: `e-${Date.now().toString(36)}` }, eds)),
    [setEdges],
  );

  const serializeDagSchema = () => ({
    nodes: nodes.map((n) => ({
      id: n.id,
      kind: String(n.data.kind || 'transform'),
      title: String(n.data.label || n.id),
      config: n.data.config || {},
      position: n.position,
    })),
    edges: edges.map((e) => ({
      from: e.source,
      to: e.target,
      ...((e.data as Record<string, unknown> | undefined)?.when ? { when: String((e.data as Record<string, unknown>).when) } : {}),
    })),
  });

  const applySchemaToCanvas = (schema: Record<string, unknown>) => {
    const rawNodes = Array.isArray(schema.nodes) ? schema.nodes : [];
    const rawEdges = Array.isArray(schema.edges) ? (schema.edges as Array<Record<string, unknown>>) : [];
    if (rawNodes.length === 0) return;

    const normalizedNodes: Array<Record<string, unknown>> = rawNodes.map((item, idx) => {
      if (typeof item === 'string') {
        const pal = NODE_KIND_PALETTE.find((k) => k.kind === item);
        return { id: item || `step_${idx + 1}`, kind: item || 'transform', title: pal?.title || item || `步骤 ${idx + 1}` };
      }
      const obj = (item || {}) as Record<string, unknown>;
      return {
        ...obj,
        id: String(obj.id || obj.kind || `step_${idx + 1}`),
        kind: String(obj.kind || obj.type || 'transform'),
        title: String(obj.title || obj.label || obj.id || `步骤 ${idx + 1}`),
      };
    });

    const nodeStyle = buildDagNodeStyle(theme, 'QUEUED');

    setNodes(
      normalizedNodes.map((n, idx) => {
        const pos = (n.position as { x: number; y: number } | undefined) ?? {
          x: 40 + (idx % 4) * 235,
          y: 70 + Math.floor(idx / 4) * 140,
        };
        const rawCfg = ((n.config as Record<string, unknown>) || {});
        const normalizedCfg =
          typeof rawCfg.role === 'string' ? { ...rawCfg, role: normalizeAgentRoleId(rawCfg.role) } : rawCfg;
        return {
          id: String(n.id),
          position: pos,
          style: nodeStyle,
          data: {
            label: humanizeDagTitle(String(n.title || n.id)),
            kind: String(n.kind || 'transform'),
            state: 'QUEUED',
            config: normalizedCfg,
          },
        };
      }),
    );

    const synthesizedEdges: Edge[] = rawEdges
      .filter((e) => e && (e.from || e.source) && (e.to || e.target))
      .map((e, idx) => ({
        id: `e-nl-${idx}`,
        source: String(e.from || e.source),
        target: String(e.to || e.target),
        label: e.when ? humanizeEdgeLabel(String(e.when)) : undefined,
        data: e.when ? { when: String(e.when) } : undefined,
      }));

    if (synthesizedEdges.length === 0) {
      const seen = new Set<string>();
      normalizedNodes.forEach((n, idx) => {
        const deps = Array.isArray(n.depends_on) ? (n.depends_on as string[]) : [];
        if (deps.length > 0) {
          deps.forEach((dep) => {
            const key = `${dep}->${String(n.id)}`;
            if (!seen.has(key)) {
              seen.add(key);
              synthesizedEdges.push({ id: `e-dep-${key}`, source: String(dep), target: String(n.id), animated: true });
            }
          });
        } else if (idx > 0 && !normalizedNodes.some((x) => Array.isArray(x.depends_on) && (x.depends_on as string[]).length > 0)) {
          const prevId = String(normalizedNodes[idx - 1].id);
          synthesizedEdges.push({ id: `e-seq-${idx}`, source: prevId, target: String(n.id), animated: true });
        }
      });
    }
    setEdges(synthesizedEdges);
    setSelectedNodeId(String(normalizedNodes[0].id));
  };

  useEffect(() => {
    if (!workflowId || !backendOnline) return;
    narralumeApi
      .listWorkflowTriggers(workflowId)
      .then((res) => setTriggers(res.items || []))
      .catch((err) => setToast(`加载自动触发器失败：${formatApiError(err)}`, 'warning'));
  }, [workflowId, backendOnline, setToast]);

  useEffect(() => {
    if (!activeDagRun || !backendOnline) return;
    const terminal = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'DEGRADED_PREVIEW', 'PARTIAL_FAILED', 'NEEDS_REVIEW', 'WAITING_LOCALIZATION', 'WAITING_AI_HANDOFF']);
    if (terminal.has(activeDagRun.state)) return;
    let alive = true;
    const poll = async () => {
      try {
        const latest = await narralumeApi.getWorkflowRun(activeDagRun.id);
        if (!alive) return;
        syncDagRun(latest);
        const ns = ((latest.outputs || {}).node_states || {}) as Record<string, string>;
        if (Object.keys(ns).length > 0) {
          setNodes((prev) =>
            prev.map((n) => ({
              ...n,
              style: buildDagNodeStyle(theme, ns[n.id] || n.data.state),
              data: { ...n.data, state: ns[n.id] || n.data.state },
            })),
          );
        }
      } catch {
        // ignore transient poll failures
      }
    };
    const timer = window.setInterval(poll, 2500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [activeDagRun?.id, activeDagRun?.state, backendOnline, setNodes, theme, syncDagRun]);

  const handleCompileNl = async () => {
    if (!nlPrompt.trim()) {
      setToast('请先输入一句话流程描述，再点击自然语言生成编排', 'warning');
      return;
    }
    setBusy(true);
    try {
      if (backendOnline) {
        const res = await narralumeApi.compileNlWorkflow(nlPrompt.trim(), projectId);
        const compiledId = (res as Record<string, unknown>).id || (res as Record<string, unknown>).workflow_id;
        if (typeof compiledId === 'string' && compiledId) setWorkflowId(compiledId);
        setWorkflowName(res.name || workflowName);
        applySchemaToCanvas(res.schema);
        setToast(`已由自然语言编译可视化工作流`, 'success');
      } else {
        setToast('当前未连接主控服务，连接后即可实时编译保存自定义工作流', 'warning');
      }
    } catch (err) {
      setToast(`自然语言编译失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveWorkflow = async (): Promise<string | null> => {
    const schema = serializeDagSchema();
    if (!backendOnline) {
      setToast('当前离线预览模式：连接主控端后可持久化保存自定义工作流', 'warning');
      return null;
    }
    setBusy(true);
    try {
      if (workflowId) {
        await narralumeApi.updateWorkflow(workflowId, { name: workflowName, schema });
        setToast(`已更新工作流「${workflowName}」（${nodes.length} 个步骤 / ${edges.length} 条连线）`, 'success');
        return workflowId;
      }
      const created = await narralumeApi.createWorkflow({ name: workflowName, description: nlPrompt, schema });
      const wid = String(created.id);
      setWorkflowId(wid);
      refreshSavedWorkflows();
      setToast(`已保存新工作流「${workflowName}」（无环校验通过）`, 'success');
      return wid;
    } catch (err) {
      setToast(`保存编排失败：${formatApiError(err)}`, 'error');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleRunDag = async () => {
    if (!backendOnline) {
      setToast('请先连接主控服务后再按连线启动工作流', 'warning');
      return;
    }
    const wid = workflowId || (await handleSaveWorkflow());
    if (!wid) return;
    setBusy(true);
    try {
      const curProj = projects.find((p) => p.id === projectId);
      const shotItems = (curProj?.shots ?? []).map((s, idx) => s.title || s.id || `镜头 ${idx + 1}`);
      const run = await narralumeApi.startCustomWorkflowRun(wid, projectId, {
        auto_approve: autoApprove,
        mode: 'pro',
        quality: 'high',
        items: shotItems.length > 0 ? shotItems : ['镜头 1', '镜头 2'],
      });
      syncDagRun(run);
      const ns = ((run.outputs || {}).node_states || {}) as Record<string, string>;
      setNodes((prev) =>
        prev.map((n) => ({
          ...n,
          style: buildDagNodeStyle(theme, ns[n.id] || n.data.state),
          data: { ...n.data, state: ns[n.id] || n.data.state },
        })),
      );
      setToast(`自定义工作流已启动（当前状态：${formatNodeStateLabel(run.state)}）`, 'success');
    } catch (err) {
      setToast(`运行自定义工作流失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleInvalidateSelected = async () => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法触发局部重算', 'warning');
      return;
    }
    if (!activeDagRun || !selectedNodeId) {
      setToast('请先启动一次编排运行并在左侧选中目标步骤', 'warning');
      return;
    }
    try {
      const res = await narralumeApi.invalidateRun(activeDagRun.id, [selectedNodeId]);
      const latest = await narralumeApi.getWorkflowRun(activeDagRun.id).catch(() => null);
      if (latest) {
        syncDagRun(latest);
        const ns = ((latest.outputs || {}).node_states || {}) as Record<string, string>;
        if (Object.keys(ns).length > 0) {
          setNodes((prev) =>
            prev.map((n) => ({
              ...n,
              style: buildDagNodeStyle(theme, ns[n.id] || n.data.state),
              data: { ...n.data, state: ns[n.id] || n.data.state },
            })),
          );
        }
      }
      setToast(`已触发局部重算：仅重跑受影响的 ${res.affected_nodes.length} 个下游步骤`, 'success');
    } catch (err) {
      setToast(`局部重算失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleAddTrigger = async () => {
    if (!backendOnline) {
      setToast('请先连接主控服务后再注册自动触发器', 'warning');
      return;
    }
    if (!triggerValue.trim()) {
      setToast(triggerType === 'cron' ? '请填写定时计划（如 0 9 * * *）' : '请填写需要监听的本地目录路径', 'warning');
      return;
    }
    const wid = workflowId || (await handleSaveWorkflow());
    if (!wid) return;
    try {
      const cfg = triggerType === 'cron' ? { cron: triggerValue.trim() } : { watch_dir: triggerValue.trim() };
      await narralumeApi.createWorkflowTrigger(wid, { project_id: projectId, trigger_type: triggerType, config: cfg, enabled: true });
      const list = await narralumeApi.listWorkflowTriggers(wid);
      setTriggers(list.items || []);
      setToast(`已注册${triggerType === 'cron' ? '定时计划' : '目录监听'}触发器（后台自动巡检）`, 'success');
    } catch (err) {
      setToast(`创建触发器失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleAddNode = (kind: string, title: string, defaultCfg: Record<string, unknown>) => {
    const nid = `n_${kind}_${Date.now().toString(36).slice(-4)}`;
    if (kind === 'approval') setAutoApprove(false);
    setNodes((prev) => [
      ...prev,
      {
        id: nid,
        position: { x: 140 + (prev.length % 4) * 210, y: 240 + Math.floor(prev.length / 4) * 90 },
        style: buildDagNodeStyle(theme, 'QUEUED'),
        data: { label: title, kind, state: 'QUEUED', config: { ...defaultCfg } },
      },
    ]);
    setSelectedNodeId(nid);
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId);

  return (
    <div data-testid="workflow-dag-canvas" className="space-y-4">
      {/* Top Bar: NL-to-DAG + Save + Run */}
      <section className="surface-card space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Wand2 className="h-4.5 w-4.5 text-[var(--accent)]" />
            <input
              type="text"
              value={workflowName}
              onChange={(e) => setWorkflowName(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1 text-[14px] font-semibold text-[var(--text)]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {backendOnline && (
              <button
                type="button"
                data-testid="dag-nl-modify-btn"
                disabled={busy}
                title={busy ? '当前操作执行中，请稍候' : '根据下方指令在现有连线基础上增改步骤'}
                onClick={async () => {
                  if (!nlPrompt.trim()) {
                    setToast('请先在下方输入框填写要修改的流程指令', 'warning');
                    return;
                  }
                  const wid = workflowId || (await handleSaveWorkflow());
                  if (!wid) return;
                  try {
                    const res = await narralumeApi.modifyWorkflowNl(wid, nlPrompt.trim());
                    applySchemaToCanvas(res.schema);
                    setToast(`已用自然语言增量修改当前编排：${(res.changes || []).join('、')}`, 'success');
                  } catch (err) {
                    setToast(`增量修改失败：${formatApiError(err)}`, 'error');
                  }
                }}
                className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[11.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>自然语言修改当前图</span>
              </button>
            )}
            {backendOnline && workflowId && (
              <button
                type="button"
                data-testid="dag-export-bundle-btn"
                onClick={async () => {
                  try {
                    const bundle = await narralumeApi.exportWorkflowBundle(workflowId);
                    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${workflowName || workflowId}_workflow.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                    setToast('已导出带完整校验摘要的可移植工作流包');
                  } catch (err) {
                    setToast(`导出失败：${formatApiError(err)}`);
                  }
                }}
                className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[11.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                导出工作流包
              </button>
            )}
            <label className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1 text-[11.5px] text-[var(--muted)]">
              <span>自动放行审批门</span>
              <StudioSwitch checked={autoApprove} onCheckedChange={setAutoApprove} ariaLabel="自动放行审批门" />
            </label>
            <button
              type="button"
              data-testid="dag-save-btn"
              disabled={busy}
              onClick={handleSaveWorkflow}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
            >
              <Save className="h-3.5 w-3.5" />
              <span>保存编排</span>
            </button>
            <button
              type="button"
              data-testid="dag-run-btn"
              disabled={busy}
              onClick={handleRunDag}
              className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium"
            >
              <Play className="h-3.5 w-3.5" />
              <span>按当前连线执行</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={nlPrompt}
            onChange={(e) => setNlPrompt(e.target.value)}
            placeholder="用一句话描述自动化流程（例如：先写分镜，满足条件时批量生成，再质检导出）"
            className="min-w-[280px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[12.5px] text-[var(--text)]"
          />
          <button
            type="button"
            data-testid="dag-compile-nl-btn"
            disabled={busy}
            onClick={handleCompileNl}
            className="flex items-center gap-1.5 rounded-xl border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3.5 py-2 text-[12px] font-medium text-[var(--accent)]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>自然语言生成编排</span>
          </button>
        </div>

        {/* Add Node Palette */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <span className="text-[var(--muted)]">添加步骤：</span>
          {NODE_KIND_PALETTE.map((item) => (
            <button
              key={item.kind}
              type="button"
              onClick={() => handleAddNode(item.kind, item.title, item.defaultCfg)}
              className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1 text-[var(--text)] hover:border-[var(--accent)]"
            >
              <Plus className="h-3 w-3 text-[var(--accent)]" />
              <span>{item.title}</span>
            </button>
          ))}
        </div>
        {presetTemplates.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2 text-[11.5px]">
            <span className="text-[var(--muted)]">商业工作流模板：</span>
            {presetTemplates.map((tpl) => (
              <button
                key={String(tpl.id)}
                type="button"
                data-testid={`dag-preset-${String(tpl.id)}`}
                onClick={() => {
                  const graphSchema =
                    (tpl.schema as Record<string, unknown> | undefined) ||
                    (tpl.graph as Record<string, unknown> | undefined) || {
                      nodes: tpl.nodes || [],
                      edges: tpl.edges || [],
                    };
                  applySchemaToCanvas(graphSchema);
                  setWorkflowName(String(tpl.name || tpl.id));
                  setWorkflowId(null);
                  const nodeCnt = Array.isArray(graphSchema.nodes) ? graphSchema.nodes.length : 0;
                  setToast(`已载入预置工作流模板「${String(tpl.name || tpl.id)}」（${nodeCnt} 个节点）`);
                }}
                className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[var(--accent)] hover:border-[var(--accent)]"
              >
                {String(tpl.name || tpl.id)}
              </button>
            ))}
          </div>
        )}
        {savedWorkflows.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2 text-[11.5px]">
            <span className="text-[var(--muted)]">已保存自定义编排：</span>
            {Array.from(
              new Map(
                savedWorkflows.map((wf) => {
                  const sch = (wf.schema as Record<string, unknown> | undefined) || {};
                  const titleKey = String(wf.name || sch.name || wf.id || '').trim();
                  return [titleKey || String(wf.id), wf] as const;
                }),
              ).values(),
            )
              .slice(0, 8)
              .map((wf) => {
                const wfId = String(wf.id || '');
                const sch = (wf.schema as Record<string, unknown> | undefined) || {};
                const rawName = String(wf.name || sch.name || '').trim();
                const wfTitle = rawName && !/^wf[-_]/i.test(rawName) ? rawName : `自定义编排 #${wfId.slice(-4)}`;
                return (
                  <button
                    key={wfId}
                    type="button"
                    onClick={() => {
                      applySchemaToCanvas(sch);
                      setWorkflowName(wfTitle);
                      setWorkflowId(wfId);
                      setToast(`已重新载入已保存编排「${wfTitle}」`);
                    }}
                    className={`rounded-full border px-2.5 py-0.5 transition-colors ${
                      workflowId === wfId
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {wfTitle}
                  </button>
                );
              })}
          </div>
        )}
        {activeDagRun && activeDagRun.state === 'WAITING_APPROVAL' && (() => {
          const nsMap = ((activeDagRun.outputs || {}).node_states || {}) as Record<string, string>;
          const pendingApprovalNodeId =
            Object.entries(nsMap).find(([, st]) => st === 'WAITING_APPROVAL')?.[0] ||
            nodes.find((n) => n.data.kind === 'approval')?.id ||
            'approval';
          return (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warning)]/60 bg-[var(--warning)]/10 px-3.5 py-2.5 text-[12px]">
            <span className="font-medium text-[var(--text)]">
              当前工作流运行（{activeDagRun.id.slice(0, 8)}）已暂停在人工审批门禁，确认后将继续执行下游节点。
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const updated = await narralumeApi.approveRun(activeDagRun.id, pendingApprovalNodeId, 'approve');
                    syncDagRun(updated);
                    setToast('已批准放行，工作流继续执行');
                  } catch (err) {
                    setToast(`放行失败：${formatApiError(err)}`);
                  } finally {
                    setBusy(false);
                  }
                }}
                className="btn-iris rounded-full px-3.5 py-1 text-[11.5px] font-medium"
              >
                批准继续执行
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const updated = await narralumeApi.approveRun(activeDagRun.id, pendingApprovalNodeId, 'reject');
                    syncDagRun(updated);
                    setToast('已驳回并中止本次工作流运行');
                  } catch (err) {
                    setToast(`驳回失败：${formatApiError(err)}`);
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] text-[var(--muted)] hover:border-[var(--error)] hover:text-[var(--error)]"
              >
                驳回中止
              </button>
            </div>
          </div>
          );
        })()}
      </section>

      {/* Interactive Visual Workflow Canvas + Right Inspector & Triggers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_320px]">
        <div className="surface-card h-[460px] overflow-hidden rounded-2xl">
          <ReactFlow
            colorMode={theme === 'dark' ? 'dark' : 'light'}
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, n) => setSelectedNodeId(n.id)}
            fitView
            fitViewOptions={{ padding: 0.24 }}
          >
            <Background gap={18} size={1} color={theme === 'dark' ? '#2C323F' : '#CBD5E1'} />
            <Controls position="top-left" />
            <MiniMap
              position="bottom-left"
              style={{ width: 128, height: 80 }}
              pannable
              zoomable
              bgColor={theme === 'dark' ? '#14171D' : '#F8FAFC'}
              nodeColor={(n) => stateBorder((n.data as DagNodeData)?.state)}
            />
          </ReactFlow>
        </div>

        <aside className="space-y-4">
          {/* Selected Node Config + Partial Recompute */}
          <div className="surface-card space-y-2.5 p-4 text-[12px]">
            <div className="flex items-center justify-between font-semibold text-[var(--text)]">
              <span>步骤属性</span>
              {activeDagRun && selectedNode && (
                <button
                  type="button"
                  onClick={handleInvalidateSelected}
                  className="flex items-center gap-1 text-[11px] font-normal text-[var(--accent)] hover:underline"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>仅重算此步及下游</span>
                </button>
              )}
            </div>
            {selectedNode ? (
              <div className="space-y-2">
                <div className="text-[11px] text-[var(--muted)]">
                  步骤类型：{NODE_KIND_PALETTE.find((k) => k.kind === selectedNode.data.kind)?.title || selectedNode.data.kind} · 当前状态：{formatNodeStateLabel(selectedNode.data.state)}
                </div>
                <input
                  type="text"
                  value={String(selectedNode.data.label || '')}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNodes((prev) => prev.map((n) => (n.id === selectedNode.id ? { ...n, data: { ...n.data, label: val } } : n)));
                  }}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                />
                {selectedNode.data.kind === 'condition' && (() => {
                  const curExpr = String((selectedNode.data.config || {}).expression || '');
                  const matchedPreset = CONDITION_PRESETS.find((p) => p.value === curExpr);
                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-[var(--muted)]">分支执行条件</span>
                        <button
                          type="button"
                          onClick={() => setShowRawConditionExpr((v) => !v)}
                          className="text-[10.5px] text-[var(--accent)] hover:underline"
                        >
                          {showRawConditionExpr ? '收起高级规则' : '高级表达式'}
                        </button>
                      </div>
                      <StudioSelect
                        value={matchedPreset ? matchedPreset.value : '__custom__'}
                        onValueChange={(val) => {
                          if (val === '__custom__') {
                            setShowRawConditionExpr(true);
                            return;
                          }
                          setNodes((prev) =>
                            prev.map((n) =>
                              n.id === selectedNode.id
                                ? { ...n, data: { ...n.data, config: { ...(n.data.config || {}), expression: val } } }
                                : n,
                            ),
                          );
                        }}
                        className="w-full"
                        options={[
                          ...CONDITION_PRESETS,
                          ...(matchedPreset ? [] : [{ value: '__custom__', label: '自定义规则表达式' }]),
                        ]}
                      />
                      {showRawConditionExpr && (
                        <input
                          type="text"
                          value={curExpr}
                          onChange={(e) => {
                            const expr = e.target.value;
                            setNodes((prev) =>
                              prev.map((n) =>
                                n.id === selectedNode.id
                                  ? { ...n, data: { ...n.data, config: { ...(n.data.config || {}), expression: expr } } }
                                  : n,
                              ),
                            );
                          }}
                          placeholder="输入条件判断规则"
                          className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] text-[var(--text)]"
                        />
                      )}
                    </div>
                  );
                })()}
                {['cognition', 'ai_review', 'ai_adapt'].includes(selectedNode.data.kind) && (() => {
                  const currentRole = normalizeAgentRoleId((selectedNode.data.config || {}).role);
                  const mergedOptions = agentOptions.some((o) => o.value === currentRole)
                    ? agentOptions
                    : [{ value: currentRole, label: currentRole }, ...agentOptions];
                  return (
                    <div className="space-y-1.5">
                      <span className="text-[11px] text-[var(--muted)]">执行 AI 岗位角色（共 {mergedOptions.length} 岗）</span>
                      <StudioSelect
                        value={currentRole}
                        onValueChange={(role) =>
                          setNodes((prev) =>
                            prev.map((n) =>
                              n.id === selectedNode.id ? { ...n, data: { ...n.data, config: { ...(n.data.config || {}), role } } } : n,
                            ),
                          )
                        }
                        className="w-full"
                        options={mergedOptions}
                      />
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="text-[var(--muted)]">点击左侧画布中任意步骤即可编辑条件或触发局部重算。</div>
            )}
          </div>

          {/* Cron & File-Watch Automated Triggers */}
          <div className="surface-card space-y-2.5 p-4 text-[12px]">
            <div className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
              {triggerType === 'cron' ? <Clock className="h-4 w-4 text-[var(--accent)]" /> : <FolderSearch className="h-4 w-4 text-[var(--accent)]" />}
              <span>定时与目录自动触发器</span>
            </div>
            <StudioSelect
              value={triggerType}
              onValueChange={(v) => {
                const next = v as 'cron' | 'file_watch';
                setTriggerType(next);
                setTriggerValue(next === 'cron' ? '0 9 * * *' : 'C:\\Narralume\\Inbox');
              }}
              className="w-full"
              options={[
                { value: 'cron', label: '定时自动执行（每日/周期）' },
                { value: 'file_watch', label: '文件夹新素材到达触发' },
              ]}
            />
            <input
              type="text"
              value={triggerValue}
              onChange={(e) => setTriggerValue(e.target.value)}
              placeholder={triggerType === 'cron' ? '0 9 * * *' : '监听目录路径'}
              className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
            />
            <button
              type="button"
              data-testid="dag-add-trigger-btn"
              onClick={handleAddTrigger}
              className="btn-iris w-full rounded-lg py-1.5 text-center text-[12px] font-medium"
            >
              启用自动触发器
            </button>
            {triggers.length > 0 && (
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2 text-[11px]">
                {triggers.map((t, idx) => (
                  <div key={idx} className="rounded-lg bg-[var(--bg)]/70 px-2.5 py-1.5 text-[var(--muted)]">
                    {String(t.trigger_type)} · {JSON.stringify(t.config)}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};

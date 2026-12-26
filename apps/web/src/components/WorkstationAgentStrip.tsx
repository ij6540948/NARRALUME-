import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, Bot, CheckCircle2, ChevronDown, ChevronUp, Loader2, Settings2, Sparkles, Square } from 'lucide-react';

import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export interface StationAgentSpec {
  role: string;
  label: string;
  actionLabel?: string;
  hint?: string;
}

interface WorkstationAgentStripProps {
  station: string;
  agents: StationAgentSpec[];
  projectId?: string;
  seriesId?: string;
  buildPrompt: (role: string) => string;
  buildContext?: (role: string) => Record<string, unknown>;
  onApplyResult?: (role: string, data: { summary: string; suggestions: string[]; structured_data: Record<string, unknown> }) => void;
  applyLabel?: string;
  compact?: boolean;
  className?: string;
}

export const WorkstationAgentStrip: React.FC<WorkstationAgentStripProps> = ({
  station,
  agents,
  projectId,
  seriesId,
  buildPrompt,
  buildContext,
  onApplyResult,
  applyLabel = '一键采纳建议',
  compact = false,
  className = '',
}) => {
  const navigate = useNavigate();
  const { backendOnline, aiBrainReady, setToast } = useStudioStore();
  const [busyRole, setBusyRole] = useState<string | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const abortCtrlRef = useRef<AbortController | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);

  useEffect(() => {
    return () => {
      abortCtrlRef.current?.abort();
      abortCtrlRef.current = null;
    };
  }, []);
  const [expanded, setExpanded] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<{
    role: string;
    title: string;
    provider: string | null;
    model: string | null;
    mode: 'live_llm' | 'local_template_fallback';
    summary: string;
    suggestions: string[];
    structured_data: Record<string, unknown>;
    handoff_hint?: string | null;
  } | null>(null);

  const handleInvoke = async (ag: StationAgentSpec) => {
    if (!backendOnline) {
      const msg = '主控服务未连接，暂时无法呼叫本工位 AI 专家';
      setErrorMsg(msg);
      setToast(msg, 'warning');
      return;
    }
    const promptText = buildPrompt(ag.role).trim();
    if (!promptText) {
      const msg = `请先填写当前工位的基本内容，再呼叫「${ag.label}」协助处理`;
      setErrorMsg(msg);
      setToast(msg, 'warning');
      return;
    }
    const seq = ++reqSeqRef.current;
    abortCtrlRef.current?.abort();
    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;
    setBusyRole(ag.role);
    setBusyLabel(ag.label);
    setErrorMsg(null);
    setExpanded(true);
    try {
      const res = await narralumeApi.workstationAssistAgent(
        {
          role: ag.role,
          station,
          prompt: promptText,
          project_id: projectId,
          series_id: seriesId,
          context: buildContext ? buildContext(ag.role) : undefined,
        },
        { signal: ctrl.signal },
      );
      if (reqSeqRef.current !== seq || ctrl.signal.aborted) return;
      setResult({
        role: res.agent_role || ag.role,
        title: res.agent_title || ag.label,
        provider: res.provider_id || null,
        model: res.model || null,
        mode: res.mode === 'live_llm' ? 'live_llm' : 'local_template_fallback',
        summary: res.summary || '已完成本工位分析建议',
        suggestions: Array.isArray(res.suggestions) ? res.suggestions : [],
        structured_data: res.structured_data || {},
        handoff_hint: res.handoff_hint || null,
      });
      if (res.mode === 'live_llm') {
        setToast(`已由【${res.agent_title || ag.label}】生成专业建议`, 'success');
      } else {
        setToast(`当前未连接在线 AI 大脑，【${res.agent_title || ag.label}】已给出基础结构指引；接入外接订阅或本地 Ollama 后可解锁完整智能`, 'warning', {
          label: '去配置 AI 大脑',
          route: '/settings?tab=ai',
        });
      }
    } catch (err) {
      if (reqSeqRef.current !== seq || ctrl.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      const friendly = formatApiError(err);
      setErrorMsg(`呼叫【${ag.label}】失败：${friendly}`);
      setToast(`呼叫【${ag.label}】失败：${friendly}`, 'error');
    } finally {
      if (abortCtrlRef.current === ctrl) {
        abortCtrlRef.current = null;
      }
      if (reqSeqRef.current === seq) {
        setBusyRole(null);
        setBusyLabel(null);
      }
    }
  };

  const handleCancelBusy = () => {
    abortCtrlRef.current?.abort();
    abortCtrlRef.current = null;
    reqSeqRef.current += 1;
    setBusyRole(null);
    setBusyLabel(null);
    setToast('已取消当前 AI 专家分析调用，你可以直接手动修改或重新呼叫', 'info');
  };

  return (
    <div
      data-testid={`workstation-agent-strip-${station}`}
      className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/75 transition-all ${panelOpen || result || errorMsg ? 'px-3 py-2' : 'inline-flex px-2.5 py-1.5'} ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text)] hover:text-[var(--accent)]"
          >
            <Bot className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>AI 专家助手</span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] ${
                aiBrainReady
                  ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300'
                  : 'bg-[var(--surface-raised)] text-[var(--muted)]'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${aiBrainReady ? 'bg-emerald-500' : 'bg-[var(--muted)]'}`} />
              {aiBrainReady ? `${agents.length} 位在线` : '待接入'}
            </span>
            {panelOpen ? <ChevronUp className="h-3 w-3 text-[var(--muted)]" /> : <ChevronDown className="h-3 w-3 text-[var(--muted)]" />}
          </button>

          {(panelOpen || Boolean(busyRole)) &&
            agents.map((ag) => {
              const isBusy = busyRole === ag.role;
              return (
                <button
                  key={ag.role}
                  type="button"
                  data-testid={`agent-btn-${ag.role}`}
                  disabled={Boolean(busyRole)}
                  title={ag.hint || `呼叫 ${ag.label} 协助处理当前工位`}
                  onClick={() => {
                    setPanelOpen(true);
                    void handleInvoke(ag);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50"
                >
                  {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3 text-[var(--accent)]" />}
                  <span>{isBusy ? `${ag.label}思考中…` : ag.actionLabel || ag.label}</span>
                </button>
              );
            })}
        </div>
        {(panelOpen || result || errorMsg || busyRole) && (
          <div className="flex items-center gap-1.5">
            {busyRole && (
              <button
                type="button"
                onClick={handleCancelBusy}
                className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
              >
                <Square className="h-2.5 w-2.5" />
                <span>停止本次调用</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/settings?tab=ai')}
              title="前往设置配置外接 AI 订阅、本地 Ollama 托底模型及 30 岗 Agent 人设"
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
            >
              <Settings2 className="h-3 w-3" />
              <span>{aiBrainReady ? '管理' : '去连 AI'}</span>
            </button>
            {(result || errorMsg) && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                aria-label={expanded ? '收起专家建议' : '展开专家建议'}
              >
                {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        )}
      </div>

      {busyRole && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-3 py-2 text-[11.5px] text-[var(--muted)]">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
            <span>
              正在调用专业能力「<strong className="font-medium text-[var(--text)]">{busyLabel || busyRole}</strong>」分析当前工位上下文，完成后可预览结论再决定是否采纳…
            </span>
          </div>
        </div>
      )}

      {expanded && errorMsg && (
        <div
          role="alert"
          className="mt-2 flex items-start justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-600 dark:text-rose-200"
        >
          <div className="flex items-start gap-1.5">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)} className="shrink-0 text-[11px] underline">
            关闭
          </button>
        </div>
      )}

      {expanded && result && (
        <div className="mt-2.5 space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/80 p-3 text-[12px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="font-semibold text-[var(--text)]">【{result.title}】</span>
              <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                {result.mode === 'live_llm'
                  ? `在线 AI：${result.provider || '已连接模型'}${result.model ? ` · ${result.model}` : ''}`
                  : '未接在线 AI · 本地基础指引'}
              </span>
            </div>
            {onApplyResult && (
              <button
                type="button"
                onClick={() => {
                  onApplyResult(result.role, {
                    summary: result.summary,
                    suggestions: result.suggestions,
                    structured_data: result.structured_data,
                  });
                  setToast(`已采纳【${result.title}】的建议`, 'success');
                }}
                className="rounded-full bg-[var(--accent)] px-3 py-1 text-[11px] font-medium text-[var(--on-accent)] hover:opacity-90"
              >
                {applyLabel}
              </button>
            )}
          </div>
          <p className="leading-relaxed text-[var(--text)]">{result.summary}</p>
          {result.suggestions.length > 0 && (
            <ul className="space-y-1 pl-4 text-[11.5px] text-[var(--muted)] list-disc">
              {result.suggestions.slice(0, 5).map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          )}
          {result.mode !== 'live_llm' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] text-[var(--muted)]">
              <span>{result.handoff_hint || '当前未检测到已登录外接 AI 订阅或本地 Ollama 托底模型，接入后本岗位将自动解锁完整多模态智能创作。'}</span>
              <button
                type="button"
                onClick={() => navigate('/settings?tab=ai')}
                className="shrink-0 rounded-full border border-[var(--accent)] px-2.5 py-0.5 font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
              >
                10 秒配置 AI 大脑 →
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

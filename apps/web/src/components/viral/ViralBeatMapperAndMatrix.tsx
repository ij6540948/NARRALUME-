import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Lock,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Unlock,
} from 'lucide-react';

export interface ReferencePackOption {
  id: string;
  name: string;
  pack_type: string;
  ref_asset_ids?: string[];
}

interface BeatMapperProps {
  adaptationId: string | null;
  adpRevision: number;
  qaState: string;
  editLogline: string;
  adaptAlternatives: Array<{ variant?: string; hook?: string }>;
  adaptScenesDraft: Array<Record<string, unknown>>;
  recipeTraits: Array<Record<string, unknown>>;
  referencePacks: ReferencePackOption[];
  backendOnline: boolean;
  savingScript: boolean;
  onEditLogline: (val: string) => void;
  onScenesChange: (next: Array<Record<string, unknown>>) => void;
  onSaveAllChanges: () => void;
  onApplyAlternativeHook: (hook: string, label: string) => void;
}

const BEAT_ROLE_LABELS: Record<string, string> = {
  golden_3s_hook: '黄金 3 秒钩子',
  pain_conflict: '痛点 / 冲突',
  beat_escalation: '节奏推进',
  plot_reversal: '情绪反转',
  climax_cta: '高潮 / 结尾引导',
};

function formatHumanSkeletonText(raw: string): string {
  return String(raw || '')
    .replace(/\[golden_3s_hook\]/g, '【黄金 3 秒钩子】')
    .replace(/\[pain_conflict\]/g, '【痛点冲突】')
    .replace(/\[beat_escalation\]/g, '【节奏推进】')
    .replace(/\[plot_reversal\]/g, '【情绪反转】')
    .replace(/\[climax_cta\]/g, '【高潮收尾】')
    .replace(/\b(golden_3s_hook|pain_conflict|beat_escalation|plot_reversal|climax_cta)\b/g, (m) => BEAT_ROLE_LABELS[m] || m);
}

export const ViralBeatMapperCard: React.FC<BeatMapperProps> = ({
  adaptationId,
  adpRevision,
  qaState,
  editLogline,
  adaptAlternatives,
  adaptScenesDraft,
  recipeTraits,
  referencePacks,
  backendOnline,
  savingScript,
  onEditLogline,
  onScenesChange,
  onSaveAllChanges,
  onApplyAlternativeHook,
}) => {
  const isBlocked = qaState === 'SIMILARITY_WARNING_REQUIRES_REWRITE' || qaState === 'BLOCKED_SIMILARITY';
  const isIncomplete = qaState === 'ORIGINALITY_INCOMPLETE_REQUIRES_SOURCE_EVIDENCE';

  return (
    <div className="space-y-3.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/65 p-4 text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-[var(--text)]">锁骨架 · 换血肉 逐镜映射编辑器（v{adpRevision}）</span>
          {isBlocked ? (
            <span className="flex items-center gap-1 rounded-full bg-[var(--error)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--error)]">
              <AlertTriangle className="h-3 w-3" /> 相似度预警 · 须改写后才能投产
            </span>
          ) : isIncomplete ? (
            <span className="rounded-full bg-[var(--warning)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--warning)]">
              已审文本/骨架 · 画面音频待成片复验
            </span>
          ) : (
            <span className="flex items-center gap-1 rounded-full bg-[var(--success)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
              <ShieldCheck className="h-3 w-3" /> 原创查重已通过
            </span>
          )}
        </div>
        {backendOnline && adaptationId && (
          <button
            type="button"
            disabled={savingScript}
            onClick={onSaveAllChanges}
            className="btn-iris rounded-full px-3.5 py-1 text-[11.5px] font-medium disabled:opacity-60"
          >
            {savingScript ? '保存并复检中…' : '保存全部修改并复检原创度'}
          </button>
        )}
      </div>

      {/* Logline */}
      <input
        type="text"
        value={editLogline}
        onChange={(e) => onEditLogline(e.target.value)}
        placeholder="一句话原创故事主线..."
        className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12.5px]"
      />

      {/* A/B Hook Alternatives */}
      {adaptAlternatives.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-[var(--muted)]">备选黄金 3 秒开场钩子（一键替换第 1 场）</div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {adaptAlternatives.map((alt, ai) => (
              <button
                key={ai}
                type="button"
                onClick={() => onApplyAlternativeHook(String(alt.hook || ''), String(alt.variant || ai + 1))}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-left text-[11.5px] transition hover:border-[var(--accent)]"
              >
                <span className="font-semibold text-[var(--text)]">方案 {alt.variant || ai + 1}：</span>
                <span className="text-[var(--muted)]">{alt.hook}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Left Original Skeleton vs Right New Shot Beat-by-Beat Mapper (X05-04 / X05-06) */}
      <div className="space-y-2.5">
        {adaptScenesDraft.map((sc, sIdx) => {
          const dlgText = Array.isArray(sc.dialogue) ? sc.dialogue.join(' ') : String(sc.dialogue || '');
          const visualPrompt = String(sc.visual_prompt || '');
          const boundPackIds = Array.isArray(sc.bound_ref_pack_ids) ? (sc.bound_ref_pack_ids as string[]) : [];
          const isLocked = Boolean(sc.locked);
          const lipOn = Boolean(sc.lipsync_required);
          const refTrait = recipeTraits[sIdx];

          const patchScene = (patch: Record<string, unknown>) => {
            onScenesChange(adaptScenesDraft.map((item, i) => (i === sIdx ? { ...item, ...patch } : item)));
          };

          const togglePack = (pack: ReferencePackOption) => {
            const exists = boundPackIds.includes(pack.id);
            const nextPackIds = exists ? boundPackIds.filter((x) => x !== pack.id) : [...boundPackIds, pack.id];
            const nextAssetIds = Array.from(
              new Set(
                referencePacks
                  .filter((p) => nextPackIds.includes(p.id))
                  .flatMap((p) => p.ref_asset_ids || []),
              ),
            );
            patchScene({ bound_ref_pack_ids: nextPackIds, bound_ref_asset_ids: nextAssetIds });
          };

          return (
            <div
              key={String(sc.scene_id || sIdx)}
              className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3 md:grid-cols-[0.72fr_1.28fr]"
            >
              {/* Left: Original Viral Skeleton (Locked Reference Rhythm) */}
              <div className="space-y-1.5 rounded-lg bg-[var(--bg)]/70 p-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[var(--text)]">原片骨架 · 第 {sIdx + 1} 镜</span>
                  <span className="timecode text-[var(--muted)]">{String(sc.estimated_seconds || 10)}s</span>
                </div>
                <div className="text-[11px] leading-relaxed text-[var(--muted)]">
                  {formatHumanSkeletonText(refTrait?.trait ? String(refTrait.trait) : String(sc.purpose || '核心节奏节点'))}
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => patchScene({ locked: !isLocked })}
                    className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] ${
                      isLocked
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                        : 'border-[var(--border)] text-[var(--muted)]'
                    }`}
                  >
                    {isLocked ? <Lock className="h-2.5 w-2.5" /> : <Unlock className="h-2.5 w-2.5" />}
                    <span>{isLocked ? '已锁镜防重跑' : '锁定本镜'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => patchScene({ lipsync_required: !lipOn })}
                    className={`rounded-full border px-2 py-0.5 text-[10.5px] ${
                      lipOn
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text)]'
                        : 'border-[var(--border)] text-[var(--muted)]'
                    }`}
                  >
                    {lipOn ? '✓ 口型同步' : '+ 口型同步'}
                  </button>
                </div>
              </div>

              {/* Right: New Original Shot (Swap Character/Product/Scene + Dialogue) */}
              <div className="space-y-2">
                <input
                  type="text"
                  disabled={isLocked}
                  value={visualPrompt}
                  onChange={(e) => patchScene({ visual_prompt: e.target.value })}
                  placeholder={`新画面描述（替换主角/商品/场景，留空将沿用：${formatHumanSkeletonText(String(sc.purpose || '核心节奏节点'))}）`}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--text)] disabled:opacity-60"
                />
                <input
                  type="text"
                  disabled={isLocked}
                  value={dlgText}
                  onChange={(e) => patchScene({ dialogue: [e.target.value] })}
                  placeholder="编辑本场本土化原创台词或旁白..."
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--text)] disabled:opacity-60"
                />
                {referencePacks.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10.5px] text-[var(--muted)]">换血肉绑定参考包：</span>
                    {referencePacks.slice(0, 6).map((pk) => {
                      const on = boundPackIds.includes(pk.id);
                      return (
                        <button
                          key={pk.id}
                          type="button"
                          disabled={isLocked}
                          onClick={() => togglePack(pk)}
                          className={`rounded-full border px-2 py-0.5 text-[10.5px] transition ${
                            on
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {on ? '✓ ' : '+ '}
                          {pk.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface OriginalityPanelProps {
  similarityReport: Record<string, unknown> | null;
  qaState: string;
}

export const ViralOriginalityAuditCard: React.FC<OriginalityPanelProps> = ({ similarityReport, qaState }) => {
  const dims = (similarityReport?.dimensions as Record<string, Record<string, unknown>> | undefined) || {};
  const status = String(similarityReport?.status || '');
  const isWarn = status === 'WARN_HIGH_OVERLAP' || qaState === 'SIMILARITY_WARNING_REQUIRES_REWRITE';
  const isIncomplete = status === 'INCOMPLETE_AUDIT';
  const maxSimPct = similarityReport && typeof similarityReport.max_similarity === 'number'
    ? Math.round(similarityReport.max_similarity * 100)
    : null;

  const dimRows = [
    { key: 'text_tfidf', label: '剧本与台词原创度' },
    { key: 'plot_structure', label: '叙事节拍差异度' },
    { key: 'visual_dhash', label: '画面构图视觉指纹' },
    { key: 'audio_rhythm', label: '配乐与人声节奏独立性' },
  ].map((d) => {
    const info = dims[d.key];
    const sim = info && typeof info.similarity === 'number' ? info.similarity : null;
    const st = info ? String(info.status || '') : '';
    const origPct = sim !== null ? Math.max(0, Math.min(100, Math.round((1 - sim) * 100))) : null;
    return { ...d, origPct, status: st, measured: origPct !== null && st !== 'UNOBSERVED' };
  });

  return (
    <section className="surface-card space-y-3.5 p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--text)]">
          <Sparkles className="h-4 w-4 text-[var(--accent)]" />
          <span>四维原创合规体检（实测门禁）</span>
        </div>
        <span
          className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
            !similarityReport
              ? 'bg-[var(--surface-raised)] text-[var(--muted)]'
              : isWarn
                ? 'bg-[var(--error)]/15 text-[var(--error)]'
                : isIncomplete
                  ? 'bg-[var(--warning)]/15 text-[var(--warning)]'
                  : 'bg-[var(--success)]/15 text-[var(--success)]'
          }`}
        >
          {!similarityReport
            ? '待生成校验'
            : isWarn
              ? `高相似拦截 (${maxSimPct ?? '--'}%)`
              : isIncomplete
                ? '部分待成片复检'
                : `通过 · 最大相似 ${maxSimPct ?? 0}%`}
        </span>
      </div>
      <p className="text-[12px] leading-relaxed text-[var(--muted)]">
        严格基于真实 TF-IDF、叙事节拍、多帧 dHash 与音频 BPM 实测输出；未生成画面/音轨前绝不伪造高分。
      </p>
      <div className="space-y-2.5 text-[12px]">
        {dimRows.map((dim) => (
          <div key={dim.key} className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[var(--text)]">{dim.label}</span>
              <span className="timecode text-[11px] font-medium text-[var(--muted)]">
                {dim.measured ? `${dim.origPct}% 原创` : similarityReport ? '待成片实测' : '等待检验'}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-raised)]">
              <div
                style={{ width: `${dim.measured && dim.origPct !== null ? Math.max(8, dim.origPct) : 14}%` }}
                className={`h-full rounded-full transition-all ${
                  !dim.measured
                    ? 'bg-[var(--border)]'
                    : (dim.origPct ?? 0) < 55
                      ? 'bg-[var(--error)]'
                      : 'bg-[var(--success)]'
                }`}
              />
            </div>
          </div>
        ))}
      </div>
      {isWarn && (
        <div className="rounded-lg border border-[var(--error)]/40 bg-[var(--error)]/10 p-2.5 text-[11.5px] text-[var(--error)]">
          已触发高相似拦截：请先在左侧「逐镜映射编辑器」中修改故事主线或台词并点击「保存全部修改并复检原创度」。
        </div>
      )}
    </section>
  );
};

interface BatchRunControlsProps {
  prodRunId: string;
  prodRunState: string;
  variants: Array<Record<string, unknown>>;
  selectedVariantIds: string[];
  onTogglePickVariant: (vid: string) => void;
  onRunCommand: (cmd: 'pause' | 'resume' | 'retry' | 'cancel') => void;
  onOpenInNle: (vid: string) => void;
}

export const ViralBatchRunPanel: React.FC<BatchRunControlsProps> = ({
  prodRunId,
  prodRunState,
  variants,
  selectedVariantIds,
  onTogglePickVariant,
  onRunCommand,
  onOpenInNle,
}) => (
  <div className="space-y-3">
    {prodRunId && (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]/70 px-3.5 py-2.5 text-[12px]">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
          <span className="font-medium text-[var(--text)]">批次 {prodRunId.slice(0, 8)}</span>
          <span className="timecode rounded-full bg-[var(--bg)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
            {prodRunState || 'RUNNING'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => onRunCommand('pause')} className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]">
            <Pause className="h-3 w-3" /> 暂停
          </button>
          <button type="button" onClick={() => onRunCommand('resume')} className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]">
            <Play className="h-3 w-3" /> 恢复
          </button>
          <button type="button" onClick={() => onRunCommand('retry')} className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]">
            <RefreshCw className="h-3 w-3" /> 重试失败镜
          </button>
        </div>
      </div>
    )}

    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {variants.map((v) => {
        const vid = String(v.variant_id);
        const picked = selectedVariantIds.includes(vid);
        const asgn = (v.assignments as Record<string, unknown> | undefined) || {};
        const hVal = (v.hypit_validation as Record<string, unknown> | undefined) || {};
        const hypitOk = Boolean(hVal.hypit_check_passed || hVal.svml_structure_valid);
        return (
          <div
            key={vid}
            className={`rounded-xl border p-3.5 text-[12px] transition-all ${
              picked ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)]/60'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-[var(--text)]">变体 {vid}</span>
                <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                  {hypitOk ? 'Hypit SVML ✓' : '待编译'}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {prodRunId && (
                  <button
                    type="button"
                    onClick={() => onOpenInNle(vid)}
                    className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <ExternalLink className="h-2.5 w-2.5" /> 进时间线精剪
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onTogglePickVariant(vid)}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    picked
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                      : 'border-[var(--border)] text-[var(--text)]'
                  }`}
                >
                  {picked ? '已入选 ✓' : '选定'}
                </button>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5 text-[11.5px] text-[var(--muted)]">
              {Object.entries(asgn).map(([k, val]) => (
                <span key={k} className="rounded-full bg-[var(--surface)] px-2.5 py-0.5">
                  {k === 'hook' ? '开场' : k === 'ending' ? '结尾' : k === 'language' ? '语种' : k}：{String(val)}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  </div>
);

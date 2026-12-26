import React, { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Unlock,
  Users,
  Volume2,
  Wand2,
} from 'lucide-react';

import { formatBeatRoleZh, sanitizeRawEnumText } from '@/lib/friendlyErrors';
import { useStudioStore } from '@/store/useStudioStore';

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
  worldBible?: Record<string, unknown> | null;
  reconstructionMatrix?: Record<string, unknown> | null;
  adaptedCharacters?: Array<Record<string, unknown>>;
  antiReskinAudit?: Record<string, unknown> | null;
  autoRewritten?: boolean;
  rewritingSceneIdx?: number | null;
  promotingMode?: string | null;
  onRewriteScene?: (sceneIdx: number, instruction: string) => void;
  onPromoteToProject?: (mode: 'guided' | 'auto' | 'assisted' | 'manual') => void;
}

const BEAT_ROLE_LABELS: Record<string, string> = {
  golden_3s_hook: '黄金 3 秒钩子',
  setup: '开篇铺垫',
  pain_conflict: '痛点 / 冲突',
  escalation: '冲突升级',
  beat_escalation: '节奏推进',
  plot_reversal: '情绪反转',
  climax_cta: '高潮 / 结尾引导',
};

const RECONSTRUCTION_AXIS_LABELS: Record<string, string> = {
  world_setting: '世界观舞台',
  character_archetypes: '人物身份与缺陷',
  core_conflict_and_motif: '核心冲突与道具',
  twist_mechanism: '意想不到的新反转',
  cultural_transcreation: '本土文化语境',
  visual_audio_grammar: '镜头与声画语法',
};

const CHARACTER_ROLE_LABELS: Record<string, string> = {
  lead: '主角',
  protagonist: '主角',
  antagonist: '对手',
  rival: '对手',
  supporting: '关键配角',
};

const CAMERA_SIZE_LABELS: Record<string, string> = {
  closeup: '特写',
  close_up: '特写',
  extreme_closeup: '极特写',
  medium: '中景',
  medium_closeup: '中近景',
  wide: '远景',
  establishing: '全景建立',
  over_shoulder: '过肩镜',
};

const CAMERA_MOVE_LABELS: Record<string, string> = {
  push_in: '推进',
  pull_out: '拉远',
  tracking: '跟拍',
  static: '固定机位',
  orbit: '环绕',
  pan_left: '左摇',
  pan_right: '右摇',
  tilt_up: '上摇',
  tilt_down: '下摇',
  overhead: '俯拍',
  handheld: '手持纪实',
};

const BATCH_STATE_LABELS: Record<string, string> = {
  RUNNING: '队列运行中',
  PAUSED: '已暂停',
  WAITING_MANUAL: '已暂停',
  WAITING_DEVICE: '等待算力机',
  SUCCEEDED: '已完成',
  COMPLETED: '已完成',
  FAILED: '执行失败',
  PARTIAL_FAILED: '部分失败',
  CANCELLED: '已取消',
  CANCELED: '已取消',
};

function formatHumanSkeletonText(raw: string): string {
  const withPain = String(raw || '')
    .replace(/\[pain_conflict\]/gi, '痛点与冲突')
    .replace(/\bpain_conflict\b/gi, '痛点与冲突');
  return sanitizeRawEnumText(withPain);
}

function translateCameraTag(raw: string, map: Record<string, string>): string {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return map[key] || raw.trim();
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
  worldBible,
  reconstructionMatrix,
  adaptedCharacters,
  antiReskinAudit,
  autoRewritten,
  rewritingSceneIdx,
  promotingMode,
  onRewriteScene,
  onPromoteToProject,
}) => {
  const { aiBrainReady, openStudioDrawer } = useStudioStore();
  const [matrixExpanded, setMatrixExpanded] = useState(false);
  const [bibleExpanded, setBibleExpanded] = useState(false);
  const [expandedEditScenes, setExpandedEditScenes] = useState<Record<number, boolean>>({});
  const [openRewriteIdx, setOpenRewriteIdx] = useState<number | null>(null);
  const [rewriteDrafts, setRewriteDrafts] = useState<Record<number, string>>({});

  const isBlocked = qaState === 'SIMILARITY_WARNING_REQUIRES_REWRITE' || qaState === 'BLOCKED_SIMILARITY';
  const isIncomplete = qaState === 'ORIGINALITY_INCOMPLETE_REQUIRES_SOURCE_EVIDENCE';

  const matrixEntries =
    reconstructionMatrix && typeof reconstructionMatrix === 'object'
      ? Object.entries(reconstructionMatrix).filter(([, val]) => {
          if (!val) return false;
          if (typeof val === 'string') return val.trim().length > 0;
          if (typeof val === 'object') {
            const o = val as Record<string, unknown>;
            return Boolean(
              String(o.borrowed_dna || o.original || o.source || '').trim() ||
                String(o.new_design || o.reconstructed || o.adapted || '').trim(),
            );
          }
          return false;
        })
      : [];

  const wbSetting = worldBible ? formatHumanSkeletonText(String(worldBible.setting || '').trim()) : '';
  const wbTone = worldBible ? formatHumanSkeletonText(String(worldBible.tone_and_visual_style || worldBible.tone || '').trim()) : '';
  const wbMotif = worldBible ? formatHumanSkeletonText(String(worldBible.core_motif || '').trim()) : '';
  const hasWorldBible = Boolean(wbSetting || wbTone || wbMotif);
  const charsList = Array.isArray(adaptedCharacters) ? adaptedCharacters.filter((c) => c && typeof c === 'object') : [];

  const antiReskinInfo = (() => {
    if (!antiReskinAudit && !autoRewritten) return null;
    const verdict = String(antiReskinAudit?.verdict || antiReskinAudit?.status || '').toUpperCase();
    const risk = String(antiReskinAudit?.reskin_risk || '').toLowerCase();
    const isRisky =
      verdict === 'BLOCKED_SIMILARITY' ||
      verdict === 'BLOCKED_POLICY' ||
      verdict === 'WARN_HIGH_OVERLAP' ||
      verdict === 'WARN_RESKIN_DETECTED' ||
      verdict === 'WARN_REVIEW' ||
      risk === 'high' ||
      risk === 'medium';
    const evidence = Array.isArray(antiReskinAudit?.reskin_evidence)
      ? (antiReskinAudit?.reskin_evidence as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    const directives = Array.isArray(antiReskinAudit?.deep_rewrite_directives)
      ? (antiReskinAudit?.deep_rewrite_directives as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    const disclaimer = antiReskinAudit?.disclaimer ? String(antiReskinAudit.disclaimer) : '';
    return { isRisky, verdict, risk, evidence, directives, disclaimer };
  })();

  return (
    <div className="space-y-3.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/65 p-4 text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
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

      {/* Anti-Reskin Verification Banner */}
      {antiReskinInfo && (
        <div
          data-testid="viral-anti-reskin-banner"
          className={`space-y-1.5 rounded-xl border px-3.5 py-2.5 text-[11.5px] ${
            antiReskinInfo.isRisky
              ? 'border-[var(--error)]/45 bg-[var(--error)]/10 text-[var(--text)]'
              : 'border-[var(--success)]/40 bg-[var(--success)]/10 text-[var(--text)]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {antiReskinInfo.isRisky ? (
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--error)]">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>检测到换名洗稿风险，请改写</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--success)]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>已通过反换名洗稿检测</span>
                </span>
              )}
              {autoRewritten && (
                <span className="rounded-full border border-[var(--accent)]/40 bg-[var(--surface)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text)]">
                  已自动触发二轮深度重构
                </span>
              )}
            </div>
            {antiReskinInfo.disclaimer && (
              <span className="text-[10.5px] text-[var(--muted)]">{antiReskinInfo.disclaimer}</span>
            )}
          </div>
          {antiReskinInfo.evidence.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[var(--muted)]">
              {antiReskinInfo.evidence.slice(0, 4).map((ev, idx) => (
                <li key={idx} className="text-[var(--text)]">
                  {formatHumanSkeletonText(ev)}
                </li>
              ))}
            </ul>
          )}
          {antiReskinInfo.isRisky && antiReskinInfo.directives.length > 0 && (
            <div className="rounded-lg bg-[var(--surface)]/85 px-2.5 py-1.5 text-[11px] text-[var(--muted)]">
              <span className="font-semibold text-[var(--text)]">建议重构方向：</span>
              {antiReskinInfo.directives.slice(0, 3).map((d) => formatHumanSkeletonText(d)).join('；')}
            </div>
          )}
        </div>
      )}

      {/* 6-Axis Deep Reconstruction Matrix */}
      {matrixEntries.length > 0 && (
        <div
          data-testid="viral-reconstruction-matrix"
          className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]"
        >
          <button
            type="button"
            onClick={() => setMatrixExpanded((v) => !v)}
            className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-[var(--surface-raised)]/50"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="font-semibold text-[var(--text)]">
                6 维重构矩阵（原片抽象机制 vs 全新原创设定）
              </span>
              <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                {matrixEntries.length} 维已重构
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]">
              <span>{matrixExpanded ? '收起' : '点击展开'}</span>
              {matrixExpanded ? (
                <ChevronUp className="h-3.5 w-3.5 text-[var(--muted)]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)]" />
              )}
            </span>
          </button>
          {matrixExpanded && (
            <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
              <div className="hidden grid-cols-[118px_1fr_1.2fr] gap-3 bg-[var(--surface-raised)]/65 px-3.5 py-1.5 text-[10.5px] font-semibold text-[var(--muted)] sm:grid">
                <span>重构维度</span>
                <span>原片抽象机制（仅借结构）</span>
                <span>全新原创重构（彻底换血）</span>
              </div>
              {matrixEntries.map(([axisKey, rawVal]) => {
                const axisLabel = RECONSTRUCTION_AXIS_LABELS[axisKey] || formatBeatRoleZh(axisKey);
                const valObj =
                  rawVal && typeof rawVal === 'object' ? (rawVal as Record<string, unknown>) : null;
                const borrowed = formatHumanSkeletonText(
                  valObj
                    ? String(valObj.borrowed_dna || valObj.original || valObj.source || '抽象节奏机制').trim()
                    : '抽象节奏机制',
                );
                const newDesign = formatHumanSkeletonText(
                  valObj
                    ? String(valObj.new_design || valObj.reconstructed || valObj.adapted || '').trim()
                    : String(rawVal || '').trim(),
                );
                return (
                  <div
                    key={axisKey}
                    className="grid grid-cols-1 gap-1.5 px-3.5 py-2 text-[11.5px] sm:grid-cols-[118px_1fr_1.2fr] sm:gap-3"
                  >
                    <div className="font-semibold text-[var(--text)]">{axisLabel}</div>
                    <div className="leading-relaxed text-[var(--muted)]">{borrowed}</div>
                    <div className="leading-relaxed font-medium text-[var(--text)]">{newDesign}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* World Bible & Reconstructed Character Bible Cards */}
      {(hasWorldBible || charsList.length > 0) && (
        <div
          data-testid="viral-world-character-bible"
          className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]"
        >
          <button
            type="button"
            onClick={() => setBibleExpanded((v) => !v)}
            className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-[var(--surface-raised)]/50"
          >
            <div className="flex flex-wrap items-center gap-2">
              <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="font-semibold text-[var(--text)]">世界观与角色档案</span>
              {charsList.length > 0 && (
                <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                  {charsList.length} 位新角色
                </span>
              )}
              {!bibleExpanded && wbSetting && (
                <span className="hidden max-w-[320px] truncate text-[11px] text-[var(--muted)] sm:inline">
                  {wbSetting}
                </span>
              )}
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]">
              <span>{bibleExpanded ? '收起' : '点击展开'}</span>
              {bibleExpanded ? (
                <ChevronUp className="h-3.5 w-3.5 text-[var(--muted)]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)]" />
              )}
            </span>
          </button>
          {bibleExpanded && (
            <div className="space-y-3 border-t border-[var(--border-subtle)] p-3.5">
              {hasWorldBible && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {wbSetting && (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-2.5">
                      <div className="text-[10.5px] font-medium text-[var(--muted)]">全新时空舞台</div>
                      <div className="mt-1 text-[11.5px] leading-relaxed text-[var(--text)]">{wbSetting}</div>
                    </div>
                  )}
                  {wbTone && (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-2.5">
                      <div className="text-[10.5px] font-medium text-[var(--muted)]">影调与视觉风格</div>
                      <div className="mt-1 text-[11.5px] leading-relaxed text-[var(--text)]">{wbTone}</div>
                    </div>
                  )}
                  {wbMotif && (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-2.5">
                      <div className="text-[10.5px] font-medium text-[var(--muted)]">核心母题 / 关键道具</div>
                      <div className="mt-1 text-[11.5px] leading-relaxed text-[var(--text)]">{wbMotif}</div>
                    </div>
                  )}
                </div>
              )}

              {charsList.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--muted)]">
                    <Users className="h-3 w-3" />
                    <span>新角色视觉与设定卡（转成独立工程时自动建入角色库）</span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {charsList.map((ch, idx) => {
                      const chName = String(ch.name || `新角色 #${idx + 1}`);
                      const rawRole = String(ch.role || '').toLowerCase();
                      const roleLabel = CHARACTER_ROLE_LABELS[rawRole] || (rawRole ? String(ch.role) : '核心角色');
                      const flaw = formatHumanSkeletonText(String(ch.identity_and_flaw || ch.description || '').trim());
                      const appearance = formatHumanSkeletonText(String(ch.appearance || '').trim());
                      const costume = formatHumanSkeletonText(String(ch.costume || '').trim());
                      const voiceStyle = formatHumanSkeletonText(String(ch.voice_style || '').trim());
                      return (
                        <div
                          key={`${chName}-${idx}`}
                          className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-2.5 text-[11.5px]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--text)]">{chName}</span>
                            <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10px] font-medium text-[var(--muted)]">
                              {roleLabel}
                            </span>
                          </div>
                          {flaw && (
                            <div className="leading-snug text-[var(--text)]">
                              <span className="text-[var(--muted)]">身份与缺陷：</span>
                              {flaw}
                            </div>
                          )}
                          {appearance && (
                            <div className="leading-snug text-[var(--muted)]">
                              <span className="font-medium text-[var(--text)]/80">外貌锚点：</span>
                              {appearance}
                            </div>
                          )}
                          {costume && (
                            <div className="leading-snug text-[var(--muted)]">
                              <span className="font-medium text-[var(--text)]/80">标志服装：</span>
                              {costume}
                            </div>
                          )}
                          {voiceStyle && (
                            <div className="leading-snug text-[var(--muted)]">
                              <span className="font-medium text-[var(--text)]/80">声线节奏：</span>
                              {voiceStyle}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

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
                <span className="text-[var(--muted)]">{formatHumanSkeletonText(String(alt.hook || ''))}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Left Original Mechanism vs Right New Original Shot Beat-by-Beat Mapper */}
      <div className="space-y-2.5">
        {adaptScenesDraft.map((sc, sIdx) => {
          const dlgText = Array.isArray(sc.dialogue) ? sc.dialogue.join(' ') : String(sc.dialogue || '');
          const visualPrompt = String(sc.visual_prompt || '');
          const sceneTitle = String(sc.title || '');
          const newStoryBeat = String(sc.new_story_beat || '');
          const subtext = String(sc.subtext || '');
          const beatRoleRaw = String(sc.beat_role || '').trim();
          const beatRoleLabel = beatRoleRaw
            ? BEAT_ROLE_LABELS[beatRoleRaw.toLowerCase()] || formatBeatRoleZh(beatRoleRaw)
            : '';
          const origMechanism = String(sc.original_mechanism_borrowed || '').trim();
          const causalLink = String(sc.causal_link || '').trim();
          const cameraSize = String(sc.camera_shot_size || '').trim();
          const cameraMove = String(sc.camera_movement || '').trim();
          const lightingMood = String(sc.lighting_mood || '').trim();
          const audioSfxCue = String(sc.audio_sfx_cue || '').trim();
          const boundPackIds = Array.isArray(sc.bound_ref_pack_ids) ? (sc.bound_ref_pack_ids as string[]) : [];
          const isLocked = Boolean(sc.locked);
          const lipOn = Boolean(sc.lipsync_required);
          const refTrait = recipeTraits[sIdx];
          const isRewritingThis = rewritingSceneIdx === sIdx;
          const rewriteBarOpen = openRewriteIdx === sIdx;
          const rewriteInstr = rewriteDrafts[sIdx] || '';
          const isEditingScene = Boolean(expandedEditScenes[sIdx]);
          const cameraSizeLabel = cameraSize ? translateCameraTag(cameraSize, CAMERA_SIZE_LABELS) : '';
          const cameraMoveLabel = cameraMove ? translateCameraTag(cameraMove, CAMERA_MOVE_LABELS) : '';
          const previewFramePrompt = (
            visualPrompt ||
            newStoryBeat ||
            sceneTitle ||
            formatHumanSkeletonText(String(sc.purpose || `第 ${sIdx + 1} 场首帧画面`))
          ).trim();
          const camera3dPrompt = [sceneTitle, cameraSizeLabel, cameraMoveLabel, visualPrompt]
            .filter(Boolean)
            .join(' · ');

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
              data-testid={`viral-adapted-scene-card-${sIdx}`}
              className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5 transition hover:border-[var(--border)]"
            >
              {/* Clean Summary Header: Shot #, Title, Beat Role, Camera/Move, Duration & Quick Lock */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="timecode rounded-md bg-[var(--accent)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--on-accent)]">
                    第 {sIdx + 1} 场
                  </span>
                  <span className="truncate text-[13px] font-semibold text-[var(--text)]">
                    {sceneTitle || `原创分场 ${sIdx + 1}`}
                  </span>
                  <span className="timecode rounded-full bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                    {String(sc.estimated_seconds || 10)}s
                  </span>
                  {beatRoleLabel && (
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text)]">
                      {beatRoleLabel}
                    </span>
                  )}
                  {cameraSizeLabel && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">
                      <Camera className="h-2.5 w-2.5 text-[var(--muted)]" />
                      {cameraSizeLabel}
                    </span>
                  )}
                  {cameraMoveLabel && (
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">
                      运镜：{cameraMoveLabel}
                    </span>
                  )}
                  {lightingMood && (
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                      光影：{lightingMood}
                    </span>
                  )}
                  {audioSfxCue && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                      <Volume2 className="h-2.5 w-2.5" />
                      {audioSfxCue}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => patchScene({ locked: !isLocked })}
                    className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] transition ${
                      isLocked
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {isLocked ? <Lock className="h-2.5 w-2.5" /> : <Unlock className="h-2.5 w-2.5" />}
                    <span>{isLocked ? '已锁镜' : '锁定'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`viral-scene-edit-toggle-${sIdx}`}
                    onClick={() =>
                      setExpandedEditScenes((prev) => ({ ...prev, [sIdx]: !prev[sIdx] }))
                    }
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                      isEditingScene
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <Pencil className="h-2.5 w-2.5" />
                    <span>{isEditingScene ? '收起编辑' : '编辑本场'}</span>
                  </button>
                </div>
              </div>

              {/* Default Compact Read-Only Summary Body (Zero 30+ Textarea Overload) */}
              {!isEditingScene ? (
                <div className="space-y-1.5 rounded-lg bg-[var(--bg)]/60 px-3 py-2.5 text-[11.5px]">
                  <div className="line-clamp-2 leading-relaxed text-[var(--text)]">
                    <span className="font-medium text-[var(--muted)]">剧情与画面：</span>
                    {newStoryBeat ||
                      visualPrompt ||
                      formatHumanSkeletonText(
                        origMechanism || (refTrait?.trait ? String(refTrait.trait) : String(sc.purpose || '核心节奏节点')),
                      )}
                  </div>
                  {dlgText && (
                    <div className="line-clamp-2 leading-relaxed text-[var(--muted)]">
                      <span className="font-medium text-[var(--text)]/80">台词 / 旁白：</span>「{dlgText}」
                    </div>
                  )}
                  {Boolean(origMechanism || refTrait?.trait || boundPackIds.length > 0 || lipOn) && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10.5px] text-[var(--muted-dim)]">
                      {Boolean(origMechanism || refTrait?.trait) && (
                        <span className="truncate">
                          借鉴节拍：{formatHumanSkeletonText(origMechanism || String(refTrait?.trait || ''))}
                        </span>
                      )}
                      {lipOn && (
                        <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--text)]">
                          ✓ 口型同步
                        </span>
                      )}
                      {boundPackIds.length > 0 && (
                        <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[var(--muted)]">
                          已绑 {boundPackIds.length} 个参考包
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                /* Expanded Full 4-Field Scene Editor + Original Mechanism Comparison */
                <div className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3 md:grid-cols-[0.72fr_1.28fr]">
                  {/* Left: Original Viral Abstract Mechanism (Locked Reference Rhythm) */}
                  <div className="flex flex-col justify-between space-y-2 rounded-lg bg-[var(--surface)]/80 p-2.5">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                        <span className="font-semibold text-[var(--text)]">原片抽象机制 · 第 {sIdx + 1} 镜</span>
                        <span className="timecode text-[var(--muted)]">{String(sc.estimated_seconds || 10)}s</span>
                      </div>
                      <div className="text-[11px] leading-relaxed text-[var(--muted)]">
                        {formatHumanSkeletonText(
                          origMechanism || (refTrait?.trait ? String(refTrait.trait) : String(sc.purpose || '核心节奏节点')),
                        )}
                      </div>
                      {causalLink && (
                        <div className="text-[10.5px] leading-snug text-[var(--muted)]/85">
                          因果推进：{formatHumanSkeletonText(causalLink)}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1">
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

                  {/* Right: 4-Field Multi-line Editor + Reference Pack Binding */}
                  <div className="space-y-2">
                    <input
                      type="text"
                      disabled={isLocked}
                      value={sceneTitle}
                      onChange={(e) => patchScene({ title: e.target.value })}
                      placeholder={`第 ${sIdx + 1} 场标题（如：雨夜怀表倒走）`}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1 text-[12px] font-semibold text-[var(--text)] disabled:opacity-60"
                    />

                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-medium text-[var(--muted)]">全新剧情事件</span>
                      <textarea
                        rows={2}
                        disabled={isLocked}
                        value={newStoryBeat}
                        onChange={(e) => patchScene({ new_story_beat: e.target.value })}
                        placeholder="全新剧情事件（本场原创发生的具体冲突、动作与转折）..."
                        className="w-full resize-y rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--text)] disabled:opacity-60"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-[10.5px] font-medium text-[var(--muted)]">电影级画面提示词</span>
                      <textarea
                        rows={2}
                        disabled={isLocked}
                        value={visualPrompt}
                        onChange={(e) => patchScene({ visual_prompt: e.target.value })}
                        placeholder={`电影级画面提示词（主角外观、场景光影、镜头构图，留空将沿用：${formatHumanSkeletonText(String(sc.purpose || '核心节奏节点'))}）`}
                        className="w-full resize-y rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--text)] disabled:opacity-60"
                      />
                    </label>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[0.9fr_1.1fr]">
                      <label className="block space-y-1">
                        <span className="text-[10.5px] font-medium text-[var(--muted)]">角色潜台词</span>
                        <textarea
                          rows={2}
                          disabled={isLocked}
                          value={subtext}
                          onChange={(e) => patchScene({ subtext: e.target.value })}
                          placeholder="潜台词（角色未说出口的真实意图）..."
                          className="w-full resize-y rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--muted)] focus:text-[var(--text)] disabled:opacity-60"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[10.5px] font-medium text-[var(--muted)]">本土化原创台词 / 旁白</span>
                        <textarea
                          rows={2}
                          disabled={isLocked}
                          value={dlgText}
                          onChange={(e) => patchScene({ dialogue: [e.target.value] })}
                          placeholder="编辑本场本土化原创台词或旁白..."
                          className="w-full resize-y rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--text)] disabled:opacity-60"
                        />
                      </label>
                    </div>

                    {referencePacks.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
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
                                  : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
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
              )}

              {/* Scene-Level OOUX In-Place Creative Action Bar (Zero Page Leaving) */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`viral-scene-preview-frame-${sIdx}`}
                    onClick={() =>
                      openStudioDrawer('image', {
                        prompt: previewFramePrompt,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                  >
                    <ImageIcon className="h-3 w-3" />
                    <span>试拍本场首帧</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`viral-scene-camera-3d-${sIdx}`}
                    onClick={() =>
                      openStudioDrawer('camera', {
                        prompt: camera3dPrompt || previewFramePrompt,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
                  >
                    <Camera className="h-3 w-3 text-[var(--accent)]" />
                    <span>3D 运镜</span>
                  </button>
                  {onRewriteScene && adaptationId && backendOnline && (
                    <button
                      type="button"
                      disabled={isLocked || isRewritingThis}
                      data-testid={`viral-scene-rewrite-toggle-${sIdx}`}
                      onClick={() => setOpenRewriteIdx(rewriteBarOpen ? null : sIdx)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${
                        rewriteBarOpen
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                      }`}
                    >
                      {isRewritingThis ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Wand2 className="h-3 w-3 text-[var(--accent)]" />
                      )}
                      <span>
                        {isRewritingThis
                          ? '改写本场中…'
                          : aiBrainReady
                            ? 'AI 重写本场'
                            : '按指令改写本场（离线直存）'}
                      </span>
                    </button>
                  )}
                </div>
                <span className="text-[10.5px] text-[var(--muted-dim)]">
                  不离开改编台，原地试拍与微调本场
                </span>
              </div>

              {/* Inline Scene Rewrite Bar (Honest online AI vs offline direct save) */}
              {onRewriteScene && rewriteBarOpen && (
                <div
                  data-testid={`viral-scene-rewrite-bar-${sIdx}`}
                  className="space-y-1.5 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)]/25 p-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={rewriteInstr}
                      onChange={(e) =>
                        setRewriteDrafts((prev) => ({ ...prev, [sIdx]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && rewriteInstr.trim() && !isRewritingThis) {
                          e.preventDefault();
                          onRewriteScene(sIdx, rewriteInstr.trim());
                        }
                      }}
                      placeholder="输入单场改写指令（例如：改成古代医馆验毒反转，台词更犀利）..."
                      className="min-w-[200px] flex-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--text)]"
                    />
                    <button
                      type="button"
                      disabled={isRewritingThis || !rewriteInstr.trim()}
                      data-testid={`viral-scene-rewrite-submit-${sIdx}`}
                      onClick={() => onRewriteScene(sIdx, rewriteInstr.trim())}
                      className="btn-iris flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium disabled:opacity-50"
                    >
                      {isRewritingThis ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      <span>
                        {isRewritingThis
                          ? '正在改写…'
                          : aiBrainReady
                            ? '执行 AI 重写'
                            : '按指令离线直存'}
                      </span>
                    </button>
                  </div>
                  {!aiBrainReady && (
                    <div className="text-[10.5px] text-[var(--muted)]">
                      当前未连接外接 AI 大脑：提交后将按您的改写指令直接更新本场并重算原创度；在「设置 → AI 大脑」接入模型后可启用深度智能润色。
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Bottom 1-Click Promote-to-Project Bar */}
      {onPromoteToProject && adaptationId && backendOnline && (
        <div
          data-testid="viral-promote-project-bar"
          className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
              <Rocket className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>直接转成独立影视工程开拍</span>
            </div>
            <span className="text-[11px] text-[var(--muted)]">
              自动将原创剧本、新角色档案与逐镜画面提示词建为独立项目
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="viral-promote-guided-btn"
              disabled={Boolean(promotingMode)}
              onClick={() => onPromoteToProject('guided')}
              className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[11.5px] font-medium disabled:opacity-50"
            >
              {promotingMode === 'guided' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Clapperboard className="h-3.5 w-3.5" />
              )}
              <span>{promotingMode === 'guided' ? '正在建项…' : '进引导制片继续细化'}</span>
            </button>
            <button
              type="button"
              data-testid="viral-promote-assisted-btn"
              disabled={Boolean(promotingMode)}
              onClick={() => onPromoteToProject('assisted')}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-1.5 text-[11.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-50"
            >
              {promotingMode === 'assisted' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <MessageSquare className="h-3.5 w-3.5" />
              )}
              <span>{promotingMode === 'assisted' ? '正在建项…' : '进 AI 导演边聊边改'}</span>
            </button>
            <button
              type="button"
              data-testid="viral-promote-auto-btn"
              disabled={Boolean(promotingMode)}
              onClick={() => onPromoteToProject('auto')}
              className="flex items-center gap-1.5 rounded-full border border-[var(--accent)] bg-[var(--accent-soft)] px-4 py-1.5 text-[11.5px] font-medium text-[var(--text)] transition hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-50"
            >
              {promotingMode === 'auto' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>{promotingMode === 'auto' ? '正在建项…' : '一键送入全自动成片'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

interface OriginalityPanelProps {
  similarityReport: Record<string, unknown> | null;
  qaState: string;
}

function extractNumericSimilarity(info: Record<string, unknown> | undefined): number | null {
  if (!info) return null;
  for (const key of [
    'similarity',
    'max_similarity',
    'skeleton_similarity',
    'semantic_similarity_score',
    'bpm_similarity',
  ]) {
    if (typeof info[key] === 'number' && Number.isFinite(info[key] as number)) {
      return info[key] as number;
    }
  }
  return null;
}

export const ViralOriginalityAuditCard: React.FC<OriginalityPanelProps> = ({ similarityReport, qaState }) => {
  const dims = (similarityReport?.dimensions as Record<string, Record<string, unknown>> | undefined) || {};
  const status = String(similarityReport?.status || '');
  const isWarn = status === 'WARN_HIGH_OVERLAP' || qaState === 'SIMILARITY_WARNING_REQUIRES_REWRITE' || qaState === 'BLOCKED_SIMILARITY';
  const isIncomplete = status === 'INCOMPLETE_AUDIT';
  const maxSimPct = similarityReport && typeof similarityReport.max_similarity === 'number'
    ? Math.round(similarityReport.max_similarity * 100)
    : null;

  const baseDims: Array<{ key: string; label: string }> = [
    { key: 'text_tfidf', label: '剧本与台词原创度' },
    { key: 'plot_structure', label: '叙事节拍差异度' },
    { key: 'visual_dhash', label: '画面构图视觉指纹' },
    { key: 'audio_rhythm', label: '配乐与人声节奏独立性' },
  ];
  if (dims.anti_reskin) {
    baseDims.push({ key: 'anti_reskin', label: '反“换名洗稿”事件骨架独立性' });
  }

  const dimRows = baseDims.map((d) => {
    const info = dims[d.key];
    const sim = extractNumericSimilarity(info);
    const st = info ? String(info.status || info.verdict || '').toUpperCase() : '';
    const risk = info ? String(info.reskin_risk || '').toLowerCase() : '';
    const unmeasured = st === 'UNOBSERVED' || st === 'NOT_MEASURED' || st === 'UNMEASURED';
    let origPct: number | null = sim !== null ? Math.max(0, Math.min(100, Math.round((1 - sim) * 100))) : null;
    if (d.key === 'anti_reskin' && origPct === null && !unmeasured && (st || risk)) {
      if (st === 'PASS' || risk === 'low') origPct = 92;
      else if (risk === 'medium' || st === 'WARN_REVIEW') origPct = 58;
      else if (risk === 'high' || st === 'BLOCKED_SIMILARITY' || st === 'WARN_HIGH_OVERLAP' || st === 'WARN_RESKIN_DETECTED') origPct = 28;
    }
    const isRowWarn =
      st === 'WARN_HIGH_OVERLAP' ||
      st === 'WARN_RESKIN_DETECTED' ||
      st === 'BLOCKED_SIMILARITY' ||
      risk === 'high' ||
      (origPct !== null && origPct < 55);
    return {
      ...d,
      origPct,
      status: st,
      measured: origPct !== null && !unmeasured,
      isRowWarn,
    };
  });

  return (
    <section className="surface-card space-y-3.5 p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--text)]">
          <Sparkles className="h-4 w-4 text-[var(--accent)]" />
          <span>{dims.anti_reskin ? '五维原创度与反洗稿复核' : '四维原创度安全复核'}</span>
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
        从台词原创度、叙事节拍、画面构图、音频节奏及反“换名洗稿”事件骨架自动复核；未生成画面或音轨前保留待检状态。
      </p>
      <div className="space-y-2.5 text-[12px]">
        {dimRows.map((dim) => (
          <div key={dim.key} className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[var(--text)]">{dim.label}</span>
              <span
                className={`timecode text-[11px] font-medium ${
                  dim.isRowWarn ? 'text-[var(--error)]' : 'text-[var(--muted)]'
                }`}
              >
                {dim.measured ? `${dim.origPct}% 原创` : similarityReport ? '待成片实测' : '等待检验'}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-raised)]">
              <div
                style={{ width: `${dim.measured && dim.origPct !== null ? Math.max(8, dim.origPct) : 14}%` }}
                className={`h-full rounded-full transition-all ${
                  !dim.measured
                    ? 'bg-[var(--border)]'
                    : dim.isRowWarn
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
          已触发高相似拦截：请先在左侧「逐镜映射编辑器」中修改故事主线或使用单场改写功能，再点击「保存全部修改并复检原创度」。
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
            {BATCH_STATE_LABELS[String(prodRunState || 'RUNNING').toUpperCase()] || prodRunState || '队列运行中'}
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
                  {hypitOk ? '多版本脚本已校验 ✓' : '待编译'}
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

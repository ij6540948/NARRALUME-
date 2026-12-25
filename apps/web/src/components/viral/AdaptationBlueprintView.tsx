import React from 'react';
import { AlertTriangle, Check, Globe2, ShieldAlert, ShieldCheck, Sparkles, Users, Zap } from 'lucide-react';

import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { OriginalityFinding, OriginalityReport, Variant } from '@/lib/types';
import { PILL } from '@/pages/media/ui';

export interface OriginalityTrafficLight {
  level: 'green' | 'yellow' | 'red';
  label: string;
  colliding: OriginalityFinding[];
  directives: string;
}

const SAFE_LEVELS = new Set(['没撞', '通用手法', '看不出来', '通过', '安全']);

const isRedFinding = (f: OriginalityFinding) =>
  ['block', 'red', 'high'].includes(String(f.status || f.risk || '').toLowerCase()) || /洗稿|拦截|重度|高风险/.test(f.level);

const isWarnFinding = (f: OriginalityFinding) => {
  const lv = String(f.level || '').trim();
  if (lv === '太像了' || Boolean(f.fix?.trim()) || ['warn', 'yellow', 'medium'].includes(String(f.status || f.risk || '').toLowerCase())) return true;
  if (SAFE_LEVELS.has(lv)) return false;
  return /太像|撞车|撞梗|雷同|接近|微调/.test(lv);
};

export function getOriginalityTrafficLight(original?: OriginalityReport): OriginalityTrafficLight {
  if (!original) return { level: 'green', label: '待体检', colliding: [], directives: '' };
  const findings = original.findings?.length ? original.findings : original.checks ?? [];
  const verdict = String(original.originality_verdict || original.verdict || original.status || '').toLowerCase();
  const redHits = findings.filter(isRedFinding);
  const warnHits = findings.filter(isWarnFinding);
  const isRed = Boolean(original.skin_swap_detected || original.blocked || original.shallow_reskin) || ['blocked_shallow_reskin', 'block', 'red', 'shallow_reskin', 'fail'].includes(verdict) || redHits.length > 0 || warnHits.length >= 2;
  const isYellow = !isRed && (['needs_rewrite', 'warn', 'yellow'].includes(verdict) || warnHits.length > 0 || (typeof original.structural_distance_score === 'number' && original.structural_distance_score <= 2));
  const colliding = warnHits.length > 0 ? warnHits : redHits;
  const rawDirectives = [...(original.rewrite_directives ?? []), ...colliding.map((f) => `${f.item}：${f.fix || f.why}`)].filter(Boolean);
  const directives = rawDirectives.join('；') || '彻底重构时代背景、人物动机、对手筹码与核心反转因果，消除与参考片的表层雷同。';
  if (isRed) return { level: 'red', label: '疑似浅层换名洗稿，已拦截开拍', colliding, directives };
  if (isYellow) return { level: 'yellow', label: '基本原创，建议再打磨几处', colliding, directives };
  return { level: 'green', label: '原创度达标，可放心开拍', colliding: [], directives: '' };
}

const txt = (v: unknown): string => (typeof v === 'string' ? sanitizeVisibleText(v.trim()) : '');
const fmtAny = (v: unknown): string => {
  if (typeof v === 'string') return txt(v);
  if (!v || typeof v !== 'object') return '';
  return Object.values(v as Record<string, unknown>).map((x) => (Array.isArray(x) ? x.map(txt).filter(Boolean).join('、') : txt(x))).filter(Boolean).join('；');
};

export interface AdaptationBlueprintViewProps {
  variant: Variant;
  busy?: boolean;
  onDeepRewrite?: (directives: string) => void;
  onSeenOriginal?: () => void;
}

/** 4-card beginner-friendly adaptation blueprint + 8-dimension anti-reskin traffic light. */
export const AdaptationBlueprintView: React.FC<AdaptationBlueprintViewProps> = ({ variant, busy, onDeepRewrite, onSeenOriginal }) => {
  const bp = variant.blueprint;
  const orig = variant.original;
  if (!bp && !orig) return null;

  const wr = bp && typeof bp.world_rebuild === 'object' && bp.world_rebuild ? bp.world_rebuild : null;
  const worldLines = bp
    ? ([
        ['新世界观与赌注', txt(bp.world_and_stakes || wr?.new_world || wr?.era_or_setting || bp.new_world) || (typeof bp.world_rebuild === 'string' ? txt(bp.world_rebuild) : '')],
        ['核心赌注', txt(wr?.stakes || bp.new_stakes)],
        ['全新故事核', txt(bp.story_core || wr?.story_core || wr?.summary)],
        ['台词与视觉声口', fmtAny(bp.dialogue_and_visual_voice)],
        ['为何绝非换壳', txt(wr?.why_not_reskin || wr?.core_difference || bp.why_different || bp.anti_reskin_summary)],
      ] as Array<[string, string]>).filter(([, val]) => Boolean(val))
    : [];

  const rawChars = bp?.characters_rebuilt?.length ? bp.characters_rebuilt : bp?.characters_rebuild?.length ? bp.characters_rebuild : [bp?.protagonist, bp?.antagonist].filter(Boolean);
  const relWeb = [...(bp?.relationship_topology ?? []), ...(Array.isArray(bp?.relationship_web) ? bp.relationship_web : bp?.relationship_web ? [bp.relationship_web] : [])].map(fmtAny).filter(Boolean).join('；');
  const hookText = fmtAny(bp?.hook_and_reversals ?? bp?.hook_3s);
  const rawBeats = bp?.keep_vs_reinvent_diff?.length ? bp.keep_vs_reinvent_diff : bp?.beat_mapping?.length ? bp.beat_mapping : bp?.beat_map?.length ? bp.beat_map : bp?.beats_comparison ?? [];
  const tl = getOriginalityTrafficLight(orig);
  const findings = orig ? (orig.findings?.length ? orig.findings : orig.checks ?? []) : [];
  const genreTag = txt(bp?.target_genre || wr?.target_genre || variant.target_genre);

  return (
    <div data-testid="adaptation-blueprint" className="space-y-3 border-t border-[var(--border-subtle)] pt-3 text-[13px] leading-relaxed text-[var(--text)]">
      {bp && worldLines.length > 0 && (
        <section data-testid="blueprint-world" className="space-y-1.5 rounded-xl bg-[var(--bg)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]"><Globe2 className="h-3.5 w-3.5 text-[var(--accent)]" />1. 故事换了什么天</h4>
            {genreTag && <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent)]">{genreTag}</span>}
          </div>
          <dl className="space-y-1">
            {worldLines.map(([label, val]) => (
              <div key={label} className="grid grid-cols-[96px_minmax(0,1fr)] gap-2"><dt className="text-[var(--muted)]">{label}</dt><dd className="text-[var(--text)]">{val}</dd></div>
            ))}
          </dl>
        </section>
      )}

      {bp && (rawChars.length > 0 || relWeb) && (
        <section data-testid="blueprint-characters" className="space-y-2 rounded-xl bg-[var(--bg)] p-3">
          <h4 className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]"><Users className="h-3.5 w-3.5 text-[var(--accent)]" />2. 人物为何绝不是换名</h4>
          <ul className="space-y-1.5">
            {rawChars.map((item, idx) => {
              if (typeof item === 'string') return <li key={idx} className="text-[12.5px] text-[var(--text)]">{txt(item)}</li>;
              const c = item as Record<string, unknown>;
              const head = txt(c.name || c.who || c.role || `角色 ${idx + 1}`);
              const sub = [txt(c.motivation || c.desire) && `动机：${txt(c.motivation || c.desire)}`, txt(c.flaw || c.false_belief || c.weakness) && `弱点/误判：${txt(c.flaw || c.false_belief || c.weakness)}`, txt(c.opponent_leverage || c.leverage || c.opponent) && `对手筹码：${txt(c.opponent_leverage || c.leverage || c.opponent)}`, txt(c.why_not_rename) && `重造点：${txt(c.why_not_rename)}`].filter(Boolean).join('；') || fmtAny(c);
              return (
                <li key={idx} className="border-b border-[var(--border-subtle)] pb-1.5 last:border-b-0 last:pb-0">
                  <span className="font-medium text-[var(--text)]">{head}{c.name && c.role ? `（${txt(c.role)}）` : ''}</span>
                  {sub && <p className="text-[12.5px] text-[var(--muted)]">{sub}</p>}
                </li>
              );
            })}
          </ul>
          {relWeb && <p className="text-[12.5px] text-[var(--muted)]"><span className="text-[var(--text)]">双向关系网：</span>{relWeb}</p>}
        </section>
      )}

      {bp && (hookText || rawBeats.length > 0) && (
        <section data-testid="blueprint-beats" className="space-y-2 rounded-xl bg-[var(--bg)] p-3">
          <h4 className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]"><Zap className="h-3.5 w-3.5 text-[var(--accent)]" />3. 前 3 秒钩子与逐拍反转对照</h4>
          {hookText && <p className="rounded-lg bg-[var(--surface)] px-2.5 py-1.5 text-[12.5px]"><span className="font-medium text-[var(--accent)]">新开场与反转链：</span>{hookText}</p>}
          {rawBeats.length > 0 && (
            <div className="space-y-1.5">
              {rawBeats.map((row, i) => {
                if (typeof row === 'string') return <p key={i} className="border-t border-[var(--border-subtle)] pt-1.5 text-[12.5px] text-[var(--text)]">{txt(row)}</p>;
                const b = row as Record<string, unknown>;
                const left = txt(b.kept_bone || b.source_bone || b.keep || b.beat || b.source || b.function || '沿用原拍位情绪节奏');
                const right = txt(b.new_meat || b.new_plot || b.reinvent || b.twist || b.new || b.adapted) || fmtAny(b);
                return (
                  <div key={i} className="grid grid-cols-1 gap-1.5 border-t border-[var(--border-subtle)] pt-1.5 text-[12.5px] sm:grid-cols-2">
                    <div className="min-w-0"><span className="text-[11.5px] text-[var(--muted)]">保住的节奏骨{b.role ? `（${txt(b.role)}）` : ''}</span><p className="text-[var(--text)]">{left}</p></div>
                    <div className="min-w-0"><span className="text-[11.5px] text-[var(--accent)]">换上的全新剧情肉</span><p className="text-[var(--text)]">{right}</p></div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {orig && (
        <section data-testid="likeness" className={`space-y-2 rounded-xl p-3 ${tl.level === 'red' ? 'bg-[var(--error-soft)]' : tl.level === 'yellow' ? 'bg-[var(--warning-soft)]' : 'bg-[var(--success-soft)]'}`}>
          <div data-testid="blueprint-originality" className="flex flex-wrap items-center justify-between gap-2">
            <span className={`flex items-center gap-1.5 text-[13px] font-semibold ${tl.level === 'red' ? 'text-[var(--error)]' : tl.level === 'yellow' ? 'text-[var(--warning)]' : 'text-[var(--success)]'}`}>
              {tl.level === 'red' ? <ShieldAlert className="h-4 w-4 shrink-0" /> : tl.level === 'yellow' ? <AlertTriangle className="h-4 w-4 shrink-0" /> : <ShieldCheck className="h-4 w-4 shrink-0" />}
              <span>4. 8 维防洗稿体检：{tl.label}</span>
            </span>
            {typeof orig.structural_distance_score === 'number' && <span className="metric-num text-[12px] font-medium text-[var(--text)]">结构独立度 {orig.structural_distance_score} / 5</span>}
          </div>
          {(orig.skin_swap_evidence || orig.summary) && <p className="text-[12.5px] text-[var(--text)]">{txt(orig.skin_swap_evidence || orig.summary)}</p>}
          {tl.colliding.length > 0 && (
            <ul className="space-y-1 text-[12.5px]">
              {tl.colliding.map((f) => (
                <li key={f.item}><strong className="font-medium text-[var(--text)]">{txt(f.item)}（{txt(f.level)}）：</strong>{txt(f.why)}{f.fix ? `。建议改法：${txt(f.fix)}` : ''}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {(tl.level === 'red' || tl.level === 'yellow') && onDeepRewrite && (
              <button type="button" data-testid="deep-rewrite-btn" disabled={busy} onClick={() => onDeepRewrite(tl.directives)} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium text-[var(--on-accent)] disabled:opacity-50">
                <Sparkles className="h-3.5 w-3.5" />按诊断意见推倒深改
              </button>
            )}
            {tl.level === 'yellow' && !orig.seen && onSeenOriginal && (
              <button type="button" disabled={busy} onClick={onSeenOriginal} className={PILL}><Check className="h-3.5 w-3.5" />看过了，就这样</button>
            )}
          </div>
          {findings.length > 0 && (
            <details className="pt-1">
              <summary className="cursor-pointer text-[12px] text-[var(--muted)]">查看全部 {findings.length} 项防洗稿体检明细</summary>
              <dl className="mt-2 grid grid-cols-[96px_minmax(0,1fr)] gap-y-1.5 text-[12.5px]">
                {findings.map((f) => (
                  <React.Fragment key={f.item}>
                    <dt className="text-[var(--muted)]">{txt(f.item)}</dt>
                    <dd>{txt(f.level)}，{txt(f.why)}{f.theirs && <span className="block text-[var(--muted)]">原片：{txt(f.theirs)}</span>}{f.mine && <span className="block text-[var(--muted)]">你的：{txt(f.mine)}</span>}</dd>
                  </React.Fragment>
                ))}
              </dl>
            </details>
          )}
        </section>
      )}
    </div>
  );
};

import React, { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Loader2, ShieldCheck, Sliders, Sparkles } from 'lucide-react';

import { StudioSelect, StudioSlider, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type AutoSelectModelResponse, type AutoTuneModelResponse, type ProjectRecord } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const CAPABILITY_OPTIONS = [
  { value: 'video.generate', label: '视频生成' },
  { value: 'video.i2v', label: '图生视频' },
  { value: 'video.condition', label: '运镜与动作控制' },
  { value: 'video.inpaint', label: '局部画面修补' },
  { value: 'video.replace_element', label: '换人换品换景' },
  { value: 'image.generate', label: '静态生图' },
  { value: 'image.keyframe', label: '首尾关键帧生图' },
  { value: 'image.edit', label: '图像修改' },
  { value: 'audio.tts', label: '角色配音' },
  { value: 'audio.music', label: '背景配乐' },
];
const GOAL_OPTIONS = [
  { value: 'quality', label: '画质优先（提升细节与保真）' },
  { value: 'speed', label: '提速优化（红线内精简耗时）' },
  { value: 'vram_fit', label: '显存适配（无损降峰值显存）' },
];
const PARAM_LABELS: Record<string, string> = {
  steps: '细化采样步数',
  cfg: '画面贴合强度',
  enable_vae_tiling: '显存分块省显存',
  offload_text_encoder: '文本编码器卸载',
  megapixels: '画面像素规模',
};

/** Tab 2: Transparent model/precision auto-selection & auditable tuning with quality floor (A14-05 / A20-14 / A20-15). */
export const AgentModelTuneTab: React.FC<{ projects: ProjectRecord[] }> = ({ projects }) => {
  const { setToast } = useStudioStore();
  const defaultProjectId = projects[0]?.id ?? null;

  const [selCap, setSelCap] = useState('video.generate');
  const [minQuality, setMinQuality] = useState(75);
  const [maxVramGb, setMaxVramGb] = useState('');
  const [preferSpeed, setPreferSpeed] = useState(false);
  const [selectOut, setSelectOut] = useState<AutoSelectModelResponse | null>(null);

  const [tuneCap, setTuneCap] = useState('video.generate');
  const [tuneGoal, setTuneGoal] = useState<'speed' | 'quality' | 'vram_fit'>('quality');
  const [tuneSteps, setTuneSteps] = useState(24);
  const [tuneStrength, setTuneStrength] = useState(5.5);
  const [tuneMegapixels, setTuneMegapixels] = useState('0.92');
  const [tuneReason, setTuneReason] = useState('');
  const [tuneOut, setTuneOut] = useState<AutoTuneModelResponse | null>(null);

  const selectMutation = useMutation({
    mutationFn: () => narralumeApi.autoSelectModel({
      capability: selCap,
      project_id: defaultProjectId,
      min_quality_score: minQuality,
      max_vram_gb: maxVramGb.trim() ? Number(maxVramGb) : null,
      prefer_speed: preferSpeed,
    }),
    onSuccess: (res) => { setSelectOut(res); setToast('已完成兼容模型透明打分与优选'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const tuneMutation = useMutation({
    mutationFn: () => narralumeApi.autoTuneModel({
      project_id: defaultProjectId,
      capability: tuneCap,
      goal: tuneGoal,
      reason: tuneReason.trim(),
      current_params: { steps: tuneSteps, cfg: tuneStrength, megapixels: Number(tuneMegapixels) || 0.92 },
    }),
    onSuccess: (res) => { setTuneOut(res); setToast('已完成画质红线内可审计调参'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  return (
    <div className="space-y-4">
      <div className="surface-card space-y-4 p-4">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h3 className="text-[14.5px] font-semibold text-[var(--text)]">智能优选模型与精度方案</h3>
        </div>
        <p className="text-[12px] text-[var(--muted)]">结合在线显卡显存、历史盲评台账与质量红线透明打分；不兼容方案直接拦截说明，绝不静默降质。</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StudioSelect ariaLabel="选择优选模型环节" testId="auto-select-capability" value={selCap} onValueChange={setSelCap} options={CAPABILITY_OPTIONS} className="w-full" />
          <input type="number" min={4} max={256} step={1} aria-label="显存上限模拟" value={maxVramGb} onChange={(e) => setMaxVramGb(e.target.value)} placeholder="显存上限模拟 GB（留空按在线机器实测）" className={FIELD} />
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
            <div className="flex justify-between text-[12px]"><span className="text-[var(--muted)]">最低画质得分红线</span><span className="metric-num font-semibold text-[var(--text)]">{minQuality} 分</span></div>
            <StudioSlider ariaLabel="最低画质得分红线" min={50} max={95} step={1} value={minQuality} onValueChange={setMinQuality} />
          </div>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3.5 py-2.5">
            <div><span className="block font-medium text-[var(--text)]">优先出片速度</span><span className="block text-[11.5px] text-[var(--muted)]">在满足画质红线前提下偏向更快方案</span></div>
            <StudioSwitch testId="auto-select-speed-switch" ariaLabel="优先出片速度" checked={preferSpeed} onCheckedChange={setPreferSpeed} />
          </div>
        </div>
        <div className="flex justify-end">
          <button type="button" data-testid="auto-select-run-btn" disabled={selectMutation.isPending} onClick={() => selectMutation.mutate()} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
            {selectMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}<span>计算优选模型方案</span>
          </button>
        </div>
        {selectOut && (
          <div data-testid="auto-select-result" className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3.5 text-[12.5px]">
            {selectOut.selected ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text)]">推荐方案：{sanitizeVisibleText(selectOut.selected.model)}（{sanitizeVisibleText(selectOut.selected.quant_format)}）</span>
                  <span className="metric-num rounded-md bg-[var(--success-soft)] px-2 py-0.5 font-medium text-[var(--success)]">综合得分 {selectOut.selected.score}</span>
                </div>
                <p className="metric-num text-[12px] text-[var(--muted)]">引擎：{sanitizeVisibleText(selectOut.selected.backend)}，最低显存 {selectOut.selected.min_vram_gb} GB，画质分 {selectOut.selected.score_breakdown.quality_score}，速度分 {selectOut.selected.score_breakdown.speed_score}</p>
              </>
            ) : <p className="text-[var(--warning)]">当前约束下无可用候选模型（系统已拒绝静默降质）。</p>}
            {selectOut.alternatives.length > 0 && (
              <ul className="space-y-1 border-t border-[var(--border-subtle)] pt-2 text-[12px] text-[var(--muted)]">
                {selectOut.alternatives.slice(0, 4).map((alt, i) => (
                  <li key={`${alt.model}-${i}`} className="flex justify-between gap-2">
                    <span>备选：{sanitizeVisibleText(alt.model)}（{sanitizeVisibleText(alt.quant_format)}）</span>
                    <span className="metric-num">得分 {alt.score}</span>
                  </li>
                ))}
              </ul>
            )}
            {selectOut.rejected.length > 0 && (
              <details className="border-t border-[var(--border-subtle)] pt-2 text-[12px] text-[var(--muted)]">
                <summary className="cursor-pointer">查看被拦截的不兼容方案（{selectOut.rejected.length}）</summary>
                <ul className="mt-1 space-y-1">
                  {selectOut.rejected.slice(0, 6).map((rej, i) => (
                    <li key={`${rej.model}-${i}`}>{sanitizeVisibleText(rej.model)}（{sanitizeVisibleText(rej.quant_format)}）：{sanitizeVisibleText(rej.reasons.join('；'))}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>

      <div className="surface-card space-y-4 p-4">
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h3 className="text-[14.5px] font-semibold text-[var(--text)]">画质红线内可审计调参</h3>
        </div>
        <p className="text-[12px] text-[var(--muted)]">每次调参给出前后对比与原因并落盘审计；触及最低画质红线立即阻断，绝不牺牲清晰度换速度。</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StudioSelect ariaLabel="选择调参环节" testId="auto-tune-capability" value={tuneCap} onValueChange={setTuneCap} options={CAPABILITY_OPTIONS} className="w-full" />
          <StudioSelect ariaLabel="选择调参目标" testId="auto-tune-goal" value={tuneGoal} onValueChange={(v) => setTuneGoal(v as 'speed' | 'quality' | 'vram_fit')} options={GOAL_OPTIONS} className="w-full" />
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
            <div className="flex justify-between text-[12px]"><span className="text-[var(--muted)]">当前细化步数</span><span className="metric-num font-semibold text-[var(--text)]">{tuneSteps} 步</span></div>
            <StudioSlider ariaLabel="当前细化步数" min={10} max={50} step={2} value={tuneSteps} onValueChange={setTuneSteps} />
          </div>
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
            <div className="flex justify-between text-[12px]"><span className="text-[var(--muted)]">当前画面贴合强度</span><span className="metric-num font-semibold text-[var(--text)]">{tuneStrength.toFixed(1)}</span></div>
            <StudioSlider ariaLabel="当前画面贴合强度" min={2.5} max={12} step={0.5} value={tuneStrength} onValueChange={setTuneStrength} />
          </div>
          <input type="number" step="0.05" min={0.2} max={8} aria-label="当前画面像素规模" value={tuneMegapixels} onChange={(e) => setTuneMegapixels(e.target.value)} placeholder="当前百万像素，例如 0.92" className={FIELD} />
          <input aria-label="调参说明" value={tuneReason} onChange={(e) => setTuneReason(e.target.value)} placeholder="调参原因备注（记入审计，可选）" className={FIELD} />
        </div>
        <div className="flex justify-end">
          <button type="button" data-testid="auto-tune-run-btn" disabled={tuneMutation.isPending} onClick={() => tuneMutation.mutate()} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
            {tuneMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}<span>生成可审计调参建议</span>
          </button>
        </div>
        {tuneOut && (
          <div data-testid="auto-tune-result" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3.5 text-[12.5px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--success-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--success)]"><ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /><span>画质红线保护已生效</span></span>
              {tuneOut.audit_event_id && <span className="metric-num text-[11.5px] text-[var(--muted)]">审计编号 #{tuneOut.audit_event_id}</span>}
            </div>
            {tuneOut.changes.length === 0 ? <p className="text-[var(--muted)]">当前参数已处于目标最优区间，无需改动。</p> : (
              <ul className="space-y-1.5">
                {tuneOut.changes.map((c, i) => (
                  <li key={`${c.param}-${i}`} className="rounded-lg bg-[var(--surface)] px-3 py-2">
                    <span className="font-medium text-[var(--text)]">{PARAM_LABELS[c.param] ?? sanitizeVisibleText(c.param)}：</span>
                    <span className="metric-num text-[var(--accent)]">{String(c.before)} → {String(c.after)}</span>
                    <span className="ml-2 text-[var(--muted)]">{sanitizeVisibleText(c.why)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Mic,
  RotateCcw,
  ShieldCheck,
  UserSquare2,
  Video,
  Volume2,
} from 'lucide-react';

import { ContextualActionBar } from './ContextualActionBar';
import { VisualAssetPicker, formatFriendlyAssetName, type VisualPickerAsset } from './VisualAssetPicker';
import { VoiceDictationButton } from './VoiceDictationButton';
import { formatApiError, narralumeApi } from '@/lib/api';
import { formatFriendlyJobError } from '@/lib/friendlyErrors';
import { useStudioStore } from '@/store/useStudioStore';

export interface DigitalHumanPanelProps {
  projectId: string;
  libraryAssets: VisualPickerAsset[];
  initialPortraitAssetId?: string;
  initialAudioAssetId?: string;
  onAssetsChanged?: (created?: VisualPickerAsset) => void;
}

interface PolledJobSnapshot {
  jobId: string;
  state: string;
  progress: number | null;
  waitReason: string | null;
  errorMessage: string | null;
  outputAssetId: string | null;
  previewUrl: string | null;
}

const TERMINAL_JOB_STATES = new Set(['succeeded', 'failed', 'cancelled']);

function resolveAssetUrl(asset: VisualPickerAsset): string {
  if (asset.content_url && asset.content_url.trim()) return asset.content_url.trim();
  return `/api/v1/assets/${encodeURIComponent(asset.id)}/content`;
}

function extractFirstOutputAssetId(job: Record<string, unknown>): string | null {
  if (Array.isArray(job.outputs) && job.outputs.length > 0) {
    const first = job.outputs[0];
    if (typeof first === 'string' && first.trim()) return first.trim();
    if (first && typeof first === 'object') {
      const obj = first as Record<string, unknown>;
      const aid = obj.asset_id ?? obj.id;
      if (typeof aid === 'string' && aid.trim()) return aid.trim();
    }
  }
  if (typeof job.output_asset_id === 'string' && job.output_asset_id.trim()) {
    return job.output_asset_id.trim();
  }
  return null;
}

function extractReadableError(job: Record<string, unknown>): string {
  const candidates: string[] = [];
  if (typeof job.error === 'string' && job.error.trim()) candidates.push(job.error.trim());
  if (typeof job.wait_reason === 'string' && job.wait_reason.trim()) candidates.push(job.wait_reason.trim());
  if (Array.isArray(job.events)) {
    for (let i = job.events.length - 1; i >= 0; i -= 1) {
      const ev = job.events[i] as Record<string, unknown> | null;
      if (!ev || typeof ev !== 'object') continue;
      for (const k of ['error', 'message', 'reason', 'detail']) {
        const v = ev[k];
        if (typeof v === 'string' && v.trim()) candidates.push(v.trim());
      }
    }
  }
  const raw = candidates[0] || '';
  return formatFriendlyJobError(raw, '数字人口播任务暂未完成，请检查模型文件与算力机状态后重试').replace(
    /^\s*WAITING_[A-Z_]+\s*[:：]\s*/i,
    '',
  );
}

function sanitizeWaitReason(raw: string): string {
  return formatFriendlyJobError(raw, '正在等待算力机就绪').replace(/^\s*WAITING_[A-Z_]+\s*[:：]\s*/i, '');
}

function formatStateZh(state: string, progress: number | null): string {
  switch (state) {
    case 'queued':
      return '排队中';
    case 'leased':
      return '已派发算力';
    case 'running':
      return typeof progress === 'number' && progress > 0 ? `生成中 · ${Math.round(progress * 100)}%` : '生成中…';
    case 'WAITING_DEVICE':
      return '等待算力机';
    case 'WAITING_DEPENDENCY':
      return '等待配音完成';
    case 'succeeded':
      return '已完成';
    case 'failed':
      return '执行失败';
    case 'cancelled':
      return '已取消';
    default:
      return '处理中';
  }
}

async function fetchJobStatus(jobId: string): Promise<Record<string, unknown> | null> {
  const resp = await fetch(`/api/v1/jobs/${encodeURIComponent(jobId)}`, {
    credentials: 'same-origin',
    headers: { 'X-Narralume-Csrf': '1' },
  });
  if (!resp.ok) return null;
  return (await resp.json()) as Record<string, unknown>;
}

/**
 * Novice-friendly Digital Human Talking-Head Panel with mandatory Portrait & Voice Consent Gate (补21).
 */
export const DigitalHumanPanel: React.FC<DigitalHumanPanelProps> = ({
  projectId,
  libraryAssets,
  initialPortraitAssetId = '',
  initialAudioAssetId = '',
  onAssetsChanged,
}) => {
  const { backendOnline, setToast } = useStudioStore();
  const [portraitAssetId, setPortraitAssetId] = useState(initialPortraitAssetId);
  const [driveMode, setDriveMode] = useState<'script' | 'audio'>('script');
  const [scriptText, setScriptText] = useState('');
  const [language, setLanguage] = useState('zh-CN');
  const [speaker, setSpeaker] = useState('Vivian');
  const [audioAssetId, setAudioAssetId] = useState(initialAudioAssetId);

  // Mandatory Authorization Consent Gate (补21)
  const [consentChecked, setConsentChecked] = useState(false);
  const [consentHolder, setConsentHolder] = useState('');
  const [consentNote, setConsentNote] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [consentRecorded, setConsentRecorded] = useState(false);
  const [ttsJob, setTtsJob] = useState<PolledJobSnapshot | null>(null);
  const [videoJob, setVideoJob] = useState<PolledJobSnapshot | null>(null);

  const imageAssets = useMemo(
    () => libraryAssets.filter((a) => String(a.mime || '').startsWith('image/')),
    [libraryAssets],
  );
  const audioAssets = useMemo(
    () => libraryAssets.filter((a) => String(a.mime || '').startsWith('audio/')),
    [libraryAssets],
  );

  useEffect(() => {
    if (initialPortraitAssetId && !portraitAssetId) setPortraitAssetId(initialPortraitAssetId);
  }, [initialPortraitAssetId, portraitAssetId]);

  useEffect(() => {
    if (initialAudioAssetId && !audioAssetId) setAudioAssetId(initialAudioAssetId);
  }, [initialAudioAssetId, audioAssetId]);

  const selectedPortrait = useMemo(
    () => imageAssets.find((a) => a.id === portraitAssetId) || null,
    [imageAssets, portraitAssetId],
  );
  const selectedAudio = useMemo(
    () => audioAssets.find((a) => a.id === audioAssetId) || null,
    [audioAssets, audioAssetId],
  );

  const missingReasons = useMemo(() => {
    const reasons: string[] = [];
    if (!backendOnline) reasons.push('主控端未连接');
    if (!portraitAssetId) reasons.push('选择或上传 1 张正面人像照片');
    if (driveMode === 'script' && !scriptText.trim()) reasons.push('输入口播文案');
    if (driveMode === 'audio' && !audioAssetId) reasons.push('选择或上传驱动音频');
    if (!consentChecked) reasons.push('勾选肖像与声线本人合法授权确认');
    if (!consentHolder.trim()) reasons.push('填写授权主体 / 备案编号');
    return reasons;
  }, [backendOnline, portraitAssetId, driveMode, scriptText, audioAssetId, consentChecked, consentHolder]);

  // Real polling for both optional tts_job_id and primary talking-head job_id
  const needsPolling = Boolean(
    backendOnline &&
      ((ttsJob && !TERMINAL_JOB_STATES.has(ttsJob.state)) ||
        (videoJob && !TERMINAL_JOB_STATES.has(videoJob.state))),
  );

  useEffect(() => {
    if (!needsPolling) return;
    let cancelled = false;

    const pollOnce = async () => {
      if (ttsJob && !TERMINAL_JOB_STATES.has(ttsJob.state)) {
        try {
          const data = await fetchJobStatus(ttsJob.jobId);
          if (data && !cancelled) {
            const nextState = String(data.state || ttsJob.state);
            const outId = nextState === 'succeeded' ? extractFirstOutputAssetId(data) : ttsJob.outputAssetId;
            setTtsJob((prev) =>
              prev
                ? {
                    ...prev,
                    state: nextState,
                    progress: typeof data.progress === 'number' ? data.progress : prev.progress,
                    waitReason:
                      typeof data.wait_reason === 'string' && data.wait_reason.trim()
                        ? sanitizeWaitReason(data.wait_reason.trim())
                        : null,
                    errorMessage: nextState === 'failed' ? extractReadableError(data) : null,
                    outputAssetId: outId,
                    previewUrl: outId ? `/api/v1/assets/${encodeURIComponent(outId)}/content` : prev.previewUrl,
                  }
                : null,
            );
          }
        } catch {
          // retry next tick
        }
      }

      if (videoJob && !TERMINAL_JOB_STATES.has(videoJob.state)) {
        try {
          const data = await fetchJobStatus(videoJob.jobId);
          if (data && !cancelled) {
            const nextState = String(data.state || videoJob.state);
            const outId = nextState === 'succeeded' ? extractFirstOutputAssetId(data) : videoJob.outputAssetId;
            const newlySucceeded = nextState === 'succeeded' && videoJob.state !== 'succeeded';
            setVideoJob((prev) =>
              prev
                ? {
                    ...prev,
                    state: nextState,
                    progress: typeof data.progress === 'number' ? data.progress : prev.progress,
                    waitReason:
                      typeof data.wait_reason === 'string' && data.wait_reason.trim()
                        ? sanitizeWaitReason(data.wait_reason.trim())
                        : null,
                    errorMessage: nextState === 'failed' ? extractReadableError(data) : null,
                    outputAssetId: outId,
                    previewUrl: outId ? `/api/v1/assets/${encodeURIComponent(outId)}/content` : prev.previewUrl,
                  }
                : null,
            );
            if (newlySucceeded) {
              onAssetsChanged?.();
              setToast('数字人口播视频生成完成，可直接播放或加入时间线', 'success');
            }
          }
        } catch {
          // retry next tick
        }
      }
    };

    const initTimer = window.setTimeout(() => void pollOnce(), 700);
    const interval = window.setInterval(() => void pollOnce(), 2400);
    return () => {
      cancelled = true;
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
    };
  }, [needsPolling, ttsJob, videoJob, onAssetsChanged, setToast]);

  const handleSubmit = async () => {
    setInlineError(null);
    if (missingReasons.length > 0) {
      const msg = `请先完成以下必填项：${missingReasons.join('、')}`;
      setInlineError(msg);
      setToast(msg, 'warning');
      return;
    }

    setSubmitting(true);
    try {
      const res = await narralumeApi.createDigitalHumanTalkingHead(projectId, {
        portrait_asset_id: portraitAssetId,
        audio_asset_id: driveMode === 'audio' ? audioAssetId : undefined,
        script_text: driveMode === 'script' ? scriptText.trim() : undefined,
        speaker: driveMode === 'script' ? speaker : undefined,
        language: driveMode === 'script' ? language : undefined,
        portrait_voice_authorized: consentChecked,
        consent_holder: consentHolder.trim(),
        consent_note: consentNote.trim() || undefined,
      });

      const rawRes = res as unknown as Record<string, unknown>;
      const initialTtsState =
        typeof rawRes.tts_state === 'string' && rawRes.tts_state
          ? rawRes.tts_state
          : typeof rawRes.tts_job_state === 'string' && rawRes.tts_job_state
            ? rawRes.tts_job_state
            : 'queued';
      setConsentRecorded(Boolean(res.consent_recorded || rawRes.consent_record));
      setTtsJob(
        res.tts_job_id
          ? {
              jobId: res.tts_job_id,
              state: initialTtsState,
              progress: 0,
              waitReason: null,
              errorMessage: null,
              outputAssetId: null,
              previewUrl: null,
            }
          : null,
      );
      setVideoJob({
        jobId: res.job_id,
        state: res.state || 'queued',
        progress: 0,
        waitReason:
          res.state === 'WAITING_DEPENDENCY'
            ? '等待前置口播语音合成完成后自动驱动数字人口型'
            : res.state === 'WAITING_DEVICE'
              ? '等待本地显卡算力机上线认领数字人口播任务'
              : null,
        errorMessage: null,
        outputAssetId: null,
        previewUrl: null,
      });
      setToast(
        res.tts_job_id
          ? '已提交数字人口播任务（含自动配音合成与口型驱动），正在追踪进度'
          : '已提交数字人口播视频生成任务，正在实时同步进度',
        'success',
      );
    } catch (err) {
      const msg = `提交数字人口播失败：${formatFriendlyJobError(formatApiError(err))}`;
      setInlineError(msg);
      setToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryJob = async (target: 'tts' | 'video') => {
    const job = target === 'tts' ? ttsJob : videoJob;
    if (!job?.jobId || !backendOnline) return;
    setInlineError(null);
    try {
      await narralumeApi.retryJob(job.jobId);
      const resetPatch = { state: 'queued', progress: 0, errorMessage: null, waitReason: null };
      if (target === 'tts') {
        setTtsJob((prev) => (prev ? { ...prev, ...resetPatch } : null));
      } else {
        setVideoJob((prev) => (prev ? { ...prev, ...resetPatch } : null));
      }
      setToast('已重新排队执行该任务', 'success');
    } catch (err) {
      const msg = `重试任务失败：${formatFriendlyJobError(formatApiError(err))}`;
      setInlineError(msg);
      setToast(msg, 'error');
    }
  };

  return (
    <div data-testid="digital-human-panel" className="space-y-4">
      {/* Intro Header */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <UserSquare2 className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-[13.5px] font-semibold text-[var(--text)]">数字人口播（单张照片 + 语音对口型）</h3>
          </div>
          <span className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
            合规授权校验 · 自动配音 / 音频驱动
          </span>
        </div>
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--muted)]">
          选择 1 张正面清晰人像照片，输入口播文案自动配音或直接上传已有音频，即可生成自然口型同步的数字人口播视频。提交前必须完成肖像与声线合法授权登记。
        </p>
      </div>

      {inlineError && (
        <div
          role="alert"
          data-testid="digital-human-error"
          className="flex items-start justify-between gap-2 rounded-xl border border-[var(--error)]/55 bg-[var(--error)]/10 px-3.5 py-2.5 text-[12px] text-[var(--error)]"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{inlineError}</span>
          </div>
          <button type="button" onClick={() => setInlineError(null)} className="shrink-0 text-[11px] underline">
            关闭
          </button>
        </div>
      )}

      {/* Step 1: Portrait Picker */}
      <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-[var(--text)]">1. 选择或上传 1 张人物正面照片</span>
          {selectedPortrait && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] text-[var(--text)]">
              <CheckCircle2 className="h-3 w-3 text-[var(--success)]" />
              <span>已选人像：{formatFriendlyAssetName(selectedPortrait)}</span>
            </span>
          )}
        </div>
        <VisualAssetPicker
          assets={imageAssets}
          selectedIds={portraitAssetId ? [portraitAssetId] : []}
          onChange={(ids) => setPortraitAssetId(ids[0] || '')}
          mode="single"
          filterMime="image/"
          compact
          maxItems={10}
          projectId={projectId}
          allowUpload
          uploadLabel="上传人像照片"
          emptyHint="建议上传光线均匀、五官清晰、正对镜头的单人照片"
          onUploaded={(created) => {
            onAssetsChanged?.(created);
            setPortraitAssetId(created.id);
          }}
        />
      </div>

      {/* Step 2: Script vs Driving Audio */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-[var(--text)]">2. 选择口型驱动方式</span>
          <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-0.5 text-[11.5px]">
            <button
              type="button"
              data-testid="digital-human-mode-script"
              onClick={() => setDriveMode('script')}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 font-medium transition ${
                driveMode === 'script'
                  ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>输入口播文案（自动配音驱动）</span>
            </button>
            <button
              type="button"
              data-testid="digital-human-mode-audio"
              onClick={() => setDriveMode('audio')}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 font-medium transition ${
                driveMode === 'audio'
                  ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <Mic className="h-3.5 w-3.5" />
              <span>选择已有音频驱动</span>
            </button>
          </div>
        </div>

        {driveMode === 'script' ? (
          <div className="space-y-2.5">
            <div className="relative">
              <textarea
                rows={3}
                data-testid="digital-human-script-input"
                value={scriptText}
                onChange={(e) => setScriptText(e.target.value)}
                placeholder="输入需要数字人口播朗读的文案（例如：大家好，欢迎来到今天的分享，接下来用 30 秒带大家看清核心亮点……）"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 pr-11 text-[12.5px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)]"
              />
              <div className="absolute bottom-2.5 right-2.5">
                <VoiceDictationButton
                  value={scriptText}
                  onChange={setScriptText}
                  variant="icon"
                  tone="surface"
                  testId="digital-human-voice-dictation-btn"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-[var(--muted)]">口播语种</span>
                <select
                  data-testid="digital-human-language-select"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                >
                  <option value="zh-CN">中文普通话</option>
                  <option value="en-US">美式英语 (English)</option>
                  <option value="ja-JP">日语 (日本語)</option>
                  <option value="ko-KR">韩语 (한국어)</option>
                  <option value="es-ES">西班牙语 (Español)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-[var(--muted)]">配音播报声线</span>
                <select
                  data-testid="digital-human-speaker-select"
                  value={speaker}
                  onChange={(e) => setSpeaker(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                >
                  <option value="Vivian">自然播音女声（默认推荐）</option>
                  <option value="Serena">温和亲切女声（品牌解说）</option>
                  <option value="Uncle_Fu">沉稳厚重男声（深度讲述）</option>
                  <option value="Dylan">清朗活力男声（知识科普）</option>
                  <option value="Eric">专业新闻口播男声</option>
                  <option value="Ryan">国际叙事男声</option>
                  <option value="Aiden">轻快创意男声</option>
                </select>
              </label>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <VisualAssetPicker
              assets={audioAssets}
              selectedIds={audioAssetId ? [audioAssetId] : []}
              onChange={(ids) => setAudioAssetId(ids[0] || '')}
              mode="single"
              filterMime="audio/"
              compact
              maxItems={8}
              projectId={projectId}
              allowUpload
              uploadLabel="上传口播音频"
              emptyHint="上传清晰的 WAV / MP3 人声干声文件，数字人将严格贴合音频口型"
              onUploaded={(created) => {
                onAssetsChanged?.(created);
                setAudioAssetId(created.id);
              }}
            />
            {selectedAudio && (
              <div className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2">
                <span className="shrink-0 text-[11.5px] font-medium text-[var(--text)]">
                  试听驱动音频：{formatFriendlyAssetName(selectedAudio)}
                </span>
                <audio controls src={resolveAssetUrl(selectedAudio)} className="h-8 flex-1" />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Step 3: Mandatory Portrait & Voice Authorization Consent Box (补21) */}
      <div
        data-testid="digital-human-consent-box"
        className={`space-y-3 rounded-xl border p-3.5 transition ${
          consentChecked && consentHolder.trim()
            ? 'border-[var(--success)]/55 bg-[var(--success)]/6'
            : 'border-[var(--border)] bg-[var(--surface-raised)]/75'
        }`}
      >
        <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text)]">
          <ShieldCheck
            className={`h-4 w-4 ${consentChecked && consentHolder.trim() ? 'text-[var(--success)]' : 'text-[var(--accent)]'}`}
          />
          <span>3. 人物肖像与声线合法授权登记（必填门禁）</span>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 text-[12px] leading-relaxed text-[var(--text)]">
          <input
            type="checkbox"
            data-testid="digital-human-consent-checkbox"
            checked={consentChecked}
            onChange={(e) => setConsentChecked(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          />
          <span>我确认已获得上述人物肖像与克隆/使用声线的合法本人授权</span>
        </label>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--muted)]">
              授权主体 / 备案编号 <span className="text-[var(--error)]">*</span>
            </span>
            <input
              type="text"
              data-testid="digital-human-consent-holder"
              value={consentHolder}
              onChange={(e) => setConsentHolder(e.target.value)}
              placeholder="授权主体 / 备案编号（必填，如：自有出镜人 / 合同编号）"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--muted)]">授权用途备注（选填）</span>
            <input
              type="text"
              data-testid="digital-human-consent-note"
              value={consentNote}
              onChange={(e) => setConsentNote(e.target.value)}
              placeholder="选填：如品牌自播、教学课程、授权有效期等"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] pt-2.5">
          <span className="text-[11px] text-[var(--muted)]">
            {missingReasons.length > 0
              ? `待完善：${missingReasons[0]}${missingReasons.length > 1 ? ` 等 ${missingReasons.length} 项` : ''}`
              : '授权信息与输入素材已完备，可立即提交生成'}
          </span>
          <button
            type="button"
            data-testid="digital-human-submit-btn"
            disabled={submitting || missingReasons.length > 0}
            title={
              missingReasons.length > 0
                ? `提交前请先完成：${missingReasons.join('；')}`
                : '提交数字人口播视频生成任务'
            }
            onClick={() => void handleSubmit()}
            className="btn-iris inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-5 py-2 text-[12.5px] font-medium disabled:opacity-45"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Video className="h-3.5 w-3.5" />}
            <span>{submitting ? '正在提交…' : '生成数字人口播视频'}</span>
          </button>
        </div>
      </div>

      {/* Real Job Progress & Playable Video Result */}
      {(ttsJob || videoJob) && (
        <div
          data-testid="digital-human-job-status"
          className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[var(--text)]">数字人口播实时生成进度</span>
            {consentRecorded && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--success)]/45 bg-[var(--success)]/10 px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--success)]">
                <ShieldCheck className="h-3 w-3" />
                <span>肖像与声线授权已审计入库</span>
              </span>
            )}
          </div>

          {ttsJob && (
            <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--text)]">阶段 1 · 口播语音自动合成</span>
                <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                  {formatStateZh(ttsJob.state, ttsJob.progress)}
                </span>
              </div>
              {ttsJob.state === 'WAITING_DEVICE' ? (
                <div
                  data-testid="digital-human-tts-waiting-guide"
                  className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--muted)]"
                >
                  <p>
                    自动口播配音需要<strong className="text-[var(--text)]">辅助语音算力节点</strong>在线才能合成。如果您已有录好的人声干声（WAV / MP3），可直接切换为「选择已有音频驱动」上传干声，立即由本地主力显卡直接生成口播视频，无需等待。
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDriveMode('audio');
                        setToast('已切换为「选择已有音频驱动」，上传或选择干声后即可由主力显卡立即出片', 'info');
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      <Mic className="h-3 w-3 text-[var(--accent)]" />
                      <span>切换「选择已有音频驱动」立即出片</span>
                    </button>
                  </div>
                </div>
              ) : (
                ttsJob.waitReason &&
                ttsJob.state !== 'succeeded' &&
                ttsJob.state !== 'failed' && <div className="text-[11px] text-[var(--muted)]">{ttsJob.waitReason}</div>
              )}
              {ttsJob.state === 'failed' && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--error)]">
                  <span>{ttsJob.errorMessage}</span>
                  <button
                    type="button"
                    onClick={() => void handleRetryJob('tts')}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--error)]/45 px-2.5 py-0.5 text-[10.5px] font-medium"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>重试配音</span>
                  </button>
                </div>
              )}
              {ttsJob.state === 'succeeded' && ttsJob.previewUrl && (
                <audio controls src={ttsJob.previewUrl} className="h-8 w-full" />
              )}
            </div>
          )}

          {videoJob && (
            <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--text)]">
                  {ttsJob ? '阶段 2 · 数字人口型视频合成' : '数字人口型视频合成'}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">
                  {videoJob.state === 'succeeded' ? (
                    <CheckCircle2 className="h-3 w-3 text-[var(--success)]" />
                  ) : videoJob.state === 'failed' ? (
                    <AlertCircle className="h-3 w-3 text-[var(--error)]" />
                  ) : (
                    <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                  )}
                  <span>{formatStateZh(videoJob.state, videoJob.progress)}</span>
                </span>
              </div>

              {!TERMINAL_JOB_STATES.has(videoJob.state) && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                    style={{
                      width: `${
                        typeof videoJob.progress === 'number' && videoJob.progress > 0
                          ? Math.min(100, Math.round(videoJob.progress * 100))
                          : 15
                      }%`,
                    }}
                  />
                </div>
              )}

              {videoJob.waitReason && videoJob.state !== 'succeeded' && videoJob.state !== 'failed' && (
                <div className="text-[11px] text-[var(--muted)]">{videoJob.waitReason}</div>
              )}

              {videoJob.state === 'failed' && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--error)]">
                  <span>{videoJob.errorMessage}</span>
                  <button
                    type="button"
                    onClick={() => void handleRetryJob('video')}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--error)]/45 bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>重试生成</span>
                  </button>
                </div>
              )}

              {videoJob.state === 'succeeded' && videoJob.previewUrl && (
                <div className="space-y-2 pt-1">
                  <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-black">
                    <video
                      controls
                      playsInline
                      src={videoJob.previewUrl}
                      data-testid="digital-human-result-video"
                      className="max-h-[300px] w-full object-contain"
                    />
                  </div>
                  {videoJob.outputAssetId && (
                    <ContextualActionBar
                      objectType="video"
                      projectId={projectId}
                      assetId={videoJob.outputAssetId}
                      previewUrl={videoJob.previewUrl}
                      label="数字人口播成片"
                      compact
                    />
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

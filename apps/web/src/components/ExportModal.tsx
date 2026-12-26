import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileText,
  Film,
  FolderArchive,
  Globe2,
  Info,
  Layers,
  Music,
  SlidersHorizontal,
  Smartphone,
  X,
} from 'lucide-react';

import { ContextualActionBar } from '@/components/ContextualActionBar';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { ProjectRecord } from '@/lib/types';

export type ExportFormatId =
  | 'mp4_1080p'
  | 'mp4_4k'
  | 'mp4_9x16'
  | 'mov_1080p'
  | 'webm_alpha'
  | 'audio_wav'
  | 'otio'
  | 'jianying'
  | 'mlt'
  | 'srt'
  | 'vtt'
  | 'batch_all';

interface ExportFormatOption {
  id: ExportFormatId;
  title: string;
  desc: string;
  badge: string;
  icon: React.ReactNode;
}

const PRIMARY_EXPORT_FORMATS: ExportFormatOption[] = [
  {
    id: 'mp4_1080p',
    title: '横屏高清成片 (MP4 1080p)',
    desc: '标准横屏高清视频，自动合流多轨画面、配音与背景音乐，适合主流视频平台与大屏播放',
    badge: '常用推荐',
    icon: <Film className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'mp4_4k',
    title: '横屏 4K 超清影院版 (MP4 4K)',
    desc: '超清高画质成片，保留细腻画面纹理与层次，适合影院展映、商业宣传片与大屏演示',
    badge: '4K 超清',
    icon: <Film className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'mp4_9x16',
    title: '9:16 竖屏短剧 (抖音/快手/Reels)',
    desc: '竖屏短剧与短视频专版，自动保留人物居中安全构图，导出即可直发移动端平台',
    badge: '竖屏短剧',
    icon: <Smartphone className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'srt',
    title: '双语外挂字幕 (.srt)',
    desc: '按当前时间线主副字幕轨精确时间码导出标准外挂字幕，可直接上传各大视频平台',
    badge: '即刻下载',
    icon: <FileText className="h-4 w-4 text-[var(--success)]" />,
  },
  {
    id: 'otio',
    title: '专业剪辑工程 (.otio)',
    desc: '无损保留全部轨道、切点与转场结构，方便导入主流专业剪辑软件继续二次精修',
    badge: '后期二剪',
    icon: <FileCode2 className="h-4 w-4 text-[var(--success)]" />,
  },
  {
    id: 'jianying',
    title: '剪映专业版草稿 (.zip)',
    desc: '一键打包剪映专业版草稿目录（保留多轨视频、配音、字幕与兼容清单），解压即可用剪映继续精修',
    badge: '剪映直开',
    icon: <FolderArchive className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'batch_all',
    title: '全规格一键打包交付',
    desc: '按规范命名一次输出横屏成片、竖屏成片、外挂字幕与专业剪辑工程',
    badge: '一次全出',
    icon: <Layers className="h-4 w-4 text-[var(--accent)]" />,
  },
];

const PRO_EXPORT_FORMATS: ExportFormatOption[] = [
  {
    id: 'webm_alpha',
    title: '网页轻享版 (.webm)',
    desc: '文件体积更轻巧、加载更快，适合网页嵌入、社群快速分享与客户在线审片',
    badge: '轻量快传',
    icon: <Globe2 className="h-3.5 w-3.5 text-[var(--accent)]" />,
  },
  {
    id: 'mov_1080p',
    title: 'MOV 后期母版 (.mov)',
    desc: '高码率 QuickTime 容器 + 48kHz 音频，适合达芬奇 / Premiere 二次调色',
    badge: '调色母版',
    icon: <Film className="h-3.5 w-3.5 text-[var(--accent)]" />,
  },
  {
    id: 'audio_wav',
    title: '48kHz 纯音频母版 (.wav)',
    desc: '独立导出混音后广播级立体声音频母版，适合播客与二次混音',
    badge: '纯音频',
    icon: <Music className="h-3.5 w-3.5 text-[var(--accent)]" />,
  },
  {
    id: 'mlt',
    title: 'Shotcut 多轨工程 (.mlt)',
    desc: '保留多视频 / 多音轨、转场与淡入淡出的标准专业工程文件',
    badge: '即刻下载',
    icon: <FileCode2 className="h-3.5 w-3.5 text-[var(--success)]" />,
  },
  {
    id: 'vtt',
    title: 'WebVTT 网页字幕 (.vtt)',
    desc: '适配网页播放器与海外流媒体平台的标准字幕轨文件',
    badge: '即刻下载',
    icon: <FileText className="h-3.5 w-3.5 text-[var(--success)]" />,
  },
];

const ALL_EXPORT_FORMATS: ExportFormatOption[] = [...PRIMARY_EXPORT_FORMATS, ...PRO_EXPORT_FORMATS];
const PRO_FORMAT_ID_SET = new Set<ExportFormatId>(PRO_EXPORT_FORMATS.map((f) => f.id));

function triggerBrowserDownload(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildFallbackSubtitles(project: ProjectRecord, fmt: 'srt' | 'vtt' = 'srt'): string {
  const fpsObj = project.timeline_data?.fps;
  const fps =
    fpsObj && typeof fpsObj.num === 'number' && fpsObj.num > 0
      ? fpsObj.num / Math.max(1, Number(fpsObj.den || 1))
      : 24;
  const tracks = project.timeline_data?.tracks ?? [];
  const subTracks = tracks.filter(
    (t) => !t.muted && (t.kind === 'subtitle' || t.id === 'T1' || t.id === 'T2'),
  );
  const primaryTrack = subTracks.find((t) => t.id === 'T1') || subTracks[0];
  const secondaryTracks = subTracks.filter((t) => t !== primaryTrack);
  const t2Clips = secondaryTracks.flatMap((t) => t.clips ?? []);

  type CueItem = { start: number; end: number; lines: string[] };
  const consumedT2 = new Set<string>();
  const cues: CueItem[] = [];

  for (const c of primaryTrack?.clips ?? []) {
    const primaryText = String(c.text || c.label || '').trim();
    const start = Math.max(0, Number(c.timeline_start_frame || 0));
    const end = start + Math.max(1, Number(c.timeline_duration_frames || Math.round(fps * 3)));
    const lines = primaryText ? [primaryText] : [];

    for (const sec of t2Clips) {
      if (consumedT2.has(sec.id)) continue;
      const sStart = Math.max(0, Number(sec.timeline_start_frame || 0));
      const sEnd = sStart + Math.max(1, Number(sec.timeline_duration_frames || Math.round(fps * 3)));
      const overlaps = sStart < end && sEnd > start;
      if (overlaps) {
        const secText = String(sec.text || sec.label || '').trim();
        if (secText && !lines.includes(secText)) lines.push(secText);
        consumedT2.add(sec.id);
      }
    }
    if (lines.length > 0) cues.push({ start, end, lines });
  }

  for (const sec of t2Clips) {
    if (consumedT2.has(sec.id)) continue;
    const secText = String(sec.text || sec.label || '').trim();
    if (!secText) continue;
    const sStart = Math.max(0, Number(sec.timeline_start_frame || 0));
    const sEnd = sStart + Math.max(1, Number(sec.timeline_duration_frames || Math.round(fps * 3)));
    cues.push({ start: sStart, end: sEnd, lines: [secText] });
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);

  const sep = fmt === 'vtt' ? '.' : ',';
  const toTs = (f: number) => {
    const ms = Math.max(0, Math.round((f / fps) * 1000));
    const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
    const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0');
    const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
    const rem = String(ms % 1000).padStart(3, '0');
    return `${h}:${m}:${s}${sep}${rem}`;
  };
  if (cues.length === 0) {
    return fmt === 'vtt'
      ? `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${project.title}\n`
      : `1\n00:00:00,000 --> 00:00:05,000\n${project.title}\n`;
  }
  const body = cues
    .map((c, i) =>
      fmt === 'vtt'
        ? `${toTs(c.start)} --> ${toTs(c.end)}\n${c.lines.join('\n')}\n`
        : `${i + 1}\n${toTs(c.start)} --> ${toTs(c.end)}\n${c.lines.join('\n')}\n`,
    )
    .join('\n');
  return fmt === 'vtt' ? `WEBVTT\n\n${body}` : body;
}

function buildFallbackSrt(project: ProjectRecord): string {
  return buildFallbackSubtitles(project, 'srt');
}

function sanitizeCompatibilityText(raw: string): string {
  return String(raw || '')
    .replace(/GuanYixuan\/pyJianYingDraft|pyJianYingDraft/gi, '剪映专业版标准草稿引擎')
    .replace(/ComfyUI\s*实时生成节点参数/gi, 'AI 实时生成流程参数')
    .replace(/ComfyUI/gi, 'AI 生成引擎')
    .replace(/OpenReel\s*\/\s*MLT\s*自定义复杂滤镜链/gi, '高级自定义画面滤镜链')
    .replace(/OpenReel\s*\/\s*MLT|OpenReel|MLT/gi, '叙光专业剪辑引擎')
    .trim();
}

export const ExportModal: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: ProjectRecord;
  defaultFormat?: ExportFormatId;
}> = ({ open, onOpenChange, project, defaultFormat = 'mp4_1080p' }) => {
  const { backendOnline, setToast } = useStudioStore();
  const resolvedDefaultFormat: ExportFormatId =
    defaultFormat === 'mp4_1080p' && String(project.settings?.aspect || '') === '9:16'
      ? 'mp4_9x16'
      : defaultFormat;
  const [format, setFormat] = useState<ExportFormatId>(resolvedDefaultFormat);
  const [colorSpace, setColorSpace] = useState('Rec.709');
  const [loudness, setLoudness] = useState(String(project.timeline_data?.audio_config?.loudness_lufs ?? '-14'));
  const [burnSubtitles, setBurnSubtitles] = useState(false);
  const [executionMode, setExecutionMode] = useState<'auto' | 'local' | 'worker'>('auto');
  const [showProParams, setShowProParams] = useState(PRO_FORMAT_ID_SET.has(defaultFormat));
  const [busy, setBusy] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [pollingJobId, setPollingJobId] = useState<string | null>(null);
  const pollingFilenameRef = useRef<string>('');
  const resultRef = useRef<HTMLDivElement | null>(null);
  const [lastResult, setLastResult] = useState<{
    filename?: string;
    content?: string;
    dlUrl?: string;
    mime?: string;
    degraded?: boolean;
    degradedNote?: string;
    deliverables?: Array<{ format?: string; preset?: string; filename?: string; download_url?: string; status?: string; degraded?: boolean }>;
    jianyingReport?: {
      tracks_exported: Record<string, number> | string[];
      clips_exported?: number;
      subtitles_exported?: number;
      compatibility_report: {
        library?: string;
        library_version?: string;
        tested_jianying_versions?: string[];
        supported_items?: string[];
        unsupported_effects_list?: string[];
        clips_exported?: number;
        subtitles_exported?: number;
        [key: string]: unknown;
      };
    };
    summary: string;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setFormat(resolvedDefaultFormat);
      setShowProParams(PRO_FORMAT_ID_SET.has(resolvedDefaultFormat));
      setLastResult(null);
      setInlineError(null);
      setPollingJobId(null);
    } else {
      setPollingJobId(null);
    }
  }, [open, resolvedDefaultFormat]);

  useEffect(() => {
    if (!open || !pollingJobId || !backendOnline) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const resp = await fetch(`/api/v1/jobs/${encodeURIComponent(pollingJobId)}`, {
          credentials: 'same-origin',
          headers: { 'X-Narralume-Csrf': '1' },
        });
        if (!resp.ok || cancelled) return;
        const job = (await resp.json()) as Record<string, unknown>;
        const state = String(job.state || '').toLowerCase();
        const pct = typeof job.progress === 'number' ? Math.round(job.progress * 100) : null;
        if (state === 'succeeded') {
          setPollingJobId(null);
          const outputs = Array.isArray(job.outputs) ? job.outputs : [];
          const firstOut = outputs[0];
          const outAssetId =
            typeof firstOut === 'string'
              ? firstOut
              : firstOut && typeof firstOut === 'object'
                ? String((firstOut as Record<string, unknown>).asset_id || (firstOut as Record<string, unknown>).id || '')
                : typeof job.output_asset_id === 'string'
                  ? job.output_asset_id
                  : '';
          const dlUrl =
            (typeof job.download_url === 'string' && job.download_url) ||
            (outAssetId ? `/api/v1/assets/${encodeURIComponent(outAssetId)}/content` : undefined);
          const dlName = pollingFilenameRef.current || `${project.id}.mp4`;
          const isDegraded =
            job.degraded === true ||
            String(job.status || '').toUpperCase() === 'DEGRADED_PREVIEW' ||
            (job.params && typeof job.params === 'object' && (job.params as Record<string, unknown>).degraded === true);
          if (dlUrl) {
            const a = document.createElement('a');
            a.href = dlUrl;
            a.download = dlName;
            document.body.appendChild(a);
            a.click();
            a.remove();
          }
          const summary = isDegraded
            ? `渲染节点已完成导出（降级预览模式，部分片段未完整合成）：${dlName}`
            : `渲染节点已完成导出并开始下载：${dlName}`;
          setLastResult({
            filename: dlName,
            dlUrl,
            degraded: Boolean(isDegraded),
            degradedNote: isDegraded ? '当前导出结果处于降级预览状态，建议补齐缺失素材或检查渲染环境后重新导出正式母版。' : undefined,
            summary,
          });
          setToast(summary, isDegraded ? 'warning' : 'success');
        } else if (state === 'failed' || state === 'cancelled') {
          setPollingJobId(null);
          const reason = typeof job.wait_reason === 'string' && job.wait_reason ? job.wait_reason : '后台渲染任务执行失败';
          setInlineError(`后台节点导出未完成：${reason}`);
          setToast(`后台节点导出未完成：${reason}`, 'error');
        } else {
          setLastResult((prev) => ({
            ...(prev || {}),
            summary:
              state === 'running'
                ? `渲染节点正在合成成片${pct !== null ? ` · ${pct}%` : '…'}`
                : state === 'waiting_device'
                  ? '导出任务已入队，正在等待辅助渲染节点上线接单…'
                  : '导出任务排队中，正在追踪渲染节点进度…',
          }));
        }
      } catch {
        // retry on next tick
      }
    };
    const t0 = window.setTimeout(() => void poll(), 900);
    const iv = window.setInterval(() => void poll(), 2200);
    return () => {
      cancelled = true;
      window.clearTimeout(t0);
      window.clearInterval(iv);
    };
  }, [open, pollingJobId, backendOnline, project.id, setToast]);

  useEffect(() => {
    if (!lastResult) return;
    const raf = requestAnimationFrame(() => {
      resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return () => cancelAnimationFrame(raf);
  }, [lastResult]);

  const totalShots = project.shots?.length ?? 0;
  const generatedVideoShots = useMemo(
    () => (project.shots ?? []).filter((s) => Boolean(s.preview_url)).length,
    [project.shots],
  );
  const timelineVideoClips = useMemo(
    () =>
      (project.timeline_data?.tracks ?? [])
        .filter((t) => t.kind === 'video' || t.id === 'V1')
        .reduce((sum, t) => sum + (t.clips?.length ?? 0), 0),
    [project.timeline_data],
  );
  const hasAnyVideoVisual = generatedVideoShots > 0 || timelineVideoClips > 0;
  const activeFormatMeta = ALL_EXPORT_FORMATS.find((f) => f.id === format) || PRIMARY_EXPORT_FORMATS[0];

  const handleExport = async () => {
    setBusy(true);
    setLastResult(null);
    setInlineError(null);
    const presetMap: Record<ExportFormatId, string> = {
      mp4_1080p: `1080p_${colorSpace.toLowerCase().replace('.', '')}`,
      mp4_4k: `4k_${colorSpace.toLowerCase().replace('.', '')}`,
      mp4_9x16: `9x16_vertical_${colorSpace.toLowerCase().replace('.', '')}`,
      mov_1080p: `1080p_mov_${colorSpace.toLowerCase().replace('.', '')}`,
      webm_alpha: `1080p_webm_alpha_${colorSpace.toLowerCase().replace('.', '')}`,
      audio_wav: '48khz_audio_master_wav',
      batch_all: 'batch_multi_delivery',
      otio: `otio_${colorSpace.toLowerCase().replace('.', '')}`,
      jianying: 'jianying_draft_zip',
      mlt: `mlt_${colorSpace.toLowerCase().replace('.', '')}`,
      srt: 'bilingual_srt',
      vtt: 'webvtt_subtitles',
    };
    const backendFormat = format.startsWith('mp4')
      ? 'mp4'
      : format.startsWith('mov')
        ? 'mov'
        : format.startsWith('webm')
          ? 'webm'
          : format;

    try {
      if (backendOnline && format === 'jianying') {
        const res = await narralumeApi.exportJianyingDraft(project.id, {
          aspect: String(project.settings?.aspect || '16:9'),
        });
        const rawRes = res as unknown as Record<string, unknown>;
        const safeTitleJy = (project.title || project.id).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 48);
        const dlName =
          (typeof res.filename === 'string' && res.filename) ||
          (typeof rawRes.download_filename === 'string' && rawRes.download_filename) ||
          `${safeTitleJy}_jianying_draft.zip`;
        const dlUrl = typeof res.download_url === 'string' ? res.download_url : undefined;
        if (dlUrl) {
          const a = document.createElement('a');
          a.href = dlUrl;
          a.download = dlName;
          document.body.appendChild(a);
          a.click();
          a.remove();
        }
        const msg = `已打包剪映专业版草稿包：${dlName}`;
        const rawTracks = rawRes.tracks_exported;
        const tracksExported: Record<string, number> | string[] = Array.isArray(rawTracks)
          ? rawTracks.map((t) => String(t))
          : (res.tracks_exported || {});
        setLastResult({
          filename: dlName,
          dlUrl,
          mime: 'application/zip',
          summary: msg,
          jianyingReport: {
            tracks_exported: tracksExported,
            clips_exported: typeof rawRes.clips_exported === 'number' ? rawRes.clips_exported : undefined,
            subtitles_exported: typeof rawRes.subtitles_exported === 'number' ? rawRes.subtitles_exported : undefined,
            compatibility_report: res.compatibility_report || {},
          },
        });
        setToast(msg, 'success');
        return;
      }
      if (backendOnline && format === 'audio_wav') {
        const firstAsset =
          project.timeline_data?.tracks?.find((t) => t.kind === 'audio')?.clips?.[0]?.asset_id ||
          project.timeline_data?.tracks?.find((t) => t.id === 'V1')?.clips?.[0]?.asset_id ||
          '';
        const res = await narralumeApi.exportAudioOnly(project.id, firstAsset, 'wav', {
          loudness_lufs: Number(loudness),
          mix_timeline: true,
        });
        const dlUrl = typeof res.download_url === 'string' ? res.download_url : undefined;
        const dlContent = typeof res.download_content === 'string' ? res.download_content : undefined;
        const dlName = (typeof res.filename === 'string' && res.filename) || `${project.id}_audio.wav`;
        const isDegraded = res.degraded === true || String(res.status || '').toUpperCase() === 'DEGRADED_PREVIEW';
        if (dlUrl) {
          const a = document.createElement('a');
          a.href = dlUrl;
          a.download = dlName;
          document.body.appendChild(a);
          a.click();
          a.remove();
        } else if (dlContent) {
          triggerBrowserDownload(dlName, dlContent, 'audio/wav');
        }
        const msg = isDegraded
          ? `已生成纯音频母版（降级模式，请检查音轨素材完整性）：${dlName}`
          : String(res.message || `已生成高保真纯音频母版（${loudness} LUFS）：${dlName}`);
        setLastResult({
          filename: dlName,
          dlUrl,
          content: dlContent,
          degraded: isDegraded,
          degradedNote: isDegraded ? '音频混音导出触发降级预览，请核查音轨素材是否均已落盘。' : undefined,
          summary: msg,
        });
        setToast(msg, isDegraded ? 'warning' : 'success');
        return;
      }
      if (backendOnline && format === 'batch_all') {
        const res = await narralumeApi.exportBatchMultiFormat(project.id, 'v1', {
          burn_subtitles: burnSubtitles,
          color_space: colorSpace,
          loudness_lufs: Number(loudness),
        });
        const deliverables = (res.deliverables || []) as Array<{
          format?: string;
          preset?: string;
          filename?: string;
          download_url?: string;
          status?: string;
          degraded?: boolean;
        }>;
        const okCount = deliverables.filter((d) => d.status === 'succeeded' || Boolean(d.download_url)).length;
        const anyDegraded =
          (res as Record<string, unknown>).degraded === true ||
          String((res as Record<string, unknown>).status || '').toUpperCase() === 'DEGRADED_PREVIEW' ||
          deliverables.some((d) => d.degraded === true || String(d.status || '').toUpperCase() === 'DEGRADED_PREVIEW');
        const msg = anyDegraded
          ? `批量交付已完成（部分规格为降级预览）：共处理 ${deliverables.length} 项（${okCount} 项可下载）`
          : `批量交付已完成：共处理 ${deliverables.length} 项规格（${okCount} 项已生成可下载文件）`;
        setLastResult({
          summary: msg,
          deliverables,
          degraded: anyDegraded,
          degradedNote: anyDegraded ? '部分批量交付项触发了降级预览模式，建议逐项确认并检查时间线素材完整性。' : undefined,
        });
        setToast(msg, anyDegraded ? 'warning' : 'success');
        return;
      }
      if (backendOnline) {
        const res = await narralumeApi.exportProject(project.id, backendFormat, presetMap[format], {
          color_space: colorSpace,
          loudness_lufs: Number(loudness),
          burn_subtitles: burnSubtitles,
          execution_mode: executionMode,
        });
        const safeTitle = (project.title || project.id).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 48);
        const extMap: Record<ExportFormatId, string> = {
          mp4_1080p: 'mp4',
          mp4_4k: 'mp4',
          mp4_9x16: 'mp4',
          mov_1080p: 'mov',
          webm_alpha: 'webm',
          audio_wav: 'wav',
          batch_all: 'zip',
          otio: 'otio',
          jianying: 'zip',
          mlt: 'mlt',
          srt: 'srt',
          vtt: 'vtt',
        };
        const dlName =
          typeof res.download_filename === 'string' && !res.download_filename.startsWith(project.id)
            ? res.download_filename
            : `${safeTitle}.${extMap[format] || 'mp4'}`;
        const dlContent = typeof res.download_content === 'string' ? res.download_content : undefined;
        const dlUrl = typeof res.download_url === 'string' ? res.download_url : undefined;
        const dlMime = typeof res.download_mime === 'string' ? res.download_mime : 'application/octet-stream';
        const isDegraded =
          res.degraded === true ||
          String(res.status || res.state || '').toUpperCase() === 'DEGRADED_PREVIEW';
        const degradedNote = isDegraded
          ? String(res.degraded_reason || res.detail || '本次成片导出触发降级预览模式（部分画面素材未完整合成），请核查片段状态后再输出最终成片。')
          : undefined;
        if (dlUrl) {
          const a = document.createElement('a');
          a.href = dlUrl;
          a.download = dlName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setLastResult({
            filename: dlName,
            dlUrl,
            mime: dlMime,
            degraded: isDegraded,
            degradedNote,
            summary: isDegraded
              ? `已生成降级预览版「${activeFormatMeta.title}」：${dlName}`
              : `已合成并开始下载「${activeFormatMeta.title}」：${dlName}`,
          });
          setToast(
            isDegraded ? `成片导出提示（降级预览）：已下载 ${dlName}，请检查素材完整性` : `成片导出完成：已开始下载 ${dlName}`,
            isDegraded ? 'warning' : 'success',
          );
        } else if (dlName && dlContent) {
          triggerBrowserDownload(dlName, dlContent, dlMime);
          setLastResult({
            filename: dlName,
            content: dlContent,
            mime: dlMime,
            degraded: isDegraded,
            degradedNote,
            summary: `已生成并开始下载「${activeFormatMeta.title}」：${dlName}`,
          });
          setToast(
            isDegraded ? `导出完成（含降级提醒）：已下载 ${dlName}` : `导出完成：已自动下载 ${dlName}`,
            isDegraded ? 'warning' : 'success',
          );
        } else {
          const st = String(res.state || 'WAITING_DEVICE');
          const jobId = typeof res.id === 'string' ? res.id : typeof res.job_id === 'string' ? res.job_id : '';
          if (jobId && (executionMode === 'worker' || !['succeeded', 'failed', 'cancelled'].includes(st.toLowerCase()))) {
            pollingFilenameRef.current = dlName;
            setPollingJobId(jobId);
          }
          const msg =
            st === 'succeeded'
              ? `导出已完成（${activeFormatMeta.title}）`
              : executionMode === 'worker' && jobId
                ? '已派发至辅助机后台队列，正在实时追踪渲染进度并在完成后自动下载…'
                : '已创建导出任务，正在等待本机或渲染节点完成视频合成';
          setLastResult({ summary: msg, degraded: isDegraded, degradedNote });
          setToast(msg, isDegraded ? 'warning' : st === 'succeeded' ? 'success' : 'info');
        }
        return;
      }

      // Offline / static preview graceful real file generation for project package and subtitles
      const safeTitleOff = (project.title || project.id).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 48);
      if (format === 'srt' || format === 'vtt') {
        const content = format === 'vtt' ? buildFallbackSubtitles(project, 'vtt') : buildFallbackSrt(project);
        const filename = `${safeTitleOff}.${format}`;
        triggerBrowserDownload(filename, content, 'text/plain;charset=utf-8');
        setLastResult({ filename, content, mime: 'text/plain;charset=utf-8', summary: `已生成并下载字幕文件 ${filename}` });
        setToast(`已导出字幕文件 ${filename}`, 'success');
      } else if (format === 'otio') {
        const content = JSON.stringify(
          {
            OTIO_SCHEMA: 'Timeline.1',
            name: project.title,
            metadata: { color_space: colorSpace, loudness_lufs: Number(loudness), source: 'NARRALUME' },
            tracks: project.timeline_data?.tracks ?? [],
          },
          null,
          2,
        );
        const filename = `${safeTitleOff}.otio`;
        triggerBrowserDownload(filename, content, 'application/json');
        setLastResult({ filename, content, mime: 'application/json', summary: `已生成并下载剪辑工程包 ${filename}` });
        setToast(`已导出剪辑工程包 ${filename}`, 'success');
      } else {
        const msg = `已保存「${activeFormatMeta.title}」导出偏好，连接主控端后即可执行视频合成渲染`;
        setLastResult({ summary: msg });
        setToast(msg, 'warning');
      }
    } catch (err) {
      const friendly = formatApiError(err);
      setInlineError(`导出失败：${friendly}`);
      setToast(`导出失败：${friendly}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="commercial-export-modal"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[94vw] max-w-[700px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl"
        >
          {/* Fixed Header */}
          <div className="shrink-0 border-b border-[var(--border-subtle)] px-5 pb-3 pt-4">
            <div className="flex items-center justify-between">
              <Dialog.Title className="flex items-center gap-2 text-[16.5px] font-semibold">
                <Download className="h-4.5 w-4.5 text-[var(--accent)]" />
                <span>导出成片与交付打包</span>
              </Dialog.Title>
              <Dialog.Close className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
            <Dialog.Description className="mt-1 text-[12px] text-[var(--muted)]">
              当前作品《{project.title}》· 所有画面、调色、配音与字幕共用同一份工程进度，确保导出所见即所得。
            </Dialog.Description>
          </div>

          {/* Inline Error Strip (Pinned above scroll area when present) */}
          {inlineError && (
            <div
              role="alert"
              data-testid="export-inline-error"
              className="mx-5 mt-3 flex shrink-0 items-start justify-between gap-2.5 rounded-xl border border-rose-500/55 bg-rose-500/10 px-3.5 py-2.5 text-[12px] text-rose-700 dark:text-rose-200"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                <span className="leading-relaxed">{inlineError}</span>
              </div>
              <button
                type="button"
                onClick={() => setInlineError(null)}
                className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium hover:bg-rose-500/15"
              >
                关闭
              </button>
            </div>
          )}

          {/* Scrollable Middle Pane */}
          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
            {/* Pre-Delivery Self-Check Notice */}
            {timelineVideoClips > 0 ? (
              <div
                data-testid="export-precheck-notice"
                className="flex items-start gap-2.5 rounded-xl border border-[var(--success)]/35 bg-[var(--success)]/8 px-3.5 py-2 text-[11.5px] leading-relaxed text-[var(--text)]"
              >
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                <span>
                  交付前自检：时间线已就绪 <strong className="text-[var(--text)]">{timelineVideoClips}</strong> 段视频片段，可直接导出。
                </span>
              </div>
            ) : !hasAnyVideoVisual ? (
              <div
                data-testid="export-precheck-notice"
                className="flex items-start gap-2.5 rounded-xl border border-[var(--cinema-mark)]/40 bg-[var(--cinema-mark)]/8 px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--text)]"
              >
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cinema-mark)]" />
                <div>
                  <span className="font-semibold">交付前自检提醒：</span>
                  当前作品共有 {totalShots} 个分镜，但尚未生成任何视频画面（0 个已出片镜头）。建议先在工作台生成镜头画面后再导出视频成片；您也可以现在先导出「专业剪辑工程打包」或字幕文件用于前期协作。
                </div>
              </div>
            ) : generatedVideoShots < totalShots && totalShots > 0 ? (
              <div
                data-testid="export-precheck-notice"
                className="flex items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 px-3.5 py-2 text-[11.5px] leading-relaxed text-[var(--muted)]"
              >
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span>
                  交付前自检：已完成 <strong className="text-[var(--text)]">{generatedVideoShots}/{totalShots}</strong> 个镜头画面，尚未生成的镜头在导出成片时将自动跳过。
                </span>
              </div>
            ) : null}

            {/* Primary Plain-Language Delivery Goals */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-semibold text-[var(--text)]">选择交付目标</span>
                <span className="text-[11px] text-[var(--muted)]">已选：{activeFormatMeta.title}</span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {PRIMARY_EXPORT_FORMATS.map((opt) => {
                  const selected = format === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`export-opt-${opt.id}`}
                      onClick={() => setFormat(opt.id)}
                      className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all ${
                        opt.id === 'batch_all' ? 'sm:col-span-2' : ''
                      } ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg)]/60 hover:border-[var(--border)]'
                      }`}
                    >
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-raised)]">
                        {opt.icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-[13px] font-semibold text-[var(--text)]">{opt.title}</span>
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                            {opt.badge}
                          </span>
                        </div>
                        <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--muted)]">{opt.desc}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quick Burn-in Subtitles Toggle (Plain Language) */}
            <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-3.5 py-2.5">
              <div>
                <div className="text-[12.5px] font-medium text-[var(--text)]">将字幕直接压入成片画面</div>
                <div className="text-[11px] text-[var(--muted)]">开启后观众无需加载外挂字幕文件，播放即可看到字幕</div>
              </div>
              <StudioSwitch checked={burnSubtitles} onCheckedChange={setBurnSubtitles} ariaLabel="将字幕直接压入成片画面" />
            </div>

            {/* Collapsible Professional Post-Production Parameters */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45">
              <button
                type="button"
                data-testid="export-pro-params-toggle"
                onClick={() => setShowProParams((v) => !v)}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[12px] font-medium text-[var(--muted)] transition hover:text-[var(--text)]"
              >
                <span className="flex items-center gap-1.5">
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>专业后期参数（色彩空间 / 响度标准 / 渲染位置 / 更多专业格式）</span>
                </span>
                {showProParams ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </button>

              {showProParams && (
                <div className="space-y-3 border-t border-[var(--border-subtle)] px-3.5 pb-3.5 pt-3">
                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-medium text-[var(--muted)]">更多专业后期与字幕格式</div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {PRO_EXPORT_FORMATS.map((opt) => {
                        const selected = format === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`export-opt-${opt.id}`}
                            onClick={() => setFormat(opt.id)}
                            className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-all ${
                              selected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border-subtle)] bg-[var(--surface)]/80 hover:border-[var(--border)]'
                            }`}
                          >
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--surface-raised)]">
                              {opt.icon}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate text-[12px] font-medium text-[var(--text)]">{opt.title}</span>
                                <span className="shrink-0 rounded-full bg-[var(--bg)] px-1.5 py-0.5 text-[9.5px] text-[var(--muted)]">
                                  {opt.badge}
                                </span>
                              </div>
                              <div className="truncate text-[10.5px] text-[var(--muted)]">{opt.desc}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <div className="text-[11.5px] font-medium text-[var(--muted)]">色彩空间标准</div>
                      <StudioSelect
                        value={colorSpace}
                        onValueChange={setColorSpace}
                        ariaLabel="色彩空间标准"
                        className="w-full"
                        options={[
                          { value: 'Rec.709', label: 'Rec.709 商业发行标准' },
                          { value: 'ACEScg', label: 'ACEScg 电影级广色域' },
                        ]}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-[11.5px] font-medium text-[var(--muted)]">音频目标响度</div>
                      <StudioSelect
                        value={loudness}
                        onValueChange={setLoudness}
                        ariaLabel="音频目标响度"
                        className="w-full"
                        options={[
                          { value: '-14', label: '-14 LUFS 流媒体标准' },
                          { value: '-16', label: '-16 LUFS 竖屏短剧' },
                          { value: '-23', label: '-23 LUFS 广电母版' },
                        ]}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-[11.5px] font-medium text-[var(--muted)]">渲染执行位置</div>
                      <StudioSelect
                        value={executionMode}
                        onValueChange={(v) => setExecutionMode(v as 'auto' | 'local' | 'worker')}
                        ariaLabel="渲染执行位置"
                        className="w-full"
                        options={[
                          { value: 'auto', label: '智能优先硬件加速渲染' },
                          { value: 'worker', label: '派发至辅助机后台队列' },
                          { value: 'local', label: '本机立即合成成片' },
                        ]}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Embedded Multi-Agent Delivery Specialist Strip */}
            <WorkstationAgentStrip
              compact
              station="export_delivery"
              projectId={project.id}
              agents={[
                {
                  role: 'thumbnail_title_packager',
                  label: '封面与标题包装师',
                  actionLabel: 'AI 封面建议与吸睛标题',
                  hint: '生成适合不同平台的高点击率标题与封面构图建议',
                },
                {
                  role: 'qc_inspector',
                  label: '成片质检官',
                  actionLabel: '交付前质检建议',
                  hint: '核查镜头完整度、音画同步与发布前注意事项',
                },
              ]}
              buildPrompt={(role) =>
                role === 'thumbnail_title_packager'
                  ? `请为作品《${project.title}》策划 3 个吸睛发布标题和 2 套高点击率封面画面构图建议。作品简介：${project.prompt || '暂无详细简介'}，交付规格：${activeFormatMeta.title}。`
                  : `请对作品《${project.title}》进行交付前质检：共 ${totalShots} 个分镜，已生成画面 ${generatedVideoShots} 个，时间线视频片段 ${timelineVideoClips} 段，交付规格：${activeFormatMeta.title}。请指出导出前最需要确认的检查项。`
              }
              buildContext={() => ({
                project_title: project.title,
                total_shots: totalShots,
                generated_shots: generatedVideoShots,
                timeline_video_clips: timelineVideoClips,
                selected_format: format,
                burn_subtitles: burnSubtitles,
              })}
            />

            {/* Export Result Banner */}
            {lastResult && (
              <div
                ref={resultRef}
                className={`space-y-2 rounded-xl border px-3.5 py-2.5 text-[12px] text-[var(--text)] ${
                  lastResult.degraded
                    ? 'border-[var(--cinema-mark)]/60 bg-[var(--cinema-mark)]/10'
                    : 'border-[var(--success)]/50 bg-[var(--success)]/10'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {lastResult.degraded ? (
                      <AlertCircle className="h-4 w-4 shrink-0 text-[var(--cinema-mark)]" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" />
                    )}
                    <span>{lastResult.summary}</span>
                  </div>
                  {lastResult.dlUrl ? (
                    <a
                      href={lastResult.dlUrl}
                      download={lastResult.filename || `${project.id}.mp4`}
                      data-testid={lastResult.jianyingReport ? 'export-jianying-download' : undefined}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      <Download className="h-3 w-3 text-[var(--accent)]" />
                      <span>{lastResult.jianyingReport ? `下载 ${lastResult.filename || '草稿包 (.zip)'}` : '重新下载'}</span>
                    </a>
                  ) : lastResult.filename && lastResult.content ? (
                    <button
                      type="button"
                      onClick={() => triggerBrowserDownload(lastResult.filename!, lastResult.content!, lastResult.mime)}
                      className="shrink-0 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] hover:border-[var(--accent)]"
                    >
                      重新下载
                    </button>
                  ) : null}
                </div>
                {lastResult.degraded && lastResult.degradedNote && (
                  <div
                    data-testid="export-degraded-warning"
                    className="rounded-lg border border-[var(--cinema-mark)]/45 bg-[var(--surface)]/85 px-3 py-2 text-[11.5px] leading-relaxed text-[var(--text)]"
                  >
                    <strong className="text-[var(--cinema-mark)]">降级预览提醒：</strong>
                    {lastResult.degradedNote}
                  </div>
                )}
                {lastResult.jianyingReport && (() => {
                  const report = lastResult.jianyingReport.compatibility_report || {};
                  const tracks = lastResult.jianyingReport.tracks_exported;
                  const isTrackList = Array.isArray(tracks);
                  const trackEntries = isTrackList ? [] : Object.entries(tracks || {});
                  const clipsExported =
                    typeof lastResult.jianyingReport.clips_exported === 'number'
                      ? lastResult.jianyingReport.clips_exported
                      : typeof report.clips_exported === 'number'
                        ? report.clips_exported
                        : undefined;
                  const subtitlesExported =
                    typeof lastResult.jianyingReport.subtitles_exported === 'number'
                      ? lastResult.jianyingReport.subtitles_exported
                      : typeof report.subtitles_exported === 'number'
                        ? report.subtitles_exported
                        : undefined;
                  const trackLabelMap: Record<string, string> = {
                    video: '视频轨',
                    video_clips: '视频片段',
                    overlay: '叠加轨',
                    audio: '音频轨',
                    audio_clips: '音频片段',
                    text: '字幕轨',
                    subtitle: '字幕轨',
                    subtitle_clips: '字幕条目',
                    subtitles: '字幕条目',
                    V1: 'V1 视频轨',
                    V2: 'V2 叠加轨',
                    A1: 'A1 对白轨',
                    A2: 'A2 配乐轨',
                    A3: 'A3 音效轨',
                    T1: 'T1 字幕轨',
                  };
                  const testedVersions = Array.isArray(report.tested_jianying_versions)
                    ? report.tested_jianying_versions.filter(Boolean)
                    : [];
                  const supportedItems = Array.isArray(report.supported_items)
                    ? report.supported_items.map((item) => sanitizeCompatibilityText(String(item || ''))).filter(Boolean)
                    : [];
                  const unsupportedList = Array.isArray(report.unsupported_effects_list)
                    ? report.unsupported_effects_list.map((item) => sanitizeCompatibilityText(String(item || ''))).filter(Boolean)
                    : [];
                  return (
                    <div
                      data-testid="export-jianying-report"
                      className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-[11.5px] text-[var(--text)]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--text)]">剪映专业版草稿兼容清单</span>
                        <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                          剪映专业版标准草稿引擎
                        </span>
                      </div>
                      {testedVersions.length > 0 && (
                        <div className="text-[11px] text-[var(--muted)]">
                          <span className="font-medium text-[var(--text)]">已实测剪映版本：</span>
                          {testedVersions.join(' / ')}
                        </div>
                      )}
                      {(isTrackList ? tracks.length > 0 || clipsExported !== undefined || subtitlesExported !== undefined : trackEntries.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-[var(--muted)]">导出轨道统计：</span>
                          {isTrackList
                            ? tracks.map((tid) => (
                                <span
                                  key={tid}
                                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--text)]"
                                >
                                  {trackLabelMap[tid] || tid}
                                </span>
                              ))
                            : trackEntries.map(([k, count]) => (
                                <span
                                  key={k}
                                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--text)]"
                                >
                                  {trackLabelMap[k] || k}：{count}
                                </span>
                              ))}
                          {typeof clipsExported === 'number' && (
                            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">
                              音视频片段：{clipsExported}
                            </span>
                          )}
                          {typeof subtitlesExported === 'number' && (
                            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">
                              字幕条目：{subtitlesExported}
                            </span>
                          )}
                        </div>
                      )}
                      {supportedItems.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-[var(--success)]">已保留项目结构</div>
                          <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[var(--muted)]">
                            {supportedItems.map((item, i) => (
                              <li key={`sup-${i}`}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <div className="space-y-1 rounded-lg border border-[var(--warning)]/40 bg-[var(--warning)]/8 px-2.5 py-2">
                        <div className="text-[11px] font-semibold text-[var(--warning)]">
                          未直接映射清单（{unsupportedList.length} 项）
                        </div>
                        {unsupportedList.length > 0 ? (
                          <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[var(--text)]">
                            {unsupportedList.map((item, i) => (
                              <li key={`unsup-${i}`}>{item}</li>
                            ))}
                          </ul>
                        ) : (
                          <div className="text-[11px] text-[var(--muted)]">
                            当前工程无未映射特效，所有轨道剪辑元素均已直接写入剪映草稿目录。
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
                {lastResult.deliverables && lastResult.deliverables.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {lastResult.deliverables.map((d, idx) =>
                      d.download_url ? (
                        <a
                          key={`${d.filename || d.format || idx}`}
                          href={d.download_url}
                          download={d.filename || `${project.id}_${d.format || idx}`}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          <Download className="h-3 w-3 text-[var(--accent)]" />
                          <span>{d.filename || d.preset || d.format || `交付项 ${idx + 1}`}</span>
                        </a>
                      ) : (
                        <span
                          key={`${d.filename || d.format || idx}`}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-2.5 py-1 text-[11px] text-[var(--muted)]"
                        >
                          {d.preset || d.format || `规格 ${idx + 1}`}（{d.status || '排队中'}）
                        </span>
                      ),
                    )}
                  </div>
                )}
                <div className="border-t border-[var(--border-subtle)] pt-2">
                  <div className="mb-1 text-[11px] text-[var(--muted)]">导出完成后，一键继续：</div>
                  <ContextualActionBar
                    compact
                    objectType="export"
                    projectId={project.id}
                    previewUrl={lastResult.dlUrl}
                    label={project.title}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Fixed Bottom Action Bar */}
          <div className="flex shrink-0 items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] bg-[var(--surface)] px-5 py-3">
            <span className="truncate text-[11.5px] text-[var(--muted)]">
              当前规格：{activeFormatMeta.title}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <Dialog.Close className="rounded-full border border-[var(--border)] px-4 py-1.5 text-[13px] text-[var(--muted)] hover:text-[var(--text)]">
                关闭
              </Dialog.Close>
              <button
                type="button"
                data-testid="export-confirm-btn"
                disabled={busy}
                onClick={handleExport}
                className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[13px] font-medium disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{busy ? '正在生成…' : '确认导出'}</span>
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

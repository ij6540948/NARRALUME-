import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CheckCircle2, Download, FileCode2, FileText, Film, Smartphone, X } from 'lucide-react';

import { ContextualActionBar } from '@/components/ContextualActionBar';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { ProjectRecord } from '@/lib/types';

type ExportFormatId = 'mp4_1080p' | 'mp4_4k' | 'mp4_9x16' | 'mov_1080p' | 'webm_alpha' | 'audio_wav' | 'otio' | 'mlt' | 'srt' | 'vtt' | 'batch_all';

const EXPORT_FORMATS: Array<{
  id: ExportFormatId;
  title: string;
  desc: string;
  badge: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'mp4_1080p',
    title: 'MP4 1080p 商业母版',
    desc: '横屏 16:9 · 按工程帧率输出标准成片，服务端自动合流多轨与音画同步',
    badge: '常用',
    icon: <Film className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'mp4_4k',
    title: 'MP4 4K 超清影院母版',
    desc: '3840×2160 高码率母版，支持主力算力机时序超分后输出',
    badge: '4K',
    icon: <Film className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'mp4_9x16',
    title: '9:16 竖屏短剧专版',
    desc: '1080×1920 适配海外短剧与短视频平台，自动保留人物安全构图',
    badge: '短剧',
    icon: <Smartphone className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'mov_1080p',
    title: 'MOV 后期母版 (.mov)',
    desc: '高码率 QuickTime 容器 + 48kHz 音频，适合达芬奇/Premiere 二次调色',
    badge: '母版',
    icon: <Film className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'webm_alpha',
    title: 'WebM 透明通道与轻量发行 (.webm)',
    desc: '支持 Alpha 透明通道与 VP9+Opus 网页轻量直出',
    badge: '透明',
    icon: <Film className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'audio_wav',
    title: '48kHz 纯音频母版 (.wav)',
    desc: '独立导出混音后广播级立体声音频母版，适合播客与二次混音',
    badge: '音频',
    icon: <Download className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'batch_all',
    title: '批量多规格交付套件（一键全出）',
    desc: '按规范版本命名一次输出 1080p 横屏 + 9:16 竖屏 + SRT + OTIO',
    badge: '批导',
    icon: <Download className="h-4 w-4 text-[var(--accent)]" />,
  },
  {
    id: 'otio',
    title: 'Premiere / 达芬奇标准工程包 (.otio)',
    desc: 'OpenTimelineIO 无损交换格式，保留全部轨道、切点与转场结构',
    badge: '即刻下载',
    icon: <FileCode2 className="h-4 w-4 text-[var(--success)]" />,
  },
  {
    id: 'mlt',
    title: 'Shotcut 专业多轨工程 (.mlt)',
    desc: '完整保留多视频/多音轨、转场与淡入淡出的标准专业工程文件',
    badge: '即刻下载',
    icon: <FileCode2 className="h-4 w-4 text-[var(--success)]" />,
  },
  {
    id: 'srt',
    title: '双语字幕文件 (.srt)',
    desc: '按当前时间线 T1 / T2 字幕轨精确时间码生成标准外挂字幕文件',
    badge: '即刻下载',
    icon: <FileText className="h-4 w-4 text-[var(--success)]" />,
  },
  {
    id: 'vtt',
    title: 'WebVTT 网页字幕 (.vtt)',
    desc: '适配网页播放器与海外流媒体平台的标准字幕轨文件',
    badge: '即刻下载',
    icon: <FileText className="h-4 w-4 text-[var(--success)]" />,
  },
];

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

export const ExportModal: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: ProjectRecord;
  defaultFormat?: ExportFormatId;
}> = ({ open, onOpenChange, project, defaultFormat = 'otio' }) => {
  const { backendOnline, setToast } = useStudioStore();
  const [format, setFormat] = useState<ExportFormatId>(defaultFormat);
  const [colorSpace, setColorSpace] = useState('Rec.709');
  const [loudness, setLoudness] = useState(String(project.timeline_data?.audio_config?.loudness_lufs ?? '-14'));
  const [burnSubtitles, setBurnSubtitles] = useState(false);
  const [executionMode, setExecutionMode] = useState<'auto' | 'local' | 'worker'>('auto');
  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState<{
    filename?: string;
    content?: string;
    dlUrl?: string;
    mime?: string;
    deliverables?: Array<{ format?: string; preset?: string; filename?: string; download_url?: string; status?: string }>;
    summary: string;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setFormat(defaultFormat);
      setLastResult(null);
    }
  }, [open, defaultFormat]);

  const handleExport = async () => {
    setBusy(true);
    setLastResult(null);
    const presetMap: Record<ExportFormatId, string> = {
      mp4_1080p: `1080p_${colorSpace.toLowerCase().replace('.', '')}`,
      mp4_4k: `4k_${colorSpace.toLowerCase().replace('.', '')}`,
      mp4_9x16: `9x16_vertical_${colorSpace.toLowerCase().replace('.', '')}`,
      mov_1080p: `1080p_mov_${colorSpace.toLowerCase().replace('.', '')}`,
      webm_alpha: `1080p_webm_alpha_${colorSpace.toLowerCase().replace('.', '')}`,
      audio_wav: '48khz_audio_master_wav',
      batch_all: 'batch_multi_delivery',
      otio: `otio_${colorSpace.toLowerCase().replace('.', '')}`,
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
      if (backendOnline && format === 'audio_wav') {
        const firstAsset =
          project.timeline_data?.tracks?.find((t) => t.kind === 'audio')?.clips?.[0]?.asset_id ||
          project.timeline_data?.tracks?.find((t) => t.id === 'V1')?.clips?.[0]?.asset_id ||
          '';
        const res = await narralumeApi.exportAudioOnly(project.id, firstAsset, 'wav');
        const dlUrl = typeof res.download_url === 'string' ? res.download_url : undefined;
        const msg = String(res.message || `已生成 48kHz 纯音频母版（${loudness} LUFS）`);
        setLastResult({ filename: `${project.id}_audio.wav`, dlUrl, summary: msg });
        setToast(msg);
        return;
      }
      if (backendOnline && format === 'batch_all') {
        const res = await narralumeApi.exportBatchMultiFormat(project.id, 'v1');
        const deliverables = (res.deliverables || []) as Array<{
          format?: string;
          preset?: string;
          filename?: string;
          download_url?: string;
          status?: string;
        }>;
        const okCount = deliverables.filter((d) => d.status === 'succeeded' || Boolean(d.download_url)).length;
        const msg = `批量交付已完成：共处理 ${deliverables.length} 项规格（${okCount} 项已生成可下载文件）`;
        setLastResult({ summary: msg, deliverables });
        setToast(msg);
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
            summary: `服务端已真实合成并开始下载 ${dlName}（${colorSpace} · ${loudness} LUFS）`,
          });
          setToast(`真实视频导出完成：已开始下载 ${dlName}`);
        } else if (dlName && dlContent) {
          triggerBrowserDownload(dlName, dlContent, dlMime);
          setLastResult({ filename: dlName, content: dlContent, mime: dlMime, summary: `已生成并下载 ${dlName}（${colorSpace} · ${loudness} LUFS）` });
          setToast(`导出完成：已自动下载 ${dlName}`);
        } else {
          const st = String(res.state || 'WAITING_DEVICE');
          const msg =
            st === 'succeeded'
              ? `服务端导出完成（${presetMap[format]} · ${colorSpace} · ${loudness} LUFS）`
              : `已创建真实导出任务（状态：${st}，等待本地渲染节点完成视频编码）`;
          setLastResult({ summary: msg });
          setToast(msg);
        }
        return;
      }

      // Offline / static preview graceful real file generation for .otio and .srt
      const safeTitleOff = (project.title || project.id).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 48);
      if (format === 'srt' || format === 'vtt') {
        const content = format === 'vtt' ? buildFallbackSubtitles(project, 'vtt') : buildFallbackSrt(project);
        const filename = `${safeTitleOff}.${format}`;
        triggerBrowserDownload(filename, content, 'text/plain;charset=utf-8');
        setLastResult({ filename, content, mime: 'text/plain;charset=utf-8', summary: `已生成并下载双语字幕 ${filename}` });
        setToast(`已导出字幕文件 ${filename}`);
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
        setLastResult({ filename, content, mime: 'application/json', summary: `已生成并下载专业工程包 ${filename}` });
        setToast(`已导出工程包 ${filename}`);
      } else {
        const msg = `已锁定 ${presetMap[format]} 导出参数（${colorSpace} · ${loudness} LUFS），连接主控端后执行服务端无头渲染`;
        setLastResult({ summary: msg });
        setToast(msg);
      }
    } catch (err) {
      setToast(`导出提示：${String(err)}`);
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
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[94vw] max-w-[680px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl"
        >
          <div className="shrink-0 border-b border-[var(--border-subtle)] px-5 pb-3.5 pt-4">
            <div className="flex items-center justify-between">
              <Dialog.Title className="flex items-center gap-2 text-[17px] font-semibold">
                <Download className="h-4.5 w-4.5 text-[var(--accent)]" />
                <span>导出成片与专业工程</span>
              </Dialog.Title>
              <Dialog.Close className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
            <Dialog.Description className="mt-1 text-[12px] text-[var(--muted)]">
              当前作品《{project.title}》· 所有画面、调色与字幕轨共用同一工程真源，保障导出所见即所得。
            </Dialog.Description>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {EXPORT_FORMATS.map((opt) => {
                const selected = format === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`export-opt-${opt.id}`}
                    onClick={() => setFormat(opt.id)}
                    className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-all ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)]/60 hover:border-[var(--border)]'
                    }`}
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-raised)]">
                      {opt.icon}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-[13px] font-semibold text-[var(--text)]">{opt.title}</span>
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                          {opt.badge}
                        </span>
                      </div>
                      <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--muted)]">{opt.desc}</div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3.5">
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
                  { value: 'worker', label: '派发至辅助机后台队列渲染' },
                  { value: 'local', label: '本机立即合成成片' },
                ]}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2">
              <div>
                <div className="text-[12px] font-medium text-[var(--text)]">烧录硬字幕</div>
                <div className="text-[10.5px] text-[var(--muted)]">将 T1 字幕轨直接压入成片画面</div>
              </div>
              <StudioSwitch checked={burnSubtitles} onCheckedChange={setBurnSubtitles} ariaLabel="烧录硬字幕" />
            </div>
          </div>

            {lastResult && (
              <div className="space-y-2 rounded-xl border border-[var(--success)]/50 bg-[var(--success)]/10 px-3.5 py-2.5 text-[12px] text-[var(--text)]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" />
                    <span>{lastResult.summary}</span>
                  </div>
                  {lastResult.dlUrl ? (
                    <a
                      href={lastResult.dlUrl}
                      download={lastResult.filename || `${project.id}.mp4`}
                      className="shrink-0 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] hover:border-[var(--accent)]"
                    >
                      重新下载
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

          <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] bg-[var(--surface)] px-5 py-3.5">
            <Dialog.Close className="rounded-full border border-[var(--border)] px-4 py-1.5 text-[13px] text-[var(--muted)] hover:text-[var(--text)]">
              关闭
            </Dialog.Close>
            <button
              type="button"
              data-testid="export-confirm-btn"
              disabled={busy}
              onClick={handleExport}
              className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[13px] font-medium"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{busy ? '正在生成…' : '确认导出'}</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

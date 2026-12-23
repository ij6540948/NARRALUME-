import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Download, FileCode2, FileText, Film, Loader2, Scissors, X } from 'lucide-react';

import { jobText } from '@/components/RunPanel';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { ProjectRecord } from '@/lib/types';

const FILES = [
  { id: 'package', title: '剪辑工程包', desc: '工程、字幕和全部素材打成一包，解开后用 Premiere 或达芬奇打开', icon: FileCode2 },
  { id: 'jianying', title: '转到剪映', desc: '画面、声音、字幕、叠化和位置都带过去，打开剪映就在草稿里', icon: Scissors },
  { id: 'srt', title: '字幕文件', desc: '上传视频平台时单独加的字幕', icon: FileText },
];

const save = (url: string, name?: string) => {
  const a = document.createElement('a');
  a.href = url;
  a.download = name ?? '';
  a.click();
};

export const ExportModal: React.FC<{ open: boolean; onOpenChange: (open: boolean) => void; project: ProjectRecord }> = ({ open, onOpenChange, project }) => {
  const { jobs, watchRun, setPublishing } = useStudioStore();
  const options = usePlatformOptions();
  const [format, setFormat] = useState('');
  const [aspect, setAspect] = useState('');
  const [loudness, setLoudness] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [jobId, setJobId] = useState('');

  const presets = options.data?.render_presets ?? [];
  const chosen = format || String(project.settings.render_preset ?? presets[0]?.id ?? '');
  const isFilm = presets.some((p) => p.id === chosen);
  const job = jobs[project.id]?.find((j) => j.id === jobId);
  const running = Boolean(jobId && !(job && JOB_ENDED.includes(job.state)));
  const film = job?.state === 'succeeded' ? job.outputs?.[0] : undefined;

  const start = async () => {
    setBusy(true);
    setMessage('');
    setJobId('');
    try {
      const res = await narralumeApi.exportProject(project.id, isFilm ? { format: 'mp4', preset: chosen, aspect: aspect || undefined, loudness: loudness || undefined } : { format: chosen });
      if (res.draft) {
        setMessage(`已经放进剪映草稿，名字叫“${res.draft}”。剪映开着的话，关掉再打开就能看到。`);
      } else if (res.download_url) {
        save(res.download_url, res.download_filename);
        setMessage('已经开始下载。');
      } else if (res.id) {
        setJobId(res.id);
        void watchRun(project.id);
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '导出没有成功');
    } finally {
      setBusy(false);
    }
  };

  const items = [...presets.map((p) => ({ id: p.id, title: p.name, desc: p.description, icon: Film })), ...FILES];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content data-testid="commercial-export-modal" className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100%-32px)] max-w-[540px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--text)] shadow-2xl">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-[18px] font-semibold">导出《{project.title}》</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mt-1 text-[13px] text-[var(--muted)]">按现在的时间线导出，剪辑、字幕和调色都算在内。</Dialog.Description>

          <div role="radiogroup" aria-label="导出内容" className="mt-4 space-y-2">
            {items.map(({ id, title, desc, icon: Icon }) => (
              <button key={id} type="button" role="radio" aria-checked={chosen === id} data-testid={`export-opt-${id}`} onClick={() => setFormat(id)} className={`flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left ${chosen === id ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)]/60 hover:border-[var(--border)]'}`}>
                <Icon className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                <span>
                  <span className="block text-[14px] font-semibold">{title}</span>
                  <span className="block text-[12px] text-[var(--muted)]">{desc}</span>
                </span>
              </button>
            ))}
          </div>

          {isFilm && options.data && (
            <div className="mt-4 grid grid-cols-2 gap-3 text-[12.5px] text-[var(--muted)]">
              <div className="space-y-1.5">
                <span>画幅</span>
                <StudioSelect ariaLabel="画幅" value={aspect || String(project.settings.aspect)} onValueChange={setAspect} className="w-full" options={options.data.aspects.map((a) => ({ value: a.id, label: a.id }))} />
              </div>
              <div className="space-y-1.5">
                <span>声音大小按哪种标准</span>
                <StudioSelect ariaLabel="声音标准" value={loudness || options.data.loudness_targets[0].id} onValueChange={setLoudness} className="w-full" options={options.data.loudness_targets.map((l) => ({ value: l.id, label: l.name }))} />
              </div>
            </div>
          )}

          {(message || jobId) && (
            <div role="status" data-testid="export-status" className="mt-4 flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/60 px-3.5 py-2.5 text-[13px]">
              {running && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)] motion-reduce:animate-none" />}
              <span className="flex-1">{message || (film ? '成片做好了。' : job?.state === 'failed' ? `没有合成：${job.wait_reason}` : `${jobText(job).replace('出片', '合成').replace('显卡机', '执行机') || '已提交'}，关掉窗口也会继续。`)}</span>
              {film && (
                <button type="button" onClick={() => save(`/api/v1/assets/${film}/content`, `${project.title}.mp4`)} className="shrink-0 text-[var(--accent)] underline underline-offset-2">
                  保存到电脑
                </button>
              )}
              {film && (
                <button
                  type="button"
                  data-testid="export-publish"
                  onClick={() => {
                    onOpenChange(false);
                    setPublishing({ title: project.title, assetId: film, projectId: project.id });
                  }}
                  className="shrink-0 text-[var(--accent)] underline underline-offset-2"
                >
                  发布到平台
                </button>
              )}
            </div>
          )}

          <div className="mt-5 flex justify-end">
            <button type="button" data-testid="export-confirm-btn" disabled={busy || running || !chosen} onClick={() => void start()} className="btn-iris flex items-center gap-2 rounded-full px-6 py-2 text-[13.5px] font-medium disabled:opacity-50">
              <Download className="h-4 w-4" />
              <span>{busy ? '正在准备' : running ? '正在合成' : '导出'}</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

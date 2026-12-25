import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ArrowRight, AudioLines, CheckCircle2, FolderOpen, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';

import { AppShell } from '@/components/AppShell';
import { ColorAndMotionButton } from '@/components/ColorAndMotionPanel';
import { useProject } from '@/components/ProjectRoute';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const GO = 'btn-iris flex w-full items-center justify-center rounded-full py-2 text-[13.5px] font-medium disabled:opacity-50';

/** 要显卡做的声音：写台词出配音，写感觉出配乐。做好自动进剪辑器的素材。 */
const SoundMaker: React.FC<{ projectId: string; working: boolean }> = ({ projectId, working }) => {
  const runAudioJob = useStudioStore((s) => s.runAudioJob);
  const [speech, setSpeech] = useState('');
  const [music, setMusic] = useState('');
  return (
    <Popover.Root>
      <Popover.Trigger data-testid="sound-maker" className="flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]">
        {working ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <AudioLines className="h-3.5 w-3.5 text-[var(--muted)]" />}
        配音配乐
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className="z-50 w-[340px] space-y-5 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-4 text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <Link to={`/projects/${projectId}/sound`} data-testid="open-sound" className="flex items-center justify-between rounded-xl border border-[var(--border)] px-3 py-2.5 text-[13.5px] hover:border-[var(--accent)]">
            逐句配音、音效和配乐
            <ArrowRight className="h-4 w-4 text-[var(--muted)]" />
          </Link>
          <form
            className="space-y-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              void runAudioJob(projectId, 'audio.tts', { text: speech.trim() });
            }}
          >
            <label className="block space-y-2 text-[13px]">
              <span>念出来</span>
              <textarea rows={3} value={speech} onChange={(e) => setSpeech(e.target.value)} placeholder="写下要念的话" className={FIELD} />
            </label>
            <button type="submit" disabled={!speech.trim()} className={GO}>
              生成配音
            </button>
          </form>
          <form
            className="space-y-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              void runAudioJob(projectId, 'audio.music', { prompt: music.trim() });
            }}
          >
            <label className="block space-y-2 text-[13px]">
              <span>配一段音乐</span>
              <textarea rows={2} value={music} onChange={(e) => setMusic(e.target.value)} placeholder="什么感觉？比如：清晨，安静，一点点钢琴" className={FIELD} />
            </label>
            <button type="submit" disabled={!music.trim()} className={GO}>
              生成配乐
            </button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** 专业手动：完整开放 OpenReel 原生剪辑工作台（AssetsPanel / AutoReframe / ProxyIngest / ExportDialog），仅保留顶栏快捷同步与配音配乐入口。 */
export const ManualEditorPage: React.FC = () => {
  const { t } = useTranslation();
  const project = useProject();
  const { theme, locale, shortcuts, resetLayoutVersion, jobs, watchRun, selectProject, setToast } = useStudioStore();
  const [params] = useSearchParams();
  const editor = useRef<HTMLIFrameElement>(null);
  const [proxyStatus, setProxyStatus] = useState({ generating: 0, ready: 0 });

  const send = useCallback((message: object) => editor.current?.contentWindow?.postMessage(message, location.origin), []);
  const syncAll = useCallback(() => {
    send({ type: 'theme', theme });
    send({ type: 'locale', locale });
    send({ type: 'shortcuts', map: shortcuts });
  }, [send, theme, locale, shortcuts]);

  const mine = jobs[project.id] ?? [];
  const done = mine.filter((j) => j.state === 'succeeded').length;

  useEffect(() => void watchRun(project.id), [project.id, watchRun]);
  useEffect(() => send({ type: 'theme', theme }), [send, theme]);
  useEffect(() => send({ type: 'locale', locale }), [send, locale]);
  useEffect(() => send({ type: 'shortcuts', map: shortcuts }), [send, shortcuts]);
  useEffect(() => {
    if (resetLayoutVersion > 0) send({ type: 'reset-layout' });
  }, [send, resetLayoutVersion]);
  useEffect(() => send({ type: 'media' }), [send, done]);
  useEffect(() => {
    const hear = (e: MessageEvent<{ from?: string; type?: string; message?: string; generating?: number; ready?: number; width?: number; height?: number; clips?: number }>) => {
      if (e.origin !== location.origin || e.data?.from !== 'editor') return;
      if (e.data.type === 'saved') void selectProject(project.id);
      if (e.data.type === 'error' && e.data.message) setToast(e.data.message);
      if (e.data.type === 'proxy-status') setProxyStatus({ generating: Number(e.data.generating ?? 0), ready: Number(e.data.ready ?? 0) });
      if (e.data.type === 'dropped') setToast(t('editor.droppedToast', { defaultValue: '素材已插入时间线' }));
      if (e.data.type === 'reframed') {
        setToast(t('editor.reframedToast', { width: e.data.width ?? 0, height: e.data.height ?? 0, clips: e.data.clips ?? 0, defaultValue: '已完成智能重构图（{{width}}×{{height}}，处理 {{clips}} 个片段）' }));
      }
    };
    window.addEventListener('message', hear);
    return () => window.removeEventListener('message', hear);
  }, [project.id, selectProject, setToast, t]);

  const toolbarActions = (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        data-testid="open-editor-media"
        onClick={() => send({ type: 'open-media' })}
        title={t('editor.openNativeMedia', { defaultValue: '切到剪辑器原生媒体库' })}
        className="flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]"
      >
        <FolderOpen className="h-3.5 w-3.5 text-[var(--muted)]" />
        <span className="hidden 2xl:inline">{t('editor.mediaLibrary', { defaultValue: '媒体库' })}</span>
      </button>
      <span
        data-testid="proxy-status-chip"
        title={proxyStatus.generating > 0 ? t('editor.proxyGenerating', { count: proxyStatus.generating, defaultValue: '代理预览生成中（{{count}}）' }) : t('editor.proxyReady', { defaultValue: '代理预览已开启' })}
        className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium ${proxyStatus.generating > 0 ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)]'}`}
      >
        {proxyStatus.generating > 0 ? <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)] motion-reduce:animate-none" /> : <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" />}
        <span className="hidden 2xl:inline">{proxyStatus.generating > 0 ? t('editor.proxyGenerating', { count: proxyStatus.generating, defaultValue: '代理预览生成中（{{count}}）' }) : t('editor.proxyReady', { defaultValue: '代理预览已开启' })}</span>
      </span>
      <ColorAndMotionButton project={project} onMotionCreated={() => send({ type: 'media' })} />
      <SoundMaker projectId={project.id} working={mine.some((j) => j.kind.startsWith('audio.') && !JOB_ENDED.includes(j.state))} />
    </div>
  );

  const frameQuery = new URLSearchParams({
    project: project.id,
    shot: params.get('shot') ?? '',
    cut: params.get('cut') ?? '',
    ...(params.get('chapter') ? { chapter: params.get('chapter')! } : {}),
  }).toString();

  return (
    <AppShell inWorkspace onExport={() => send({ type: 'export' })} actions={toolbarActions}>
      <iframe
        ref={editor}
        data-testid="editor-frame"
        title="剪辑"
        onLoad={syncAll}
        src={`/editor/?${frameQuery}`}
        allow="fullscreen; microphone; camera; display-capture; clipboard-write"
        className="block h-full w-full border-0 bg-[var(--bg)]"
      />
    </AppShell>
  );
};

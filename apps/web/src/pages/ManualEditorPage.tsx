import React, { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ArrowRight, AudioLines, Loader2 } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';

import { AppShell } from '@/components/AppShell';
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
      <Popover.Trigger data-testid="sound-maker" className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)]">
        {working ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <AudioLines className="h-3.5 w-3.5" />}
        配音配乐
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className="z-50 w-[340px] space-y-5 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-4 text-[var(--text)] shadow-2xl">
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

/** 专业手动：剪辑界面整个是 OpenReel，这里只管主题、导出和素材进出。 */
export const ManualEditorPage: React.FC = () => {
  const project = useProject();
  const { theme, jobs, watchRun, selectProject, setToast } = useStudioStore();
  const [params] = useSearchParams();
  const editor = useRef<HTMLIFrameElement>(null);
  const send = (message: object) => editor.current?.contentWindow?.postMessage(message, location.origin);
  const mine = jobs[project.id] ?? [];
  const done = mine.filter((j) => j.state === 'succeeded').length;

  useEffect(() => void watchRun(project.id), [project.id, watchRun]);
  useEffect(() => send({ type: 'theme', theme }), [theme]);
  useEffect(() => send({ type: 'media' }), [done]);
  useEffect(() => {
    const hear = (e: MessageEvent<{ from?: string; type?: string; message?: string }>) => {
      if (e.origin !== location.origin || e.data.from !== 'editor') return;
      if (e.data.type === 'saved') void selectProject(project.id);
      if (e.data.type === 'error') setToast(e.data.message!);
    };
    window.addEventListener('message', hear);
    return () => window.removeEventListener('message', hear);
  }, [project.id, selectProject, setToast]);

  return (
    <AppShell inWorkspace onExport={() => send({ type: 'export' })} actions={<SoundMaker projectId={project.id} working={mine.some((j) => j.kind.startsWith('audio.') && !JOB_ENDED.includes(j.state))} />}>
      <iframe ref={editor} data-testid="editor-frame" title="剪辑" src={`/editor/?project=${project.id}&shot=${params.get('shot') ?? ''}&cut=${params.get('cut') ?? ''}`} allow="fullscreen; microphone; camera; display-capture; clipboard-write" className="block h-full w-full border-0 bg-[var(--bg)]" />
    </AppShell>
  );
};

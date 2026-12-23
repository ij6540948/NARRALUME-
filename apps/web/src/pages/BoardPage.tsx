import React, { useCallback, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Bot, Keyboard, Loader2 } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { PrevizPicks } from '@/components/PrevizPicks';
import { useProject } from '@/components/ProjectRoute';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

const ROUND = 'flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]';

/** 无限画布和三维预演台：界面整个是 Toonflow，这里管打开哪个项目、明暗，和把做好的东西收回项目。 */
export const BoardPage: React.FC<{ view: 'canvas' | 'stage' }> = ({ view }) => {
  const project = useProject();
  const { id } = project;
  const { theme, selectProject, setToast } = useStudioStore();
  const [params] = useSearchParams();
  const [asset, shot] = [params.get('asset') ?? '', params.get('shot') ?? ''];
  const first = useRef(theme);
  const board = useRef<HTMLIFrameElement>(null);
  const { data, error, refetch, isFetching } = useQuery({ queryKey: ['canvas', id, view, asset, shot], queryFn: () => narralumeApi.openCanvas(id, first.current, asset ? asset.split(',') : [], shot), gcTime: 0, retry: 2, refetchOnWindowFocus: false });
  // 在预演台点了“导出到素材库”，几秒后就问用在哪些镜头上
  const samples = useQuery({ queryKey: ['stage-exports', id], queryFn: () => narralumeApi.stageExports(id), enabled: Boolean(data) && view === 'stage', refetchInterval: 5000, gcTime: 0 });
  const batch = samples.data?.items[0];
  const send = useCallback((message: object) => data && board.current?.contentWindow?.postMessage(message, data.url), [data]);

  useEffect(() => {
    if (!data || theme === first.current) return;
    first.current = theme;
    void narralumeApi.canvasLook(theme).then(() => send({ type: 'look' }));
  }, [theme, data, send]);

  // 画布里做出来的东西隔一会儿收一次，离开时再收一次
  useEffect(() => {
    if (!data) return;
    const collect = () =>
      narralumeApi.collectCanvas(id).then(
        ({ added, changed }) => {
          if (added) setToast(`画布里新做的 ${added} 个素材已放进项目`);
          if (added || changed) void selectProject(id);
        },
        (err: Error) => setToast(`画布里的改动还没收进项目：${err.message}`),
      );
    const timer = window.setInterval(() => void collect(), 20000);
    return () => {
      window.clearInterval(timer);
      void collect();
    };
  }, [data, id, selectProject, setToast]);

  const actions = (
    <>
      <button type="button" className={ROUND} title="对话模型、技能和插件" aria-label="对话模型、技能和插件" onClick={() => send({ type: 'settings' })}>
        <Bot className="h-4 w-4" />
      </button>
      <button type="button" className={ROUND} title="按键说明" aria-label="按键说明" onClick={() => send({ type: 'keys' })}>
        <Keyboard className="h-4 w-4" />
      </button>
    </>
  );

  return (
    <AppShell inWorkspace actions={actions}>
      {batch && <PrevizPicks key={batch.folder} project={project} batch={batch} from={shot} onDone={() => void samples.refetch()} />}
      {data ? (
        <iframe ref={board} data-testid="board-frame" title={view === 'stage' ? '三维预演台' : '画布'} src={`${data.url}?${new URLSearchParams({ view, directory: view === 'stage' ? data.stage : data.directory, name: data.name })}`} allow="fullscreen; clipboard-read; clipboard-write; microphone" className="block h-full w-full border-0 bg-[var(--bg)]" />
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-4 text-[14px] text-[var(--muted)]">
          {error && !isFetching ? (
            <>
              <p role="alert">{error.message}</p>
              <button type="button" onClick={() => void refetch()} className="btn-iris rounded-full px-5 py-2 text-[13.5px]">
                再试一次
              </button>
            </>
          ) : (
            <>
              <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" />
              <p>{view === 'stage' ? '正在搭预演台' : '正在铺开画布'}</p>
            </>
          )}
        </div>
      )}
    </AppShell>
  );
};

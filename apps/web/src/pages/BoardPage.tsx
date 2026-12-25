import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Bot, Cuboid, Keyboard, LayoutGrid, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { AppShell } from '@/components/AppShell';
import { PrevizPicks } from '@/components/PrevizPicks';
import { useProject } from '@/components/ProjectRoute';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

const StagePreviz3D = lazy(() => import('@/components/StagePreviz3D'));
const ROUND = 'flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]';

/** 无限画布和三维预演台：使用 Radix Tabs 在 Toonflow 二维故事板画布与交互式三维机位预演舞台之间无缝切换。 */
export const BoardPage: React.FC<{ view: 'canvas' | 'stage' }> = ({ view }) => {
  const { t } = useTranslation();
  const project = useProject();
  const { id } = project;
  const { theme, selectProject, setToast } = useStudioStore();
  const [params] = useSearchParams();
  const [asset, shot] = [params.get('asset') ?? '', params.get('shot') ?? ''];
  const [activeTab, setActiveTab] = useState<'canvas2d' | 'previz3d'>(view === 'stage' ? 'previz3d' : 'canvas2d');
  const first = useRef(theme);
  const board = useRef<HTMLIFrameElement>(null);
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ['canvas', id, view, asset, shot],
    queryFn: () => narralumeApi.openCanvas(id, first.current, asset ? asset.split(',') : [], shot),
    enabled: activeTab === 'canvas2d',
    gcTime: 0,
    retry: 2,
    refetchOnWindowFocus: false,
  });
  const samples = useQuery({ queryKey: ['stage-exports', id], queryFn: () => narralumeApi.stageExports(id), enabled: Boolean(data) && view === 'stage' && activeTab === 'canvas2d', refetchInterval: 5000, gcTime: 0 });
  const batch = samples.data?.items[0];
  const send = useCallback((message: object) => data && board.current?.contentWindow?.postMessage(message, data.url), [data]);

  useEffect(() => { setActiveTab(view === 'stage' ? 'previz3d' : 'canvas2d'); }, [view]);

  useEffect(() => {
    if (!data || theme === first.current) return;
    first.current = theme;
    void narralumeApi.canvasLook(theme).then(() => send({ type: 'look' }));
  }, [theme, data, send]);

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

  const actions = activeTab === 'canvas2d' ? (
    <>
      <button type="button" className={ROUND} title="对话模型、技能和插件" aria-label="对话模型、技能和插件" onClick={() => send({ type: 'settings' })}>
        <Bot className="h-4 w-4" />
      </button>
      <button type="button" className={ROUND} title="按键说明" aria-label="按键说明" onClick={() => send({ type: 'keys' })}>
        <Keyboard className="h-4 w-4" />
      </button>
    </>
  ) : undefined;

  return (
    <AppShell inWorkspace actions={actions}>
      {batch && <PrevizPicks key={batch.folder} project={project} batch={batch} from={shot} onDone={() => void samples.refetch()} />}
      <Tabs.Root value={activeTab} onValueChange={(v) => setActiveTab(v as 'canvas2d' | 'previz3d')} className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--rail-bg)] px-4 py-2">
          <Tabs.List aria-label={t('nav.canvasAndStage', { defaultValue: '画布和预演' })} className="studio-tabs-list">
            <Tabs.Trigger value="canvas2d" data-testid="board-tab-canvas2d" className="studio-tab-trigger">
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>{t('stage3d.tabCanvas2d', { defaultValue: '二维故事板画布' })}</span>
            </Tabs.Trigger>
            <Tabs.Trigger value="previz3d" data-testid="board-tab-previz3d" className="studio-tab-trigger">
              <Cuboid className="h-3.5 w-3.5" />
              <span>{t('stage3d.tabPreviz3d', { defaultValue: '三维机位预演舞台' })}</span>
            </Tabs.Trigger>
          </Tabs.List>
          <span className="hidden text-[12px] text-[var(--muted)] sm:inline">
            {activeTab === 'previz3d'
              ? t('stage3d.stageSubtitle', { defaultValue: '自由拖拽机位、布光与导入三维模型，一键拍下关键帧存入素材库' })
              : t('stage3d.canvasSubtitle', { defaultValue: '无限二维故事板与参考拼贴画布' })}
          </span>
        </div>

        <Tabs.Content value="canvas2d" className="min-h-0 flex-1">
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
        </Tabs.Content>

        <Tabs.Content value="previz3d" className="min-h-0 flex-1">
          <Suspense fallback={<div className="flex h-full items-center justify-center gap-2 text-[13.5px] text-[var(--muted)]"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />{t('stage3d.loading', { defaultValue: '正在加载三维预演舞台…' })}</div>}>
            <StagePreviz3D project={project} shotId={shot} />
          </Suspense>
        </Tabs.Content>
      </Tabs.Root>
    </AppShell>
  );
};

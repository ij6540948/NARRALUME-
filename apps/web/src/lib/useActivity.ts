import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { narralumeApi } from './api';
import { useStudioStore } from '@/store/useStudioStore';
import type { LiveWriting, ProjectActivity } from './types';

/** 这部片子的制作现场。主控一有变化就推过来，AI 写的字也是边写边推。 */
export function useActivity(projectId: string): ProjectActivity | undefined {
  const cache = useQueryClient();
  const watchRun = useStudioStore((s) => s.watchRun);
  const { data } = useQuery({ queryKey: ['activity', projectId], queryFn: () => narralumeApi.activity(projectId) });
  useEffect(() => {
    const key = ['activity', projectId];
    const source = new EventSource(`/api/v1/events?project_id=${projectId}`);
    source.addEventListener('change', () => {
      void cache.invalidateQueries({ queryKey: key });
      void watchRun(projectId);
    });
    source.addEventListener('writing', (e) => {
      const writing = JSON.parse((e as MessageEvent<string>).data) as LiveWriting | null;
      cache.setQueryData<ProjectActivity>(key, (old) => old && { ...old, writing });
    });
    return () => source.close();
  }, [cache, projectId, watchRun]);
  return data;
}

/** 只听某一处 AI 正在写什么。 */
export function useWriting(key: string): LiveWriting | null {
  const [writing, setWriting] = useState<LiveWriting | null>(null);
  useEffect(() => {
    if (!key) return;
    const source = new EventSource(`/api/v1/events?project_id=${key}`);
    source.addEventListener('writing', (e) => setWriting(JSON.parse((e as MessageEvent<string>).data) as LiveWriting | null));
    return () => {
      source.close();
      setWriting(null);
    };
  }, [key]);
  return writing;
}

/** 每秒走一下的钟，只在有活在做时用。 */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

/** 说人话的时长。 */
export function spell(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  return `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
}

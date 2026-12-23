import { useQueryClient } from '@tanstack/react-query';
import { Copy, FolderInput, Pencil, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import type { Action } from '@/components/Actions';
import { narralumeApi } from '@/lib/api';
import type { ProjectRecord, SeriesRecord } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

/** 项目墙和首页共用的项目操作。删除先进回收站，弹条上能马上撤回。 */
export function useProjectActions(series: SeriesRecord[] = [], onRename?: (id: string) => void) {
  const { bootstrap, setToast } = useStudioStore();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const refresh = async () => {
    await bootstrap();
    void cache.invalidateQueries({ queryKey: ['trash'] });
    void cache.invalidateQueries({ queryKey: ['series'] });
  };
  const attempt = async (work: () => Promise<unknown>) => {
    try {
      await work();
      await refresh();
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const trash = (ids: string[]) =>
    attempt(async () => {
      await narralumeApi.trashProjects(ids);
      toast(`${ids.length} 个项目进了回收站`, { id: 'undo', duration: 8000, action: { label: '撤回', onClick: () => void attempt(() => narralumeApi.trashProjects(ids, false)) } });
    });
  const move = (ids: string[], seriesId: string) => attempt(() => narralumeApi.arrangeProjects(ids, { series_id: seriesId }));
  const moves = (ids: string[], inSeries: boolean) => [...series.map((s) => ({ label: s.title, run: () => void move(ids, s.id) })), ...(inSeries ? [{ label: '从系列里拿出来', run: () => void move(ids, '') }] : [])];
  const of = (p: ProjectRecord): Action[] => [
    ...(onRename ? [{ label: '改名', icon: Pencil, run: () => onRename(p.id) }] : []),
    { label: '复制一份', icon: Copy, run: () => void attempt(() => narralumeApi.duplicateProject(p.id)) },
    ...(series.length ? [{ label: '放进系列', icon: FolderInput, more: moves([p.id], Boolean(p.series_id)) }] : []),
    { label: '删除', icon: Trash2, danger: true, run: () => void trash([p.id]) },
  ];
  return { of, trash, moves, attempt, open: (p: ProjectRecord) => navigate(`/projects/${p.id}/${p.active_mode || 'guided'}`) };
}

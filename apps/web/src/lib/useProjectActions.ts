import { useQueryClient } from '@tanstack/react-query';
import { Copy, FolderInput, Package, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import type { Action } from '@/components/Actions';
import { narralumeApi } from '@/lib/api';
import type { ProjectRecord, SeriesRecord } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

/** Shared project actions for Home and Projects wall, including offline bundle export (A02-08). */
export function useProjectActions(series: SeriesRecord[] = [], onRename?: (id: string) => void) {
  const { t } = useTranslation();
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
  const exportBundle = async (p: ProjectRecord) => {
    try {
      const res = await narralumeApi.exportProjectBundle(p.id);
      if (res.download_url) {
        const a = document.createElement('a');
        a.href = res.download_url;
        a.download = res.filename || res.delivery_filename || `${p.title}.narralume.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      toast(t('projects.bundleExported'));
    } catch (err) {
      setToast((err as Error).message || t('projects.bundleExportFailed'));
    }
  };
  const trash = (ids: string[]) =>
    attempt(async () => {
      await narralumeApi.trashProjects(ids);
      toast(t('projects.movedToTrash', { count: ids.length }), {
        id: 'undo',
        duration: 8000,
        action: { label: t('projects.undo'), onClick: () => void attempt(() => narralumeApi.trashProjects(ids, false)) },
      });
    });
  const move = (ids: string[], seriesId: string) => attempt(() => narralumeApi.arrangeProjects(ids, { series_id: seriesId }));
  const moves = (ids: string[], inSeries: boolean) => [
    ...series.map((s) => ({ label: s.title, run: () => void move(ids, s.id) })),
    ...(inSeries ? [{ label: t('projects.removeFromSeries'), run: () => void move(ids, '') }] : []),
  ];
  const of = (p: ProjectRecord): Action[] => [
    ...(onRename ? [{ label: t('projects.rename'), icon: Pencil, run: () => onRename(p.id) }] : []),
    { label: t('projects.duplicate'), icon: Copy, run: () => void attempt(() => narralumeApi.duplicateProject(p.id)) },
    { label: t('projects.exportBundle'), icon: Package, run: () => void exportBundle(p) },
    ...(series.length ? [{ label: t('projects.moveToSeries'), icon: FolderInput, more: moves([p.id], Boolean(p.series_id)) }] : []),
    { label: t('projects.delete'), icon: Trash2, danger: true, run: () => void trash([p.id]) },
  ];
  return { of, trash, moves, attempt, exportBundle, open: (p: ProjectRecord) => navigate(`/projects/${p.id}/${p.active_mode || 'guided'}`) };
}

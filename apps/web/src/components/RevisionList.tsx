import React from 'react';
import { Undo2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';

import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { ProjectRecord } from '@/lib/types';

const REVISION_NAMES: Record<string, string> = {
  'project.create': '新建项目',
  'project.restore': '恢复版本',
  update_meta: '修改项目设置',
  update_script: '修改剧本',
  add_shot: '添加镜头',
  update_shot: '修改镜头',
  delete_shot: '删除镜头',
  reorder_shots: '调整镜头顺序',
  'director.storyboard': 'AI 导演写好分镜',
  'shot.own_media': '镜头换成自己的素材',
  'director.script': '修改剧本台词',
  'agent.apply_plan': '采用 AI 导演方案',
  'shot.select_take': '镜头换版本',
  'timeline.replace_tracks': '剪辑时间线',
  'timeline.update_color': '调色',
};

/** 项目的每次修改，点一下就能恢复。 */
export const RevisionList: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const rollback = useStudioStore((s) => s.rollbackProjectRevision);
  const { data, error } = useQuery({ queryKey: ['revisions', project.id, project.current_revision], queryFn: () => narralumeApi.listRevisions(project.id) });
  if (error) return <p role="alert" className="py-4 text-center text-[12.5px] text-[var(--muted)]">{error.message}</p>;
  return (
    <ul className="space-y-2 text-[12.5px]">
      {data?.items.slice(0, 60).map((rev) => {
        const now = rev.id === project.current_revision;
        return (
          <li key={rev.id} className={`flex items-center justify-between gap-2 rounded-xl border p-3 ${now ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)]/45'}`}>
            <div className="min-w-0">
              <div className="truncate font-medium text-[var(--text)]">{REVISION_NAMES[rev.command] ?? '修改项目'}</div>
              <div className="timecode text-[11px] text-[var(--muted-dim)]">{new Date(rev.created_at).toLocaleString('zh-CN', { hour12: false })}</div>
            </div>
            {now ? (
              <span className="shrink-0 text-[11.5px] text-[var(--accent)]">当前</span>
            ) : (
              <button type="button" onClick={() => void rollback(project.id, rev.id)} className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)]">
                <Undo2 className="h-3 w-3" />
                <span>恢复</span>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
};

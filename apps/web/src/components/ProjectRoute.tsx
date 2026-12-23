import React, { createContext, useContext, useEffect } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';

import { AppShell } from './AppShell';
import { useStudioStore } from '@/store/useStudioStore';
import type { ProjectRecord } from '@/lib/types';

const CurrentProject = createContext<ProjectRecord | null>(null);

/** 工作台页面里正在做的项目，一定是主控里真实存在的。 */
export function useProject(): ProjectRecord {
  const project = useContext(CurrentProject);
  if (!project) throw new Error('useProject 只能用在 ProjectRoute 里面');
  return project;
}

export const Notice: React.FC<{ title: string; text: string; children?: React.ReactNode }> = ({ title, text, children }) => (
  <AppShell>
    <div className="mx-auto flex max-w-[520px] flex-col items-center px-6 py-28 text-center" data-testid="studio-notice">
      <h1 className="text-[20px] font-semibold text-[var(--text)]">{title}</h1>
      <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--muted)]">{text}</p>
      <div className="mt-6 flex gap-3">{children}</div>
    </div>
  </AppShell>
);

/** 工作台只打开主控里真实存在的项目。 */
export const ProjectRoute: React.FC<{ mode?: string; children: React.ReactNode }> = ({ mode, children }) => {
  const { projectId } = useParams<{ projectId: string }>();
  const { ready, backendOnline, projects, activeProjectId, selectProject, bootstrap } = useStudioStore();
  const project = projects.find((p) => p.id === projectId);

  useEffect(() => {
    if (projectId && backendOnline) void selectProject(projectId);
  }, [projectId, backendOnline, selectProject]);

  if (!ready) return <Notice title="正在连接主控…" text="马上就好。" />;
  if (!backendOnline)
    return (
      <Notice title="主控没有连接" text="项目都存在主控里。请确认“叙光主控”已经打开，再点重新连接。">
        <button type="button" onClick={() => void bootstrap()} className="btn-iris rounded-full px-5 py-2 text-[13.5px]">
          重新连接
        </button>
      </Notice>
    );
  if (!projectId && activeProjectId) return <Navigate to={`/projects/${activeProjectId}/${mode}`} replace />;
  if (!project)
    return (
      <Notice title={projectId ? '找不到这个项目' : '还没有项目'} text="到首页写下你的想法，就能开始第一部作品。">
        <Link to="/" className="btn-iris rounded-full px-5 py-2 text-[13.5px]">
          去首页
        </Link>
      </Notice>
    );
  if (!project.shots) return <Notice title="正在打开项目…" text={project.title} />;
  return (
    <CurrentProject.Provider key={project.id} value={project}>
      {children}
    </CurrentProject.Provider>
  );
};

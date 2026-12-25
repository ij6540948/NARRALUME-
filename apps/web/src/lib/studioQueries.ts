import { QueryObserver, useQuery } from '@tanstack/react-query';

import { narralumeApi } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import type { CapabilitiesResponse, JobRecord, ProjectRecord, WorkflowRunState } from '@/lib/types';

export const RUN_ENDED_STATES = ['SUCCEEDED', 'FAILED', 'CANCELED'];
export const JOB_ENDED_STATES = ['succeeded', 'failed', 'cancelled'];

export const studioKeys = {
  health: ['studio', 'health'] as const,
  projects: (query = '') => ['studio', 'projects', query] as const,
  project: (projectId: string) => ['studio', 'project', projectId] as const,
  capabilities: ['capabilities'] as const,
  latestRun: (projectId: string) => ['studio', 'latestRun', projectId] as const,
  workflowRun: (runId: string) => ['studio', 'workflowRun', runId] as const,
  jobs: (projectId: string) => ['studio', 'jobs', projectId] as const,
  allJobs: ['studio', 'jobs', '__all__'] as const,
  progress: (projectId: string) => ['studio', 'progress', projectId] as const,
};

export interface ProjectProgressSnapshot {
  run: WorkflowRunState | null;
  jobs: JobRecord[];
  fingerprint: string;
  active: boolean;
}

export function computeRunFingerprint(run: WorkflowRunState | null | undefined, jobs: JobRecord[] | undefined): string {
  const runPart = run ? `${run.id}:${run.state}:${run.steps.map((s) => `${s.step_id}=${s.state}`).join(',')}` : 'none';
  const jobPart = (jobs ?? [])
    .map((j) => {
      const updated = (j as JobRecord & { updated_at?: string }).updated_at ?? j.created_at ?? '';
      return `${j.id}=${j.state}:${j.progress ?? ''}:${updated}:${j.outputs?.length ?? 0}`;
    })
    .join(',');
  return `${runPart}|${jobPart}`;
}

export function isProgressActive(run: WorkflowRunState | null | undefined, jobs: JobRecord[]): boolean {
  const runActive = Boolean(run && !RUN_ENDED_STATES.includes(run.state));
  const jobsActive = jobs.some((j) => !JOB_ENDED_STATES.includes(j.state));
  return runActive || jobsActive;
}

export async function fetchProjectProgress(projectId: string): Promise<ProjectProgressSnapshot> {
  const [run, page] = await Promise.all([narralumeApi.latestRun(projectId), narralumeApi.listJobs(projectId)]);
  const jobs = page.items;
  queryClient.setQueryData(studioKeys.latestRun(projectId), run);
  queryClient.setQueryData(studioKeys.jobs(projectId), jobs);
  return {
    run,
    jobs,
    fingerprint: computeRunFingerprint(run, jobs),
    active: isProgressActive(run, jobs),
  };
}

export function useProjectsQuery(query = '', enabled = true) {
  return useQuery<{ items: ProjectRecord[]; total: number }>({
    queryKey: studioKeys.projects(query),
    queryFn: () => narralumeApi.listProjects(query || undefined),
    enabled,
  });
}

export function useCapabilitiesQuery(enabled = true, initialData?: CapabilitiesResponse) {
  return useQuery<CapabilitiesResponse>({
    queryKey: studioKeys.capabilities,
    queryFn: () => narralumeApi.getCapabilities(),
    enabled,
    initialData,
  });
}

export function useProjectJobsQuery(projectId: string, enabled = true) {
  return useQuery<JobRecord[]>({
    queryKey: studioKeys.jobs(projectId),
    queryFn: async () => (await narralumeApi.listJobs(projectId)).items,
    enabled: enabled && Boolean(projectId),
    refetchInterval: (q) => {
      const list = q.state.data ?? [];
      return list.some((j) => !JOB_ENDED_STATES.includes(j.state)) ? 2500 : false;
    },
    refetchIntervalInBackground: false,
  });
}

export function useWorkflowRunQuery(runId: string, enabled = true) {
  return useQuery<WorkflowRunState>({
    queryKey: studioKeys.workflowRun(runId),
    queryFn: () => narralumeApi.getWorkflowRun(runId),
    enabled: enabled && Boolean(runId),
    refetchInterval: (q) => (q.state.data && !RUN_ENDED_STATES.includes(q.state.data.state) ? 2500 : false),
    refetchIntervalInBackground: false,
  });
}

export function useProjectProgressQuery(projectId: string, enabled = true) {
  return useQuery<ProjectProgressSnapshot>({
    queryKey: studioKeys.progress(projectId),
    queryFn: () => fetchProjectProgress(projectId),
    enabled: enabled && Boolean(projectId),
    refetchInterval: (q) => (q.state.data?.active ? 2500 : false),
    refetchIntervalInBackground: false,
  });
}

/**
 * Subscribe to a project's workflow run and jobs via TanStack Query's QueryObserver
 * with native refetchInterval scheduling (replaces hand-written while/setTimeout loops).
 */
export function observeProjectProgress(
  projectId: string,
  handlers: {
    onData: (snapshot: ProjectProgressSnapshot) => void;
    onError: () => void;
    onSettled: () => void;
  },
): () => void {
  const observer = new QueryObserver<ProjectProgressSnapshot>(queryClient, {
    queryKey: studioKeys.progress(projectId),
    queryFn: () => fetchProjectProgress(projectId),
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.active ? 2500 : false),
    refetchIntervalInBackground: false,
    retry: false,
  });

  let closed = false;
  const unsubscribe = observer.subscribe((result) => {
    if (closed) return;
    if (result.isError) {
      handlers.onError();
      stop();
      return;
    }
    if (result.data && !result.isFetching) {
      handlers.onData(result.data);
      if (!result.data.active) {
        stop();
      }
    }
  });

  const stop = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    observer.destroy();
    handlers.onSettled();
  };

  void observer.refetch();
  return stop;
}

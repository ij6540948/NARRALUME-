import { useEffect, useState } from 'react';

import { narralumeApi } from '../lib/api';

export interface LivePreviewEntry {
  has_live_preview: boolean;
  active_job_id: string;
  active_job_kind: string;
  active_job_state: string;
  worker_id: string | null;
  gpu_name: string | null;
  shot_id: string | null;
  shot_title: string | null;
  step: number;
  total_steps: number;
  progress: number;
  preview_url: string | null;
  updated_at: string | null;
}

export interface LiveJobPreviewState {
  hasLivePreview: boolean;
  previewUrl: string | null;
  activeJobId: string | null;
  activeJobKind: string | null;
  activeJobState: string | null;
  shotId: string | null;
  step: number;
  totalSteps: number;
  progress: number;
  engineNote: string;
  concurrentJobsCount: number;
  activePreviews: LivePreviewEntry[];
  livePreviewEnabled: boolean;
  setLivePreviewEnabled: (v: boolean) => void;
}

const PREF_KEY = 'narralume_live_sampling_preview_v1';

/**
 * Subscribes politely to real ComfyUI WebSocket intermediate sampling frames via Controller
 * `/api/v1/projects/{id}/live-preview` ONLY when generation is active & tab is visible.
 * Zero 404 console errors when idle; users can toggle off to save LAN bandwidth.
 */
export function useLiveJobPreview(projectId: string | undefined, backendOnline: boolean, hasActiveWork: boolean): LiveJobPreviewState {
  const [livePreviewEnabled, setLivePreviewEnabledState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(PREF_KEY);
      return saved === null ? true : saved !== '0';
    } catch {
      return true;
    }
  });

  const setLivePreviewEnabled = (v: boolean) => {
    setLivePreviewEnabledState(v);
    try {
      localStorage.setItem(PREF_KEY, v ? '1' : '0');
    } catch {
      // ignore storage quota errors
    }
  };

  const [state, setState] = useState<Omit<LiveJobPreviewState, 'livePreviewEnabled' | 'setLivePreviewEnabled'>>({
    hasLivePreview: false,
    previewUrl: null,
    activeJobId: null,
    activeJobKind: null,
    activeJobState: null,
    shotId: null,
    step: 0,
    totalSteps: 0,
    progress: 0,
    engineNote: '当前无运行中推理任务',
    concurrentJobsCount: 0,
    activePreviews: [],
  });

  useEffect(() => {
    const isLocalPlaceholder =
      !projectId || projectId === 'workspace-default' || projectId === 'coast-light' || projectId.startsWith('proj-');
    if (isLocalPlaceholder || !backendOnline || !hasActiveWork) {
      setState((prev) =>
        prev.hasLivePreview || prev.activeJobId
          ? {
              hasLivePreview: false,
              previewUrl: null,
              activeJobId: null,
              activeJobKind: null,
              activeJobState: null,
              shotId: null,
              step: 0,
              totalSteps: 0,
              progress: 0,
              engineNote: '当前无运行中推理任务',
              concurrentJobsCount: 0,
              activePreviews: [],
            }
          : prev,
      );
      return;
    }
    if (!livePreviewEnabled) {
      setState((prev) => ({
        ...prev,
        hasLivePreview: false,
        previewUrl: null,
        activeJobId: prev.activeJobId || 'preview-paused',
        engineNote: '已手动关闭实时采样画面（节能省流）',
      }));
      return;
    }

    let cancelled = false;
    let reqSeq = 0;
    let appliedSeq = 0;
    const latestJobTs = new Map<string, string>();
    const poll = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      const mySeq = ++reqSeq;
      try {
        const res = await narralumeApi.getProjectLivePreview(projectId);
        if (cancelled || mySeq < appliedSeq) return;
        appliedSeq = mySeq;
        const incomingPreviews = Array.isArray(res.active_previews) ? res.active_previews : [];
        const monotonicPreviews = incomingPreviews.map((entry) => {
          const prevTs = latestJobTs.get(entry.active_job_id);
          if (entry.updated_at && (!prevTs || entry.updated_at >= prevTs)) {
            latestJobTs.set(entry.active_job_id, entry.updated_at);
            return entry;
          }
          return entry;
        });
        setState((prev) => {
          const incomingPrimaryTs = incomingPreviews[0]?.updated_at || null;
          const prevPrimaryTs = prev.activePreviews[0]?.updated_at || null;
          const keepPrevPreview =
            Boolean(prev.activeJobId && res.active_job_id === prev.activeJobId && incomingPrimaryTs && prevPrimaryTs && incomingPrimaryTs < prevPrimaryTs);
          return {
            hasLivePreview: keepPrevPreview ? prev.hasLivePreview : Boolean(res.has_live_preview),
            previewUrl: keepPrevPreview ? prev.previewUrl : res.preview_url || null,
            activeJobId: res.active_job_id || null,
            activeJobKind: res.active_job_kind || null,
            activeJobState: res.active_job_state || null,
            shotId: res.shot_id || null,
            step: keepPrevPreview ? prev.step : Number(res.step || 0),
            totalSteps: keepPrevPreview ? prev.totalSteps : Number(res.total_steps || 0),
            progress: keepPrevPreview ? prev.progress : Number(res.progress || 0),
            engineNote: res.engine_note || '',
            concurrentJobsCount: Number(res.concurrent_jobs_count || monotonicPreviews.length),
            activePreviews: monotonicPreviews,
          };
        });
      } catch {
        // Keep last honest state without spamming errors
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), 1800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [projectId, backendOnline, livePreviewEnabled, hasActiveWork]);

  return {
    ...state,
    livePreviewEnabled,
    setLivePreviewEnabled,
  };
}

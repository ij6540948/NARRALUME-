import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Film, Lock, Pause, Play, RefreshCw, RotateCcw, Send, ShieldBan, ShieldCheck, Volume2, VolumeX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { useConfirm } from '@/components/ConfirmDialog';
import { StudioSelect, StudioSlider } from '@/components/StudioControls';
import { ApiError, narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import { formatClock } from '@/lib/time';
import type { ReferenceCompareShot, ReferenceRevokeRequest } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY } from '@/pages/media/ui';
import { HypitAuthorityBar } from './viral/HypitAuthorityBar';

export interface ReferenceComparePanelProps {
  projectId?: string;
}

const ELEMENT_ACTIONS = [['keep', '保留'], ['swap', '替换'], ['lock', '锁定']] as const;

/** Side-by-side licensed reference comparison, rights revocation, shot keep/swap/lock, and non-destructive authority. */
export const ReferenceComparePanel: React.FC<ReferenceComparePanelProps> = ({ projectId }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { projects, backendOnline, setPublishing, setToast } = useStudioStore();
  const { confirm, dialog: confirmDialog } = useConfirm();

  const [pickedProjectId, setPickedProjectId] = useState(projectId ?? '');
  useEffect(() => { if (projectId) setPickedProjectId(projectId); }, [projectId]);

  const activeProjectId = useMemo(
    () => (pickedProjectId && projects.some((p) => p.id === pickedProjectId) ? pickedProjectId : projectId || projects[0]?.id || ''),
    [pickedProjectId, projectId, projects],
  );
  const activeProject = projects.find((p) => p.id === activeProjectId);
  const compareQuery = useQuery({ queryKey: ['reference-compare', activeProjectId], queryFn: () => narralumeApi.getReferenceCompare(activeProjectId), enabled: backendOnline && Boolean(activeProjectId), retry: false });
  const data = compareQuery.data;

  const refVideoRef = useRef<HTMLVideoElement>(null);
  const genVideoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [audioSide, setAudioSide] = useState<'both' | 'ref' | 'gen' | 'mute'>('both');
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [busyShotId, setBusyShotId] = useState('');
  const [revokeScope, setRevokeScope] = useState<ReferenceRevokeRequest['scope']>('stop_future_only');
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    [refVideoRef.current, genVideoRef.current].forEach((v) => {
      if (!v) return;
      v.pause();
      v.currentTime = 0;
    });
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setAudioSide('both');
  }, [activeProjectId]);

  const canShowOriginal = Boolean(data?.can_display_original_pixels);
  const refVideoUrl = canShowOriginal ? data?.reference_video_url || (data?.reference_asset_id ? `/api/v1/assets/${data.reference_asset_id}/content` : null) : null;
  const genVideoUrl = data?.generated_video_url || (data?.generated_asset_id ? `/api/v1/assets/${data.generated_asset_id}/content` : null);
  const shots = useMemo(() => [...(data?.shots ?? [])].sort((a, b) => a.order - b.order), [data?.shots]);
  const players = () => [refVideoRef.current, genVideoRef.current].filter((v): v is HTMLVideoElement => Boolean(v));

  const toggleSyncPlay = () => {
    const list = players();
    if (!list.length) return;
    if (playing) { list.forEach((v) => v.pause()); setPlaying(false); return; }
    const anchor = list[0].currentTime;
    list.forEach((v) => { if (Math.abs(v.currentTime - anchor) > 0.15) v.currentTime = anchor; void v.play().catch(() => undefined); });
    setPlaying(true);
  };

  const seekBoth = (sec: number) => {
    setCurrentTime(sec);
    players().forEach((v) => { v.currentTime = Number.isFinite(v.duration) ? Math.min(sec, v.duration) : sec; });
  };

  const handleElementAction = async (shot: ReferenceCompareShot, action: 'keep' | 'swap' | 'lock') => {
    if (!activeProjectId || busyShotId) return;
    setBusyShotId(shot.shot_id);
    try {
      await narralumeApi.setShotElementAction(activeProjectId, shot.shot_id, { action });
      await cache.invalidateQueries({ queryKey: ['reference-compare', activeProjectId] });
      toast(`镜头 ${shot.order} 已设为「${ELEMENT_ACTIONS.find(([id]) => id === action)?.[1]}」`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const ok = await confirm({ title: '镜头已锁定保护', description: `镜头 ${shot.order}《${shot.title}》处于锁定保护中，是否解锁并应用新操作？`, confirmLabel: '解锁并应用', danger: true });
        if (ok) {
          try {
            await narralumeApi.setShotElementAction(activeProjectId, shot.shot_id, { action, force_unlock: true });
            await cache.invalidateQueries({ queryKey: ['reference-compare', activeProjectId] });
            toast(`已解锁并更新镜头 ${shot.order}`);
          } catch (retryErr) { setToast(sanitizeVisibleText(retryErr instanceof Error ? retryErr.message : '更新失败')); }
        }
      } else { setToast(sanitizeVisibleText(err instanceof Error ? err.message : '更新镜头状态失败')); }
    } finally { setBusyShotId(''); }
  };

  const handleRevokeReference = async () => {
    if (!data?.reference_id || revoking) return;
    const scopeText = revokeScope === 'invalidate_derived' ? '撤回授权并作废已派生画面（保留合法原创）' : '撤回授权并停止后续复用';
    const ok = await confirm({ title: '撤回参考素材授权', description: `确认对《${data.reference_title || '关联参考片'}》执行「${scopeText}」？将立即隐藏原片像素并记入审计记录。`, confirmLabel: '确认撤回授权', danger: true });
    if (!ok) return;
    setRevoking(true);
    try {
      const res = await narralumeApi.revokeReference(data.reference_id, { scope: revokeScope, reason: '创作者在对照台撤回参考授权' });
      await Promise.all([cache.invalidateQueries({ queryKey: ['reference-compare', activeProjectId] }), cache.invalidateQueries({ queryKey: ['references'] })]);
      toast(`已撤回参考授权（取消任务 ${res.cancelled_job_ids.length} 项，合法原创已保留）`);
    } catch (err) { setToast(sanitizeVisibleText(err instanceof Error ? err.message : '撤回参考授权失败')); } finally { setRevoking(false); }
  };

  if (!activeProjectId) {
    return (
      <section data-testid="reference-compare-empty" className="surface-card flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
        <Film className="h-6 w-6 text-[var(--muted)]" />
        <p className="text-[14.5px] font-medium text-[var(--text)]">{t('refCompare.emptyTitle', { defaultValue: '还没有可对照的作品项目' })}</p>
        <p className="text-[13px] text-[var(--muted)]">{t('refCompare.emptyHint', { defaultValue: '先从首页或统一开工台创建作品后，即可在此对照授权原片并管理原生脚本派生。' })}</p>
      </section>
    );
  }

  return (
    <div data-testid="reference-compare-panel" className="space-y-5 pb-16">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-[17px] font-semibold text-[var(--text)]">{t('refCompare.heading', { defaultValue: '原片对照与非破坏派生工作台' })}</h2>
          {!projectId && projects.length > 0 && <StudioSelect testId="compare-project-select" ariaLabel="选择对照项目" value={activeProjectId} onValueChange={setPickedProjectId} options={projects.map((p) => ({ value: p.id, label: p.title }))} className="min-w-[200px]" />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data?.generated_asset_id && (
            <button
              type="button"
              data-testid="compare-panel-publish-btn"
              onClick={() =>
                setPublishing({
                  title: activeProject?.title || data.project_title || '成片作品',
                  assetId: data.generated_asset_id!,
                  projectId: activeProjectId,
                  runId: typeof activeProject?.settings?.selected_batch_run_id === 'string' ? activeProject.settings.selected_batch_run_id : undefined,
                  variantId: typeof activeProject?.settings?.selected_variant_id === 'string' ? activeProject.settings.selected_variant_id : undefined,
                })
              }
              className={PRIMARY}
            >
              <Send className="h-3.5 w-3.5" />
              <span>一键发布成片</span>
            </button>
          )}
          {data?.reference_id && !data.revoked && (
            <>
              <StudioSelect testId="revoke-scope-select" ariaLabel="撤权范围" value={revokeScope} onValueChange={(v) => setRevokeScope(v as ReferenceRevokeRequest['scope'])} options={[{ value: 'stop_future_only', label: '仅停止后续复用' }, { value: 'invalidate_derived', label: '作废派生（保原创）' }]} />
              <button type="button" data-testid="revoke-reference-btn" disabled={revoking} onClick={() => void handleRevokeReference()} className={`${PILL} text-[var(--error)]`}><ShieldBan className="h-3.5 w-3.5" /><span>{revoking ? '撤权中…' : '撤回参考授权'}</span></button>
            </>
          )}
          <button type="button" onClick={() => void compareQuery.refetch()} className={PILL}><RefreshCw className={`h-3.5 w-3.5 ${compareQuery.isFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} /><span>刷新</span></button>
        </div>
      </div>

      <HypitAuthorityBar projectId={activeProjectId} projectTitle={activeProject?.title} />

      <section className="surface-card space-y-4 p-5">
        {!canShowOriginal && (
          <div role="status" data-testid="compare-rights-banner" className="flex items-start gap-3 rounded-xl border border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-3 text-[13px]">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
            <div className="space-y-0.5">
              <p className="font-semibold text-[var(--text)]">原片像素权属保护生效中</p>
              <p className="text-[12.5px] text-[var(--text)]">{sanitizeVisibleText(data?.rights_notice) || '当前参考素材未授像素展示权或已撤回授权，系统严格隐藏原片画面，仅保留合法原创成片与逐镜头结构控制。'}</p>
            </div>
          </div>
        )}

        <div className={`grid grid-cols-1 gap-4 ${refVideoUrl ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : ''}`}>
          {refVideoUrl && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[12.5px] text-[var(--muted)]"><span className="font-medium text-[var(--text)]">授权参考原片：{data?.reference_title || '原片'}</span><span>{audioSide === 'both' || audioSide === 'ref' ? '发声' : '静音'}</span></div>
              <video ref={refVideoRef} src={refVideoUrl} muted={audioSide === 'gen' || audioSide === 'mute'} playsInline onLoadedMetadata={(e) => { const dur = e.currentTarget.duration || 0; setDuration((d) => Math.max(d, dur)); }} onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)} onEnded={() => setPlaying(false)} className="aspect-video w-full rounded-xl bg-black object-contain" />
            </div>
          )}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12.5px] text-[var(--muted)]"><span className="font-medium text-[var(--text)]">生成作品成片：{activeProject?.title || data?.project_title || '当前作品'}</span>{refVideoUrl && <span>{audioSide === 'both' || audioSide === 'gen' ? '发声' : '静音'}</span>}</div>
            {genVideoUrl ? (
              <video ref={genVideoRef} src={genVideoUrl} muted={Boolean(refVideoUrl) && (audioSide === 'ref' || audioSide === 'mute')} controls={!refVideoUrl} playsInline onLoadedMetadata={(e) => { const dur = e.currentTarget.duration || 0; setDuration((d) => Math.max(d, dur)); }} onTimeUpdate={(e) => !refVideoUrl && setCurrentTime(e.currentTarget.currentTime)} onEnded={() => setPlaying(false)} className="aspect-video w-full rounded-xl bg-black object-contain" />
            ) : (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--muted)]"><Film className="h-5 w-5" /><span>尚未合成整条成片，可先在下方逐镜头标注保留、替换或锁定</span></div>
            )}
          </div>
        </div>

        {(refVideoUrl || genVideoUrl) && (
          <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-subtle)] pt-3">
            <button type="button" data-testid="compare-sync-toggle" onClick={toggleSyncPlay} className={PRIMARY}>{playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}<span>{playing ? '同步暂停' : '同步播放'}</span></button>
            <button type="button" data-testid="compare-sync-reset" onClick={() => seekBoth(0)} className={PILL}><RotateCcw className="h-3.5 w-3.5" /><span>回到开头</span></button>
            <div className="flex min-w-[200px] flex-1 items-center gap-3">
              <span className="timecode text-[12px] text-[var(--muted)]">{formatClock(currentTime)}</span>
              <StudioSlider testId="compare-sync-scrubber" ariaLabel="同步对比进度条" min={0} max={Math.max(1, Math.ceil(duration * 10))} step={1} value={Math.round(currentTime * 10)} onValueChange={(v) => seekBoth(v / 10)} />
              <span className="timecode text-[12px] text-[var(--muted)]">{formatClock(duration)}</span>
            </div>
            {refVideoUrl && (
              <div role="group" aria-label="对比听音选择" className="flex items-center gap-1.5">
                {([['both', '双声道', Volume2], ['ref', '听原片', Volume2], ['gen', '听成片', Volume2], ['mute', '静音', VolumeX]] as const).map(([id, label, Icon]) => (
                  <button key={id} type="button" aria-pressed={audioSide === id} onClick={() => setAudioSide(id)} className={PILL}><Icon className="h-3.5 w-3.5" />{label}</button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <section className="surface-card overflow-hidden">
        <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h3 className="text-[15px] font-semibold text-[var(--text)]">逐镜头元素控制（保留 / 替换 / 锁定）</h3>
          <span className="metric-num text-[12px] text-[var(--muted)]">共 {shots.length} 个镜头</span>
        </header>
        {shots.length === 0 ? (
          <p className="px-5 py-10 text-center text-[13px] text-[var(--muted)]">该项目暂无镜头，生成分镜或只读物化后将自动列出。</p>
        ) : (
          <ul data-testid="compare-shots-table" className="divide-y divide-[var(--border-subtle)]">
            {shots.map((sh) => {
              const currentAct = sh.locked ? 'lock' : sh.element_action || 'keep';
              return (
                <li key={sh.shot_id} data-testid={`compare-shot-${sh.order}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-[13px]">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
                    <span className="metric-num rounded-md bg-[var(--surface-raised)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--text)]">镜头 {String(sh.order).padStart(2, '0')}</span>
                    <span className="truncate font-medium text-[var(--text)]">{sh.title}</span>
                    {sh.reference_start_s != null && (
                      <button
                        type="button"
                        data-testid={`shot-seek-${sh.order}`}
                        title="点击同步跳转到该镜头对应原片时刻"
                        onClick={() => seekBoth(sh.reference_start_s!)}
                        className="timecode inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11.5px] text-[var(--accent)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]"
                      >
                        <Play className="h-3 w-3" />
                        <span>
                          {formatClock(sh.reference_start_s)}
                          {sh.reference_end_s != null ? ` - ${formatClock(sh.reference_end_s)}` : ''}
                        </span>
                      </button>
                    )}
                    {sh.locked && <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]"><Lock className="h-3 w-3" />镜头锁定</span>}
                  </div>
                  <div role="group" aria-label={`镜头 ${sh.order} 元素处理`} className="flex items-center gap-1.5">
                    {ELEMENT_ACTIONS.map(([act, label]) => (
                      <button key={act} type="button" data-testid={`shot-action-${sh.order}-${act}`} disabled={busyShotId === sh.shot_id} aria-pressed={currentAct === act} onClick={() => void handleElementAction(sh, act)} className={PILL}>
                        {currentAct === act && <Check className="h-3 w-3 text-[var(--accent)]" />}<span>{label}</span>
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {confirmDialog}
    </div>
  );
};

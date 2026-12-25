import React, { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Eye, Loader2, MapPin } from 'lucide-react';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type AssetRecord, type ProjectRecord, type SceneReferenceEntry, type UnderstandAssetResponse } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';

/** Tab 1: Grounded media asset understanding & licensed scene references (A14-03 / A14-22). */
export const AgentMediaSceneTab: React.FC<{ projects: ProjectRecord[]; assets: AssetRecord[] }> = ({ projects, assets }) => {
  const { setToast } = useStudioStore();
  const [assetId, setAssetId] = useState('');
  const [question, setQuestion] = useState('');
  const [understandOut, setUnderstandOut] = useState<UnderstandAssetResponse | null>(null);

  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [license, setLicense] = useState('自拍原创授权');
  const [locationName, setLocationName] = useState('');
  const [refAssetId, setRefAssetId] = useState('__none__');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [notes, setNotes] = useState('');
  const [sceneRefs, setSceneRefs] = useState<SceneReferenceEntry[]>([]);

  const activeAssetId = assetId || assets[0]?.id || '';
  const activeProjectId = projectId || projects[0]?.id || '';

  const understandMutation = useMutation({
    mutationFn: () => narralumeApi.understandAsset({ asset_id: activeAssetId, project_id: activeProjectId || null, question: question.trim() }),
    onSuccess: (res) => { setUnderstandOut(res); setToast('已完成素材事实探针理解'); },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const sceneRefMutation = useMutation({
    mutationFn: () => narralumeApi.addSceneReference(activeProjectId, {
      title: title.trim(),
      source_license: license.trim(),
      location_name: locationName.trim(),
      asset_id: refAssetId === '__none__' ? null : refAssetId,
      coordinates: lat.trim() !== '' && lng.trim() !== '' ? { lat: Number(lat), lng: Number(lng) } : null,
      notes: notes.trim(),
    }),
    onSuccess: (res) => {
      setSceneRefs(res.scene_references ?? []);
      setTitle(''); setLocationName(''); setNotes(''); setLat(''); setLng('');
      setToast('场景参考已登记到项目设定');
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  return (
    <div className="space-y-4">
      <div className="surface-card space-y-3 p-4">
        <div className="flex items-center gap-2">
          <Eye className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h3 className="text-[14.5px] font-semibold text-[var(--text)]">音视频与图像素材理解（事实探针）</h3>
        </div>
        <p className="text-[12px] text-[var(--muted)]">直接提取本地文件真实关键帧时间戳与客观属性，不确定项诚实标注，绝不编造画面细节。</p>
        {assets.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)] p-4 text-[12.5px] text-[var(--muted)]">素材库暂无可分析素材，请先上传图片、视频或音频。</p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <StudioSelect ariaLabel="选择待理解素材" testId="understand-asset-select" value={activeAssetId} onValueChange={setAssetId} options={assets.slice(0, 40).map((a) => ({ value: a.id, label: a.original_name || `素材 ${a.id.slice(0, 8)}` }))} className="w-full" />
              <input data-testid="understand-question-input" aria-label="关注问题" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="关注问题（可选），例如：关键帧分布与分辨率" className={FIELD} />
            </div>
            <div className="flex justify-end">
              <button type="button" data-testid="understand-asset-btn" disabled={!activeAssetId || understandMutation.isPending} onClick={() => understandMutation.mutate()} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
                {understandMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}<span>执行事实理解</span>
              </button>
            </div>
          </div>
        )}
        {understandOut && (
          <div data-testid="understand-asset-result" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3.5 text-[12.5px]">
            <div className="flex flex-wrap gap-2">
              <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent)]">媒体类型：{sanitizeVisibleText(understandOut.media_kind)}</span>
              {understandOut.fabricated === false && <span className="rounded-md bg-[var(--success-soft)] px-2 py-0.5 text-[11.5px] text-[var(--success)]">真实文件探针（零编造）</span>}
            </div>
            <p className="text-[var(--text)]">{sanitizeVisibleText(understandOut.summary)}</p>
            {understandOut.frames.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {understandOut.frames.slice(0, 12).map((f) => (
                  <span key={f.frame_index} className="metric-num rounded-md bg-[var(--surface)] px-2 py-0.5 text-[11.5px] text-[var(--muted)]">第 {f.frame_index + 1} 帧 {f.timestamp_s.toFixed(2)}s</span>
                ))}
              </div>
            )}
            {understandOut.uncertainties.length > 0 && (
              <div className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-2.5 text-[12px] text-[var(--warning)]">
                <p className="font-medium">不确定项声明：</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">{understandOut.uncertainties.map((u, i) => <li key={i}>{sanitizeVisibleText(u)}</li>)}</ul>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="surface-card space-y-3 p-4">
        <div className="flex items-center gap-2">
          <MapPin className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h3 className="text-[14.5px] font-semibold text-[var(--text)]">场景与地点参考导入（带来源许可）</h3>
        </div>
        <p className="text-[12px] text-[var(--muted)]">登记实景参考、来源许可与可选地理坐标（不强制定位，无坐标同样可用）。</p>
        {projects.length === 0 ? (
          <p className="text-[12.5px] text-[var(--muted)]">请先创建一个项目后再登记场景参考。</p>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (title.trim() && license.trim()) sceneRefMutation.mutate(); }} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <StudioSelect ariaLabel="选择所属项目" testId="scene-ref-project-select" value={activeProjectId} onValueChange={setProjectId} options={projects.map((p) => ({ value: p.id, label: p.title }))} className="w-full" />
              <input required data-testid="scene-ref-title-input" aria-label="参考标题" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="参考标题 *，例如：老码头雾天渡口" className={FIELD} />
              <input required data-testid="scene-ref-license-input" aria-label="来源与版权许可" value={license} onChange={(e) => setLicense(e.target.value)} placeholder="来源与版权许可 *，例如：自拍原创 / 商用授权" className={FIELD} />
              <input aria-label="地点名称" value={locationName} onChange={(e) => setLocationName(e.target.value)} placeholder="地点名称（可选）" className={FIELD} />
              <StudioSelect ariaLabel="关联场景参考素材" value={refAssetId} onValueChange={setRefAssetId} options={[{ value: '__none__', label: '暂不绑定素材文件' }, ...assets.slice(0, 30).map((a) => ({ value: a.id, label: a.original_name || `素材 ${a.id.slice(0, 8)}` }))]} className="w-full" />
              <div className="grid grid-cols-2 gap-2">
                <input type="number" step="any" min={-90} max={90} aria-label="纬度" value={lat} onChange={(e) => setLat(e.target.value)} placeholder="纬度（选填）" className={FIELD} />
                <input type="number" step="any" min={-180} max={180} aria-label="经度" value={lng} onChange={(e) => setLng(e.target.value)} placeholder="经度（选填）" className={FIELD} />
              </div>
            </div>
            <input aria-label="环境备注" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="光线、季节、建筑材质或机位备注（可选）" className={FIELD} />
            <div className="flex justify-end">
              <button type="submit" data-testid="scene-ref-submit-btn" disabled={sceneRefMutation.isPending || !title.trim() || !license.trim()} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
                {sceneRefMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}<span>登记场景参考</span>
              </button>
            </div>
          </form>
        )}
        {sceneRefs.length > 0 && (
          <ul data-testid="scene-ref-list" className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]">
            {sceneRefs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12.5px]">
                <span><strong className="font-medium text-[var(--text)]">{sanitizeVisibleText(r.title)}</strong>{r.location_name ? `（${sanitizeVisibleText(r.location_name)}）` : ''}</span>
                <span className="rounded-md bg-[var(--surface)] px-2 py-0.5 text-[11.5px] text-[var(--muted)]">许可：{sanitizeVisibleText(r.source_license)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

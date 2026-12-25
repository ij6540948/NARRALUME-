import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Check, Cuboid, Loader2, Pause, Play, RotateCcw, SunMedium, Trash2, Upload, Video } from 'lucide-react';
import { ErrorBoundary } from 'react-error-boundary';
import { useTranslation } from 'react-i18next';

import {
  CAMERA_PRESETS,
  FOCAL_OPTIONS,
  detectModelFormat,
  readStagePalette,
  type CameraPresetId,
  type StageEnvId,
  type StageModelFormat,
} from '@/components/stage3dPresets';
import { StagePreviz3DScene } from '@/components/StagePreviz3DScene';
import { StudioSelect, StudioSlider, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { AssetRecord, ProjectRecord } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const PRESET_LIST = Object.values(CAMERA_PRESETS);
const SAVE_LIBRARY_ONLY = '__library__';
const PILL = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]';

export const StagePreviz3D: React.FC<{ project: ProjectRecord; shotId?: string }> = ({ project, shotId = '' }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { theme, setToast, selectProject } = useStudioStore();
  const shots = project.shots ?? [];
  const [targetShotId, setTargetShotId] = useState(shotId);
  const [focalMm, setFocalMm] = useState(35);
  const [preset, setPreset] = useState<CameraPresetId>('standard');
  const [presetSeq, setPresetSeq] = useState(0);
  const [playingMotion, setPlayingMotion] = useState(false);
  const [envId, setEnvId] = useState<StageEnvId>(theme === 'dark' ? 'darkroom' : 'daylight');
  const [showGrid, setShowGrid] = useState(true);
  const [keyKelvin, setKeyKelvin] = useState(5200);
  const [keyAzimuth, setKeyAzimuth] = useState(38);
  const [keyElevation, setKeyElevation] = useState(44);
  const [keyIntensity, setKeyIntensity] = useState(1.9);
  const [model, setModel] = useState<{ url: string; format: StageModelFormat; name: string; file?: File } | null>(null);
  const [modelErr, setModelErr] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [lastShotAsset, setLastShotAsset] = useState<AssetRecord | null>(null);
  const [canvasKey, setCanvasKey] = useState(0);
  const captureRef = useRef<(() => Promise<Blob | null>) | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const palette = useMemo(() => readStagePalette(theme), [theme]);
  const assetsQuery = useQuery({ queryKey: ['assets', project.id], queryFn: () => narralumeApi.listAssets(project.id) });
  const modelAssets = useMemo(() => (assetsQuery.data?.items ?? []).filter((a) => detectModelFormat(a.original_name) !== null), [assetsQuery.data]);
  const effectiveTarget = shots.some((s) => s.id === targetShotId) ? targetShotId : SAVE_LIBRARY_ONLY;
  const selectedShot = shots.find((s) => s.id === effectiveTarget) ?? null;
  const targetOptions = useMemo(
    () => [
      { value: SAVE_LIBRARY_ONLY, label: t('stage3d.saveToLibraryOnly', { defaultValue: '保存到素材库' }) },
      ...shots.map((s, idx) => ({ value: s.id, label: t('stage3d.bindToShotOption', { num: idx + 1, title: s.title, defaultValue: `绑定到第 ${idx + 1} 镜：${s.title}` }) })),
    ],
    [shots, t],
  );

  useEffect(() => { if (shotId) setTargetShotId(shotId); }, [shotId]);
  useEffect(() => () => { if (model?.url.startsWith('blob:')) URL.revokeObjectURL(model.url); }, [model?.url]);
  const handleModelError = useCallback((msg: string) => setModelErr(msg), []);
  const handleModelFile = (file?: File) => {
    if (!file) return;
    const fmt = detectModelFormat(file.name);
    if (!fmt) return setToast(t('stage3d.unsupportedModel', { defaultValue: '仅支持 .glb / .gltf / .splat / .ply 三维或高斯泼溅模型' }));
    setModelErr('');
    setModel({ url: URL.createObjectURL(file), format: fmt, name: file.name, file });
  };
  const uploadModelToLibrary = async () => {
    if (!model?.file) return;
    try {
      await narralumeApi.uploadAssetFile(model.file, project.id, { rightsBasis: 'owned' });
      await cache.invalidateQueries({ queryKey: ['assets'] });
      setToast(t('stage3d.modelSaved', { name: model.name, defaultValue: '模型“{{name}}”已存入项目素材库' }));
    } catch (err) { setToast((err as Error).message); }
  };
  const captureKeyframe = async (applyShotId = '') => {
    if (!captureRef.current) return;
    setCapturing(true);
    try {
      const blob = await captureRef.current();
      if (!blob) throw new Error(t('stage3d.captureEmpty', { defaultValue: '未能抓取三维画面，请稍后再试' }));
      const file = new File([blob], `previz-${preset}-${focalMm}mm-${Date.now()}.png`, { type: 'image/png' });
      const created = await narralumeApi.uploadAssetFile(file, project.id, { rightsBasis: 'owned' });
      setLastShotAsset(created);
      const target = applyShotId ? shots.find((s) => s.id === applyShotId) : null;
      if (target) {
        if (target.locked) setToast(t('stage3d.capturedTargetLocked', { name: target.title, defaultValue: '关键帧已存入素材库；镜头「{{name}}」处于锁定状态，解锁后可写入' }));
        else {
          await narralumeApi.useOwnMedia(project.id, target.id, created.id);
          await selectProject(project.id);
          setToast(t('stage3d.capturedAppliedShot', { name: target.title, defaultValue: '已拍下当前机位关键帧并写入镜头：{{name}}' }));
        }
      } else setToast(t('stage3d.capturedSaved', { name: created.original_name, defaultValue: '关键帧已存入素材库：{{name}}' }));
      await cache.invalidateQueries({ queryKey: ['assets'] });
    } catch (err) { setToast((err as Error).message); } finally { setCapturing(false); }
  };

  return (
    <div data-testid="stage-previz-3d" className="grid h-full min-h-0 grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_336px]">
      <section className="surface-card relative flex min-h-[420px] flex-col overflow-hidden">
        <div className="pointer-events-none absolute left-3.5 top-3.5 z-10 flex flex-wrap items-center gap-2">
          <span className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--glass-bg)] px-3 py-1 text-[12px] font-medium text-[var(--text)] backdrop-blur-md">
            <Video className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="metric-num">{focalMm}mm</span>
            <span className="text-[var(--muted)]">{t(CAMERA_PRESETS[preset].key, { defaultValue: CAMERA_PRESETS[preset].fallback })}</span>
          </span>
          {model && (
            <span className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--glass-bg)] px-3 py-1 text-[12px] text-[var(--text)] backdrop-blur-md">
              <Cuboid className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="max-w-[160px] truncate">{model.name}</span>
              <button type="button" aria-label={t('stage3d.clearModel', { defaultValue: '恢复默认舞台' })} onClick={() => (setModel(null), setModelErr(''))} className="text-[var(--muted)] hover:text-[var(--text)]"><Trash2 className="h-3 w-3" /></button>
            </span>
          )}
        </div>
        <div className="relative min-h-0 flex-1">
          <ErrorBoundary resetKeys={[canvasKey, model?.url ?? 'default']} fallbackRender={({ error, resetErrorBoundary }) => (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-[var(--muted)]">
              <p role="alert">{t('stage3d.renderFailed', { defaultValue: '三维画布渲染遇到问题：' })}{error instanceof Error ? error.message : ''}</p>
              <button type="button" onClick={() => (setModel(null), setCanvasKey((k) => k + 1), resetErrorBoundary())} className={PILL}><RotateCcw className="h-3.5 w-3.5" />{t('stage3d.resetStage', { defaultValue: '重置舞台' })}</button>
            </div>
          )}>
            <Suspense fallback={<div className="flex h-full items-center justify-center text-[13px] text-[var(--muted)]"><Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" />{t('stage3d.loading', { defaultValue: '正在加载三维预演舞台…' })}</div>}>
              <Canvas key={canvasKey} shadows dpr={[1, 2]} gl={{ preserveDrawingBuffer: true, antialias: true }} className="h-full w-full">
                <StagePreviz3DScene palette={palette} focalMm={focalMm} preset={preset} presetSeq={presetSeq} playingMotion={playingMotion} envId={envId} showGrid={showGrid} keyKelvin={keyKelvin} keyAzimuth={keyAzimuth} keyElevation={keyElevation} keyIntensity={keyIntensity} model={model ? { url: model.url, format: model.format } : null} onModelError={handleModelError} captureRef={captureRef} />
              </Canvas>
            </Suspense>
          </ErrorBoundary>
        </div>
        {modelErr && <p role="alert" className="border-t border-[var(--border-subtle)] bg-[var(--error-soft)] px-4 py-2 text-[12.5px] text-[var(--error)]">{modelErr}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" data-testid="stage3d-toggle-motion" onClick={() => setPlayingMotion((p) => !p)} className={PILL}>
              {playingMotion ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {playingMotion ? t('stage3d.pauseMove', { defaultValue: '暂停运镜' }) : t('stage3d.previewMove', { defaultValue: '预览运镜' })}
            </button>
            <button type="button" onClick={() => (setPlayingMotion(false), setPresetSeq((n) => n + 1))} className={PILL}><RotateCcw className="h-3.5 w-3.5" />{t('stage3d.resetCamera', { defaultValue: '重置机位' })}</button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {lastShotAsset && <span data-testid="stage3d-captured-badge" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--success-soft)] px-2.5 py-1 text-[12px] text-[var(--success)]"><Check className="h-3.5 w-3.5" />{lastShotAsset.original_name}</span>}
            <StudioSelect testId="stage3d-target-shot" ariaLabel={t('stage3d.targetShotLabel', { defaultValue: '关键帧保存目标' })} value={effectiveTarget} onValueChange={(v) => setTargetShotId(v === SAVE_LIBRARY_ONLY ? '' : v)} options={targetOptions} className="min-w-[168px] max-w-[260px]" />
            <button type="button" data-testid="stage3d-capture-keyframe" disabled={capturing} onClick={() => void captureKeyframe(selectedShot ? selectedShot.id : '')} className="btn-iris inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-medium disabled:opacity-50">
              {capturing ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Camera className="h-4 w-4" />}
              {selectedShot ? t('stage3d.captureApplySelected', { defaultValue: '拍下并写入所选分镜' }) : t('stage3d.captureKeyframe', { defaultValue: '拍一张当前机位作关键帧' })}
            </button>
            {selectedShot && <button type="button" disabled={capturing} onClick={() => void captureKeyframe('')} className={PILL}>{t('stage3d.saveLibraryOnlyBtn', { defaultValue: '仅存素材库' })}</button>}
          </div>
        </div>
      </section>
      <aside className="surface-card flex min-h-0 flex-col gap-5 overflow-y-auto p-4 text-[13px]">
        <section className="space-y-2.5">
          <h2 className="text-[14px] font-semibold text-[var(--text)]">{t('stage3d.cameraHeading', { defaultValue: '镜头焦段与机位预设' })}</h2>
          <div className="flex flex-wrap gap-1.5">
            {FOCAL_OPTIONS.map((mm) => <button key={mm} type="button" data-testid={`stage3d-focal-${mm}`} aria-pressed={focalMm === mm} onClick={() => setFocalMm(mm)} className={`${PILL} metric-num`}>{mm}mm</button>)}
          </div>
          <div className="grid grid-cols-2 gap-1.5 pt-1">
            {PRESET_LIST.map((item) => (
              <button key={item.id} type="button" data-testid={`stage3d-preset-${item.id}`} aria-pressed={preset === item.id} onClick={() => (setPreset(item.id), setPresetSeq((n) => n + 1), setPlayingMotion(item.id !== 'standard'))} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-2 text-left text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]">
                {t(item.key, { defaultValue: item.fallback })}
              </button>
            ))}
          </div>
        </section>
        <section className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
          <h2 className="flex items-center gap-1.5 text-[14px] font-semibold text-[var(--text)]"><SunMedium className="h-4 w-4 text-[var(--accent)]" />{t('stage3d.lightingHeading', { defaultValue: '灯光色温与方向' })}</h2>
          {[
            { label: t('stage3d.colorTemp', { defaultValue: '主光色温' }), display: `${keyKelvin}K`, val: keyKelvin, set: setKeyKelvin, min: 2700, max: 8500, step: 100 },
            { label: t('stage3d.keyAzimuth', { defaultValue: '主光水平方向' }), display: `${keyAzimuth}°`, val: keyAzimuth, set: setKeyAzimuth, min: 0, max: 360, step: 5 },
            { label: t('stage3d.keyElevation', { defaultValue: '主光仰角' }), display: `${keyElevation}°`, val: keyElevation, set: setKeyElevation, min: 10, max: 85, step: 5 },
            { label: t('stage3d.keyIntensity', { defaultValue: '主光强度' }), display: keyIntensity.toFixed(1), val: keyIntensity, set: setKeyIntensity, min: 0.2, max: 4, step: 0.1 },
          ].map((s) => (
            <div key={s.label} className="space-y-1">
              <div className="flex justify-between text-[12px] text-[var(--muted)]"><span>{s.label}</span><span className="metric-num text-[var(--text)]">{s.display}</span></div>
              <StudioSlider ariaLabel={s.label} value={s.val} min={s.min} max={s.max} step={s.step} onValueChange={s.set} />
            </div>
          ))}
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[12.5px] text-[var(--muted)]">{t('stage3d.envLook', { defaultValue: '棚景环境' })}</span>
            <StudioSelect ariaLabel={t('stage3d.envLook', { defaultValue: '棚景环境' })} value={envId} onValueChange={(v) => setEnvId(v as StageEnvId)} options={[{ value: 'darkroom', label: t('stage3d.envDarkroom', { defaultValue: '暗室棚拍' }) }, { value: 'daylight', label: t('stage3d.envDaylight', { defaultValue: '自然日光' }) }, { value: 'night_city', label: t('stage3d.envNightCity', { defaultValue: '都市冷暖夜光' }) }, { value: 'softbox', label: t('stage3d.envSoftbox', { defaultValue: '柔和漫射光' }) }]} />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] text-[var(--muted)]">{t('stage3d.floorGrid', { defaultValue: '地面参考网格' })}</span>
            <StudioSwitch ariaLabel={t('stage3d.floorGrid', { defaultValue: '地面参考网格' })} checked={showGrid} onCheckedChange={setShowGrid} />
          </div>
        </section>
        <section className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
          <h2 className="text-[14px] font-semibold text-[var(--text)]">{t('stage3d.modelImportHeading', { defaultValue: '导入三维与高斯泼溅模型' })}</h2>
          <p className="text-[12px] leading-relaxed text-[var(--muted)]">{t('stage3d.modelImportHint', { defaultValue: '支持导入 SuperSplat、TRELLIS.2、HY-World-2.0 导出的 .glb / .splat / .ply 文件进行机位预演。' })}</p>
          <input ref={fileInputRef} type="file" hidden accept=".glb,.gltf,.splat,.ply" onChange={(e) => (handleModelFile(e.target.files?.[0]), (e.target.value = ''))} />
          <div className="flex flex-wrap gap-2">
            <button type="button" data-testid="stage3d-import-model" onClick={() => fileInputRef.current?.click()} className={PILL}><Upload className="h-3.5 w-3.5" />{t('stage3d.pickModelFile', { defaultValue: '选择模型文件' })}</button>
            {model?.file && <button type="button" onClick={() => void uploadModelToLibrary()} className={PILL}>{t('stage3d.saveModelToLibrary', { defaultValue: '存入素材库' })}</button>}
          </div>
          {modelAssets.length > 0 && (
            <div className="space-y-1 pt-1">
              <span className="text-[12px] text-[var(--muted)]">{t('stage3d.projectModels', { defaultValue: '从本项目已有三维资产载入' })}</span>
              <StudioSelect ariaLabel={t('stage3d.projectModels', { defaultValue: '从本项目已有三维资产载入' })} value="" onValueChange={(aid) => { const found = modelAssets.find((a) => a.id === aid); const fmt = found ? detectModelFormat(found.original_name) : null; if (found && fmt) setModel({ url: `/api/v1/assets/${found.id}/content`, format: fmt, name: found.original_name }); }} className="w-full" options={modelAssets.map((a) => ({ value: a.id, label: a.original_name }))} />
            </div>
          )}
        </section>
      </aside>
    </div>
  );
};

export default StagePreviz3D;

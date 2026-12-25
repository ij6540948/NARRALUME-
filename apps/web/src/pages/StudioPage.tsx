import React, { useEffect, useRef, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowLeft, Box, Camera, Flame, ImagePlus, Info, Paperclip, RotateCcw, SlidersHorizontal, Sparkles, Square, Trash2, WandSparkles, Workflow, X } from 'lucide-react';
import { useDropzone } from 'react-dropzone';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { RightClick } from '@/components/Actions';
import { AppShell } from '@/components/AppShell';
import { Better } from '@/components/Better';
import { CameraStylePicker, CAMERA_MOTION_PRESETS, VISUAL_STYLE_SWATCHES, type CameraMotionId } from '@/components/CameraStylePicker';
import { Frame } from '@/components/Frame';
import { HowMade } from '@/components/HowMade';
import { PlainHint } from '@/components/PlainHint';
import { StageKit } from '@/components/StageKit';
import { StudioSelect } from '@/components/StudioControls';
import { Waveform } from '@/components/WaveformTrack';
import { useConfirm } from '@/components/ConfirmDialog';
import { Mic } from '@/components/Voice';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type JobRecord, type MakeAsk, type MakeKind } from '@/lib/types';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import { Amount, Choice, HoverVideo, Option, PILL, PRIMARY, Ring, Spin } from './media/ui';

const MADE_VIRTUAL_THRESHOLD = 24;
const EXTENDED_STUDIO_KINDS: MakeKind[] = [
  { id: 'condition', name: '运镜与动作', capability: 'video.condition', with_files: 'video.condition', accept: 'image/*', max_files: 4, hint: '描述主体动作与镜头运动，或直接点选下方运镜轨迹与风格样片', sizes: { '480p': 0.4, '720p': 0.92, '1080p': 2.07 }, seconds: [4, 5, 6, 8, 10], negative: false, max_count: 20, looks: true },
  { id: 'inpaint', name: '局部修补', capability: 'video.inpaint', with_files: 'video.inpaint', accept: 'video/*,image/*', max_files: 3, needs: '先放需要修补的视频或参考图', hint: '说明局部要擦除、补全或替换的画面细节，其余区域保持一致', sizes: { '480p': 0.4, '720p': 0.92, '1080p': 2.07 }, seconds: [4, 5, 6, 8], negative: false, max_count: 20, looks: true },
  { id: 'keyframe', name: '首尾关键帧', capability: 'image.keyframe', with_files: 'image.keyframe', accept: 'image/*', max_files: 4, ordered: true, hint: '描述首帧到尾帧的构图、光影与主体姿态，输出连贯关键帧', sizes: { 标准: 1.05, 高清: 2.07, 超清: 4.19 }, negative: true, max_count: 20, looks: true },
  { id: 'replace_element', name: '换人换品换景', capability: 'video.replace_element', with_files: 'video.replace_element', accept: 'video/*,image/*', max_files: 4, needs: '放原片与要换进去的人物/商品/场景参考图', hint: '保留原片动作与运镜，说明要替换的人物、商品或场景细节', sizes: { '480p': 0.4, '720p': 0.92, '1080p': 2.07 }, seconds: [4, 5, 6, 8, 10], negative: false, max_count: 20, looks: true },
];
const REPLACE_TARGETS = [
  { value: 'character', label: '换人物（保留动作）' },
  { value: 'product', label: '换商品（保留镜头）' },
  { value: 'scene', label: '换场景（保留前景）' },
];
const MOTION_TO_BACKEND: Record<string, string> = {
  dolly_in: 'push', dolly_out: 'pull', pan: 'pan', truck: 'truck',
  orbit: 'orbit', follow: 'follow', overhead: 'overhead', static: 'static',
};
const SWATCH_TO_BACKEND: Record<string, string> = {
  cinematic_realism: 'commercial_gloss', urban_night: 'short_drama_noir', ink_wash: 'guofeng_cinematic',
  warm_film: 'film_grain', cyber_neon: 'short_drama_noir', fresh_daylight: 'commercial_gloss',
  doc_cool: 'documentary_real', stylized_anime: 'anime_cel',
};

/** 不用先建项目：直接做一张图、一段视频、一句配音或一首音乐。 */
const Maker: React.FC<{ kinds: MakeKind[]; looks: Array<{ id: string; name: string }>; start?: Partial<MakeAsk>; onMade: () => void; onFill: (asked: MakeAsk) => void }> = ({ kinds, looks, start: filled, onMade, onFill }) => {
  const { t } = useTranslation();
  const setToast = useStudioStore((s) => s.setToast);
  const platform = usePlatformOptions().data;
  const aspects = platform?.aspects ?? [];
  const fpsOptions = platform?.fps_options ?? [];
  const allKinds = [...kinds, ...EXTENDED_STUDIO_KINDS.filter((ex) => !kinds.some((k) => k.id === ex.id || k.capability === ex.capability))];
  const [id, setId] = useState<MakeKind['id']>(filled?.kind ?? allKinds[0]?.id ?? 'image');
  const kind = allKinds.find((k) => k.id === id) ?? allKinds[0];
  const isBackendMakeKind = kinds.some((k) => k.id === kind.id);
  const [text, setText] = useState(filled?.text ?? '');
  const [more, setMore] = useState(filled?.say || filled?.lyrics || filled?.negative || '');
  const [picked, setRatio] = useState(filled?.ratio ?? '');
  const [look, setLook] = useState(filled?.look ?? '');
  const [cameraMotion, setCameraMotion] = useState<CameraMotionId | ''>('');
  const [styleSwatch, setStyleSwatch] = useState('');
  const [showVisualPicker, setShowVisualPicker] = useState(false);
  const [replaceTarget, setReplaceTarget] = useState('character');
  const [preserveUnmasked, setPreserveUnmasked] = useState<boolean>(filled?.preserve_unmasked_pixels ?? true);
  const [edgeFeatherPx, setEdgeFeatherPx] = useState<number>(filled?.edge_feather_px ?? 16);
  const [choice, setChoice] = useState(filled?.choice ?? null); // 照以前存下来的模型和工作流做
  const [seedInput, setSeedInput] = useState('');
  const [fpsValue, setFpsValue] = useState('');
  const ratio = picked || String(platform?.defaults.aspect ?? '');
  const [size, setSize] = useState(filled?.size ?? '');
  const [seconds, setSeconds] = useState(filled?.seconds ?? 0);
  const [count, setCount] = useState(1);
  const [files, setFiles] = useState<string[]>(filled?.asset_ids ?? []);
  const [busy, setBusy] = useState(false);
  const sizes = Object.keys(kind.sizes ?? {});
  const level = sizes.includes(size) ? size : sizes[0];
  const long = kind.seconds?.includes(seconds) ? seconds : (kind.seconds?.[2] ?? 0);
  const [length, setLength] = useState(filled?.length ?? '');
  const part = kind.lengths ? length || kind.length! : '';
  const many = Math.min(count, kind.max_count);
  const activeAspect = aspects.find((a) => a.id === ratio);
  const activeSizeMeta = platform?.shot_sizes.find((s) => s.id === level);
  const activeFpsMeta = fpsOptions.find((f) => String(Math.round(f.num / f.den)) === fpsValue);
  const isVideoKind = Boolean(kind.seconds || kind.lengths || kind.capability.startsWith('video.'));
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const drop = useDropzone({
    accept: kind.accept ? { [kind.accept]: [] } : {},
    disabled: !kind.max_files,
    noClick: true,
    noKeyboard: true,
    onDrop: (added) =>
      void attempt(async () => {
        for (const f of added) {
          const { id: asset } = (await narralumeApi.uploadAssetFile(f, undefined, { rightsBasis: 'owned' })) as unknown as { id: string };
          setFiles((now) => {
            if (kind.ordered && now.length >= kind.max_files!) {
              setToast(`最多放 ${kind.max_files} 张，多出来的没有放`);
              return now;
            }
            return [...now, asset].slice(-kind.max_files!);
          });
        }
      }),
  });
  const start = () =>
    attempt(async () => {
      let parsedSeed: number | undefined;
      if (seedInput.trim()) {
        const n = Number(seedInput.trim());
        if (!Number.isInteger(n) || n < 0 || n > 2147483647) {
          setToast(t('studio.invalidSeed', { defaultValue: '随机种子需要是非负整数' }));
          return;
        }
        parsedSeed = n;
      }
      const parsedFps = fpsValue ? Number(fpsValue) : undefined;
      const extra = kind.say ? { say: more } : kind.lyrics ? { lyrics: more } : { negative: more };
      const motionDef = CAMERA_MOTION_PRESETS.find((m) => m.id === cameraMotion);
      const swatchDef = VISUAL_STYLE_SWATCHES.find((s) => s.id === styleSwatch);
      const decoratedText = [text.trim(), motionDef?.promptPhrase, !look && swatchDef ? swatchDef.promptPhrase : ''].filter(Boolean).join('，');
      if (isBackendMakeKind) {
        await narralumeApi.make({
          kind: kind.id,
          text: decoratedText || text,
          ratio,
          size: level,
          seconds: kind.seconds ? long : null,
          length: part,
          count: many,
          asset_ids: files,
          look: kind.looks ? look : '',
          choice,
          ...(cameraMotion ? { camera_preset: MOTION_TO_BACKEND[cameraMotion] ?? cameraMotion } : {}),
          ...(styleSwatch ? { style_preset: SWATCH_TO_BACKEND[styleSwatch] ?? styleSwatch } : {}),
          ...(kind.capability === 'video.replace_element' ? { replace_target: replaceTarget } : {}),
          ...(kind.capability === 'video.inpaint' ? { preserve_unmasked_pixels: preserveUnmasked, edge_feather_px: edgeFeatherPx } : {}),
          ...(parsedSeed !== undefined ? { seed: parsedSeed } : {}),
          ...(parsedFps ? { fps: parsedFps } : {}),
          ...extra,
        });
      } else {
        for (let i = 0; i < many; i += 1) {
          await narralumeApi.createJob(
            'desk',
            kind.capability,
            {
              made: kind.id,
              original_prompt: text.trim(),
              prompt: decoratedText || text.trim(),
              ratio,
              size: level,
              ...(kind.seconds ? { duration_s: long } : {}),
              ...(cameraMotion ? { camera_motion: cameraMotion } : {}),
              ...(styleSwatch ? { style_preset: styleSwatch } : {}),
              ...(kind.capability === 'video.replace_element' ? { replace_target: replaceTarget } : {}),
              ...(parsedSeed !== undefined ? { seed: parsedSeed + i } : {}),
              ...(parsedFps ? { fps: parsedFps } : {}),
              ...extra,
            },
            files,
          );
        }
      }
      onMade();
    });
  const directExtra = kind.say ?? kind.lyrics ?? '';
  const isVisualKind = !kind.capability.startsWith('audio.');
  const pickerVisible = isVisualKind && (showVisualPicker || kind.capability === 'video.condition' || kind.capability === 'video.replace_element');
  return (
    <form
      {...drop.getRootProps()}
      data-tour="make"
      data-speak
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
      className={`surface-card rounded-2xl p-5 transition-colors focus-within:border-[var(--accent)] ${drop.isDragActive ? 'border-[var(--accent)]' : ''}`}
    >
      <input {...drop.getInputProps()} />
      <Tabs.Root value={id} onValueChange={(next) => (setId(next as MakeKind['id']), setFiles([]), setMore(''), setChoice(null))}>
        <Tabs.List aria-label="做什么" className="mb-3.5 flex flex-wrap gap-4 border-b border-[var(--border-subtle)] text-[14px]">
          {allKinds.map((k) => (
            <Tabs.Trigger
              key={k.id}
              value={k.id}
              data-testid={`make-${k.id}`}
              className="-mb-px border-b-2 border-transparent pb-2.5 font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] data-[state=active]:border-[var(--accent)] data-[state=active]:text-[var(--text)]"
            >
              {k.name}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {allKinds.map((k) => (
          <Tabs.Content key={k.id} value={k.id} className="sr-only" />
        ))}
      </Tabs.Root>
      <textarea data-testid="make-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label={kind.hint} placeholder={kind.hint} className="w-full resize-none bg-transparent text-[15.5px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
      {(kind.id === 'video' || kind.id === 'image') && <Better key={kind.id} kind={kind.id === 'video' ? 'video' : files.length ? 'edit' : 'image'} text={text} onChange={setText} />}
      {kind.capability === 'video.replace_element' && (
        <div className="mb-3 flex flex-wrap items-center gap-2.5 border-t border-[var(--border-subtle)] pt-3 text-[12.5px]">
          <span className="text-[var(--muted)]">元素替换模式</span>
          <StudioSelect ariaLabel="元素替换模式" testId="studio-replace-target" value={replaceTarget} onValueChange={setReplaceTarget} options={REPLACE_TARGETS} className="min-w-[176px]" />
        </div>
      )}
      {kind.capability === 'video.inpaint' && (
        <div data-testid="studio-inpaint-protect" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/55 px-3.5 py-2.5 text-[12.5px]">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--text)]">
            <input
              type="checkbox"
              data-testid="studio-inpaint-preserve"
              checked={preserveUnmasked}
              onChange={(e) => setPreserveUnmasked(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            <span className="font-medium">{t('studio.inpaintPreserve', { defaultValue: '保留区原像素合成' })}</span>
            <PlainHint why={t('studio.inpaintPreserveHint', { defaultValue: '未遮罩区域按原像素无损回贴，只重绘遮罩内画面，原素材文件保持只读不变' })} label={t('studio.inpaintPreserve', { defaultValue: '保留区原像素合成' })} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[var(--muted)]">
              <span>{t('studio.inpaintFeather', { defaultValue: '边缘羽化' })}</span>
              <input
                type="number"
                data-testid="studio-inpaint-feather"
                min={kind.edge_feather_px_range?.[0] ?? 0}
                max={kind.edge_feather_px_range?.[1] ?? 128}
                step={1}
                value={edgeFeatherPx}
                onChange={(e) => {
                  const minV = kind.edge_feather_px_range?.[0] ?? 0;
                  const maxV = kind.edge_feather_px_range?.[1] ?? 128;
                  const parsed = Math.round(Number(e.target.value));
                  if (!Number.isNaN(parsed)) setEdgeFeatherPx(Math.max(minV, Math.min(maxV, parsed)));
                }}
                aria-label={t('studio.inpaintFeather', { defaultValue: '边缘羽化' })}
                className="w-20 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12.5px] text-[var(--text)]"
              />
              <span>px</span>
            </label>
            <div className="flex items-center gap-1">
              {[0, 8, 16, 32, 64].map((px) => (
                <button
                  key={px}
                  type="button"
                  onClick={() => setEdgeFeatherPx(px)}
                  className={`rounded-full border px-2 py-0.5 text-[11.5px] transition-colors ${edgeFeatherPx === px ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)] text-[var(--muted)] hover:text-[var(--text)]'}`}
                >
                  {px}px
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {pickerVisible && (
        <div className="mb-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/55 p-3.5">
          <CameraStylePicker
            cameraMotion={cameraMotion}
            onCameraMotionChange={setCameraMotion}
            styleId={styleSwatch}
            onStyleChange={(swId, matchedLook) => {
              setStyleSwatch(swId);
              if (matchedLook !== undefined && kind.looks) setLook(matchedLook);
            }}
            looks={looks}
            showCamera={isVideoKind || kind.capability === 'image.keyframe'}
            showStyle
          />
        </div>
      )}
      {directExtra && <input value={more} onChange={(e) => setMore(e.target.value)} aria-label={directExtra} placeholder={directExtra} className="mb-3 w-full border-t border-[var(--border-subtle)] bg-transparent pt-3 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />}
      {files.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-2.5">
          {files.map((f, i) => (
            <li key={`${f}${i}`} className="relative">
              {kind.accept === 'audio/*' ? <span className={PILL}>参考声音</span> : <img src={`/api/v1/assets/${f}/thumbnail`} alt="参考图" className="h-16 w-16 rounded-xl object-cover" />}
              <button type="button" aria-label="拿掉" onClick={() => setFiles(files.filter((_, x) => x !== i))} className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white">
                <X className="h-3 w-3" />
              </button>
              {kind.ordered && i > 0 && (
                <button type="button" aria-label={`第 ${i + 1} 张往前挪`} title="往前挪" onClick={() => setFiles(files.map((x, n) => (n === i - 1 ? f : n === i ? files[i - 1] : x)))} className="absolute -bottom-1.5 -left-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white">
                  <ArrowLeft className="h-3 w-3" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Mic />
        {kind.max_files && (
          <button type="button" onClick={drop.open} className={PILL}>
            {kind.accept === 'audio/*' ? <Paperclip className="h-3.5 w-3.5" /> : <ImagePlus className="h-3.5 w-3.5" />}
            {(files.length ? (kind.ordered ? '再加一张' : '换一个') : kind.needs) ?? (kind.accept === 'audio/*' ? '照着这个声音' : '参考图')}
          </button>
        )}
        {sizes.length > 0 && (
          <span className="inline-flex items-center gap-1">
            <Choice label="画幅" value={ratio}>
              {(close) => aspects.map((a) => <Option key={a.id} on={a.id === ratio} onClick={() => (setRatio(a.id), close())}>{a.id}</Option>)}
            </Choice>
            <PlainHint why={activeAspect?.why} recommended={activeAspect?.recommended} label="画幅说明" />
          </span>
        )}
        {sizes.length > 0 && (
          <span className="inline-flex items-center gap-1">
            <Choice label="清晰度" value={level}>
              {(close) => sizes.map((s) => <Option key={s} on={s === level} onClick={() => (setSize(s), close())}>{s}</Option>)}
            </Choice>
            <PlainHint why={activeSizeMeta?.why} recommended={activeSizeMeta?.recommended} label="清晰度说明" />
          </span>
        )}
        {kind.seconds && (
          <Choice label="多长" value={`${long} 秒`}>
            {(close) => kind.seconds!.map((s) => <Option key={s} on={s === long} onClick={() => (setSeconds(s), close())}>{s} 秒</Option>)}
          </Choice>
        )}
        {kind.lengths && (
          <Choice label="每段" value={part}>
            {(close) => Object.keys(kind.lengths!).map((l) => <Option key={l} on={l === part} onClick={() => (setLength(l), close())}>{l}</Option>)}
          </Choice>
        )}
        <Amount label="做几份" unit="份" value={many} max={kind.max_count} onPick={setCount} />
        {kind.looks && (
          <Choice label="画风" value={looks.find((x) => x.id === look)?.name ?? '照描述来'}>
            {(close) => [{ id: '', name: '照描述来' }, ...looks].map((x) => <Option key={x.id} on={x.id === look} onClick={() => (setLook(x.id), close())}>{x.name}</Option>)}
          </Choice>
        )}
        {isVisualKind && (
          <button
            type="button"
            data-testid="studio-toggle-camera-style"
            aria-pressed={pickerVisible}
            onClick={() => setShowVisualPicker((v) => !v)}
            className={`${PILL} ${pickerVisible || cameraMotion || styleSwatch ? 'border-[var(--accent)] text-[var(--text)]' : ''}`}
          >
            <Camera className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>{t('studio.visualPickerBtn', { defaultValue: '运镜与风格选单' })}</span>
            {(cameraMotion || styleSwatch) && (
              <span className="rounded-full bg-[var(--accent-soft)] px-1.5 text-[11px] text-[var(--accent)]">
                {[CAMERA_MOTION_PRESETS.find((m) => m.id === cameraMotion)?.label, VISUAL_STYLE_SWATCHES.find((s) => s.id === styleSwatch)?.label].filter(Boolean).join('/')}
              </span>
            )}
          </button>
        )}
        <Presets onPick={onFill} />
        {choice && (
          <button type="button" data-testid="drop-choice" title="点一下，改回用现在选的模型" onClick={() => setChoice(null)} className={PILL}>
            照存下来的模型做
            <X className="h-3 w-3" />
          </button>
        )}
        <button type="submit" data-testid="make-go" disabled={busy || !text.trim() || files.length < (kind.min_files ?? (kind.needs ? 1 : 0))} className={`${PRIMARY} ml-auto`}>
          {busy ? <Spin /> : <Sparkles className="h-4 w-4" />}
          {t('studio.startMake', { defaultValue: '开始做' })}
        </button>
      </div>
      <details data-testid="advanced-settings" className="mt-3.5 border-t border-[var(--border-subtle)] pt-3 text-[13px]">
        <summary className="cursor-pointer select-none font-medium text-[var(--muted)] hover:text-[var(--text)]">
          {t('studio.advancedSettings', { defaultValue: '高级设置：模型、反向描述、随机种子与帧率' })}
        </summary>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {!choice && !kind.model && <StageKit key={kind.capability} stage={files.length && kind.with_files ? kind.with_files : kind.capability} className={PILL} />}
          <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
            <span>{t('studio.seedLabel', { defaultValue: '随机种子' })}</span>
            <input
              type="number"
              min={0}
              max={2147483647}
              data-testid="studio-seed-input"
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
              placeholder={t('studio.seedPlaceholder', { defaultValue: '留空自动随机' })}
              className="w-36 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
            />
            <PlainHint why={t('studio.seedWhy', { defaultValue: '填写固定数字可在相同设置下尽量复现结果，留空则每次随机变化' })} label="随机种子说明" />
          </label>
          {isVideoKind && fpsOptions.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <Choice label={t('studio.fpsLabel', { defaultValue: '帧率' })} value={activeFpsMeta?.label ?? t('studio.fpsDefault', { defaultValue: '默认' })}>
                {(close) => [
                  <Option key="auto" on={!fpsValue} onClick={() => (setFpsValue(''), close())}>{t('studio.fpsDefault', { defaultValue: '默认' })}</Option>,
                  ...fpsOptions.map((f) => {
                    const val = String(Math.round(f.num / f.den));
                    return <Option key={val} on={fpsValue === val} onClick={() => (setFpsValue(val), close())}>{f.label}</Option>;
                  }),
                ]}
              </Choice>
              <PlainHint why={activeFpsMeta?.why} recommended={activeFpsMeta?.recommended} label="帧率说明" />
            </span>
          )}
          {kind.negative && (
            <input
              value={more}
              onChange={(e) => setMore(e.target.value)}
              aria-label={t('studio.negativeLabel', { defaultValue: '不想出现什么？可以不写' })}
              placeholder={t('studio.negativeLabel', { defaultValue: '不想出现什么？可以不写' })}
              className="min-w-[240px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
            />
          )}
        </div>
      </details>
    </form>
  );
};

/** 存下来的常用做法：点一下全填回来。 */
const Presets: React.FC<{ onPick: (asked: MakeAsk) => void }> = ({ onPick }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const { data, refetch } = useQuery({ queryKey: ['presets'], queryFn: narralumeApi.listPresets });
  if (!data?.items.length) return null;
  return (
    <>
      <Choice label="常用做法" value={`${data.items.length} 个`}>
        {(close) => data.items.map((p) => (
          <span key={p.id} className="flex items-center gap-1">
            <Option on={false} onClick={() => (onPick(p.asked), close())}>{p.name}</Option>
            <button
              type="button"
              aria-label={`删掉“${p.name}”`}
              onClick={() => void confirm({ title: '删掉常用做法', description: `删掉常用做法“${p.name}”？`, confirmLabel: '删掉', danger: true }).then((ok) => { if (ok) void narralumeApi.deleteKitItem(p.id).then(() => refetch(), (err: Error) => setToast(err.message)); })}
              className="shrink-0 rounded-full p-2 text-[var(--muted)] hover:text-[var(--error)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
      </Choice>
      {confirmDialog}
    </>
  );
};

/** 无阻塞生成实时预览卡片（A18-06）：轮询 /api/v1/jobs/:id/preview，有中间帧立即显示，无则诚实说明进度。 */
const LiveJobPreview: React.FC<{ job: JobRecord; sound: boolean; shape: React.CSSProperties; onRetry: () => void }> = ({ job, sound, shape, onRetry }) => {
  const active = !JOB_ENDED.includes(job.state);
  const { data: preview } = useQuery({
    queryKey: ['job-preview', job.id],
    queryFn: () => narralumeApi.getJobPreview(job.id),
    enabled: active && !sound,
    refetchInterval: active ? 2500 : false,
    retry: false,
  });
  const frameSrc = preview?.has_preview && preview.preview_url ? preview.preview_url : '';
  const pct = typeof preview?.progress === 'number' ? Math.round(preview.progress * 100) : job.progress ? Math.round(job.progress * 100) : null;
  const note = sanitizeVisibleText(preview?.note || job.wait_reason || '');

  if (job.state === 'failed') {
    return (
      <div style={sound ? { height: 110 } : shape} className="flex w-full flex-col items-center justify-center gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3 text-center text-[12.5px] text-[var(--muted)]">
        <span className="line-clamp-3">没做成：{sanitizeVisibleText(job.wait_reason)}</span>
        <button type="button" onClick={onRetry} className={PILL}>再试一次</button>
      </div>
    );
  }
  if (frameSrc) {
    return (
      <div data-testid="live-job-preview" style={shape} className="relative w-full overflow-hidden rounded-2xl border border-[var(--accent)]/60 bg-[var(--preview)]">
        <img src={frameSrc} alt="实时生成预览" className="h-full w-full object-cover" />
        <span className="metric-num absolute bottom-2 left-2 rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] font-medium text-white">
          实时预览{preview?.frame_index != null ? ` · 第 ${preview.frame_index + 1} 帧` : pct !== null ? ` ${pct}%` : ''}
        </span>
      </div>
    );
  }
  return (
    <div data-testid="live-job-preview-pending" style={sound ? { height: 110 } : shape} className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3 text-center text-[12.5px] text-[var(--muted)]">
      {job.state !== 'WAITING_DEVICE' && <Ring value={pct} label="做到哪了" />}
      <span>{job.state === 'WAITING_DEVICE' ? '等能做这件事的电脑上线' : job.state === 'queued' ? '排队中，出帧后自动预览' : '正在生成，等待实时预览帧'}</span>
      {note && <span className="line-clamp-2 text-[11.5px] text-[var(--muted)]">{note}</span>}
    </div>
  );
};

/** 做出来的一份：能看能听，悬停快捷条与右键菜单都能接着改、再来一份、停掉。 */
const Made: React.FC<{ job: JobRecord; onChange: () => void; onLook: () => void; onRefer: () => void }> = ({ job, onChange, onLook, onRefer }) => {
  const navigate = useNavigate();
  const { setToast, setTouching, projects, createProjectFromPrompt } = useStudioStore();
  const out = job.outputs?.[0];
  const said = String(job.params.original_prompt ?? job.params.prompt ?? job.params.text ?? '');
  const sound = job.kind.startsWith('audio.');
  const isImage = job.kind.startsWith('image.');
  const shape = job.params.width ? { aspectRatio: `${job.params.width} / ${job.params.height}` } : { aspectRatio: '16 / 9' };
  const act = (work: () => Promise<unknown>) => void work().then(onChange, (err: Error) => setToast(err.message));
  const retouch = async () => {
    const bench = projects.find((p) => p.settings.workbench) ?? (await createProjectFromPrompt('修改素材', 'guided', { workbench: true }));
    if (bench) navigate(`/projects/${bench.id}/canvas?asset=${out}`);
  };
  const openTouchup = () => {
    if (!out) return;
    setTouching({
      title: said || '刚做的',
      assets: [{ id: out, mime: sound ? 'audio/wav' : job.kind.startsWith('video.') ? 'video/mp4' : 'image/png' }],
    });
  };
  const ended = JOB_ENDED.includes(job.state);
  const quickBtnCls =
    'inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]';
  return (
    <RightClick
      actions={[
        { label: '怎么做的', icon: Info, run: onLook },
        { label: '当参考图', icon: ImagePlus, off: !out || !isImage, run: onRefer },
        { label: '处理', icon: SlidersHorizontal, off: !out, run: openTouchup },
        { label: '到画布上改', icon: WandSparkles, off: !out || sound, run: () => void retouch() },
        { label: '在我的素材里看', icon: ImagePlus, off: !out, run: () => navigate('/media?at=library') },
        ...(ended ? [{ label: '再做一次', icon: RotateCcw, run: () => act(() => narralumeApi.retryJob(job.id)) }] : [{ label: '停掉', icon: Square, run: () => act(() => narralumeApi.cancelJob(job.id)) }]),
      ]}
    >
      <li data-testid="made" className="group mb-5 break-inside-avoid">
        {out && sound ? (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3">
            <Waveform url={`/api/v1/assets/${out}/content`} label={said || '音频'} height={48} />
          </div>
        ) : out ? (
          job.kind.startsWith('video.') ? <HoverVideo assetId={out} className="w-full rounded-2xl" /> : <img src={`/api/v1/assets/${out}/content`} alt={said} loading="lazy" style={shape} className="w-full rounded-2xl object-cover" />
        ) : (
          <LiveJobPreview job={job} sound={sound} shape={shape} onRetry={() => act(() => narralumeApi.retryJob(job.id))} />
        )}
        <div
          data-testid="made-quick-actions"
          role="group"
          aria-label="作品快捷操作"
          className="mt-2 flex flex-wrap items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100"
        >
          {out && (
            <button type="button" data-testid="made-action-touchup" onClick={openTouchup} className={quickBtnCls}>
              <SlidersHorizontal className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span>精修</span>
            </button>
          )}
          {out && isImage && (
            <button type="button" data-testid="made-action-refer" onClick={onRefer} className={quickBtnCls}>
              <ImagePlus className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>设为参考</span>
            </button>
          )}
          {out && !sound && (
            <button type="button" data-testid="made-action-canvas" onClick={() => void retouch()} className={quickBtnCls}>
              <WandSparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>进画布</span>
            </button>
          )}
          <button type="button" data-testid="made-action-how" onClick={onLook} className={quickBtnCls}>
            <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>看做法</span>
          </button>
        </div>
        <button type="button" onClick={onLook} title="看是怎么做的" className="mt-1.5 line-clamp-2 text-left text-[12.5px] leading-relaxed text-[var(--muted)] hover:text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">{said}</button>
      </li>
    </RightClick>
  );
};

const Tool: React.FC<{ to: string; name: string; what: string; pictures: Array<string | null | undefined>; children?: React.ReactNode }> = ({ to, name, what, pictures, children }) => {
  const real = pictures.filter(Boolean).slice(0, 3);
  return (
    <Link to={to} data-testid={`tool-${name}`} className="surface-card-interactive group flex min-w-0 flex-col overflow-hidden hover:-translate-y-0.5">
      <span className="flex h-[112px] gap-0.5 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--surface-raised)]">
        {real.map((p, i) => (
          <img key={i} src={p!} alt="" loading="lazy" className="h-full min-w-0 flex-1 object-cover object-top transition-transform duration-300 group-hover:scale-[1.03]" />
        ))}
        {real.length === 0 && <span className="flex w-full items-center justify-center px-3 text-center text-[12.5px] text-[var(--muted)]">{children}</span>}
      </span>
      <span className="px-4 py-3.5">
        <span className="block text-[14.5px] font-semibold text-[var(--text)]">{name}</span>
        <span className="mt-1 block text-[12px] leading-relaxed text-[var(--muted)]">{what}</span>
      </span>
    </Link>
  );
};

const small = (id?: string | null) => id && `/api/v1/assets/${id}/thumbnail`;

/** 工作台：完整工具都在这里，不用先建项目也能直接做东西。 */
export const StudioPage: React.FC = () => {
  const { t } = useTranslation();
  const location = useLocation();
  const cache = useQueryClient();
  const { projects, activeProjectId, setTouching } = useStudioStore();
  const options = useQuery({ queryKey: ['make-options'], queryFn: narralumeApi.makeOptions, staleTime: Infinity });
  const made = useQuery({ queryKey: ['made'], queryFn: narralumeApi.listMade, refetchInterval: (q) => (q.state.data?.items.some((j) => !JOB_ENDED.includes(j.state)) ? 3000 : false) }).data?.items ?? [];
  const trends = useQuery({ queryKey: ['studio-trends'], queryFn: () => narralumeApi.listTrends({ platform: 'YouTube', sort: 'views', limit: '3' }) }).data?.items ?? [];
  const refs = useQuery({ queryKey: ['references'], queryFn: narralumeApi.listReferences }).data?.items ?? [];
  const cast = useQuery({ queryKey: ['cast', ''], queryFn: () => narralumeApi.listCast() }).data?.items ?? [];
  const runs = useQuery({ queryKey: ['productions'], queryFn: narralumeApi.runsAttention }).data?.items ?? [];
  const prefill = (location.state as { studioPrefill?: Partial<MakeAsk> } | null)?.studioPrefill;
  const [filled, setFilled] = useState<{ n: number; asked?: Partial<MakeAsk> }>(() => ({ n: 0, asked: prefill }));
  const [looking, setLooking] = useState('');
  const [madeCols, setMadeCols] = useState(5);
  const madeScrollRef = useRef<HTMLDivElement>(null);
  const shouldVirtualizeMade = made.length > MADE_VIRTUAL_THRESHOLD;
  useEffect(() => {
    if (!shouldVirtualizeMade || !madeScrollRef.current) return;
    const el = madeScrollRef.current;
    const measure = () => setMadeCols(el.clientWidth >= 1280 ? 5 : el.clientWidth >= 768 ? 3 : 2);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shouldVirtualizeMade]);
  const madeVirtualizer = useVirtualizer({
    count: shouldVirtualizeMade ? Math.ceil(made.length / madeCols) : 0,
    getScrollElement: () => madeScrollRef.current,
    estimateSize: () => 250,
    overscan: 3,
  });
  const fill = (asked: Partial<MakeAsk>) => {
    setFilled((was) => ({ n: was.n + 1, asked }));
    window.scrollTo({ top: 0 });
  };
  const latest = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const reload = () => void cache.invalidateQueries({ queryKey: ['made'] });
  return (
    <AppShell>
      <div className="mx-auto max-w-[1440px] space-y-7 px-6 py-6 xl:px-8">
        {options.error && <p role="alert">{(options.error as Error).message}</p>}
        {options.data && <Maker key={filled.n} kinds={options.data.kinds} looks={options.data.looks} start={filled.asked} onMade={reload} onFill={fill} />}

        <section data-tour="tools" className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-4 lg:grid-cols-[repeat(3,minmax(0,1fr))] 2xl:grid-cols-[repeat(6,minmax(0,1fr))]">
          <Tool to="/media?at=radar" name="灵感雷达" what="国内外正在爆的片子，按播放和涨势找" pictures={trends.map((t) => t.provenance.thumbnail)}>
            还没有采过热点
          </Tool>
          <Tool to="/media?at=radar" name="参考拆解" what="贴个链接或传一段片子，逐镜拆开看它怎么拍" pictures={refs.map((r) => small(r.cover))}>
            还没有拆过片子
          </Tool>
          <Tool to={latest ? `/projects/${latest.id}/stage` : '/'} name="三维预演台" what={latest ? `给《${latest.title}》搭布景、排走位、试镜头` : '搭布景、排走位、试镜头，先开一部片子'} pictures={[]}>
            <Box className="h-9 w-9" />
          </Tool>
          <Tool to="/media?at=cast" name="角色造型室" what="一句话或一张照片，做出能反复用的角色、场景、道具" pictures={cast.map((c) => small(c.cover))}>
            还没有做过造型
          </Tool>
          <Tool to="/media?topic=" name="复刻与变体" what="照着爆款的路子写你的版本，一次出好几条" pictures={runs.filter((r) => r.in_batch).map((r) => small(r.cover))}>
            还没有做过
          </Tool>
          <Tool to="/media?at=production" name="效果回流" what="发出去之后的播放和转化记回来，下次写得更准" pictures={runs.filter((r) => r.outputs.length).map((r) => small(r.outputs[0]))}>
            还没有发布过
          </Tool>
        </section>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[repeat(3,minmax(0,1fr))]">
          <Link to="/viral?tab=launch" data-testid="tool-爆款专区" className="surface-card-interactive flex min-w-0 items-center gap-3 px-4 py-3.5 text-[13px] text-[var(--muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
            <Flame className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-[var(--text)]">爆款复刻与整剧连拍</span>
              <span className="mt-0.5 block truncate text-[12px]">爆款拆解、小说拆集、整剧连拍与海外译制一站直通</span>
            </span>
          </Link>
          <button
            type="button"
            data-testid="tool-画面精修"
            onClick={() => setTouching({ title: '53 项 AI 画面声音精修', assets: [] })}
            className="surface-card-interactive flex min-w-0 items-center gap-3 px-4 py-3.5 text-left text-[13px] text-[var(--muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <SlidersHorizontal className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-[var(--text)]">53 项 AI 画面声音精修</span>
              <span className="mt-0.5 block truncate text-[12px]">画质增强、抠像换景、音轨降噪与人声分离全工具箱</span>
            </span>
          </button>
          <Link to="/flows" data-testid="tool-自动工作流" className="surface-card-interactive flex min-w-0 items-center gap-3 px-4 py-3.5 text-[13px] text-[var(--muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
            <Workflow className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-[var(--text)]">自动工作流</span>
              <span className="mt-0.5 block truncate text-[12px]">到点就做、来了文件就做、别的软件来叫就做</span>
            </span>
          </Link>
        </div>

        {made.length > 0 && (
          <section className="space-y-4">
            <h2 className="text-[17px] font-semibold text-[var(--text)]">
              {t('studio.recentlyMade', { defaultValue: '刚做的' })}
              <span className="ml-2 text-[13px] font-normal text-[var(--muted)]">{made.length}</span>
            </h2>
            {shouldVirtualizeMade ? (
              <div ref={madeScrollRef} data-testid="studio-made-virtual" className="h-[68vh] min-h-[420px] overflow-y-auto pr-1">
                <div style={{ height: `${madeVirtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}>
                  {madeVirtualizer.getVirtualItems().map((vRow) => (
                    <ul
                      key={vRow.key}
                      data-index={vRow.index}
                      ref={madeVirtualizer.measureElement}
                      style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vRow.start}px)`, gridTemplateColumns: `repeat(${madeCols}, minmax(0, 1fr))` }}
                      className="grid gap-5"
                    >
                      {made.slice(vRow.index * madeCols, vRow.index * madeCols + madeCols).map((j) => (
                        <Made key={j.id} job={j} onChange={reload} onLook={() => setLooking(j.id)} onRefer={() => fill({ kind: 'image', asset_ids: [j.outputs![0]] })} />
                      ))}
                    </ul>
                  ))}
                </div>
              </div>
            ) : (
              <ul className="columns-2 gap-5 md:columns-3 xl:columns-5">
                {made.map((j) => (
                  <Made key={j.id} job={j} onChange={reload} onLook={() => setLooking(j.id)} onRefer={() => fill({ kind: 'image', asset_ids: [j.outputs![0]] })} />
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
      {made.filter((j) => j.id === looking).map((j) => (
        <HowMade key={j.id} job={j} others={made} onClose={() => setLooking('')} onUse={fill} onChange={() => (reload(), void cache.invalidateQueries({ queryKey: ['presets'] }))} />
      ))}
    </AppShell>
  );
};

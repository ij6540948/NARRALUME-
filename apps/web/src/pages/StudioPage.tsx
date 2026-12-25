import React, { useEffect, useRef, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowLeft, Box, Camera, Clapperboard, Flame, ImagePlus, Info, Layers, Paperclip, Radar, RotateCcw, SlidersHorizontal, Sparkles, Square, Trash2, TrendingUp, UserRound, WandSparkles, Workflow, X } from 'lucide-react';
import { useDropzone } from 'react-dropzone';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { RightClick } from '@/components/Actions';
import { AppShell } from '@/components/AppShell';
import { Better } from '@/components/Better';
import { CameraStylePicker, CAMERA_MOTION_PRESETS, VISUAL_STYLE_SWATCHES, type CameraMotionId } from '@/components/CameraStylePicker';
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
import { Amount, Choice, HoverVideo, Option, PILL, Ring, Spin } from './media/ui';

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

const EMPTY_STAGE_STARTERS: Array<{ label: string; kind: string; text: string }> = [
  { label: '雨夜旧港静帧', kind: 'image', text: '雨夜旧港口石板路，一盏暖灯落在潮湿码头边缘，电影宽银幕构图，长焦浅景深' },
  { label: '清晨海岸推镜', kind: 'video', text: '清晨薄雾从礁石海岸缓缓散开，远方灯塔微光闪烁，镜头平稳缓推，冷色调电影质感' },
  { label: '暗房玻璃特写', kind: 'image', text: '冷冽暗房台面上的手工玻璃器皿，一束柔和青白轮廓光缓缓掠过，高反差棚拍光影' },
];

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
  const uploadLabel = (files.length ? (kind.ordered ? '再加一张' : '换一个') : kind.needs) ?? (kind.accept === 'audio/*' ? '照着这个声音' : '参考图');
  return (
    <form
      {...drop.getRootProps()}
      data-tour="make"
      data-speak
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
      className={`flex flex-col overflow-hidden rounded-2xl border bg-[var(--surface)] shadow-[var(--shadow-card)] transition-colors focus-within:border-[var(--accent)] focus-within:ring-1 focus-within:ring-[var(--accent)] lg:sticky lg:top-5 lg:max-h-[calc(100vh-92px)] ${drop.isDragActive ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)]'}`}
    >
      <input {...drop.getInputProps()} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-b border-[var(--border-subtle)] px-4 pb-3.5 pt-3.5">
          <Tabs.Root value={id} onValueChange={(next) => (setId(next as MakeKind['id']), setFiles([]), setMore(''), setChoice(null))}>
            <Tabs.List aria-label="做什么" className="flex flex-wrap items-center gap-1.5">
              {allKinds.map((k, idx) => (
                <Tabs.Trigger
                  key={k.id}
                  value={k.id}
                  data-testid={`make-${k.id}`}
                  className={
                    idx < 4
                      ? 'h-8 flex-[1_0_calc(25%-6px)] cursor-pointer rounded-lg border border-transparent bg-[var(--surface-well)] px-2 text-center text-[12.5px] font-medium whitespace-nowrap text-[var(--muted)] transition-[background-color,color,border-color] hover:text-[var(--text)] data-[state=active]:border-[var(--border)] data-[state=active]:bg-[var(--surface-raised)] data-[state=active]:text-[var(--text)] data-[state=active]:shadow-[var(--shadow-tab-active)]'
                      : 'h-7 cursor-pointer rounded-md border border-[var(--border-subtle)] bg-transparent px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--muted)] transition-[background-color,color,border-color] hover:border-[var(--border)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] data-[state=active]:border-[var(--accent)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[var(--text)]'
                  }
                >
                  {k.name}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
            {allKinds.map((k) => (
              <Tabs.Content key={k.id} value={k.id} className="sr-only" />
            ))}
          </Tabs.Root>
        </div>

        {kind.max_files && (
          <div className="border-b border-[var(--border-subtle)] px-4 py-3">
            {files.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <ul className="flex flex-wrap items-center gap-2">
                  {files.map((f, i) => (
                    <li key={`${f}${i}`} className="relative">
                      {kind.accept === 'audio/*' ? <span className={PILL}>参考声音</span> : <img src={`/api/v1/assets/${f}/thumbnail`} alt="参考图" className="h-16 w-16 rounded-xl border border-[var(--border-subtle)] object-cover" />}
                      <button type="button" aria-label="拿掉" onClick={() => setFiles(files.filter((_, x) => x !== i))} className="absolute -right-1.5 -top-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-black/80 text-white hover:bg-black">
                        <X className="h-3 w-3" />
                      </button>
                      {kind.ordered && i > 0 && (
                        <button type="button" aria-label={`第 ${i + 1} 张往前挪`} title="往前挪" onClick={() => setFiles(files.map((x, n) => (n === i - 1 ? f : n === i ? files[i - 1] : x)))} className="absolute -bottom-1.5 -left-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-black/80 text-white hover:bg-black">
                          <ArrowLeft className="h-3 w-3" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                <button type="button" onClick={drop.open} className="flex h-16 min-w-[72px] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-well)] px-2.5 text-[11.5px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)]">
                  {kind.accept === 'audio/*' ? <Paperclip className="h-3.5 w-3.5" aria-hidden="true" /> : <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />}
                  <span>{uploadLabel}</span>
                </button>
              </div>
            ) : (
              <button type="button" onClick={drop.open} className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-well)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-hover)]">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--accent)]">
                  {kind.accept === 'audio/*' ? <Paperclip className="h-4 w-4" aria-hidden="true" /> : <ImagePlus className="h-4 w-4" aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-[var(--text)]">{uploadLabel}</span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-[var(--muted)]">{kind.ordered ? `拖拽或点选，按顺序最多 ${kind.max_files} 张` : '点击选取或拖拽文件到此取景槽'}</span>
                </span>
              </button>
            )}
          </div>
        )}

        <div className="border-b border-[var(--border-subtle)] px-4 py-3.5">
          <textarea data-testid="make-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label={kind.hint} placeholder={kind.hint} className="w-full resize-none bg-transparent text-[14.5px] leading-[1.6] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none focus-visible:!outline-none" />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              {(kind.id === 'video' || kind.id === 'image') && <Better key={kind.id} kind={kind.id === 'video' ? 'video' : files.length ? 'edit' : 'image'} text={text} onChange={setText} />}
            </div>
            <Mic />
          </div>
          {directExtra && <input value={more} onChange={(e) => setMore(e.target.value)} aria-label={directExtra} placeholder={directExtra} className="mt-3 w-full border-t border-[var(--border-subtle)] bg-transparent pt-2.5 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />}
          {kind.capability === 'video.replace_element' && (
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 text-[12.5px]">
              <span className="text-[var(--muted)]">元素替换模式</span>
              <StudioSelect ariaLabel="元素替换模式" testId="studio-replace-target" value={replaceTarget} onValueChange={setReplaceTarget} options={REPLACE_TARGETS} className="min-w-[172px]" />
            </div>
          )}
          {kind.capability === 'video.inpaint' && (
            <div data-testid="studio-inpaint-protect" className="studio-well mt-3 space-y-2.5 p-3 text-[12.5px]">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--text)]">
                <input type="checkbox" data-testid="studio-inpaint-preserve" checked={preserveUnmasked} onChange={(e) => setPreserveUnmasked(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
                <span className="font-medium">{t('studio.inpaintPreserve', { defaultValue: '保留区原像素合成' })}</span>
                <PlainHint why={t('studio.inpaintPreserveHint', { defaultValue: '未遮罩区域按原像素无损回贴，只重绘遮罩内画面，原素材文件保持只读不变' })} label={t('studio.inpaintPreserve', { defaultValue: '保留区原像素合成' })} />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[var(--muted)]">
                  <span>{t('studio.inpaintFeather', { defaultValue: '边缘羽化' })}</span>
                  <input type="number" data-testid="studio-inpaint-feather" min={kind.edge_feather_px_range?.[0] ?? 0} max={kind.edge_feather_px_range?.[1] ?? 128} step={1} value={edgeFeatherPx} onChange={(e) => { const minV = kind.edge_feather_px_range?.[0] ?? 0; const maxV = kind.edge_feather_px_range?.[1] ?? 128; const parsed = Math.round(Number(e.target.value)); if (!Number.isNaN(parsed)) setEdgeFeatherPx(Math.max(minV, Math.min(maxV, parsed))); }} aria-label={t('studio.inpaintFeather', { defaultValue: '边缘羽化' })} className="metric-num w-16 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[12.5px] text-[var(--text)]" />
                  <span>px</span>
                </label>
                <div className="flex items-center gap-1">
                  {[0, 8, 16, 32, 64].map((px) => (
                    <button key={px} type="button" onClick={() => setEdgeFeatherPx(px)} className={`metric-num cursor-pointer rounded-md border px-1.5 py-0.5 text-[11px] transition-colors ${edgeFeatherPx === px ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)] text-[var(--muted)] hover:text-[var(--text)]'}`}>
                      {px}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-3 border-b border-[var(--border-subtle)] px-4 py-3.5">
          <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0 [&_button]:w-full [&_button]:min-w-0 [&_button]:justify-between [&_button]:overflow-hidden">
            {sizes.length > 0 && (
              <div title={[activeAspect?.why, activeAspect?.recommended].filter(Boolean).join(' ') || undefined}>
                <Choice label="画幅" value={ratio}>
                  {(close) => aspects.map((a) => <Option key={a.id} on={a.id === ratio} onClick={() => (setRatio(a.id), close())}>{a.id}</Option>)}
                </Choice>
              </div>
            )}
            {sizes.length > 0 && (
              <div title={[activeSizeMeta?.why, activeSizeMeta?.recommended].filter(Boolean).join(' ') || undefined}>
                <Choice label="清晰度" value={level}>
                  {(close) => sizes.map((s) => <Option key={s} on={s === level} onClick={() => (setSize(s), close())}>{s}</Option>)}
                </Choice>
              </div>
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
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isVisualKind && (
              <button type="button" data-testid="studio-toggle-camera-style" aria-pressed={pickerVisible} onClick={() => setShowVisualPicker((v) => !v)} className={`${PILL} ${pickerVisible || cameraMotion || styleSwatch ? 'border-[var(--accent)] text-[var(--text)]' : ''}`}>
                <Camera className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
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
          </div>

          {pickerVisible && (
            <div className="studio-well p-3">
              <CameraStylePicker compact cameraMotion={cameraMotion} onCameraMotionChange={setCameraMotion} styleId={styleSwatch} onStyleChange={(swId, matchedLook) => { setStyleSwatch(swId); if (matchedLook !== undefined && kind.looks) setLook(matchedLook); }} looks={looks} showCamera={isVideoKind || kind.capability === 'image.keyframe'} showStyle />
            </div>
          )}
        </div>

        <div className="px-4 py-3">
          <details data-testid="advanced-settings" className="studio-disclosure">
            <summary><span>{t('studio.advancedSettings', { defaultValue: '高级设置：模型、反向描述、随机种子与帧率' })}</span></summary>
            <div className="space-y-3 border-t border-[var(--border-subtle)] px-3.5 pb-3.5 pt-3">
              <div className="flex flex-wrap items-center gap-2">
                {!choice && !kind.model && <StageKit key={kind.capability} stage={files.length && kind.with_files ? kind.with_files : kind.capability} className={PILL} />}
                {isVideoKind && fpsOptions.length > 0 && (
                  <div title={[activeFpsMeta?.why, activeFpsMeta?.recommended].filter(Boolean).join(' ') || undefined}>
                    <Choice label={t('studio.fpsLabel', { defaultValue: '帧率' })} value={activeFpsMeta?.label ?? t('studio.fpsDefault', { defaultValue: '默认' })}>
                      {(close) => [
                        <Option key="auto" on={!fpsValue} onClick={() => (setFpsValue(''), close())}>{t('studio.fpsDefault', { defaultValue: '默认' })}</Option>,
                        ...fpsOptions.map((f) => {
                          const val = String(Math.round(f.num / f.den));
                          return <Option key={val} on={fpsValue === val} onClick={() => (setFpsValue(val), close())}>{f.label}</Option>;
                        }),
                      ]}
                    </Choice>
                  </div>
                )}
              </div>
              <label className="flex items-center justify-between gap-2 text-[12.5px] text-[var(--muted)]">
                <span className="shrink-0">{t('studio.seedLabel', { defaultValue: '随机种子' })}</span>
                <input type="number" min={0} max={2147483647} data-testid="studio-seed-input" value={seedInput} onChange={(e) => setSeedInput(e.target.value)} placeholder={t('studio.seedPlaceholder', { defaultValue: '留空自动随机' })} title={t('studio.seedWhy', { defaultValue: '填写固定数字可在相同设置下尽量复现结果，留空则每次随机变化' })} className="metric-num h-8 w-44 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
              </label>
              {kind.negative && <input value={more} onChange={(e) => setMore(e.target.value)} aria-label={t('studio.negativeLabel', { defaultValue: '不想出现什么？可以不写' })} placeholder={t('studio.negativeLabel', { defaultValue: '不想出现什么？可以不写' })} className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />}
            </div>
          </details>
        </div>
      </div>

      <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3">
        <button type="submit" data-testid="make-go" disabled={busy || !text.trim() || files.length < (kind.min_files ?? (kind.needs ? 1 : 0))} className="btn-iris flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-45">
          {busy ? <Spin /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
          <span>{t('studio.startMake', { defaultValue: '开始做' })}</span>
        </button>
      </div>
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
    <div data-testid="live-job-preview-pending" style={sound ? { height: 110 } : shape} className="cinema-viewfinder flex w-full flex-col items-center justify-center gap-2 rounded-2xl p-3 text-center text-[12.5px] text-white/80">
      {job.state !== 'WAITING_DEVICE' && <Ring value={pct} label="做到哪了" />}
      <span>{job.state === 'WAITING_DEVICE' ? '等能做这件事的电脑上线' : job.state === 'queued' ? '排队中，出帧后自动预览' : '正在生成，等待实时预览帧'}</span>
      {note && <span className="line-clamp-2 text-[11.5px] text-white/65">{note}</span>}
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

interface WorkshopItem {
  testId: string;
  name: string;
  what: string;
  fallbackImage: string;
  pictures?: Array<string | null | undefined>;
  icon: React.ComponentType<{ className?: string }>;
  to?: string;
  onClick?: () => void;
}

const WorkshopMicroCard: React.FC<WorkshopItem> = ({ testId, name, what, fallbackImage, pictures = [], icon: Icon, to, onClick }) => {
  const real = pictures.filter(Boolean).slice(0, 2) as string[];
  const inner = (
    <>
      <span className="absolute inset-0 flex gap-px overflow-hidden">
        {real.length > 0 ? (
          real.map((p, i) => <img key={i} src={p} alt="" loading="lazy" className="h-full min-w-0 flex-1 object-cover object-top transition-transform duration-500 ease-out group-hover:scale-[1.05]" />)
        ) : (
          <img src={fallbackImage} alt="" loading="lazy" className="h-full w-full object-cover object-center opacity-75 saturate-[0.72] transition-transform duration-500 ease-out group-hover:scale-[1.05] group-hover:opacity-90" />
        )}
      </span>
      <span aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: 'var(--card-scrim)' }} />
      <span className="pointer-events-none relative z-10 flex h-full flex-col justify-between p-3 text-left">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-black/45 text-white backdrop-blur-sm"><Icon className="h-3.5 w-3.5" /></span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-semibold leading-[1.3] text-white">{name}</span>
          <span className="mt-0.5 block truncate text-[11px] leading-[1.35] text-white/80">{what}</span>
        </span>
      </span>
    </>
  );
  const cls = 'group relative block h-[96px] w-[176px] shrink-0 cursor-pointer overflow-hidden rounded-xl bg-[var(--stage-bg)] ring-1 ring-inset ring-white/10 transition-transform duration-200 hover:-translate-y-0.5';
  return to ? <Link to={to} data-testid={testId} className={cls}>{inner}</Link> : <button type="button" data-testid={testId} onClick={onClick} className={cls}>{inner}</button>;
};

const small = (id?: string | null) => id && `/api/v1/assets/${id}/thumbnail`;

/** 工作台：可灵 Studio 级非对称双栏创作台（左控舱 · 右专业工坊带与作品瀑布流画廊）。 */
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
  const [madeCols, setMadeCols] = useState(4);
  const madeScrollRef = useRef<HTMLDivElement>(null);
  const shouldVirtualizeMade = made.length > MADE_VIRTUAL_THRESHOLD;
  useEffect(() => {
    if (!shouldVirtualizeMade || !madeScrollRef.current) return;
    const el = madeScrollRef.current;
    const measure = () => setMadeCols(el.clientWidth >= 1120 ? 4 : el.clientWidth >= 720 ? 3 : 2);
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
  const fill = (asked: Partial<MakeAsk>) => setFilled((was) => ({ n: was.n + 1, asked }));
  const latest = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const reload = () => void cache.invalidateQueries({ queryKey: ['made'] });
  const workshopItems: WorkshopItem[] = [
    { testId: 'tool-灵感雷达', to: '/media?at=radar', name: '灵感雷达', what: '正在爆的片子按涨势找', fallbackImage: '/media/city-dusk.jpg', pictures: trends.map((tr) => tr.provenance.thumbnail), icon: Radar },
    { testId: 'tool-参考拆解', to: '/media?at=radar', name: '参考拆解', what: '逐镜拆开看它怎么拍', fallbackImage: '/media/coast-walking.jpg', pictures: refs.map((r) => small(r.cover)), icon: Clapperboard },
    { testId: 'tool-三维预演台', to: latest ? `/projects/${latest.id}/stage` : '/', name: '三维预演台', what: latest ? `《${latest.title}》搭景走位` : '搭布景、排走位、试镜头', fallbackImage: '/media/coast-lighthouse.jpg', icon: Box },
    { testId: 'tool-角色造型室', to: '/media?at=cast', name: '角色造型室', what: '全剧复用的角色与场景', fallbackImage: '/media/coast-closeup.jpg', pictures: cast.map((c) => small(c.cover)), icon: UserRound },
    { testId: 'tool-复刻与变体', to: '/media?topic=', name: '复刻与变体', what: '照爆款路子一次出多版', fallbackImage: '/media/valley-echo.jpg', pictures: runs.filter((r) => r.in_batch).map((r) => small(r.cover)), icon: Layers },
    { testId: 'tool-效果回流', to: '/media?at=production', name: '效果回流', what: '播放转化回写优化下次', fallbackImage: '/media/coast-waves.jpg', pictures: runs.filter((r) => r.outputs.length).map((r) => small(r.outputs[0])), icon: TrendingUp },
    { testId: 'tool-爆款专区', to: '/viral?tab=launch', name: '爆款复刻与整剧连拍', what: '拆集连拍与多语种出海', fallbackImage: '/media/city-dusk.jpg', icon: Flame },
    { testId: 'tool-画面精修', name: '53 项 AI 画面声音精修', what: '增强、换景、降噪全工具箱', fallbackImage: '/media/coast-closeup.jpg', icon: SlidersHorizontal, onClick: () => setTouching({ title: '53 项 AI 画面声音精修', assets: [] }) },
    { testId: 'tool-自动工作流', to: '/flows', name: '自动工作流', what: '定时与触发式自动批产', fallbackImage: '/media/coast-lighthouse.jpg', icon: Workflow },
  ];
  return (
    <AppShell>
      <div className="mx-auto grid min-h-full max-w-[1640px] grid-cols-1 items-start gap-6 px-5 py-5 lg:grid-cols-[380px_minmax(0,1fr)] xl:grid-cols-[400px_minmax(0,1fr)] xl:px-7">
        <div className="min-w-0">
          {options.error && <p role="alert" className="mb-3 rounded-xl border border-[var(--error)]/40 bg-[var(--error-soft)] px-4 py-2.5 text-[13px] text-[var(--error)]">{(options.error as Error).message}</p>}
          {options.data && <Maker key={filled.n} kinds={options.data.kinds} looks={options.data.looks} start={filled.asked} onMade={reload} onFill={fill} />}
        </div>

        <div className="min-w-0 space-y-6">
          <section aria-label="专业工坊" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--text)]">专业工坊</span>
              <span className="text-[12px] text-[var(--muted)]">横向滑动切换 9 项专业工坊</span>
            </div>
            <div data-tour="tools" className="flex gap-2.5 overflow-x-auto pb-1.5">
              {workshopItems.map((item) => <WorkshopMicroCard key={item.testId} {...item} />)}
            </div>
          </section>

          <section className="space-y-3.5" aria-label={t('studio.recentlyMade', { defaultValue: '刚做的' })}>
            <h1 className="text-[18px] font-semibold tracking-[-0.015em] text-[var(--text)]">
              {t('studio.recentlyMade', { defaultValue: '刚做的' })}
              {made.length > 0 && <span className="metric-num ml-2 text-[13px] font-normal text-[var(--muted)]">{made.length}</span>}
            </h1>
            {made.length === 0 ? (
              <div className="cinema-ambient flex min-h-[380px] flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] px-6 py-12 text-center">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-raised)] text-[var(--accent)]"><Sparkles className="h-5 w-5" aria-hidden="true" /></div>
                <p className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--text)]">第一条单镜灵感将陈列在这里</p>
                <p className="mt-1.5 max-w-[46ch] text-[13px] leading-[1.55] text-[var(--muted)]">在左侧控舱输入画面描述或上传参考图即可直接开工，也可点选下方电影灵感一键填入左侧。</p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {EMPTY_STAGE_STARTERS.map((starter) => (
                    <button key={starter.label} type="button" onClick={() => fill({ kind: starter.kind, text: starter.text })} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]">
                      <Sparkles className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                      <span>{starter.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : shouldVirtualizeMade ? (
              <div ref={madeScrollRef} data-testid="studio-made-virtual" className="h-[calc(100vh-270px)] min-h-[420px] overflow-y-auto pr-1">
                <div style={{ height: `${madeVirtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}>
                  {madeVirtualizer.getVirtualItems().map((vRow) => (
                    <ul key={vRow.key} data-index={vRow.index} ref={madeVirtualizer.measureElement} style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vRow.start}px)`, gridTemplateColumns: `repeat(${madeCols}, minmax(0, 1fr))` }} className="grid gap-4">
                      {made.slice(vRow.index * madeCols, vRow.index * madeCols + madeCols).map((j) => (
                        <Made key={j.id} job={j} onChange={reload} onLook={() => setLooking(j.id)} onRefer={() => fill({ kind: 'image', asset_ids: [j.outputs![0]] })} />
                      ))}
                    </ul>
                  ))}
                </div>
              </div>
            ) : (
              <ul className="columns-2 gap-4 xl:columns-3 2xl:columns-4">
                {made.map((j) => (
                  <Made key={j.id} job={j} onChange={reload} onLook={() => setLooking(j.id)} onRefer={() => fill({ kind: 'image', asset_ids: [j.outputs![0]] })} />
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
      {made.filter((j) => j.id === looking).map((j) => (
        <HowMade key={j.id} job={j} others={made} onClose={() => setLooking('')} onUse={fill} onChange={() => (reload(), void cache.invalidateQueries({ queryKey: ['presets'] }))} />
      ))}
    </AppShell>
  );
};

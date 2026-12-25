import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, CheckCircle2, Film, Loader2, Palette, Plus, Sparkles, Trash2, Type, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { MediaVideoPlayer } from '@/components/ShotPlayer';
import { StudioSelect, StudioSlider, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { ColorSpaceId, DisplaySpaceId, MotionGraphicDataPoint, MotionGraphicKind, MotionGraphicResponse, ProjectRecord } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD_BASE = 'rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const FIELD = `w-full ${FIELD_BASE}`;
const PILL = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const WORK_SPACES: Array<{ value: ColorSpaceId; label: string }> = [
  { value: 'Rec.709', label: 'Rec.709（标准）' },
  { value: 'ACEScg', label: 'ACEScg（影视线性）' },
  { value: 'sRGB', label: 'sRGB（网页/桌面）' },
  { value: 'Rec.2020', label: 'Rec.2020（广色域）' },
];
const DISPLAY_SPACES: Array<{ value: DisplaySpaceId; label: string }> = [
  { value: 'Rec.709', label: 'Rec.709' },
  { value: 'sRGB', label: 'sRGB' },
  { value: 'Rec.2020', label: 'Rec.2020' },
];

export const ColorAndMotionButton: React.FC<{ project: ProjectRecord; compact?: boolean; onMotionCreated?: (res: MotionGraphicResponse) => void }> = ({ project, compact = false, onMotionCreated }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { setToast, selectProject } = useStudioStore();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'color' | 'motion'>('color');
  const [colorEnabled, setColorEnabled] = useState(true);
  const [workingSpace, setWorkingSpace] = useState<ColorSpaceId>('ACEScg');
  const [inputSpace, setInputSpace] = useState<ColorSpaceId>('sRGB');
  const [displaySpace, setDisplaySpace] = useState<DisplaySpaceId>('Rec.709');
  const [viewTransform, setViewTransform] = useState('ACES 2.0 - SDR 100 nits (Rec.709)');
  const [lutPath, setLutPath] = useState('');
  const [lutIntensity, setLutIntensity] = useState(1);
  const [kind, setKind] = useState<MotionGraphicKind>('title_card');
  const [title, setTitle] = useState(project.title || '');
  const [subtitle, setSubtitle] = useState('');
  const [durationS, setDurationS] = useState(3);
  const [aspect, setAspect] = useState(String(project.settings.aspect || '16:9'));
  const [insertTimeline, setInsertTimeline] = useState(true);
  const [chartItems, setChartItems] = useState<MotionGraphicDataPoint[]>([
    { label: '第一季度', value: 42 },
    { label: '第二季度', value: 68 },
    { label: '第三季度', value: 91 },
  ]);
  const [created, setCreated] = useState<MotionGraphicResponse | null>(null);

  const colorQuery = useQuery({
    queryKey: ['color-pipeline', project.id],
    queryFn: () => narralumeApi.getColorPipeline(project.id),
    enabled: open,
  });

  useEffect(() => {
    if (!colorQuery.data) return;
    setWorkingSpace(colorQuery.data.working_space);
    setInputSpace(colorQuery.data.input_space);
    setDisplaySpace(colorQuery.data.display_space);
    setViewTransform(colorQuery.data.view_transform || 'ACES 2.0 - SDR 100 nits (Rec.709)');
    setLutPath(colorQuery.data.lut_path || '');
    setLutIntensity(colorQuery.data.lut_intensity ?? 1);
    setColorEnabled(colorQuery.data.working_space !== 'sRGB' || Boolean(colorQuery.data.lut_path));
  }, [colorQuery.data]);

  const saveColor = useMutation({
    mutationFn: () =>
      narralumeApi.updateColorPipeline(project.id, {
        working_space: colorEnabled ? workingSpace : 'sRGB',
        input_space: inputSpace,
        display_space: displaySpace,
        view_transform: viewTransform.trim() || 'ACES 2.0 - SDR 100 nits (Rec.709)',
        lut_path: colorEnabled ? lutPath.trim() : '',
        lut_intensity: lutIntensity,
      }),
    onSuccess: (res) => {
      cache.setQueryData(['color-pipeline', project.id], res);
      setToast(t('colorMotion.colorSaved', { space: res.working_space, defaultValue: '色彩管线已保存（工作空间：{{space}}）' }));
    },
    onError: (err: Error) => setToast(err.message),
  });

  const makeMotion = useMutation({
    mutationFn: () =>
      narralumeApi.createMotionGraphic(project.id, {
        kind,
        title: title.trim(),
        subtitle: subtitle.trim(),
        data_points: kind === 'data_chart' ? chartItems.filter((x) => x.label.trim()) : [],
        duration_s: durationS,
        aspect,
        insert_at_frame: insertTimeline ? 0 : null,
      }),
    onSuccess: async (res) => {
      setCreated(res);
      await cache.invalidateQueries({ queryKey: ['assets'] });
      await selectProject(project.id);
      onMotionCreated?.(res);
      setToast(insertTimeline ? t('colorMotion.motionInserted', { defaultValue: '动效片头已生成并插入时间线叠加轨' }) : t('colorMotion.motionSaved', { defaultValue: '动效片头已生成并存入素材库' }));
    },
    onError: (err: Error) => setToast(err.message),
  });

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          data-testid="open-color-motion"
          aria-label={t('colorMotion.trigger', { defaultValue: '色彩与动效' })}
          title={t('colorMotion.trigger', { defaultValue: '色彩与动效' })}
          className={compact
            ? 'inline-flex h-8 w-8 2xl:w-auto 2xl:px-2.5 items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[12.5px] font-medium whitespace-nowrap text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50'
            : `${PILL} whitespace-nowrap`}
        >
          <Palette className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className={compact ? 'hidden 2xl:inline' : undefined}>{t('colorMotion.trigger', { defaultValue: '色彩与动效' })}</span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/65" />
        <Dialog.Content data-testid="color-motion-panel" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[71] flex max-h-[88vh] w-[min(680px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div>
              <Dialog.Title className="text-[16px] font-semibold">{t('colorMotion.title', { defaultValue: '色彩管线与动态花字片头' })}</Dialog.Title>
              <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">{t('colorMotion.subtitle', { defaultValue: '统一成片色域与查找表，或生成矢量级片头卡、下三分之一字幕条与动态图表。' })}</p>
            </div>
            <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>

          <Tabs.Root value={tab} onValueChange={(v) => setTab(v as 'color' | 'motion')} className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--rail-bg)] px-5 py-2.5">
              <Tabs.List className="studio-tabs-list">
                <Tabs.Trigger value="color" data-testid="color-motion-tab-color" className="studio-tab-trigger"><Palette className="h-3.5 w-3.5" />{t('colorMotion.tabColor', { defaultValue: '色彩管线' })}</Tabs.Trigger>
                <Tabs.Trigger value="motion" data-testid="color-motion-tab-motion" className="studio-tab-trigger"><Sparkles className="h-3.5 w-3.5" />{t('colorMotion.tabMotion', { defaultValue: '动态花字与片头' })}</Tabs.Trigger>
              </Tabs.List>
            </div>

            <Tabs.Content value="color" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-[13px]">
              <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-4 py-3">
                <div>
                  <p className="font-medium text-[var(--text)]">{t('colorMotion.enablePipeline', { defaultValue: '启用色彩空间管理' })}</p>
                  <p className="text-[12px] text-[var(--muted)]">{t('colorMotion.enableHint', { defaultValue: '关闭时按 sRGB 直通输出；开启后按所选工作空间与查找表执行色彩映射。' })}</p>
                </div>
                <StudioSwitch testId="color-pipeline-switch" ariaLabel={t('colorMotion.enablePipeline', { defaultValue: '启用色彩空间管理' })} checked={colorEnabled} onCheckedChange={setColorEnabled} />
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <span className="text-[12px] text-[var(--muted)]">{t('colorMotion.workingSpace', { defaultValue: '工作色彩空间' })}</span>
                  <StudioSelect testId="color-working-space" ariaLabel={t('colorMotion.workingSpace', { defaultValue: '工作色彩空间' })} value={workingSpace} onValueChange={(v) => setWorkingSpace(v as ColorSpaceId)} className="w-full" options={WORK_SPACES} />
                </div>
                <div className="space-y-1.5">
                  <span className="text-[12px] text-[var(--muted)]">{t('colorMotion.inputSpace', { defaultValue: '素材输入空间' })}</span>
                  <StudioSelect ariaLabel={t('colorMotion.inputSpace', { defaultValue: '素材输入空间' })} value={inputSpace} onValueChange={(v) => setInputSpace(v as ColorSpaceId)} className="w-full" options={WORK_SPACES} />
                </div>
                <div className="space-y-1.5">
                  <span className="text-[12px] text-[var(--muted)]">{t('colorMotion.displaySpace', { defaultValue: '目标显示空间' })}</span>
                  <StudioSelect ariaLabel={t('colorMotion.displaySpace', { defaultValue: '目标显示空间' })} value={displaySpace} onValueChange={(v) => setDisplaySpace(v as DisplaySpaceId)} className="w-full" options={DISPLAY_SPACES} />
                </div>
              </div>

              <label className="block space-y-1.5">
                <span className="text-[12px] text-[var(--muted)]">{t('colorMotion.lutLabel', { defaultValue: '关联 3D LUT 风格文件（可选，支持 .cube / .3dl / .clf）' })}</span>
                <input value={lutPath} onChange={(e) => setLutPath(e.target.value)} placeholder="留空不使用外部 LUT，或填入本机 .cube 文件路径" className={FIELD} />
              </label>

              <div className="space-y-1.5">
                <div className="flex justify-between text-[12px] text-[var(--muted)]">
                  <span>{t('colorMotion.lutStrength', { defaultValue: 'LUT 风格强度' })}</span>
                  <span className="metric-num text-[var(--text)]">{Math.round(lutIntensity * 100)}%</span>
                </div>
                <StudioSlider ariaLabel={t('colorMotion.lutStrength', { defaultValue: 'LUT 风格强度' })} value={lutIntensity} min={0} max={1} step={0.05} onValueChange={setLutIntensity} />
              </div>

              {colorQuery.data && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-[12px] text-[var(--muted)]">
                  <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                  <span>{colorQuery.data.engine || 'OpenColorIO'} {colorQuery.data.ocio_version ? `v${colorQuery.data.ocio_version}` : ''}</span>
                  {colorQuery.data.sample_midgray_check && <span className="metric-num">18% 灰阶校准：{colorQuery.data.sample_midgray_check.join(' / ')}</span>}
                </div>
              )}

              <div className="flex justify-end pt-1">
                <button type="button" data-testid="color-pipeline-save" disabled={saveColor.isPending} onClick={() => saveColor.mutate()} className="btn-iris inline-flex h-9 items-center gap-2 rounded-full px-5 text-[13px] font-medium disabled:opacity-50">
                  {saveColor.isPending && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />}
                  {t('colorMotion.saveColor', { defaultValue: '保存色彩管线' })}
                </button>
              </div>
            </Tabs.Content>

            <Tabs.Content value="motion" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-[13px]">
              <div className="grid grid-cols-3 gap-2">
                {([['title_card', '片头卡', Film], ['lower_third', '下三分之一字幕条', Type], ['data_chart', '动态柱状图', BarChart3]] as const).map(([id, label, Icon]) => (
                  <button key={id} type="button" data-testid={`motion-kind-${id}`} aria-pressed={kind === id} onClick={() => setKind(id)} className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]">
                    <Icon className="h-4 w-4 text-[var(--accent)]" />{label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1.5"><span className="text-[12px] text-[var(--muted)]">主标题</span><input data-testid="motion-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="输入片头主标题或图表标题" className={FIELD} /></label>
                <label className="space-y-1.5"><span className="text-[12px] text-[var(--muted)]">副标题 / 身份说明</span><input value={subtitle} onChange={(e) => setSubtitle(e.target.value)} placeholder="可选副标题或角色头衔" className={FIELD} /></label>
              </div>
              {kind === 'data_chart' && (
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
                  <div className="flex items-center justify-between"><span className="text-[12px] font-medium text-[var(--muted)]">图表数值项</span><button type="button" onClick={() => setChartItems((c) => [...c, { label: `项目 ${c.length + 1}`, value: 50 }])} className={PILL}><Plus className="h-3 w-3" />加一项</button></div>
                  {chartItems.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <input value={row.label} aria-label={`条目 ${idx + 1} 名称`} onChange={(e) => setChartItems((all) => all.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))} className={`${FIELD_BASE} min-w-0 flex-1`} />
                      <input type="number" value={row.value} aria-label={`条目 ${idx + 1} 数值`} onChange={(e) => setChartItems((all) => all.map((x, i) => (i === idx ? { ...x, value: Number(e.target.value) } : x)))} className={`${FIELD_BASE} metric-num w-24 shrink-0`} />
                      <button type="button" aria-label="删除条目" disabled={chartItems.length <= 1} onClick={() => setChartItems((all) => all.filter((_, i) => i !== idx))} className="rounded-lg p-1.5 text-[var(--muted)] hover:text-[var(--error)] disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[12px] text-[var(--muted)]"><span>动效时长</span><span className="metric-num text-[var(--text)]">{durationS.toFixed(1)} 秒</span></div>
                  <StudioSlider ariaLabel="动效时长" value={durationS} min={1} max={15} step={0.5} onValueChange={setDurationS} />
                </div>
                <div className="space-y-1.5">
                  <span className="text-[12px] text-[var(--muted)]">输出画幅</span>
                  <StudioSelect ariaLabel="输出画幅" value={aspect} onValueChange={setAspect} className="w-full" options={[{ value: '16:9', label: '16:9 横屏' }, { value: '9:16', label: '9:16 竖屏' }, { value: '1:1', label: '1:1 方形' }, { value: '4:5', label: '4:5 信息流' }]} />
                </div>
              </div>
              <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-4 py-2.5">
                <span className="text-[12.5px] text-[var(--text)]">生成后直接插入时间线叠加轨</span>
                <StudioSwitch ariaLabel="生成后直接插入时间线叠加轨" checked={insertTimeline} onCheckedChange={setInsertTimeline} />
              </div>
              {created && (
                <div data-testid="motion-created-preview" className="space-y-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--surface-raised)] p-3">
                  <p className="text-[12.5px] font-medium text-[var(--success)]">已生成：{created.delivery_filename}</p>
                  <MediaVideoPlayer src={created.preview_url} className="max-h-[180px] w-full rounded-lg" />
                </div>
              )}
              <div className="flex justify-end pt-1">
                <button type="button" data-testid="motion-generate-btn" disabled={!title.trim() || makeMotion.isPending} onClick={() => makeMotion.mutate()} className="btn-iris inline-flex h-9 items-center gap-2 rounded-full px-5 text-[13px] font-medium disabled:opacity-50">
                  {makeMotion.isPending ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Sparkles className="h-4 w-4" />}
                  {insertTimeline ? '一键生成并插入时间线' : '一键生成动效素材'}
                </button>
              </div>
            </Tabs.Content>
          </Tabs.Root>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

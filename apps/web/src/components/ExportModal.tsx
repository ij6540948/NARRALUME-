import React, { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, History, Loader2, RotateCcw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { PlainHint } from '@/components/PlainHint';
import { jobText } from '@/components/RunPanel';
import { StudioSelect, StudioSlider, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { formatClock, fpsOf } from '@/lib/time';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { ProjectRecord } from '@/lib/types';

const FILES = [
  { id: 'package', name: '剪辑工程包', description: '工程、字幕和全部素材打成一包，用 Premiere 或达芬奇打开', why: '需要把整条片子带素材交给其他专业剪辑软件继续精修时使用', recommended: false },
  { id: 'jianying', name: '转到剪映', description: '画面、声音、字幕、叠化和位置都带过去，在剪映草稿里', why: '本机已安装剪映时，一键生成可直接打开编辑的草稿', recommended: false },
  { id: 'srt', name: '字幕 SRT', description: '上传视频平台时单独加的字幕', why: '各视频平台外挂字幕通用格式，上传后观众可自行开关字幕', recommended: false },
  { id: 'vtt', name: '字幕 VTT', description: '网页播放器用的字幕', why: '适合直接挂载到网页视频播放器', recommended: false },
];
const LINK = 'shrink-0 text-[var(--accent)] underline underline-offset-2';
const ALL_CHAPTERS = '__all__';
const safeToken = (raw: string) => raw.trim().replace(/[\\/:*?"<>|\s]+/g, '_') || 'project';

interface Order {
  key: string;
  label: string;
  file: string;
  film: boolean;
  body: Parameters<typeof narralumeApi.exportProject>[1];
  subtitle?: { language: string; aspect: string }; // 成片配字幕的那几种
  jobId?: string;
  said?: string;
  failed?: boolean;
}

const save = (url: string, name?: string) => {
  const a = document.createElement('a');
  a.href = url;
  a.download = name ?? '';
  a.click();
};

/** 导出：勾几种就出几种，每种各走各的，没成的单独重来。 */
export const ExportModal: React.FC<{ open: boolean; onOpenChange: (open: boolean) => void; project: ProjectRecord }> = ({ open, onOpenChange, project }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { jobs, watchRun, setPublishing, setTouching } = useStudioStore();
  const [languages, setLanguages] = useState<string[]>([]);
  const film = project.settings.film?.asset_id;
  const words = useQuery({ queryKey: ['words', film], queryFn: () => narralumeApi.words(film!), enabled: open && Boolean(film) });
  const deliveriesQuery = useQuery({ queryKey: ['deliveries', project.id], queryFn: () => narralumeApi.listDeliveries(project.id), enabled: open });
  const options = usePlatformOptions().data;
  const presets = options?.render_presets ?? [];
  const chapters = project.settings.chapters ?? [];
  const [picked, setPicked] = useState<string[] | null>(null);
  const [aspects, setAspects] = useState<string[]>([String(project.settings.aspect)]);
  const [loudness, setLoudness] = useState('');
  const [chapterShotId, setChapterShotId] = useState(ALL_CHAPTERS);
  const [namingTemplate, setNamingTemplate] = useState('');
  const [reframe, setReframe] = useState(false);
  const [fast, setFast] = useState(false);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]);

  const chosen = picked ?? [String(project.settings.render_preset ?? presets[0]?.id ?? '')];
  const toggle = (id: string) => setPicked(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  const rendered = presets.filter((p) => chosen.includes(p.id));
  const fileExports = FILES.filter((f) => chosen.includes(f.id) && f.id !== 'jianying');
  const fps = fpsOf(project);
  const long = (project.shots ?? []).reduce((sum, s) => sum + s.duration_frames, 0) / fps;
  const sameTrouble = orders.length > 1 && orders.every((o) => o.failed && o.said === orders[0].said); // 都是同一个原因，说一遍就够
  const jobOf = (o: Order) => jobs[project.id]?.find((j) => j.id === o.jobId);
  const deliveries = deliveriesQuery.data?.items ?? [];
  const deliveryCfg = options?.delivery;
  const defaultTemplate = deliveryCfg?.naming_template || '{project}_{version}_{aspect}_{preset}';
  const activeTemplate = namingTemplate.trim() || defaultTemplate;
  const versionPrefix = deliveryCfg?.version_prefix || 'v';
  const versionDigits = deliveryCfg?.version_digits || 3;
  const nextVersionStart = deliveries.length + 1;
  const activeChapter = chapterShotId === ALL_CHAPTERS ? null : chapters.find((c) => c.shot_id === chapterShotId) ?? null;

  const formatDeliveryName = (presetId: string, ext: string, aspect: string, seqOffset: number) => {
    const version = `${versionPrefix}${String(nextVersionStart + seqOffset).padStart(versionDigits, '0')}`;
    const chapterToken = activeChapter ? safeToken(activeChapter.name) : '';
    let stem = activeTemplate
      .replaceAll('{project}', safeToken(project.title))
      .replaceAll('{version}', version)
      .replaceAll('{aspect}', aspect.replace(':', 'x'))
      .replaceAll('{preset}', safeToken(presetId))
      .replaceAll('{chapter}', chapterToken);
    if (chapterToken && !activeTemplate.includes('{chapter}')) stem = `${stem}_${chapterToken}`;
    return `${stem}.${ext}`;
  };

  const previewNames = useMemo(() => {
    const list: string[] = [];
    let offset = 0;
    for (const p of rendered) {
      for (const aspect of p.kind === 'sound' ? aspects.slice(0, 1) : aspects) {
        list.push(formatDeliveryName(p.id, p.ext, aspect, offset++));
      }
    }
    for (const lang of languages) {
      for (const aspect of aspects) list.push(formatDeliveryName(`sub_${lang}`, 'mp4', aspect, offset++));
    }
    for (const f of fileExports) {
      list.push(formatDeliveryName(f.id, f.id === 'package' ? 'zip' : f.id, aspects[0] || String(project.settings.aspect), offset++));
    }
    return list;
  }, [rendered, fileExports, aspects, languages, activeTemplate, nextVersionStart, versionPrefix, versionDigits, project.title, activeChapter]);

  const activeLoudnessId = loudness || options?.loudness_targets[0]?.id || '';
  const activeLoudness = options?.loudness_targets.find((l) => l.id === activeLoudnessId);
  const matchedFpsOption = options?.fps_options?.find((f) => Math.abs(f.num / f.den - fps) < 0.05);

  const change = (key: string, patch: Partial<Order>) => setOrders((all) => all.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  /** 同一种语言的几个画幅一起交，台词只译一遍。 */
  const sendSubtitled = async (mine: Order[]) => {
    mine.forEach((o) => change(o.key, { said: '', failed: false, jobId: undefined }));
    try {
      const { items } = await narralumeApi.subtitled({ project_id: project.id, language: mine[0].subtitle!.language, aspects: mine.map((o) => o.subtitle!.aspect), reframe });
      items.forEach((job, i) => change(mine[i].key, { jobId: job.id }));
      void watchRun(project.id);
    } catch (err) {
      mine.forEach((o) => change(o.key, { said: (err as Error).message, failed: true }));
    }
  };
  const send = async (o: Order) => {
    if (o.subtitle) return sendSubtitled([o]);
    const settle = (patch: Partial<Order>) => change(o.key, patch);
    settle({ said: '', failed: false, jobId: undefined });
    try {
      const res = await narralumeApi.exportProject(project.id, o.body);
      const deliveryName = res.delivery_filename || res.download_filename;
      if (res.draft) settle({ said: `已经放进剪映草稿，名字叫“${res.draft}”。剪映开着的话，关掉再打开就能看到。` });
      else if (res.download_url) {
        save(res.download_url, deliveryName || o.file);
        settle({ file: deliveryName || o.file, said: '已经开始下载。' });
      } else if (res.id) {
        settle({ jobId: res.id, ...(deliveryName ? { file: deliveryName } : {}) });
        void watchRun(project.id);
      }
    } catch (err) {
      settle({ said: err instanceof Error ? err.message : '没有成功', failed: true });
    }
  };
  const start = async () => {
    const customTemplate = namingTemplate.trim() || undefined;
    let seqOffset = 0;
    const made: Order[] = [
      ...rendered.flatMap((p) =>
        (p.kind === 'sound' ? aspects.slice(0, 1) : aspects).map((aspect) => ({
          key: `${p.id}${aspect}${activeChapter?.shot_id ?? ''}`,
          label: `${p.kind === 'sound' || aspects.length === 1 ? p.name : `${p.name} ${aspect}`}${activeChapter ? `（${activeChapter.name}）` : ''}`,
          file: formatDeliveryName(p.id, p.ext, aspect, seqOffset++),
          film: p.kind === 'film' && p.ext === 'mp4',
          body: {
            format: 'mp4',
            preset: p.id,
            aspect,
            loudness: loudness || undefined,
            fast,
            at: p.kind === 'picture' ? at : undefined,
            ...(activeChapter ? { chapter_shot_id: activeChapter.shot_id } : {}),
            ...(customTemplate ? { naming_template: customTemplate } : {}),
          },
        })),
      ),
      ...FILES.filter((f) => chosen.includes(f.id)).map((f) => ({ key: f.id, label: f.name, file: '', film: false, body: { format: f.id, ...(customTemplate ? { naming_template: customTemplate } : {}) } })),
    ];
    const subtitled = languages.map((language) =>
      aspects.map((aspect): Order => ({
        key: `${language}${aspect}`,
        label: `${language}字幕 ${aspect}`,
        file: formatDeliveryName(`sub_${language}`, 'mp4', aspect, seqOffset++),
        film: true,
        body: { format: 'mp4' },
        subtitle: { language, aspect },
      })),
    );
    setBusy(true);
    setOrders([...made, ...subtitled.flat()]);
    try {
      await Promise.allSettled([...made.map(send), ...subtitled.map(sendSubtitled)]);
      void cache.invalidateQueries({ queryKey: ['deliveries', project.id] });
    } finally {
      setBusy(false);
    }
  };

  const group = (title: string, items: Array<{ id: string; name: string; description: string; why?: string; recommended?: boolean }>) => (
    <fieldset>
      <legend className="pb-1.5 text-[13px] text-[var(--muted)]">{title}</legend>
      <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
        {items.map((p) => (
          <div key={p.id} className="flex items-center gap-2 px-1 py-1.5 hover:bg-[var(--surface-hover)]">
            <button type="button" role="checkbox" aria-checked={chosen.includes(p.id)} data-testid={`export-opt-${p.id}`} onClick={() => toggle(p.id)} className="group flex min-w-0 flex-1 items-center gap-3 py-0.5 text-left">
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-[var(--border)] group-aria-checked:border-[var(--accent)] group-aria-checked:bg-[var(--accent)]">{chosen.includes(p.id) && <Check className="h-3 w-3 text-[var(--bg)]" strokeWidth={3} />}</span>
              <span className="w-[116px] shrink-0 text-[13.5px]">{p.name}</span>
              <span className="min-w-0 truncate text-[12.5px] text-[var(--muted)]" title={p.description}>{p.description}</span>
            </button>
            <PlainHint why={p.why} recommended={p.recommended} label={p.name} className="shrink-0" />
          </div>
        ))}
      </div>
    </fieldset>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content data-testid="commercial-export-modal" className="fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[calc(100%-32px)] max-w-[640px] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
          <header className="flex shrink-0 items-start justify-between gap-4 px-6 pb-3 pt-5">
            <div>
              <Dialog.Title className="text-[17px] font-semibold">{t('export.modalTitle', { title: project.title, defaultValue: '导出《{{title}}》' })}</Dialog.Title>
              <Dialog.Description className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">
                <span>{t('export.modalDesc', { defaultValue: '按现在的时间线导出，可以一次勾好几种。' })}</span>
                <span data-testid="export-fps-info" className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-raised)] px-2 py-0.5 text-[12px] text-[var(--text)]">
                  <span>{t('export.currentFps', { fps: Number(fps.toFixed(2)), defaultValue: '帧率 {{fps}} fps' })}</span>
                  <PlainHint why={matchedFpsOption?.why} recommended={matchedFpsOption?.recommended} label={t('export.fpsLabel', { defaultValue: '当前帧率说明' })} />
                </span>
              </Dialog.Description>
            </div>
            <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </header>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-5">
            {group('整条片子', presets.filter((p) => p.kind === 'film'))}
            {group('单独拿出来', presets.filter((p) => p.kind !== 'film'))}
            {group('给别的软件', FILES)}

            {film && words.data && (
              <fieldset data-testid="export-subtitled" className="text-[13px]">
                <legend className="pb-1.5 text-[var(--muted)]">给上次导出的成片配别的语言的字幕，每种语言、每个画幅各出一个文件</legend>
                {words.data.lines.length > 0 ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {words.data.languages.map((name) => (
                        <button key={name} type="button" aria-pressed={languages.includes(name)} onClick={() => setLanguages(languages.includes(name) ? languages.filter((x) => x !== name) : [...languages, name])} className="rounded-md border border-[var(--border)] px-2.5 py-1 text-[var(--muted)] aria-pressed:border-[var(--accent)] aria-pressed:text-[var(--text)]">
                          {name}
                        </button>
                      ))}
                    </div>
                    {languages.length > 0 && (
                      <label className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/50 px-3 py-2">
                        <span>
                          <span className="text-[var(--text)]">{t('export.subtitledReframe', { defaultValue: '自动重构图（追踪画面主体）' })}</span>
                          <span className="block text-[12px] text-[var(--muted)]">{t('export.subtitledReframeHint', { defaultValue: '横竖屏换画幅导出多语言字幕版时，自动把主角留在画面中心。' })}</span>
                        </span>
                        <StudioSwitch testId="export-subtitled-reframe" ariaLabel={t('export.subtitledReframe', { defaultValue: '自动重构图' })} checked={reframe} onCheckedChange={setReframe} />
                      </label>
                    )}
                  </div>
                ) : (
                  <p className="flex items-center justify-between gap-4">
                    <span className="text-[var(--muted)]">{words.data.job ? '正在听成片里的台词，听完再来选' : '还没听出成片里的台词'}</span>
                    {!words.data.job && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenChange(false);
                          setTouching({ title: project.title, assets: [{ id: film, mime: 'video/mp4' }], projectId: project.id, tool: 'transcribe' });
                        }}
                        className={LINK}
                      >
                        先听出台词
                      </button>
                    )}
                  </p>
                )}
              </fieldset>
            )}

            {(rendered.length > 0 || languages.length > 0) && options && (
              <div className="space-y-3 text-[13px]">
                {chapters.length > 0 && rendered.length > 0 && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[var(--muted)]">{t('export.chapterRange', { defaultValue: '导出章节' })}</span>
                    <StudioSelect
                      testId="export-chapter-select"
                      ariaLabel={t('export.chapterRange', { defaultValue: '导出章节' })}
                      value={chapterShotId}
                      onValueChange={setChapterShotId}
                      options={[
                        { value: ALL_CHAPTERS, label: t('export.wholeFilm', { defaultValue: '整条成片' }) },
                        ...chapters.map((ch) => ({ value: ch.shot_id, label: ch.name })),
                      ]}
                    />
                  </div>
                )}
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[var(--muted)]">画幅</span>
                  <span className="flex flex-wrap justify-end gap-1.5">
                    {options.aspects.map((a) => (
                      <button key={a.id} type="button" aria-pressed={aspects.includes(a.id)} onClick={() => setAspects(!aspects.includes(a.id) ? [...aspects, a.id] : aspects.length > 1 ? aspects.filter((x) => x !== a.id) : aspects)} className="rounded-md border border-[var(--border)] px-2.5 py-1 tabular-nums text-[var(--muted)] aria-pressed:border-[var(--accent)] aria-pressed:text-[var(--text)]">
                        {a.id}
                      </button>
                    ))}
                  </span>
                </div>
                {rendered.some((p) => p.kind !== 'picture') && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="inline-flex items-center gap-1.5 text-[var(--muted)]">
                      <span>声音大小按哪种标准</span>
                      <PlainHint why={activeLoudness?.why} recommended={activeLoudness?.recommended} label="声音标准说明" />
                    </span>
                    <StudioSelect ariaLabel="声音标准" value={activeLoudnessId} onValueChange={setLoudness} options={options.loudness_targets.map((l) => ({ value: l.id, label: l.name }))} />
                  </div>
                )}
                {rendered.some((p) => p.kind === 'picture') && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="shrink-0 text-[var(--muted)]">要哪一刻的画面</span>
                    <StudioSlider
                      ariaLabel="要哪一刻的画面"
                      min={0}
                      max={Math.max(long, 0.1)}
                      step={0.1}
                      value={at}
                      onValueChange={setAt}
                      className="min-w-0 flex-1"
                    />
                    <output className="w-10 text-right tabular-nums">{formatClock(at)}</output>
                  </div>
                )}
                {rendered.some((p) => p.faster) && (
                  <label className="flex items-center justify-between gap-4">
                    <span>
                      <span className="text-[var(--muted)]">用显卡加快合成</span>
                      <span className="block text-[12px] text-[var(--muted)]">快很多，文件会大一些；那台电脑用不了就自动照平常的来</span>
                    </span>
                    <StudioSwitch ariaLabel="用显卡加快合成" checked={fast} onCheckedChange={setFast} />
                  </label>
                )}
              </div>
            )}

            {previewNames.length > 0 && (
              <div data-testid="export-naming-preview" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[13px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-[var(--text)]">{t('export.batchNaming', { defaultValue: '批量交付命名' })}</span>
                  <span className="text-[11.5px] text-[var(--muted)]">{t('export.noOverwriteHint', { defaultValue: '自动递增版本号，不覆盖已有交付' })}</span>
                </div>
                <input
                  type="text"
                  data-testid="export-naming-template"
                  value={namingTemplate}
                  onChange={(e) => setNamingTemplate(e.target.value)}
                  aria-label={t('export.namingTemplate', { defaultValue: '自定义交付命名模板' })}
                  placeholder={defaultTemplate}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                />
                <ul className="space-y-1 text-[12px] text-[var(--muted)]">
                  {previewNames.slice(0, 6).map((fileName) => (
                    <li key={fileName} className="truncate font-mono text-[11.5px] text-[var(--text)]">{fileName}</li>
                  ))}
                  {previewNames.length > 6 && <li>{t('export.moreFiles', { count: previewNames.length - 6, defaultValue: '另有 {{count}} 个交付文件…' })}</li>}
                </ul>
              </div>
            )}

            <details data-testid="export-deliveries-history" className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/40 px-3.5 py-2.5 text-[12.5px]">
              <summary className="flex cursor-pointer items-center justify-between gap-2 font-medium text-[var(--text)]">
                <span className="flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                  <span>{t('export.deliveriesHistory', { count: deliveries.length, defaultValue: '已交付版本历史（{{count}}）' })}</span>
                </span>
                <span className="text-[11.5px] font-normal text-[var(--muted)]">{t('export.expandHistory', { defaultValue: '查看历史文件' })}</span>
              </summary>
              <div className="mt-2.5 space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                {deliveriesQuery.isLoading ? (
                  <p className="text-[var(--muted)]">{t('common.loading', { defaultValue: '正在加载…' })}</p>
                ) : deliveries.length === 0 ? (
                  <p className="text-[var(--muted)]">{t('export.noDeliveries', { defaultValue: '还没有已交付的版本。' })}</p>
                ) : (
                  <ul className="max-h-[180px] space-y-1.5 overflow-y-auto pr-1">
                    {deliveries.map((d) => (
                      <li key={d.id} data-testid="delivery-history-item" className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)] px-2.5 py-1.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12.5px] font-medium text-[var(--text)]">{d.filename}</div>
                          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--muted)]">
                            {d.revision && <span>{t('export.version', { defaultValue: '版本' })} {d.revision.slice(0, 8)}</span>}
                            {d.aspect && <span>{d.aspect}</span>}
                            {d.preset && <span>{d.preset}</span>}
                            {d.chapter_name && <span>{d.chapter_name}</span>}
                          </div>
                        </div>
                        {d.download_url ? (
                          <button type="button" onClick={() => save(d.download_url!, d.filename)} className={LINK}>{t('export.downloadFile', { defaultValue: '下载' })}</button>
                        ) : (
                          <span className="shrink-0 text-[11.5px] text-[var(--muted)]">{d.state === 'failed' ? '失败' : d.state}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          </div>

          {orders.length > 0 && (
            <ul data-testid="export-status" aria-live="polite" className="max-h-[30vh] shrink-0 divide-y divide-[var(--border-subtle)] overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg)] px-6 text-[13px]">
              {(sameTrouble ? [{ ...orders[0], label: '都没导出来' }] : orders).map((o) => {
                const job = jobOf(o);
                const running = !o.said && !(job && JOB_ENDED.includes(job.state));
                const file = job?.state === 'succeeded' ? job.outputs?.[0] : undefined;
                const failed = o.failed || job?.state === 'failed';
                return (
                  <li key={o.key} className="flex items-center gap-3 py-2.5">
                    {running && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)] motion-reduce:animate-none" />}
                    <span className="shrink-0">{o.label}</span>
                    <span className={`min-w-0 flex-1 ${failed ? 'text-[var(--warning)]' : 'text-[var(--muted)]'}`}>{o.said || (file ? '做好了' : job?.state === 'failed' ? `没做成：${job.wait_reason}` : job ? jobText(job).replace('出片', '合成').replace('显卡机', '电脑') : '正在提交')}</span>
                    {file && (
                      <button type="button" onClick={() => save(`/api/v1/assets/${file}/content`, o.file)} className={LINK}>
                        保存到电脑
                      </button>
                    )}
                    {file && o.film && (
                      <button
                        type="button"
                        data-testid="export-publish"
                        onClick={() => {
                          onOpenChange(false);
                          setPublishing({ title: project.title, assetId: file, projectId: project.id });
                        }}
                        className={LINK}
                      >
                        发布到平台
                      </button>
                    )}
                    {failed && (
                      <button type="button" onClick={() => void (sameTrouble ? start() : send(o))} className={`flex items-center gap-1 ${LINK}`}>
                        <RotateCcw className="h-3 w-3" />
                        重来
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-[var(--border-subtle)] px-6 py-3.5">
            <span className="text-[12.5px] text-[var(--muted)]">{orders.some((o) => o.jobId) ? '关掉窗口也会接着做' : ''}</span>
            <button type="button" data-testid="export-confirm-btn" disabled={busy || chosen.length + languages.length === 0} onClick={() => void start()} className="btn-iris flex items-center gap-2 rounded-full px-6 py-2 text-[13.5px] font-medium disabled:opacity-50">
              <Download className="h-4 w-4" />
              {busy ? '正在提交' : '导出'}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

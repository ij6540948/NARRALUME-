import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Box, Check, Download, Eye, FileUp, Film, Images, Layers2, ListChecks, Loader2, Lock, PanelRightClose, PanelRightOpen, Play, Plus, RotateCcw, Sparkles, Unlock, Upload, Users, Waypoints, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';

import { AppShell } from '@/components/AppShell';
import { ColorAndMotionButton } from '@/components/ColorAndMotionPanel';
import { Continuity } from '@/components/Continuity';
import { DirectorConsoleButton } from '@/components/DirectorConsolePanel';
import { ExportModal } from '@/components/ExportModal';
import { Frame } from '@/components/Frame';
import { NeedsYou } from '@/components/LiveStage';
import { NextStepRail } from '@/components/NextStepRail';
import { PlainHint } from '@/components/PlainHint';
import { ResizableGroup, ResizableHandle, ResizablePanel, usePanelRef } from '@/components/ResizableShell';
import { jobText, RunControls, RunPanel } from '@/components/RunPanel';
import { ShotActionDock } from '@/components/ShotActionDock';
import { useActivity } from '@/lib/useActivity';
import { AssetTray, ShotBoard, shotState } from '@/components/ShotBoard';
import { FilmLook, OutOfDate } from '@/components/ShotWords';
import { SoundDesk } from '@/components/SoundDesk';
import { StageKit } from '@/components/StageKit';
import { StudioSelect } from '@/components/StudioControls';
import { CompareTakes } from '@/pages/AssistedPage';
import { narralumeApi } from '@/lib/api';
import { toHotkeysHookBinding } from '@/lib/shortcuts';
import { fpsOf } from '@/lib/time';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, RUN_ENDED, useStudioStore } from '@/store/useStudioStore';
import { useProject } from '@/components/ProjectRoute';
import type { DirectorTip, JobRecord, ProjectRecord, ShotItem } from '@/lib/types';

const STEPS = ['创意', '剧本', '分镜', '生成', '成片'];
const SHEET_NAMES = { character: '角色', scene: '场景', prop: '道具' };
const SUBTLE_PILL = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-40';
const shotAssetIdOf = (shot?: ShotItem | null): string | null => shot?.preview_url?.match(/\/assets\/([^/]+)\//)?.[1] ?? null;
const openColorMotionPanel = () => (document.querySelector('[data-testid="open-color-motion"]') as HTMLButtonElement | null)?.click();

const GuidedModal: React.FC<{ open: boolean; onOpenChange: (v: boolean) => void; testId: string; title: string; subtitle: string; wide?: boolean; children: React.ReactNode }> = ({ open, onOpenChange, testId, title, subtitle, wide, children }) => (
  <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/65" />
      <Dialog.Content data-testid={testId} aria-describedby={undefined} className={`fixed left-1/2 top-1/2 z-[81] flex max-h-[88vh] ${wide ? 'w-[min(920px,95vw)]' : 'w-[min(760px,94vw)]'} -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]`}>
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
          <div>
            <Dialog.Title className="text-[16px] font-semibold text-[var(--text)]">{title}</Dialog.Title>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">{subtitle}</p>
          </div>
          <Dialog.Close aria-label="关闭" className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">{children}</div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
);

const ContinuityTrigger: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="guided-open-continuity" onClick={() => setOpen(true)} className={SUBTLE_PILL}>
        <ListChecks className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>连贯性检查</span>
      </button>
      <GuidedModal open={open} onOpenChange={setOpen} testId="guided-continuity-dialog" title="连贯性检查" subtitle="核查总时长对齐、体态与多人同场站位，以及各镜头人物与道具前后衔接。">
        <Continuity project={project} />
      </GuidedModal>
    </>
  );
};

/** 选一张本机文件。 */
const PickFile: React.FC<{ accept: string; label: string; onPick: (file: File) => void }> = ({ accept, label, onPick }) => (
  <label className="flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] focus-within:border-[var(--accent)] hover:text-[var(--text)]">
    <Upload className="h-3 w-3" />
    <span>{label}</span>
    <input
      type="file"
      accept={accept}
      className="sr-only"
      onChange={(e) => {
        const file = e.target.files?.[0];
        if (file) onPick(file);
        e.target.value = '';
      }}
    />
  </label>
);

const Chip: React.FC<{ active: boolean; title?: string; onClick: () => void; children: React.ReactNode }> = ({ active, title, onClick, children }) => (
  <button
    type="button"
    aria-pressed={active}
    title={title}
    onClick={onClick}
    className={`rounded-full px-4 py-1.5 text-[13px] ${active ? 'btn-iris text-[var(--on-accent)]' : 'border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--muted)] hover:text-[var(--text)]'}`}
  >
    {children}
  </button>
);

export interface Idea {
  prompt: string;
  production_type: string;
  style_skill: string;
  aspect: string;
  shot_size: string;
  fps_key: string;
  duration_seconds: number;
  episodes: number;
}

const ideaOf = (p: ProjectRecord): Idea => {
  const fps = (p.settings.fps as { num: number; den: number } | undefined) ?? p.timeline_data?.fps ?? { num: 24, den: 1 };
  return {
    prompt: p.prompt,
    production_type: String(p.settings.production_type ?? 'auto'),
    style_skill: String(p.settings.style_skill ?? ''),
    aspect: String(p.settings.aspect ?? '16:9'),
    shot_size: String(p.settings.shot_size ?? ''),
    fps_key: `${fps.num}/${fps.den}`,
    duration_seconds: Number(p.settings.duration_seconds ?? 60),
    episodes: Number(p.settings.episodes ?? 1),
  };
};

const ideaToSettings = (idea: Idea): Record<string, unknown> => {
  const { prompt: _prompt, fps_key, shot_size, ...rest } = idea;
  const [num, den] = fps_key.split('/').map(Number);
  return {
    ...rest,
    ...(shot_size ? { shot_size } : {}),
    ...(Number.isFinite(num) && Number.isFinite(den) && den > 0 ? { fps: { num, den } } : {}),
  };
};

const IdeaStep: React.FC<{ idea: Idea; onChange: (patch: Partial<Idea>) => void }> = ({ idea, onChange }) => {
  const { t } = useTranslation();
  const types = useQuery({ queryKey: ['production-types'], queryFn: narralumeApi.listProductionTypes });
  const styles = useQuery({ queryKey: ['styles'], queryFn: narralumeApi.listStyles });
  const options = usePlatformOptions().data;
  const chosen = types.data?.items.find((x) => x.id === idea.production_type);
  const style = styles.data?.items.find((s) => s.skill_id === idea.style_skill);
  const aspects: Array<{ id: string; why?: string; recommended?: boolean }> = options?.aspects ?? [{ id: idea.aspect }];
  const shotSizes = options?.shot_sizes ?? [];
  const fpsOptions: Array<{ num: number; den: number; label: string; why?: string; recommended?: boolean }> = options?.fps_options ?? [{ num: 24, den: 1, label: '24 fps（电影）' }];
  const activeAspect = aspects.find((a) => a.id === idea.aspect);
  const activeShotSizeId = idea.shot_size || String(options?.defaults.shot_size ?? shotSizes[0]?.id ?? '');
  const activeShotSize = shotSizes.find((x) => x.id === activeShotSizeId);
  const activeFps = fpsOptions.find((f) => `${f.num}/${f.den}` === idea.fps_key) ?? fpsOptions[0];
  const durationHint = options?.setting_hints?.duration_seconds;
  const field = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)]';
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="surface-card space-y-5 p-6">
        <textarea
          rows={7}
          data-testid="guided-idea"
          value={idea.prompt}
          onChange={(e) => onChange({ prompt: e.target.value })}
          aria-label="你的想法"
          placeholder="一句话想法、故事梗概，或者整篇小说、剧本、资料，都可以放在这里"
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 text-[14.5px] leading-relaxed text-[var(--text)]"
        />
        <div>
          <div className="mb-2 text-[13px] font-medium text-[var(--text)]">{t('guided.productionType', { defaultValue: '想做哪种片子' })}</div>
          <div className="flex flex-wrap gap-2">
            <Chip active={idea.production_type === 'auto'} onClick={() => onChange({ production_type: 'auto' })}>
              让 AI 判断
            </Chip>
            {types.data?.items.map((item) => (
              <Chip key={item.id} active={idea.production_type === item.id} title={item.description} onClick={() => onChange({ production_type: item.id })}>
                {item.name}
              </Chip>
            ))}
          </div>
          <p className="mt-2 text-[12.5px] text-[var(--muted)]">{chosen?.description ?? 'AI 会按你的想法选最合适的一种。'}</p>
        </div>
        <div className="flex flex-wrap items-end gap-4 text-[12.5px] text-[var(--muted)]">
          <div className="w-36 space-y-1">
            <span className="flex items-center gap-1">
              <span>{t('guided.aspect', { defaultValue: '画幅' })}</span>
              <PlainHint why={activeAspect?.why} recommended={activeAspect?.recommended} label="画幅说明" />
            </span>
            <StudioSelect ariaLabel="画幅" value={idea.aspect} onValueChange={(aspect) => onChange({ aspect })} className="w-full" options={aspects.map((a) => ({ value: a.id, label: a.id }))} />
          </div>
          {shotSizes.length > 0 && (
            <div className="w-40 space-y-1">
              <span className="flex items-center gap-1">
                <span>{t('guided.shotSize', { defaultValue: '清晰度' })}</span>
                <PlainHint why={activeShotSize?.why} recommended={activeShotSize?.recommended} label="清晰度说明" />
              </span>
              <StudioSelect ariaLabel="清晰度" testId="guided-shot-size" value={activeShotSizeId} onValueChange={(shot_size) => onChange({ shot_size })} className="w-full" options={shotSizes.map((x) => ({ value: x.id, label: x.name }))} />
            </div>
          )}
          <div className="w-44 space-y-1">
            <span className="flex items-center gap-1">
              <span>{t('guided.fps', { defaultValue: '帧率' })}</span>
              <PlainHint why={activeFps?.why} recommended={activeFps?.recommended} label="帧率说明" />
            </span>
            <StudioSelect ariaLabel="帧率" testId="guided-fps" value={activeFps ? `${activeFps.num}/${activeFps.den}` : idea.fps_key} onValueChange={(fps_key) => onChange({ fps_key })} className="w-full" options={fpsOptions.map((f) => ({ value: `${f.num}/${f.den}`, label: f.label }))} />
          </div>
          <label className="w-44 space-y-1">
            <span className="flex items-center gap-1 whitespace-nowrap">
              <span>{t('guided.duration', { defaultValue: '每集时长（秒）' })}</span>
              <PlainHint why={durationHint?.why} recommended={Boolean(durationHint && idea.duration_seconds === Number(durationHint.recommended))} label="时长说明" />
            </span>
            <input type="number" min={5} value={idea.duration_seconds} onChange={(e) => onChange({ duration_seconds: Number(e.target.value) })} className={field} />
          </label>
          <label className="w-24 space-y-1">
            <span>{t('guided.episodes', { defaultValue: '集数' })}</span>
            <input type="number" min={1} value={idea.episodes} onChange={(e) => onChange({ episodes: Number(e.target.value) })} className={field} />
          </label>
        </div>
      </div>

      <aside className="surface-card flex max-h-[560px] flex-col gap-3 p-5">
        <div>
          <h2 className="text-[15px] font-semibold text-[var(--text)]">成片风格</h2>
          <p className="mt-1 line-clamp-2 text-[12.5px] text-[var(--muted)]">{style ? `${style.display_name}：${style.description}` : '不选就由 AI 按内容挑。'}</p>
        </div>
        <Chip active={!idea.style_skill} onClick={() => onChange({ style_skill: '' })}>
          让 AI 挑
        </Chip>
        <div className="grid min-h-0 grid-cols-2 gap-2 overflow-y-auto pr-1">
          {styles.data?.items.map((s) => (
            <button
              key={s.skill_id}
              type="button"
              aria-pressed={idea.style_skill === s.skill_id}
              onClick={() => onChange({ style_skill: s.skill_id })}
              className={`overflow-hidden rounded-xl border text-left ${idea.style_skill === s.skill_id ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border)]'}`}
            >
              {s.has_preview && <img src={`/api/v1/director/styles/${s.skill_id}/preview`} alt="" loading="lazy" className="aspect-[16/10] w-full object-cover" />}
              <span className="block truncate px-2 py-1.5 text-[12px] text-[var(--text)]">{s.display_name}</span>
            </button>
          ))}
        </div>
      </aside>
    </div>
  );
};

const ScriptStep: React.FC<{ project: ProjectRecord; edits: Record<string, string>; onEdit: (key: string, text: string) => void }> = ({ project, edits, onEdit }) => {
  const { workflowRuns, restartFromStep } = useStudioStore();
  const run = workflowRuns[project.id];
  const written = run?.steps.find((s) => s.step_id === 'script')?.state;
  const script = useQuery({ queryKey: ['script', project.id, project.current_revision, written], queryFn: () => narralumeApi.directorScript(project.id) });
  const scenes = script.data?.scenes ?? [];
  if (run && written !== 'SUCCEEDED') return <RunPanel project={project} title="AI 正在写剧本" hint="先定故事，再写角色、场景和台词。写完会停下来等你看。" />;
  if (scenes.length === 0)
    return (
      <div className="surface-card space-y-4 p-10 text-center">
        <p className="text-[13.5px] text-[var(--muted)]">
          {script.error ? script.error.message : written ? '这种片子不用写剧本，直接看分镜。' : '还没有剧本。回到“创意”让 AI 写，或者直接到“分镜”自己排镜头。'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <DirectorConsoleButton project={project} />
          <Link to="/media?at=cast" data-testid="guided-script-cast-link" className={SUBTLE_PILL}>
            <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>角色定妆造型室</span>
          </Link>
        </div>
      </div>
    );
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_270px]">
      <div className="space-y-3.5">
        {scenes.map((sc) => (
          <section key={sc.id} className="surface-card space-y-2 p-5">
            <h3 className="text-[15px] font-semibold text-[var(--text)]">{sc.title}</h3>
            {sc.blocks.map((b) => (
              <div key={b.key} className={b.kind === 'line' ? 'grid gap-2 sm:grid-cols-[96px_minmax(0,1fr)]' : ''}>
                {b.kind === 'line' && <span className="pt-2 text-[13px] font-medium text-[var(--accent)]">{b.speaker}</span>}
                <textarea
                  rows={Math.max(1, Math.ceil((edits[b.key] ?? b.text).length / 52))}
                  value={edits[b.key] ?? b.text}
                  onChange={(e) => onEdit(b.key, e.target.value)}
                  aria-label={b.kind === 'line' ? `${b.speaker}的台词` : '动作和画面'}
                  className={`w-full resize-none rounded-lg border border-transparent bg-transparent px-2.5 py-1.5 text-[13.5px] leading-relaxed hover:border-[var(--border-subtle)] focus:border-[var(--accent)] ${b.kind === 'line' ? 'text-[var(--text)]' : 'text-[var(--muted)]'}`}
                />
              </div>
            ))}
          </section>
        ))}
      </div>
      <aside className="surface-card h-fit space-y-3 p-5 text-[13px] text-[var(--muted)]">
        <h2 className="text-[15px] font-semibold text-[var(--text)]">这一版剧本</h2>
        {script.data?.production && <p>类型：{script.data.production}</p>}
        {script.data?.style && <p>风格：{script.data.style}</p>}
        <p>{scenes.length} 场，点任意一句就能改。</p>
        {project.script_data?.logline && <p className="leading-relaxed">{project.script_data.logline}</p>}
        <button type="button" onClick={() => void restartFromStep(project.id, 'script')} className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]">
          <RotateCcw className="h-3.5 w-3.5" />
          <span>换一版剧本</span>
        </button>
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <p className="text-[12px] text-[var(--muted)]">剧本阶段就能调用导演方法与锁定角色：</p>
          <div className="flex flex-wrap gap-2">
            <DirectorConsoleButton project={project} />
            <Link to="/media?at=cast" data-testid="guided-script-cast-link" className={SUBTLE_PILL}>
              <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>角色定妆造型室</span>
            </Link>
          </div>
        </div>
      </aside>
    </div>
  );
};

const DirectorImportDialog: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const { selectProject, setToast } = useStudioStore();
  const types = useQuery({ queryKey: ['production-types'], queryFn: narralumeApi.listProductionTypes });
  const [open, setOpen] = useState(false);
  const [prodType, setProdType] = useState(String(project.settings.production_type ?? 'drama'));
  const [rawText, setRawText] = useState('');
  const [busy, setBusy] = useState(false);

  const loadFile = async (file?: File) => {
    if (!file) return;
    setRawText(await file.text());
  };
  const submit = async () => {
    let files: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      files = parsed as Record<string, unknown>;
    } catch {
      setToast('导演工程文件内容格式有误，请导入有效的结构化文件');
      return;
    }
    setBusy(true);
    try {
      await narralumeApi.importDirectorFiles(project.id, { production_type: prodType === 'auto' ? '' : prodType, files });
      await selectProject(project.id);
      setOpen(false);
      setRawText('');
      setToast('导演工程文件已通过校验并写入分镜');
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" data-testid="director-import-btn" className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/70 py-2 text-[13px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]">
          <FileUp className="h-3.5 w-3.5 text-[var(--muted)]" />
          <span>导入导演工程文件</span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px]" />
        <Dialog.Content data-testid="director-import-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 w-[min(560px,92vw)] -translate-x-1/2 -translate-y-1/2 space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[13px] text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-[16px] font-semibold">导入导演工程文件</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)]"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <p className="text-[12.5px] text-[var(--muted)]">把外部写好的故事、大纲、角色、场景、剧本与分镜打包导进来，通过同一套校验后自动写入本项目。</p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[var(--muted)]">影片类型</span>
            <StudioSelect ariaLabel="影片类型" value={prodType} onValueChange={setProdType} options={[{ value: 'drama', label: '剧情片' }, ...(types.data?.items ?? []).filter((x) => x.id !== 'drama').map((x) => ({ value: x.id, label: x.name }))]} />
            <label className="cursor-pointer rounded-full border border-[var(--border)] px-3 py-1 text-[12px] hover:border-[var(--accent)]">
              从文件读取
              <input type="file" hidden accept=".json,.txt" onChange={(e) => { void loadFile(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </div>
          <textarea rows={7} value={rawText} onChange={(e) => setRawText(e.target.value)} aria-label="导演工程内容" placeholder="粘贴各阶段映射对象，或点击上方“从文件读取”" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[12.5px] text-[var(--text)]" />
          <div className="flex justify-end gap-2">
            <Dialog.Close className="rounded-full border border-[var(--border)] px-4 py-1.5">取消</Dialog.Close>
            <button type="button" disabled={busy || !rawText.trim()} onClick={() => void submit()} className="btn-iris rounded-full px-5 py-1.5 font-medium disabled:opacity-50">
              {busy ? '正在校验导入…' : '校验并导入'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

const StoryboardStep: React.FC<{ project: ProjectRecord; fps: number }> = ({ project, fps }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { workflowRuns, addShot, updateShot, setToast } = useStudioStore();
  const [tray, setTray] = useState(false);
  const [tip, setTip] = useState<DirectorTip | null>(null);
  const [asking, setAsking] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [said, setSaid] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const sidebarRef = usePanelRef();
  const doubts = useActivity(project.id)?.attention.filter((a) => a.kind === 'check') ?? [];
  const shots = project.shots ?? [];
  const previewShot = shots.find((s) => Boolean(s.preview_url) && !s.locked) ?? shots.find((s) => Boolean(s.preview_url)) ?? null;
  const run = workflowRuns[project.id];
  const drawing = run && !RUN_ENDED.includes(run.state) && ['QUEUED', 'RUNNING', 'PAUSED'].includes(run.steps.find((s) => s.step_id === 'storyboard')?.state ?? '');

  if (drawing || (shots.length === 0 && run?.state === 'FAILED')) return <RunPanel project={project} title="AI 正在排分镜" hint="按剧本拆成一个个镜头，排好会停下来等你看。" />;

  const toggleSidebar = () => {
    const panel = sidebarRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
      setSidebarCollapsed(false);
    } else {
      panel.collapse();
      setSidebarCollapsed(true);
    }
  };

  const ask = async () => {
    setAsking(true);
    try {
      setTip(await narralumeApi.directorTip(project.id));
    } catch (err) {
      setToast(err instanceof Error ? err.message : '导演没有回应');
    } finally {
      setAsking(false);
    }
  };
  const review = async () => {
    setReviewing(true);
    try {
      setSaid((await narralumeApi.aiReview(project.id)).overall);
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setReviewing(false);
    }
  };
  const addButton = (
    <div className="w-full space-y-2">
      {shots.some((s) => s.selected_take_id) && (
        <button type="button" data-testid="ai-review" title="把每个镜头抽几个时刻交给你登录的 AI 看，哪里不对、怎么改都写出来" disabled={reviewing} onClick={() => void review()} className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/70 py-2 text-[13px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] disabled:opacity-50">
          {reviewing ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Eye className="h-3.5 w-3.5 text-[var(--muted)]" />}
          <span>{reviewing ? 'AI 正在看画面' : '请 AI 看做好的画面'}</span>
        </button>
      )}
      {said && <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">{said}</p>}
      <Link to={`/projects/${project.id}/stage`} data-testid="open-stage" className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/70 py-2 text-[13px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]">
        <Box className="h-3.5 w-3.5 text-[var(--muted)]" />
        <span>先预演走位和镜头</span>
      </Link>
      <Link to={`/projects/${project.id}/canvas`} data-testid="open-canvas" className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/70 py-2 text-[13px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]">
        <Waypoints className="h-3.5 w-3.5 text-[var(--muted)]" />
        <span>铺到画布上改</span>
      </Link>
      <button type="button" data-testid="add-shot" onClick={() => void addShot(project.id)} className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/70 py-2 text-[13px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]">
        <Plus className="h-3.5 w-3.5 text-[var(--muted)]" />
        <span>添加镜头</span>
      </button>
      <DirectorImportDialog project={project} />
      <button type="button" data-testid="open-tray" aria-expanded={tray} onClick={() => setTray(!tray)} className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/70 py-2 text-[13px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]">
        <Images className="h-3.5 w-3.5 text-[var(--muted)]" />
        <span>{tray ? '收起素材' : '拖素材到镜头上'}</span>
      </button>
      {tray && <AssetTray projectId={project.id} className="max-h-[320px]" />}
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <DirectorConsoleButton project={project} activeShot={previewShot ?? shots[0]} />
          <ContinuityTrigger project={project} />
        </div>
        <button type="button" data-testid="toggle-guided-sidebar" onClick={toggleSidebar} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]">
          {sidebarCollapsed ? <PanelRightOpen className="h-3.5 w-3.5" /> : <PanelRightClose className="h-3.5 w-3.5" />}
          <span>{sidebarCollapsed ? t('guided.expandSidebar', { defaultValue: '展开导演提示栏' }) : t('guided.collapseSidebar', { defaultValue: '收起导演提示栏' })}</span>
        </button>
      </div>
      {previewShot && !previewShot.locked && (
        <div className="surface-card flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5">
          <span className="text-[12.5px] font-medium text-[var(--text)]">已有画面镜头快捷精修：{previewShot.title}</span>
          <ShotActionDock compact projectId={project.id} shotId={previewShot.id} assetId={shotAssetIdOf(previewShot)} assetName={previewShot.title} mime={previewShot.preview_mime ?? null} onOpenStage={() => navigate(`/projects/${project.id}/stage?shot=${previewShot.id}`)} onOpenSound={() => navigate(`/projects/${project.id}/sound`)} onOpenColorMotion={openColorMotionPanel} />
        </div>
      )}
      <ResizableGroup orientation="horizontal" storageId="narralume-guided-split" className="min-h-[480px] flex-1">
        <ResizablePanel id="guided-board" minSize={420} className="pr-2">
          <div className="mb-4 space-y-4 empty:hidden">
            <OutOfDate project={project} />
          </div>
          <NeedsYou project={project} items={doubts} />
          {shots.length > 0 ? <ShotBoard project={project} fps={fps} /> : <p className="surface-card p-10 text-center text-[13.5px] text-[var(--muted)]">还没有镜头。回到“创意”让 AI 来排，或者自己一个个加。</p>}
        </ResizablePanel>
        <ResizableHandle orientation="horizontal" label={t('guided.resizeSidebar', { defaultValue: '调整分镜板与导演提示栏宽度' })} />
        <ResizablePanel id="guided-sidebar" panelRef={sidebarRef} collapsible collapsedSize={0} defaultSize={290} minSize={220} maxSize={440} onResize={(size) => setSidebarCollapsed(size.inPixels <= 24)} className="pl-2">
          <aside className="surface-card sticky top-4 flex h-fit max-h-[calc(100vh-8rem)] flex-col gap-4 overflow-y-auto p-5">
            <h2 className="text-[16px] font-semibold text-[var(--text)]">{t('guided.directorTips', { defaultValue: '导演提示' })}</h2>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-4">
              <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">{tip ? tip.advice : '排好镜头后，可以请导演通看一遍，指出最值得改的一处。'}</p>
              {tip ? (
                <button
                  type="button"
                  onClick={() => {
                    void updateShot(project.id, tip.shot_id, tip.change);
                    setTip(null);
                  }}
                  className="btn-iris mt-4 w-full rounded-xl py-2 text-[13.5px] font-medium"
                >
                  应用建议
                </button>
              ) : (
                <button type="button" disabled={asking || shots.length === 0} onClick={() => void ask()} className="btn-iris mt-4 flex w-full items-center justify-center gap-2 rounded-xl py-2 text-[13.5px] font-medium disabled:opacity-50">
                  {asking && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
                  <span>{asking ? '导演正在看' : '请导演看一遍'}</span>
                </button>
              )}
            </div>
            {addButton}
          </aside>
        </ResizablePanel>
      </ResizableGroup>
    </div>
  );
};

const GenerateStep: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const navigate = useNavigate();
  const { jobs, videoWorkersOnline, submitShotGenerate, updateShot, useOwnMedia, useOwnSheet } = useStudioStore();
  const shots = project.shots ?? [];
  const sheets = Object.entries(project.script_data?.sheets ?? {});
  const latest = (match: (j: JobRecord) => boolean) => (jobs[project.id] ?? []).find(match);
  const done = shots.filter((s) => s.preview_url).length;
  const [selectedShotId, setSelectedShotId] = useState('');
  const [compareOpen, setCompareOpen] = useState(false);
  const activeShot = shots.find((s) => s.id === selectedShotId) ?? shots.find((s) => Boolean(s.preview_url)) ?? shots[0] ?? null;
  const activeIndex = activeShot ? shots.findIndex((s) => s.id === activeShot.id) : -1;

  return (
    <div className="space-y-4">
      <RunPanel project={project} board={false} title={`镜头 ${done} / ${shots.length} 已有画面`} hint={videoWorkersOnline > 0 ? `${videoWorkersOnline} 台显卡机在线` : '现在没有显卡机在线，任务会排队，上线后自动开始。'} />
      <FilmLook project={project} />
      <OutOfDate project={project} />
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <DirectorConsoleButton project={project} activeShot={activeShot ?? undefined} />
          <ContinuityTrigger project={project} />
          {activeShot && (
            <button type="button" data-testid="guided-open-compare" onClick={() => setCompareOpen(true)} className={SUBTLE_PILL}>
              <Layers2 className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>对比各版与模型盲比</span>
            </button>
          )}
        </div>
        {shots.length > 1 && activeShot && (
          <div className="flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
            <span>当前精修镜头</span>
            <StudioSelect ariaLabel="选择当前精修镜头" testId="guided-active-shot-select" value={activeShot.id} onValueChange={setSelectedShotId} className="min-w-[180px] max-w-[260px]" options={shots.map((s, idx) => ({ value: s.id, label: `第 ${idx + 1} 镜：${s.title}` }))} />
          </div>
        )}
      </div>
      {activeShot && !activeShot.locked && (
        <section data-testid="guided-active-shot-dock" className="surface-card space-y-2.5 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[var(--text)]">镜头 {activeIndex + 1}：{activeShot.title}</span>
            <span className="text-[12px] text-[var(--muted)]">点击下方任意镜头卡片即可切换精修对象</span>
          </div>
          <ShotActionDock projectId={project.id} shotId={activeShot.id} assetId={shotAssetIdOf(activeShot)} assetName={activeShot.title} mime={activeShot.preview_mime ?? null} onOpenStage={() => navigate(`/projects/${project.id}/stage?shot=${activeShot.id}`)} onOpenSound={() => navigate(`/projects/${project.id}/sound`)} onOpenColorMotion={openColorMotionPanel} />
        </section>
      )}
      {sheets.length > 0 && (
        <section className="surface-card space-y-3 p-5">
          <h2 className="text-[15px] font-semibold text-[var(--text)]">角色与场景</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            {sheets.map(([name, sheet]) => (
              <div key={name} className="space-y-1.5">
                <Frame src={sheet.asset_id ? `/api/v1/assets/${sheet.asset_id}/content` : null} alt={name} empty={jobText(latest((j) => j.params.sheet === name)) || '还没画'} className="aspect-[16/9] w-full rounded-lg object-cover" />
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12.5px] text-[var(--text)]" title={SHEET_NAMES[sheet.kind]}>{name}</span>
                  <PickFile accept="image/*" label="换图" onPick={(f) => void useOwnSheet(project.id, name, f)} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[repeat(2,minmax(0,1fr))]">
        {shots.map((shot, idx) => {
          const job = latest((j) => j.params.shot_id === shot.id);
          const busy = Boolean(job && !JOB_ENDED.includes(job.state));
          const own = shot.status === 'needs_media' || shot.status === 'needs_design';
          const text = shot.locked ? '已锁定' : shotState(shot, job);
          return (
            <div key={shot.id} onClick={() => setSelectedShotId(shot.id)} className={`surface-card flex cursor-pointer items-start gap-4 p-3.5 transition-colors ${activeShot?.id === shot.id ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/40' : ''}`}>
              <Frame src={shot.preview_url} alt={shot.title} className="h-20 w-36 shrink-0 rounded-xl object-cover" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-[var(--text)]">{idx + 1}. {shot.title}</span>
                  <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11.5px] text-[var(--muted)]">{text}</span>
                </div>
                <p className="line-clamp-2 text-[12px] text-[var(--muted)]">{job?.state === 'failed' ? job.wait_reason : String(shot.camera.summary ?? shot.prompt)}</p>
                <div className="flex flex-wrap items-center gap-2 pt-0.5" onClick={(e) => e.stopPropagation()}>
                  <button type="button" disabled={shot.locked || busy || own} onClick={() => void submitShotGenerate(project.id, shot.id)} className="flex items-center gap-1 rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-1 text-[12px] text-[var(--text)] disabled:opacity-40">
                    <Sparkles className="h-3 w-3" />
                    <span>{shot.preview_url ? '再出一版' : '出片'}</span>
                  </button>
                  <PickFile accept="video/*,image/*" label="用我的素材" onPick={(f) => void useOwnMedia(project.id, shot.id, f)} />
                  <button type="button" onClick={() => { setSelectedShotId(shot.id); setCompareOpen(true); }} className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]">
                    <Layers2 className="h-3 w-3" />
                    <span>对比各版</span>
                  </button>
                  <button type="button" onClick={() => void updateShot(project.id, shot.id, { locked: !shot.locked })} className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]">
                    {shot.locked ? <Lock className="h-3 w-3 text-[var(--accent)]" /> : <Unlock className="h-3 w-3" />}
                    <span>{shot.locked ? '已锁定' : '锁定'}</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <GuidedModal open={compareOpen && Boolean(activeShot)} onOpenChange={setCompareOpen} testId="guided-compare-dialog" title={`对比各版与模型盲比${activeShot ? `：${activeShot.title}` : ''}`} subtitle="并排对比已生成的各版画面、对照基准图，或开启双模型盲比择优。" wide>
        {activeShot && <CompareTakes project={project} shot={activeShot} />}
      </GuidedModal>
    </div>
  );
};

const FilmStep: React.FC<{ project: ProjectRecord; onExport: () => void }> = ({ project, onExport }) => {
  const navigate = useNavigate();
  const { jobs: allJobs, workflowRuns, restartFromStep, watchRun, setPublishing, setToast } = useStudioStore();
  const jobs = allJobs[project.id];
  const run = workflowRuns[project.id];
  const [rendering, setRendering] = useState(false);
  const film = jobs?.find((j) => j.kind === 'render.final');
  const mixing = Boolean((run && !RUN_ENDED.includes(run.state)) || (film && !JOB_ENDED.includes(film.state)));
  const output = jobs?.find((j) => j.kind === 'render.final' && j.state === 'succeeded')?.outputs?.[0] ?? project.settings.film?.asset_id;
  const triggerRender = async () => {
    setRendering(true);
    try {
      await narralumeApi.createRender(project.id, { idempotency_key: crypto.randomUUID() });
      void watchRun(project.id);
      setToast('已提交整片渲染任务');
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setRendering(false);
    }
  };
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="surface-card overflow-hidden p-4">
          {output ? (
            <video data-testid="film" controls src={`/api/v1/assets/${output}/content`} className="max-h-[62vh] w-full rounded-xl bg-black" />
          ) : (
            <div className="flex aspect-video w-full items-center justify-center rounded-xl bg-[var(--surface-raised)] text-[13.5px] text-[var(--muted)]">{film?.state === 'failed' ? film.wait_reason : jobText(film) || '还没有成片'}</div>
          )}
        </div>
        <div className="surface-card flex h-fit flex-col gap-3 p-6">
          <h2 className="text-[18px] font-semibold text-[var(--text)]">{output ? '成片做好了' : '成片'}</h2>
          <p className="text-[13px] leading-relaxed text-[var(--muted)]">下面能改对白、音效和配乐，改完重新合成一次。想细剪就进专业剪辑。</p>
          {run ? (
            <button type="button" data-testid="remix" disabled={mixing} onClick={() => void restartFromStep(project.id, 'export')} className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[14px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50">
              {mixing ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <RotateCcw className="h-4 w-4" />}
              <span>{mixing ? '正在合成' : '重新合成'}</span>
            </button>
          ) : (
            <button type="button" data-testid="direct-render-btn" disabled={rendering || mixing} onClick={() => void triggerRender()} className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[14px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50">
              {rendering || mixing ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Play className="h-4 w-4" />}
              <span>{rendering || mixing ? '正在渲染' : '立即渲染成片'}</span>
            </button>
          )}
          <button type="button" onClick={onExport} className="btn-iris flex items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-medium">
            <Download className="h-4 w-4" />
            <span>导出</span>
          </button>
          <button type="button" onClick={() => navigate(`/projects/${project.id}/manual`)} className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[14px] text-[var(--text)] hover:border-[var(--accent)]">
            <Film className="h-4 w-4" />
            <span>进入专业剪辑</span>
          </button>
          <RunControls projectId={project.id} />
        </div>
      </div>
      <NextStepRail
        testId="guided-next-step-rail"
        title="成片之后的下一步"
        subtitle="无需反复导入导出，直接衔接发布分发、出海译制、专业精剪与变体扩量"
        actions={[
          { id: 'publish', label: '一键多平台发布', hint: output ? '直接配封面与文案分发到已授权账号' : '先完成导出渲染后再一键分发', primary: true, testId: 'guided-next-publish', onClick: () => (output ? setPublishing({ title: project.title, assetId: output, projectId: project.id }) : onExport()) },
          { id: 'overseas', label: '海外多语种出海译制', hint: '批量翻译台词、换配音与生成多语字幕', testId: 'guided-next-overseas', onClick: () => navigate('/viral?tab=overseas') },
          { id: 'manual', label: '进专业时间线精剪', hint: '多轨精调转场、音频节奏与逐帧微调', testId: 'guided-next-manual', onClick: () => navigate(`/projects/${project.id}/manual`) },
          { id: 'color-motion', label: '调色与动态花字包装', hint: '统一成片色彩空间并叠加矢量片头字幕条', testId: 'guided-next-color-motion', onClick: openColorMotionPanel },
          { id: 'variants', label: '多版本爆款变体', hint: '一键衍生多组开头与节奏版本并行测试', testId: 'guided-next-variants', onClick: () => navigate('/viral?tab=launch') },
        ]}
      />
      <SoundDesk project={project} />
    </div>
  );
};

/** 每一步用到哪些环节；剧情片和其他片型写稿的路子不同。 */
const kitsOf = (step: number, type: string) => {
  const drama = ['auto', 'drama'].includes(type);
  const other = drama && type !== 'auto' ? [] : ['montage'];
  return [
    [...(drama ? ['story', 'outline'] : []), ...other],
    [...(drama ? ['characters', 'art', 'script'] : []), ...other],
    [...(drama ? ['storyboard'] : []), ...other, 'tip'],
    ['image.generate', 'image.edit', 'video.generate', 'video.retake', 'audio.tts'],
    ['audio.tts', 'audio.sfx', 'audio.music', 'enhance.video'],
  ][step - 1];
};

export const GuidedPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const project = useProject();
  const { workflowRuns, shortcuts, updateGuidedStep, updateIdea, startRun, approveRunStep, restartFromStep, rollbackProjectRevision, setToast } = useStudioStore();
  const [idea, setIdea] = useState<Idea>(() => ideaOf(project));
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const step = Math.min(STEPS.length, Math.max(1, project.guided_step));
  const fps = fpsOf(project);
  const run = workflowRuns[project.id];
  const active = Boolean(run && !RUN_ENDED.includes(run.state));
  const stateOf = (id: string) => run?.steps.find((s) => s.step_id === id)?.state;
  const waiting = run?.steps.find((s) => s.state === 'WAITING_APPROVAL')?.step_id;
  const shots = project.shots ?? [];
  const dirty = JSON.stringify(idea) !== JSON.stringify(ideaOf(project));
  const written = stateOf('script') === 'SUCCEEDED' || shots.length > 0;
  const go = (n: number) => updateGuidedStep(project.id, n);

  const saveCurrent = async () => {
    try {
      if (step === 1 && dirty) {
        if (await updateIdea(project.id, idea.prompt, ideaToSettings(idea))) setToast(t('guided.savedIdea', { defaultValue: '创意与参数已保存' }));
        return;
      }
      if (step === 2 && Object.keys(edits).length > 0) {
        await narralumeApi.editDirectorScript(project.id, edits);
        setEdits({});
        setToast(t('guided.savedScript', { defaultValue: '剧本已保存' }));
        return;
      }
      setToast(t('guided.alreadySaved', { defaultValue: '当前更改已自动保存' }));
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('guided.saveFailed', { defaultValue: '保存失败' }));
    }
  };

  const undoRevision = async () => {
    try {
      const { items } = await narralumeApi.listRevisions(project.id);
      const current = items.find((r) => r.id === project.current_revision) ?? items[0];
      const target = current?.parent_id ?? items[1]?.id;
      if (!target) {
        setToast(t('guided.noEarlierRevision', { defaultValue: '没有更早的版本可以撤销' }));
        return;
      }
      await rollbackProjectRevision(project.id, target);
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('guided.undoFailed', { defaultValue: '撤销失败' }));
    }
  };

  const saveBinding = toHotkeysHookBinding(shortcuts['project.save']);
  const undoBinding = toHotkeysHookBinding(shortcuts['edit.undo']);
  useHotkeys(saveBinding || 'mod+s', () => void saveCurrent(), { scopes: ['workspace'], enableOnFormTags: true, preventDefault: true, enabled: Boolean(saveBinding) }, [step, dirty, idea, edits, project.id]);
  useHotkeys(undoBinding || 'mod+z', () => void undoRevision(), { scopes: ['workspace'], enableOnFormTags: false, preventDefault: true, enabled: Boolean(undoBinding) }, [project.id, project.current_revision]);

  /** 每一步的主按钮：文字、能不能点、点了做什么。 */
  const main: { label: string; ready: boolean; act: () => Promise<unknown> } = [
    {
      label: !written && !active ? '让 AI 写剧本' : dirty ? '按新想法重写' : '下一步',
      ready: Boolean(idea.prompt.trim()),
      act: async () => {
        if (dirty && !(await updateIdea(project.id, idea.prompt, ideaToSettings(idea)))) return;
        if ((dirty || !written) && !(active && !dirty) && !(await startRun(project.id, { mode: 'guided', rewrite: true }))) return;
        await go(2);
      },
    },
    {
      label: '确认剧本，去排分镜',
      ready: stateOf('script') === 'SUCCEEDED' || shots.length > 0 || !run,
      act: async () => {
        const changed = Object.keys(edits).length > 0;
        if (changed) {
          await narralumeApi.editDirectorScript(project.id, edits);
          setEdits({});
        }
        if (waiting === 'storyboard') await approveRunStep(project.id);
        else if (run && (changed || shots.length === 0)) await restartFromStep(project.id, 'storyboard');
        await go(3);
      },
    },
    {
      label: '确认分镜，开始生成',
      ready: shots.length > 0 && !['RUNNING', 'QUEUED'].includes(active ? (stateOf('storyboard') ?? '') : ''),
      act: async () => {
        if (waiting === 'references') await approveRunStep(project.id);
        else if (!(active && stateOf('storyboard') === 'SUCCEEDED') && !(await startRun(project.id, { mode: 'guided', confirmed: ['references'] }))) return;
        await go(4);
      },
    },
    {
      label: '合成影片',
      ready: shots.length > 0 && shots.every((s) => s.preview_url),
      act: async () => {
        if (waiting === 'export') await approveRunStep(project.id);
        else if (run && !active) await restartFromStep(project.id, 'export');
        await go(5);
      },
    },
    { label: '进入专业剪辑', ready: true, act: async () => navigate(`/projects/${project.id}/manual`) },
  ][step - 1];

  const next = async () => {
    setBusy(true);
    try {
      await main.act();
    } catch (err) {
      setToast(err instanceof Error ? err.message : '没有成功，请再试一次');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell inWorkspace actions={<ColorAndMotionButton project={project} />}>
      <div className="mx-auto flex min-h-full max-w-[1360px] flex-col gap-4 px-6 py-5">
        <ol className="surface-card flex items-center justify-between gap-2 px-6 py-3.5 xl:px-8">
          {STEPS.map((label, idx) => {
            const n = idx + 1;
            const done = n < step;
            const current = n === step;
            return (
              <React.Fragment key={label}>
                <li>
                  <button
                    type="button"
                    data-testid={`guided-step-${n}`}
                    aria-current={current ? 'step' : undefined}
                    onClick={() => void go(n)}
                    className={`flex items-center gap-2.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13.5px] font-medium transition-colors ${
                      current ? 'bg-[var(--accent-soft)] text-[var(--text)] ring-1 ring-[var(--accent)]' : done ? 'text-[var(--text)] hover:bg-[var(--surface-hover)]' : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                    }`}
                  >
                    <span className={`metric-num flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-semibold ${current ? 'bg-[var(--accent-strong)] text-[var(--on-accent)]' : done ? 'border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border border-[var(--border)] text-[var(--muted)]'}`}>
                      {done ? <Check className="h-3.5 w-3.5" /> : n}
                    </span>
                    <span>{label}</span>
                  </button>
                </li>
                {n < STEPS.length && <li aria-hidden="true" className={`h-px flex-1 ${done ? 'bg-[var(--accent)]' : 'bg-[var(--border-subtle)]'}`} />}
              </React.Fragment>
            );
          })}
        </ol>

        <details data-testid="advanced-settings" className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/75 px-4 py-2 text-[13px]">
          <summary className="cursor-pointer select-none font-medium text-[var(--muted)] hover:text-[var(--text)]">
            {t('guided.advancedSettings', { defaultValue: '高级设置：模型、提示词与工作流' })}
          </summary>
          <div data-testid="guided-kits" className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[13px] text-[var(--muted)]">
            <span>{t('guided.stepTools', { defaultValue: '这一步用' })}</span>
            {kitsOf(step, idea.production_type).map((stage) => (
              <StageKit key={stage} stage={stage} projectId={project.id} />
            ))}
          </div>
        </details>

        {step === 1 && <IdeaStep idea={idea} onChange={(patch) => setIdea((cur) => ({ ...cur, ...patch }))} />}
        {step === 2 && <ScriptStep project={project} edits={edits} onEdit={(key, text) => setEdits((cur) => ({ ...cur, [key]: text }))} />}
        {step === 3 && <StoryboardStep project={project} fps={fps} />}
        {step === 4 && <GenerateStep project={project} />}
        {step === 5 && <FilmStep project={project} onExport={() => setExportOpen(true)} />}

        <div className="mt-auto flex items-center justify-between border-t border-[var(--border-subtle)] pt-4">
          <button type="button" onClick={() => (step > 1 ? void go(step - 1) : navigate('/'))} className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2 text-[13.5px] font-medium text-[var(--text)] hover:bg-[var(--surface-raised)]">
            <ArrowLeft className="h-4 w-4" />
            <span>上一步</span>
          </button>
          <div className="flex items-center gap-3">
            {step === 1 && !written && (
              <button type="button" data-testid="guided-self" onClick={() => void go(3)} className="rounded-full px-4 py-2 text-[13.5px] text-[var(--muted)] hover:text-[var(--text)]">
                我自己排镜头
              </button>
            )}
            <button type="button" data-testid="guided-next" disabled={busy || !main.ready} onClick={() => void next()} className="btn-iris flex items-center gap-2 rounded-full px-6 py-2.5 text-[14px] font-medium disabled:opacity-50">
              <span>{main.label}</span>
              {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <ArrowRight className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={project} />
      </div>
    </AppShell>
  );
};

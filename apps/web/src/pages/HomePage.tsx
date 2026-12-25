import React, { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, BookOpen, FileText, Globe2, History, Paperclip, Plus, Rocket, SlidersHorizontal, Sparkles, UserRound, Wand2, Workflow, X } from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';

import { MoreButton, RightClick } from '@/components/Actions';
import { AppShell } from '@/components/AppShell';
import { Frame } from '@/components/Frame';
import { ProductionSetupWizard } from '@/components/ProductionSetupWizard';
import { Mic } from '@/components/Voice';
import { narralumeApi } from '@/lib/api';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { useProjectActions } from '@/lib/useProjectActions';
import { useStudioStore } from '@/store/useStudioStore';
import { projectState } from './ProjectsPage';
import type { CreationMode, TemplateOption } from '@/lib/types';

const VALID_MODES: readonly CreationMode[] = ['guided', 'assisted', 'manual', 'auto'];

export const HomePage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { projects, createProjectFromPrompt, selectProject, setToast, setTouching, theme } = useStudioStore();
  const optionsData = usePlatformOptions().data;
  const templates = optionsData?.templates ?? [];
  const recentSetup = optionsData?.recent_setup ?? null;
  const [prompt, setPrompt] = useState('');
  const [selectedMode, setSelectedMode] = useState<CreationMode>('guided');
  const [activeTemplateId, setActiveTemplateId] = useState('');
  const [usingRecent, setUsingRecent] = useState(false);
  const [draftSettings, setDraftSettings] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const mediaRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);

  const actions = useProjectActions();
  const recentShowcase = projects.filter((p) => !p.settings.workbench).slice(0, 3);
  const activeTemplate = useMemo(() => templates.find((x) => x.id === activeTemplateId) ?? null, [templates, activeTemplateId]);
  const entryCards = useMemo<Array<{ mode: CreationMode; title: string; subtitle: string }>>(
    () => [
      { mode: 'guided', title: t('modes.guided', { defaultValue: '引导制作' }), subtitle: t('home.modeGuidedDesc', { defaultValue: '新手首选：五步逐关确认，每步可随时微调' }) },
      { mode: 'assisted', title: t('modes.assisted', { defaultValue: 'AI 辅助' }), subtitle: t('home.modeAssistedDesc', { defaultValue: '边聊边改：与 AI 导演逐镜打磨、对比版本' }) },
      { mode: 'manual', title: t('modes.manual', { defaultValue: '专业手动' }), subtitle: t('home.modeManualDesc', { defaultValue: '帧级精剪：多轨时间线、字幕与专业交付' }) },
      { mode: 'auto', title: t('modes.auto', { defaultValue: '自动成片' }), subtitle: t('home.modeAutoDesc', { defaultValue: '省心托管：自动串联全流程，只盯关键确认点' }) },
    ],
    [t],
  );
  const activeModeMeta = entryCards.find((m) => m.mode === selectedMode) ?? entryCards[0];
  const flagshipTiles = useMemo(
    () => [
      { id: 'launch', testId: 'home-bridge-launch', to: '/viral?tab=launch', icon: Rocket, image: '/media/city-dusk.jpg', imagePos: 'object-center', title: t('home.capLaunchTitle', { defaultValue: '爆款复刻与整剧连拍' }), hint: t('home.capLaunchHint', { defaultValue: '同款改编、小说拆集与多集流水线批量推进' }) },
      { id: 'touchup', testId: 'home-cap-touchup', icon: Wand2, image: '/media/coast-closeup.jpg', imagePos: 'object-top', title: t('home.capTouchupTitle', { defaultValue: 'AI 画面与声音特种精修' }), hint: t('home.capTouchupHint', { defaultValue: '重拍几秒、换运镜、去杂物、人声分离与画质增强' }), onClick: () => setTouching({ title: t('home.capTouchupTitle', { defaultValue: 'AI 画面与声音特种精修' }), assets: [] }) },
    ],
    [setTouching, t],
  );
  const studioTiles = useMemo(
    () => [
      { id: 'series-ref', testId: 'home-bridge-series-ref', to: '/viral?tab=series-ref', icon: BookOpen, image: '/media/coast-walking.jpg', imagePos: 'object-center', title: t('home.capSeriesRefTitle', { defaultValue: '整部参考剧批量解析' }), hint: t('home.capSeriesRefHint', { defaultValue: '导入参考剧集拆解结构与节拍' }) },
      { id: 'overseas', testId: 'home-cap-overseas', to: '/viral?tab=overseas', icon: Globe2, image: '/media/valley-echo.jpg', imagePos: 'object-center', title: t('home.capOverseasTitle', { defaultValue: '海外多语种配音与口型译制' }), hint: t('home.capOverseasHint', { defaultValue: '整剧多语种翻译、配音与字幕出海' }) },
      { id: 'cast', testId: 'home-cap-cast', to: '/media?at=cast', icon: UserRound, image: '/media/coast-closeup.jpg', imagePos: 'object-top', title: t('home.capCastTitle', { defaultValue: '角色定妆与全剧不换脸' }), hint: t('home.capCastHint', { defaultValue: '多角度定妆与专属音色全剧复用' }) },
      { id: 'studio', testId: 'home-cap-studio', to: '/studio', icon: Sparkles, image: '/media/coast-waves.jpg', imagePos: 'object-center', title: t('home.capStudioTitle', { defaultValue: '单镜灵感与局部重绘' }), hint: t('home.capStudioHint', { defaultValue: '不建项目直接出图、出片与配乐' }) },
      { id: 'flows', testId: 'home-cap-flows', to: '/flows', icon: Workflow, image: '/media/city-dusk.jpg', imagePos: 'object-bottom', title: t('home.capFlowsTitle', { defaultValue: '可视化自动流水线' }), hint: t('home.capFlowsHint', { defaultValue: '编排定时批量生产与门槛流转' }) },
      { id: 'floor', testId: 'home-cap-floor', to: '/floor', icon: Activity, image: '/media/coast-lighthouse.jpg', imagePos: 'object-center', title: t('home.capFloorTitle', { defaultValue: '多卡制作现场与进度监控' }), hint: t('home.capFloorHint', { defaultValue: '实时查看排队、加急与设备负载' }) },
    ],
    [t],
  );

  const applyTemplate = (tpl: TemplateOption) => {
    if (activeTemplateId === tpl.id) {
      setActiveTemplateId('');
      setDraftSettings({});
      return;
    }
    setUsingRecent(false);
    setActiveTemplateId(tpl.id);
    setDraftSettings({ aspect: tpl.default_aspect, duration_seconds: tpl.default_duration_seconds, production_type: tpl.production_type, template_id: tpl.id });
    promptRef.current?.focus();
  };

  const applyRecentSetup = () => {
    if (!recentSetup) return;
    if (usingRecent) {
      setUsingRecent(false);
      setDraftSettings({});
      return;
    }
    setActiveTemplateId('');
    setUsingRecent(true);
    const next: Record<string, unknown> = {};
    if (typeof recentSetup.aspect === 'string' && recentSetup.aspect) next.aspect = recentSetup.aspect;
    if (typeof recentSetup.duration_seconds === 'number' && recentSetup.duration_seconds > 0) next.duration_seconds = recentSetup.duration_seconds;
    if (typeof recentSetup.production_type === 'string' && recentSetup.production_type) next.production_type = recentSetup.production_type;
    if (typeof recentSetup.template_id === 'string' && recentSetup.template_id) next.template_id = recentSetup.template_id;
    if (typeof recentSetup.active_mode === 'string' && VALID_MODES.includes(recentSetup.active_mode as CreationMode)) {
      setSelectedMode(recentSetup.active_mode as CreationMode);
    }
    setDraftSettings(next);
    promptRef.current?.focus();
  };

  const handleStart = async () => {
    if (busy) return;
    if (!prompt.trim() && files.length === 0) {
      setToast(t('home.needPromptToast', { defaultValue: '先写一句想法，或者添加素材、文档' }));
      promptRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const settingsPayload = Object.keys(draftSettings).length > 0 ? draftSettings : undefined;
      const proj = await createProjectFromPrompt(prompt, selectedMode, settingsPayload);
      if (!proj) return;
      for (const file of files) {
        await narralumeApi.uploadAssetFile(file, proj.id, { rightsBasis: 'owned' }).catch((err: Error) => setToast(`${file.name} 没有传上去：${err.message}`));
      }
      navigate(`/projects/${proj.id}/${selectedMode}`);
    } finally {
      setBusy(false);
    }
  };

  useHotkeys(
    'mod+enter',
    () => {
      if (document.activeElement === promptRef.current) void handleStart();
    },
    { enableOnFormTags: ['TEXTAREA'], preventDefault: true },
    [prompt, files, selectedMode, draftSettings, busy],
  );

  const handleDocument = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const { text } = await narralumeApi.readDocument(file);
      setPrompt((cur) => [cur.trim(), text.trim()].filter(Boolean).join('\n\n'));
    } catch (err) {
      setToast(err instanceof Error ? err.message : '文档没有读出来');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenProject = async (projectId: string, mode: CreationMode) => {
    await selectProject(projectId);
    navigate(`/projects/${projectId}/${mode || 'guided'}`);
  };

  return (
    <AppShell>
      <div className="relative min-h-full overflow-x-clip">
        {/* Seamless cinema darkroom atmospheric top backdrop */}
        <div aria-hidden="true" className="cinema-ambient pointer-events-none absolute inset-x-0 top-0 h-[420px] overflow-hidden">
          <img src="/media/coast-lighthouse.jpg" alt="" className={`h-full w-full object-cover object-center transition-opacity duration-300 ${theme === 'dark' ? 'opacity-[0.18]' : 'opacity-[0.06]'}`} />
          <div className="absolute inset-0" style={{ background: 'var(--hero-scrim)' }} />
        </div>

        <div className="relative mx-auto max-w-[1260px] px-6 pb-12 pt-8 xl:px-8 xl:pt-10">
          {/* Restrained Cinema Editorial Title */}
          <header className="mx-auto mb-6 max-w-[740px] text-center">
            <h1 className="text-[30px] font-semibold leading-[1.18] tracking-[-0.025em] text-[var(--text)] xl:text-[34px]">
              {t('home.title', { defaultValue: '写下你的想法，开始创作' })}
            </h1>
            <p className="mt-2 text-[14px] leading-[1.55] text-[var(--muted)]">
              {t('home.modesSharedNote', { defaultValue: '四种模式共用同一份项目、分镜与素材，中途随时切换不丢进度。' })}
            </p>
          </header>

          {/* Sculptural Unified Creation Pod */}
          <section data-speak aria-label={t('home.composerAria', { defaultValue: '创作输入舱' })} className="mx-auto mb-10 max-w-[880px] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-elevated)] transition-[border-color] duration-150 focus-within:border-[var(--accent)] focus-within:ring-1 focus-within:ring-[var(--accent)]">
            <div data-tour="modes" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--border-subtle)] bg-[var(--surface-raised)]/45 px-4 py-2.5">
              <div role="group" aria-label={t('topbar.modeSwitch', { defaultValue: '创作模式' })} className="studio-well inline-flex flex-wrap items-center gap-0.5 rounded-xl p-1">
                {entryCards.map((item) => {
                  const active = selectedMode === item.mode;
                  return (
                    <button key={item.mode} type="button" aria-pressed={active} onClick={() => setSelectedMode(item.mode)} onDoubleClick={() => { setSelectedMode(item.mode); navigate(`/${item.mode}`); }} className={`h-7 cursor-pointer rounded-lg border px-3 text-[12.5px] font-medium whitespace-nowrap transition-[background-color,color,border-color] duration-150 ${active ? 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-tab-active)]' : 'border-transparent text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'}`}>
                      {item.title}
                    </button>
                  );
                })}
              </div>
              <p className="min-w-0 flex-1 truncate text-right text-[12.5px] text-[var(--muted)] max-md:text-left">{activeModeMeta.subtitle}</p>
            </div>

            <div className="px-5 pb-3 pt-4">
              <textarea ref={promptRef} data-testid="home-prompt-input" rows={Math.min(8, Math.max(3, prompt.split('\n').length))} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={activeTemplate?.prompt_placeholder || t('home.promptPlaceholder', { defaultValue: '写下你的想法，一句话就够；剧本、资料也可以直接贴进来……' })} className="w-full resize-none bg-transparent text-[16px] leading-[1.6] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none focus-visible:!outline-none" />
              <input ref={mediaRef} type="file" hidden multiple accept="video/*,image/*,audio/*" data-testid="home-media-input" onChange={(e) => { setFiles((cur) => [...cur, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
              <input ref={docRef} type="file" hidden accept=".txt,.md,.docx,.pdf,.pptx,.html" data-testid="home-doc-input" onChange={(e) => { void handleDocument(e.target.files?.[0]); e.target.value = ''; }} />

              {(templates.length > 0 || recentSetup) && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {templates.map((tpl) => {
                    const selected = activeTemplateId === tpl.id;
                    const tooltip = [tpl.why, tpl.recommended].filter(Boolean).join(' ');
                    return (
                      <button key={tpl.id} type="button" data-testid={`template-chip-${tpl.id}`} aria-pressed={selected} title={tooltip || tpl.name} onClick={() => applyTemplate(tpl)} className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium whitespace-nowrap transition-colors ${selected ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border-subtle)] bg-[var(--surface-well)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'}`}>
                        <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                        <span>{tpl.name}</span>
                        <span className="metric-num text-[11px] text-[var(--muted)]">{tpl.default_aspect} {tpl.default_duration_seconds}s</span>
                      </button>
                    );
                  })}
                  {recentSetup && (
                    <button type="button" data-testid="recent-setup-chip" aria-pressed={usingRecent} title={t('home.recentSetupWhy', { defaultValue: '一键沿用你上一部作品的画幅、目标时长与创作模式' })} onClick={applyRecentSetup} className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium whitespace-nowrap transition-colors ${usingRecent ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border-subtle)] bg-[var(--surface-well)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'}`}>
                      <History className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{t('home.useRecentSetup', { defaultValue: '沿用上次设置' })}</span>
                      {typeof recentSetup.aspect === 'string' && <span className="metric-num text-[11px] text-[var(--muted)]">{recentSetup.aspect}{typeof recentSetup.duration_seconds === 'number' ? ` ${recentSetup.duration_seconds}s` : ''}</span>}
                    </button>
                  )}
                  {Object.keys(draftSettings).length > 0 && (
                    <button type="button" aria-label={t('home.clearTemplate', { defaultValue: '清除预设' })} onClick={() => { setActiveTemplateId(''); setUsingRecent(false); setDraftSettings({}); }} className="ml-auto inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                      <X className="h-3 w-3" />
                      <span>{t('common.reset', { defaultValue: '重置' })}</span>
                    </button>
                  )}
                </div>
              )}

              {files.length > 0 && (
                <ul className="mt-2.5 flex flex-wrap gap-1.5 text-[12px]">
                  {files.map((f, i) => (
                    <li key={`${f.name}-${i}`} className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-well)] py-1 pl-3 pr-1.5 text-[var(--text)]">
                      <span className="max-w-[220px] truncate">{f.name}</span>
                      <button type="button" aria-label={`去掉 ${f.name}`} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} className="rounded-full p-0.5 text-[var(--muted)] hover:text-[var(--text)]">
                        <X className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-4 py-3">
              <div className="flex items-center gap-1.5 text-[13px] text-[var(--muted)]">
                <button type="button" onClick={() => mediaRef.current?.click()} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                  <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('home.addMedia', { defaultValue: '添加素材' })}</span>
                </button>
                <button type="button" onClick={() => docRef.current?.click()} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('home.addDocument', { defaultValue: '添加文档' })}</span>
                </button>
                <Mic label={t('home.voiceInput', { defaultValue: '口述' })} />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button type="button" data-testid="home-wizard-button" disabled={busy} onClick={() => setWizardOpen(true)} className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-4 text-[13px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] disabled:opacity-50">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                  <span>{t('home.setupWizard', { defaultValue: '分步配好再自动做' })}</span>
                </button>
                <button type="button" data-testid="home-start-button" disabled={busy} onClick={() => void handleStart()} className="btn-iris inline-flex h-9 cursor-pointer items-center justify-center rounded-full px-6 text-[13.5px] font-semibold disabled:opacity-50">
                  {busy ? t('home.creating', { defaultValue: '正在创建…' }) : t('home.startCreating', { defaultValue: '开始创作' })}
                </button>
              </div>
            </div>
          </section>

          {/* Full-Bleed Cinema Bento Capability Gallery */}
          <section data-testid="home-viral-series-bridge" aria-label={t('home.capShowcaseAria', { defaultValue: '你想实现什么效果？点选直接开干' })} className="mb-10 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-[var(--text)]">{t('home.capShowcaseTitle', { defaultValue: '你想实现什么效果？点选直接开干' })}</h2>
              <span className="text-[12.5px] text-[var(--muted)]">{t('home.capShowcaseHint', { defaultValue: '任意能力直达开干，或按快捷键搜索全部功能' })}</span>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-[repeat(2,minmax(0,1fr))]">
              {flagshipTiles.map(({ id, testId, to, icon: Icon, image, imagePos, title, hint, onClick }) => {
                const body = (
                  <>
                    <img src={image} alt="" className={`h-full w-full object-cover ${imagePos} transition-transform duration-500 ease-out group-hover:scale-[1.03]`} />
                    <span aria-hidden="true" className="pointer-events-none absolute inset-0 block" style={{ background: 'var(--card-scrim)' }} />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 p-5">
                      <span className="block min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/14 text-white backdrop-blur-sm"><Icon className="h-4 w-4" aria-hidden="true" /></span>
                          <span className="truncate text-[17px] font-semibold tracking-[-0.015em] text-white">{title}</span>
                        </span>
                        <span className="mt-1.5 block line-clamp-1 text-[13px] leading-[1.45] text-white/85">{hint}</span>
                      </span>
                    </span>
                  </>
                );
                const cls = 'group relative block aspect-[16/7.2] w-full cursor-pointer overflow-hidden rounded-2xl bg-[var(--stage-bg)] text-left ring-1 ring-inset ring-white/10 transition-transform duration-200 hover:-translate-y-0.5';
                return to ? <Link key={id} to={to} data-testid={testId} className={cls}>{body}</Link> : <button key={id} type="button" data-testid={testId} onClick={onClick} className={cls}>{body}</button>;
              })}
            </div>

            <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 md:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(6,minmax(0,1fr))]">
              {studioTiles.map(({ id, testId, to, icon: Icon, image, imagePos, title, hint }) => (
                <Link key={id} to={to} data-testid={testId} className="surface-card-interactive group flex min-w-0 flex-col overflow-hidden text-left hover:-translate-y-0.5">
                  <span className="relative block aspect-[16/10] w-full overflow-hidden bg-[var(--stage-bg)]">
                    <img src={image} alt="" loading="lazy" className={`h-full w-full object-cover ${imagePos} transition-transform duration-500 ease-out group-hover:scale-[1.04]`} />
                    <span aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: 'var(--card-scrim)' }} />
                    <span aria-hidden="true" className="pointer-events-none absolute bottom-2 left-2.5 flex h-6 w-6 items-center justify-center rounded-md bg-black/50 text-white backdrop-blur-sm"><Icon className="h-3.5 w-3.5" /></span>
                  </span>
                  <span className="flex flex-1 flex-col p-3">
                    <span className="line-clamp-1 text-[13.5px] font-semibold leading-[1.35] text-[var(--text)]">{title}</span>
                    <span className="mt-1 line-clamp-2 text-[12px] leading-[1.45] text-[var(--muted)]">{hint}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>

          {/* Recent Projects Cinema Film Strip */}
          <section aria-label={t('home.recentProjects', { defaultValue: '最近项目' })}>
            <div className="mb-4 flex items-center justify-between gap-4">
              <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-[var(--text)]">{t('home.recentProjects', { defaultValue: '最近项目' })}</h2>
              <div className="flex items-center gap-2">
                <Link to="/projects" className="inline-flex h-8 items-center rounded-full px-3 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">{t('home.allProjects', { defaultValue: '全部项目' })}</Link>
                <button type="button" onClick={() => promptRef.current?.focus()} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('projects.newProject', { defaultValue: '新建项目' })}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-[repeat(3,minmax(0,1fr))]">
              {recentShowcase.length === 0 && (
                <div className="cinema-viewfinder col-span-full flex flex-col items-center justify-center gap-2 rounded-2xl px-6 py-12 text-center text-white/80">
                  <p className="text-[14px] font-medium text-white">还没有开始第一部作品</p>
                  <p className="text-[12.5px] text-white/70">在上方输入一句话想法，点“开始创作”，你的电影项目会排在这里。</p>
                </div>
              )}
              {recentShowcase.map((proj) => {
                const completed = proj.status === 'completed';
                return (
                  <RightClick key={proj.id} actions={actions.of(proj)}>
                    <article className="group relative aspect-[16/9] overflow-hidden rounded-2xl bg-[var(--stage-bg)] text-left ring-1 ring-inset ring-white/10 transition-transform duration-200 hover:-translate-y-0.5">
                      <button type="button" aria-label={proj.title} onClick={() => handleOpenProject(proj.id, proj.active_mode || 'guided')} className="block h-full w-full cursor-pointer text-left">
                        <Frame src={proj.cover_url} alt={proj.title} className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]" />
                        <span aria-hidden="true" className="pointer-events-none absolute inset-0 block" style={{ background: 'var(--card-scrim)' }} />
                        <span className="pointer-events-none absolute inset-x-0 bottom-0 block p-4 pr-12">
                          <span className="block truncate text-[15.5px] font-semibold leading-[1.3] text-white">{proj.title}</span>
                          <span className="mt-1.5 flex items-center gap-2 text-[12px] text-white/85">
                            <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${completed ? 'bg-[var(--scrim-badge-done-bg)] text-[var(--scrim-badge-done-fg)]' : 'bg-[var(--scrim-badge-active-bg)] text-[var(--scrim-badge-active-fg)]'}`}>{completed ? '已完成' : '进行中'}</span>
                            <span className="metric-num truncate">{projectState(proj).text}</span>
                          </span>
                        </span>
                      </button>
                      <div className="absolute bottom-3.5 right-3.5 z-10">
                        <MoreButton label={`《${proj.title}》的操作`} actions={actions.of(proj)} className="bg-black/45 text-white/90 hover:bg-black/70" />
                      </div>
                    </article>
                  </RightClick>
                );
              })}
            </div>
          </section>
        </div>
      </div>
      <ProductionSetupWizard open={wizardOpen} onOpenChange={setWizardOpen} initialPrompt={prompt} initialFiles={files} />
    </AppShell>
  );
};

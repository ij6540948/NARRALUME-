import React, { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, ArrowRight, BookOpen, FileText, Globe2, History, Paperclip, Plus, Rocket, SlidersHorizontal, Sparkles, UserRound, Wand2, Workflow, X } from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';

import { MoreButton, RightClick } from '@/components/Actions';
import { AppShell } from '@/components/AppShell';
import { Frame } from '@/components/Frame';
import { OpticalModeArt } from '@/components/OpticalModeIcons';
import { PlainHint } from '@/components/PlainHint';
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
  const capabilityTiles = useMemo(
    () => [
      { id: 'launch', testId: 'home-bridge-launch', to: '/viral?tab=launch', icon: Rocket, title: t('home.capLaunchTitle', { defaultValue: '爆款复刻与整剧连拍' }), hint: t('home.capLaunchHint', { defaultValue: '同款改编或小说拆集批量推进' }) },
      { id: 'series-ref', testId: 'home-bridge-series-ref', to: '/viral?tab=series-ref', icon: BookOpen, title: t('home.capSeriesRefTitle', { defaultValue: '整部参考剧批量解析' }), hint: t('home.capSeriesRefHint', { defaultValue: '导入参考剧集拆解结构与节拍' }) },
      { id: 'overseas', testId: 'home-cap-overseas', to: '/viral?tab=overseas', icon: Globe2, title: t('home.capOverseasTitle', { defaultValue: '海外多语种配音与口型译制' }), hint: t('home.capOverseasHint', { defaultValue: '整剧多语种翻译、配音与字幕出海' }) },
      { id: 'cast', testId: 'home-cap-cast', to: '/media?at=cast', icon: UserRound, title: t('home.capCastTitle', { defaultValue: '角色定妆与全剧不换脸' }), hint: t('home.capCastHint', { defaultValue: '多角度定妆与专属音色全剧复用' }) },
      { id: 'touchup', testId: 'home-cap-touchup', icon: Wand2, title: t('home.capTouchupTitle', { defaultValue: 'AI 画面与声音特种精修' }), hint: t('home.capTouchupHint', { defaultValue: '重拍几秒、换运镜、去杂物与音频降噪' }), onClick: () => setTouching({ title: t('home.capTouchupTitle', { defaultValue: 'AI 画面与声音特种精修' }), assets: [] }) },
      { id: 'studio', testId: 'home-cap-studio', to: '/studio', icon: Sparkles, title: t('home.capStudioTitle', { defaultValue: '单镜灵感与局部重绘' }), hint: t('home.capStudioHint', { defaultValue: '不建项目直接出图、出片、配音与配乐' }) },
      { id: 'flows', testId: 'home-cap-flows', to: '/flows', icon: Workflow, title: t('home.capFlowsTitle', { defaultValue: '可视化自动流水线' }), hint: t('home.capFlowsHint', { defaultValue: '编排定时批量生产与质量门槛自动流转' }) },
      { id: 'floor', testId: 'home-cap-floor', to: '/floor', icon: Activity, title: t('home.capFloorTitle', { defaultValue: '多卡制作现场与进度监控' }), hint: t('home.capFloorHint', { defaultValue: '实时查看任务排队、加急与设备负载' }) },
    ],
    [setTouching, t],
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
      <div className="relative min-h-full">
        {/* Subtle atmospheric coastal hero backdrop synced via theme token */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[210px] overflow-hidden"
        >
          <img
            src="/media/coast-lighthouse.jpg"
            alt=""
            className={`h-full w-full object-cover object-center transition-opacity ${
              theme === 'dark' ? 'opacity-[0.24]' : 'opacity-[0.08]'
            }`}
          />
          <div className="absolute inset-0" style={{ background: 'var(--hero-scrim)' }} />
        </div>

        <div className="relative mx-auto max-w-[1240px] px-6 pb-9 pt-6 xl:px-8">
          {/* Hero Prompt Composer */}
          <h1 className="mb-3.5 text-[28px] font-semibold tracking-tight text-[var(--text)] xl:text-[30px]">
            {t('home.title', { defaultValue: '写下你的想法，开始创作' })}
          </h1>

          <div data-speak className="surface-card mb-5 bg-[var(--glass-bg)] p-5 backdrop-blur-md">
            <textarea
              ref={promptRef}
              data-testid="home-prompt-input"
              rows={Math.min(8, Math.max(2, prompt.split('\n').length))}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={activeTemplate?.prompt_placeholder || t('home.promptPlaceholder', { defaultValue: '写下你的想法，一句话就够；剧本、资料也可以直接贴进来……' })}
              className="w-full resize-none bg-transparent text-[16px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none"
            />
            <input ref={mediaRef} type="file" hidden multiple accept="video/*,image/*,audio/*" data-testid="home-media-input" onChange={(e) => { setFiles((cur) => [...cur, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
            <input ref={docRef} type="file" hidden accept=".txt,.md,.docx,.pdf,.pptx,.html" data-testid="home-doc-input" onChange={(e) => { void handleDocument(e.target.files?.[0]); e.target.value = ''; }} />
            {(templates.length > 0 || recentSetup) && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-[12px] text-[var(--muted)]">{t('home.templates', { defaultValue: '创作模板' })}</span>
                {templates.map((tpl) => {
                  const selected = activeTemplateId === tpl.id;
                  return (
                    <span key={tpl.id} className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        data-testid={`template-chip-${tpl.id}`}
                        aria-pressed={selected}
                        onClick={() => applyTemplate(tpl)}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] transition-colors ${selected ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'}`}
                      >
                        <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{tpl.name}</span>
                        <span className="text-[11px] text-[var(--muted)]">{tpl.default_aspect} {tpl.default_duration_seconds}s</span>
                      </button>
                      <PlainHint why={tpl.why} recommended={tpl.recommended} label={tpl.name} />
                    </span>
                  );
                })}
                {recentSetup && (
                  <span className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="recent-setup-chip"
                      aria-pressed={usingRecent}
                      onClick={applyRecentSetup}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] transition-colors ${usingRecent ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'}`}
                    >
                      <History className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{t('home.useRecentSetup', { defaultValue: '沿用上次设置' })}</span>
                      {typeof recentSetup.aspect === 'string' && (
                        <span className="text-[11px] text-[var(--muted)]">
                          {recentSetup.aspect}
                          {typeof recentSetup.duration_seconds === 'number' ? ` ${recentSetup.duration_seconds}s` : ''}
                        </span>
                      )}
                    </button>
                    <PlainHint why={t('home.recentSetupWhy', { defaultValue: '一键沿用你上一部作品的画幅、目标时长与创作模式' })} label={t('home.useRecentSetup', { defaultValue: '沿用上次设置' })} />
                  </span>
                )}
                {Object.keys(draftSettings).length > 0 && (
                  <button
                    type="button"
                    aria-label={t('home.clearTemplate', { defaultValue: '清除预设' })}
                    onClick={() => {
                      setActiveTemplateId('');
                      setUsingRecent(false);
                      setDraftSettings({});
                    }}
                    className="ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
                  >
                    <X className="h-3 w-3" />
                    <span>{t('common.reset', { defaultValue: '重置' })}</span>
                  </button>
                )}
              </div>
            )}
            {files.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-2 text-[12px]">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] py-1 pl-3 pr-1.5">
                    <span className="max-w-[220px] truncate">{f.name}</span>
                    <button type="button" aria-label={`去掉 ${f.name}`} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} className="rounded-full p-0.5 text-[var(--muted)] hover:text-[var(--text)]">
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5">
              <div className="flex items-center gap-4 text-[13px] text-[var(--muted)]">
                <button
                  type="button"
                  onClick={() => mediaRef.current?.click()}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <Paperclip className="h-4 w-4" />
                  <span>{t('home.addMedia', { defaultValue: '添加素材' })}</span>
                </button>
                <span className="h-3.5 w-px bg-[var(--border)]" />
                <button
                  type="button"
                  onClick={() => docRef.current?.click()}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                >
                  <FileText className="h-4 w-4" />
                  <span>{t('home.addDocument', { defaultValue: '添加文档' })}</span>
                </button>
                <span className="h-3.5 w-px bg-[var(--border)]" />
                <Mic label={t('home.voiceInput', { defaultValue: '口述' })} />
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  data-testid="home-wizard-button"
                  disabled={busy}
                  onClick={() => setWizardOpen(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-[13px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>{t('home.setupWizard', { defaultValue: '分步配好再自动做' })}</span>
                </button>
                <button
                  type="button"
                  data-testid="home-start-button"
                  disabled={busy}
                  onClick={() => void handleStart()}
                  className="btn-iris flex items-center gap-2 rounded-full px-6 py-2 text-[14px] font-medium"
                >
                  <span>{busy ? t('home.creating', { defaultValue: '正在创建…' }) : t('home.startCreating', { defaultValue: '开始创作' })}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>

          {/* 4 Optical-Glass Entry Cards */}
          <div data-tour="modes" className="mb-2.5 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
            {entryCards.map((card) => {
              const active = selectedMode === card.mode;
              return (
                <button
                  key={card.mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedMode(card.mode)}
                  onDoubleClick={() => {
                    setSelectedMode(card.mode);
                    navigate(`/${card.mode}`);
                  }}
                  className={`surface-card-interactive group relative flex flex-col items-center justify-center px-4 py-5 text-center ${
                    active ? 'mode-card-active' : ''
                  }`}
                >
                  <OpticalModeArt
                    mode={card.mode}
                    className="mb-2.5 h-[74px] w-[112px] transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                  <div className="text-[15.5px] font-semibold text-[var(--text)]">{card.title}</div>
                  <div className="mt-1 text-[12px] leading-relaxed text-[var(--muted)]">
                    {card.subtitle}
                  </div>
                </button>
              );
            })}
          </div>
          <p className="mb-6 text-[12.5px] text-[var(--muted)]">
            {t('home.modesSharedNote', { defaultValue: '四种模式共用同一份项目、分镜与素材，中途随时切换不丢进度。' })}
          </p>

          {/* Compact 4x2 Effect-First Capability Showcase */}
          <section
            data-testid="home-viral-series-bridge"
            aria-label={t('home.capShowcaseAria', { defaultValue: '你想实现什么效果？点选直接开干' })}
            className="mb-7 space-y-3"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[17px] font-semibold text-[var(--text)]">
                {t('home.capShowcaseTitle', { defaultValue: '你想实现什么效果？点选直接开干' })}
              </h2>
              <span className="text-[12.5px] text-[var(--muted)]">
                {t('home.capShowcaseHint', { defaultValue: '任意能力直达开干，或按快捷键搜索全部功能' })}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
              {capabilityTiles.map(({ id, testId, to, icon: Icon, title, hint, onClick }) => {
                const body = (
                  <>
                    <div className="flex items-center gap-2">
                      <Icon className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                      <span className="truncate text-[13.5px] font-medium text-[var(--text)]">{title}</span>
                    </div>
                    <p className="mt-1 line-clamp-1 text-[12px] text-[var(--muted)]">{hint}</p>
                  </>
                );
                const cls = 'surface-card-interactive block min-w-0 px-3.5 py-3 text-left';
                return to ? (
                  <Link key={id} to={to} data-testid={testId} className={cls}>
                    {body}
                  </Link>
                ) : (
                  <button key={id} type="button" data-testid={testId} onClick={onClick} className={cls}>
                    {body}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Recent Projects Grid */}
          <div className="mb-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <h2 className="text-[17px] font-semibold text-[var(--text)]">{t('home.recentProjects', { defaultValue: '最近项目' })}</h2>
              <span className="hidden h-px w-36 bg-[var(--border-subtle)] sm:inline-block" />
            </div>
            <button
              type="button"
              onClick={() => promptRef.current?.focus()}
              className="flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('projects.newProject', { defaultValue: '新建项目' })}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-[repeat(3,minmax(0,1fr))]">
            {recentShowcase.length === 0 && (
              <p className="col-span-full rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)]/60 px-6 py-10 text-center text-[13.5px] text-[var(--muted)]">
                还没有项目。在上面写下想法，点“开始创作”，第一部作品就会出现在这里。
              </p>
            )}
            {recentShowcase.map((proj) => {
              const completed = proj.status === 'completed';
              return (
                <RightClick key={proj.id} actions={actions.of(proj)}>
                <article className="group relative aspect-[16/9.4] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--preview)] text-left shadow-[var(--shadow-card)] transition-[transform,border-color,box-shadow] duration-150 hover:-translate-y-0.5 hover:border-[var(--accent)]">
                  <button
                    type="button"
                    aria-label={proj.title}
                    onClick={() => handleOpenProject(proj.id, proj.active_mode || 'guided')}
                    className="block h-full w-full text-left"
                  >
                    <Frame
                      src={proj.cover_url}
                      alt={proj.title}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/82 via-black/25 to-transparent" />
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 p-4 pr-12">
                      <div className="truncate text-[16px] font-semibold text-white">{proj.title}</div>
                      <div className="mt-1.5 flex items-center gap-2 text-[12px] text-white/80">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                            completed
                              ? 'bg-[var(--scrim-badge-done-bg)] text-[var(--scrim-badge-done-fg)]'
                              : 'bg-[var(--scrim-badge-active-bg)] text-[var(--scrim-badge-active-fg)]'
                          }`}
                        >
                          {completed ? '已完成' : '进行中'}
                        </span>
                        <span className="truncate">{projectState(proj).text}</span>
                      </div>
                    </div>
                  </button>
                  <div className="absolute bottom-4 right-4 z-10">
                    <MoreButton label={`《${proj.title}》的操作`} actions={actions.of(proj)} className="bg-black/40 text-white/85 hover:bg-black/65" />
                  </div>
                </article>
                </RightClick>
              );
            })}
          </div>
        </div>
      </div>
      <ProductionSetupWizard open={wizardOpen} onOpenChange={setWizardOpen} initialPrompt={prompt} initialFiles={files} />
    </AppShell>
  );
};

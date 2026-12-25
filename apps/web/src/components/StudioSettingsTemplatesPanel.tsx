import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Film,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  Workflow,
  Zap,
} from 'lucide-react';

import { StudioSwitch } from '@/components/StudioControls';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

const TEMPLATE_KIND_LABELS: Record<string, string> = {
  comfyui_workflow: '画面/视频工作流',
  pipeline_dag: '自动成片流水线',
};

const RES_MODE_DESCRIPTIONS: Record<string, string> = {
  fast_draft_then_upscale: '先快速生成轻量预览，确认分镜满意后再自动高清放大，兼顾出片速度与最终画质。',
  standard_480p: '以标准清晰度直接出片，适合日常预览、快速试错与中速批量制作。',
  direct_hd: '每镜直接按高清规格渲染，细节更丰富，适合关键镜头与特写精修。',
};

export const StudioSettingsTemplatesPanel: React.FC = () => {
  const { backendOnline, setToast } = useStudioStore();
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [templates, setTemplates] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // Hydrated directly from config/studio_settings.json (ZERO hardcoded defaults)
  const [defaultResMode, setDefaultResMode] = useState('');
  const [projectFps, setProjectFps] = useState('');
  const [genFps, setGenFps] = useState('');
  const [frameCadence, setFrameCadence] = useState('');
  const [maxSinglePassFrames, setMaxSinglePassFrames] = useState('');
  const [defaultShotFrames, setDefaultShotFrames] = useState('');
  const [loudnessLufs, setLoudnessLufs] = useState('');
  const [subtitleFont, setSubtitleFont] = useState('');
  const [subtitleSize, setSubtitleSize] = useState('');
  const [preferMltMelt, setPreferMltMelt] = useState(true);
  const [negPrompt, setNegPrompt] = useState('');
  const [sageMode, setSageMode] = useState('');
  const [charThreshold, setCharThreshold] = useState('');
  const [rawSettingsJson, setRawSettingsJson] = useState('{}');
  const [showRawSettings, setShowRawSettings] = useState(false);
  const [showExpertDrawer, setShowExpertDrawer] = useState(false);

  // Workflow templates editor state (inside collapsible expert drawer)
  const [selectedTplId, setSelectedTplId] = useState<string>('');
  const [tplJsonDraft, setTplJsonDraft] = useState<string>('{}');
  const [newTplId, setNewTplId] = useState<string>('');
  const [newTplKind, setNewTplKind] = useState<'comfyui_workflow' | 'pipeline_dag'>('comfyui_workflow');
  const [savingTpl, setSavingTpl] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const hydrateSettingsForm = (cfg: Record<string, unknown>) => {
    setSettings(cfg);
    setRawSettingsJson(JSON.stringify(cfg, null, 2));
    const tl = (cfg.timeline_defaults as Record<string, unknown>) || {};
    const qc = (cfg.qc_thresholds as Record<string, unknown>) || {};
    const comfy = (cfg.comfyui_defaults as Record<string, unknown>) || {};
    const nle = (cfg.nle_presets as Record<string, unknown>) || {};
    setDefaultResMode(String(tl.default_resolution_mode ?? ''));
    setProjectFps(String(tl.project_fps ?? ''));
    setGenFps(String(tl.gen_fps ?? ''));
    setFrameCadence(String(tl.frame_cadence ?? ''));
    setMaxSinglePassFrames(String(tl.max_single_pass_frames ?? ''));
    setDefaultShotFrames(String(tl.default_shot_frames ?? ''));
    setLoudnessLufs(String(tl.default_loudness_lufs ?? ''));
    setSubtitleFont(String(tl.subtitle_font_name ?? ''));
    setSubtitleSize(String(tl.subtitle_font_size ?? ''));
    setPreferMltMelt(Boolean(nle.prefer_mlt_melt ?? true));
    setNegPrompt(String(comfy.default_negative_prompt ?? ''));
    setSageMode(String(comfy.sage_attention_mode ?? ''));
    setCharThreshold(String(qc.character_consistency_threshold ?? ''));
  };

  const loadAll = async (preferTplId?: string) => {
    setLoading(true);
    try {
      const [sRes, tRes] = await Promise.all([
        narralumeApi.getStudioSettings(),
        narralumeApi.listWorkflowTemplates(),
      ]);
      hydrateSettingsForm(sRes.settings || {});
      const items = tRes.items || [];
      setTemplates(items);
      if (items.length > 0) {
        const targetId = preferTplId ?? selectedTplId;
        const keep = items.find((x) => String(x.id) === targetId) || items[0];
        setSelectedTplId(String(keep.id));
        setTplJsonDraft(JSON.stringify(keep, null, 2));
      } else {
        setSelectedTplId('');
        setTplJsonDraft('{}');
      }
      setLoadError(null);
    } catch (err) {
      const msg = `加载创作偏好与工作流模板失败：${formatApiError(err)}`;
      setLoadError(msg);
      if (backendOnline) {
        setToast(msg, 'error');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline]);

  const resolutionPresetEntries = useMemo(() => {
    const raw = (settings.resolution_presets as Record<string, Record<string, unknown>>) || {};
    return Object.entries(raw);
  }, [settings]);

  const fpsNum = Math.max(1, Number(projectFps) || 24);
  const currentShotSeconds = Math.max(1, Math.round((Number(defaultShotFrames) || fpsNum * 5) / fpsNum));
  const currentLufs = Number(loudnessLufs) || -14;
  const currentCharScore = Number(charThreshold) || 0.7;
  const currentSubSize = Number(subtitleSize) || 44;

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    try {
      let patch: Record<string, unknown>;
      if (showRawSettings) {
        patch = JSON.parse(rawSettingsJson) as Record<string, unknown>;
      } else {
        patch = {
          timeline_defaults: {
            default_resolution_mode: defaultResMode,
            project_fps: Number(projectFps),
            gen_fps: Number(genFps),
            frame_cadence: Number(frameCadence),
            max_single_pass_frames: Number(maxSinglePassFrames),
            default_shot_frames: Number(defaultShotFrames),
            default_loudness_lufs: Number(loudnessLufs),
            subtitle_font_name: subtitleFont,
            subtitle_font_size: Number(subtitleSize),
          },
          nle_presets: {
            prefer_mlt_melt: preferMltMelt,
          },
          comfyui_defaults: {
            default_negative_prompt: negPrompt,
            sage_attention_mode: sageMode,
          },
          qc_thresholds: {
            character_consistency_threshold: Number(charThreshold),
          },
        };
      }
      const res = await narralumeApi.patchStudioSettings(patch);
      hydrateSettingsForm(res.settings || {});
      setToast('创作偏好已保存，新建与后续生成将立即生效', 'success');
    } catch (err) {
      setToast(`保存创作偏好失败：${formatApiError(err)}`, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResetSettings = async () => {
    setSavingSettings(true);
    try {
      const res = await narralumeApi.resetStudioSettings();
      hydrateSettingsForm(res.settings || {});
      setToast('已恢复出厂推荐创作设置', 'success');
    } catch (err) {
      setToast(`恢复默认设置失败：${formatApiError(err)}`, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSelectTemplate = (tpl: Record<string, unknown>) => {
    setSelectedTplId(String(tpl.id || ''));
    setTplJsonDraft(JSON.stringify(tpl, null, 2));
  };

  const handleSaveTemplate = async () => {
    if (!selectedTplId.trim()) {
      setToast('请先在左侧列表选择一个要保存的工作流模板', 'warning');
      return;
    }
    setSavingTpl(true);
    try {
      const parsed = JSON.parse(tplJsonDraft) as Record<string, unknown>;
      await narralumeApi.saveWorkflowTemplate(selectedTplId, parsed);
      await loadAll(selectedTplId);
      setToast(`自定义工作流「${selectedTplId}」已保存，下次生成立即生效`, 'success');
    } catch (err) {
      setToast(`保存工作流失败：${formatApiError(err)}`, 'error');
    } finally {
      setSavingTpl(false);
    }
  };

  const handleCreateTemplate = async () => {
    const tid = newTplId.trim();
    if (!tid) {
      setToast('请先输入新工作流模板名称（例如 custom_video_flow）', 'warning');
      return;
    }
    setSavingTpl(true);
    try {
      const skeleton: Record<string, unknown> =
        newTplKind === 'pipeline_dag'
          ? { id: tid, name: tid, kind: 'pipeline_dag', schema_version: 'narralume-dag/v1', nodes: [], edges: [] }
          : { id: tid, name: tid, kind: 'comfyui_workflow', capability: 'video.generate', workflow: {} };
      await narralumeApi.saveWorkflowTemplate(tid, skeleton);
      setNewTplId('');
      setSelectedTplId(tid);
      await loadAll(tid);
      setToast(`已新建工作流模板：${tid}`, 'success');
    } catch (err) {
      setToast(`新建模板失败：${formatApiError(err)}`, 'error');
    } finally {
      setSavingTpl(false);
    }
  };

  const handleDeleteTemplate = async () => {
    if (!selectedTplId.trim()) {
      setToast('请先在左侧列表选择一个要删除的工作流模板', 'warning');
      return;
    }
    setSavingTpl(true);
    try {
      await narralumeApi.deleteWorkflowTemplate(selectedTplId);
      setSelectedTplId('');
      await loadAll('');
      setToast(`已删除工作流模板：${selectedTplId}`, 'success');
    } catch (err) {
      setToast(`删除模板失败：${formatApiError(err)}`, 'error');
    } finally {
      setSavingTpl(false);
    }
  };

  const handleResetTemplates = async () => {
    setSavingTpl(true);
    try {
      const res = await narralumeApi.resetWorkflowTemplates();
      const items = res.items || [];
      setTemplates(items);
      if (items.length > 0) {
        setSelectedTplId(String(items[0].id));
        setTplJsonDraft(JSON.stringify(items[0], null, 2));
      }
      setToast(`已恢复全部 ${items.length} 套出厂工作流模板`, 'success');
    } catch (err) {
      setToast(`恢复工作流模板失败：${formatApiError(err)}`, 'error');
    } finally {
      setSavingTpl(false);
    }
  };

  return (
    <section data-testid="studio-settings-templates-panel" className="space-y-5">
      {/* Primary Commercial Creative Preferences Card (Zero developer parameters!) */}
      <div className="surface-card space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[17px] font-semibold text-[var(--text)]">
              <Sparkles className="h-4 w-4 text-[var(--accent)]" />
              <span>默认创作画质与成片偏好</span>
            </div>
            <p className="mt-1 text-[12.5px] text-[var(--muted)]">
              设置新工程的默认清晰度、帧率、音画规格与人物锁脸强度，保存后立即生效。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={savingSettings}
              onClick={handleResetSettings}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3.5 py-1.5 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>恢复推荐</span>
            </button>
            <button
              type="button"
              data-testid="save-studio-settings-btn"
              disabled={savingSettings || loading}
              onClick={handleSaveSettings}
              className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{savingSettings ? '保存中…' : '保存偏好'}</span>
            </button>
          </div>
        </div>

        {loadError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warning)]/45 bg-[var(--warning)]/10 px-3.5 py-2 text-[12px] text-[var(--text)]"
          >
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-0.5 text-[11.5px] font-medium hover:border-[var(--accent)]"
            >
              重新加载
            </button>
          </div>
        )}

        {loading ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 p-5 text-[13px] text-[var(--muted)]">
            正在加载你的创作偏好设置…
          </div>
        ) : (
          <div className="space-y-5">
            {/* 1. Visual Resolution & Speed Mode Cards */}
            {resolutionPresetEntries.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)]">
                  <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>默认出片速度与清晰度策略</span>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {resolutionPresetEntries.map(([key, val]) => {
                    const active = defaultResMode === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setDefaultResMode(key)}
                        className={`flex flex-col items-start gap-1.5 rounded-2xl border p-4 text-left transition ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]/45 ring-1 ring-[var(--accent)]/40'
                            : 'border-[var(--border-subtle)] bg-[var(--bg)]/55 hover:border-[var(--border)]'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="text-[13.5px] font-semibold text-[var(--text)]">
                            {String(val?.label || key)}
                          </span>
                          {active && (
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
                              <Check className="h-3 w-3" />
                            </span>
                          )}
                        </div>
                        <p className="text-[12px] leading-relaxed text-[var(--muted)]">
                          {RES_MODE_DESCRIPTIONS[key] || String(val?.description || '点击切换该清晰度档位')}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 2. Friendly Segmented Controls Grid (No cryptic frame numbers!) */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-4">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)]">
                  <Film className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>画面流畅度与默认单镜时长</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
                  <span className="text-[var(--muted)]">画面流畅度</span>
                  <div className="flex gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5">
                    {[
                      { label: '电影 24帧', val: 24 },
                      { label: '顺滑 30帧', val: 30 },
                      { label: '高帧 60帧', val: 60 },
                    ].map((opt) => (
                      <button
                        key={opt.val}
                        type="button"
                        onClick={() => setProjectFps(String(opt.val))}
                        className={`rounded-full px-3 py-1 transition ${
                          fpsNum === opt.val ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
                  <span className="text-[var(--muted)]">默认单镜时长</span>
                  <div className="flex gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5">
                    {[3, 5, 6, 8].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setDefaultShotFrames(String(sec * fpsNum))}
                        className={`rounded-full px-3 py-1 transition ${
                          currentShotSeconds === sec ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {sec} 秒
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-4">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)]">
                  <Volume2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>成片音量标准与人物锁脸严格度</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
                  <span className="text-[var(--muted)]">音量标准</span>
                  <div className="flex gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5">
                    {[
                      { label: '短视频响亮', val: -14 },
                      { label: '漫剧均衡', val: -16 },
                      { label: '影院广播', val: -23 },
                    ].map((opt) => (
                      <button
                        key={opt.val}
                        type="button"
                        onClick={() => setLoudnessLufs(String(opt.val))}
                        className={`rounded-full px-3 py-1 transition ${
                          Math.abs(currentLufs - opt.val) < 1.5
                            ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
                  <span className="text-[var(--muted)]">人物锁脸强度</span>
                  <div className="flex gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5">
                    {[
                      { label: '宽松创意', val: 0.55 },
                      { label: '标准推荐', val: 0.7 },
                      { label: '严格一致', val: 0.85 },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setCharThreshold(String(opt.val))}
                        className={`rounded-full px-3 py-1 transition ${
                          Math.abs(currentCharScore - opt.val) < 0.08
                            ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* 3. Subtitle Style & Multi-Track Pro Render Toggle */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-4 text-[12.5px]">
                <div>
                  <div className="font-medium text-[var(--text)]">默认字幕外观</div>
                  <div className="text-[11.5px] text-[var(--muted)]">当前字体：{subtitleFont || '系统默认无衬线'}</div>
                </div>
                <div className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[11.5px]">
                  {[
                    { label: '精致小号', size: 36 },
                    { label: '标准中号', size: 44 },
                    { label: '醒目大号', size: 54 },
                  ].map((opt) => (
                    <button
                      key={opt.size}
                      type="button"
                      onClick={() => setSubtitleSize(String(opt.size))}
                      className={`rounded-full px-2.5 py-1 transition ${
                        Math.abs(currentSubSize - opt.size) <= 5
                          ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-4 text-[12.5px]">
                <div>
                  <div className="font-medium text-[var(--text)]">专业电影级多轨合成引擎</div>
                  <div className="text-[11.5px] text-[var(--muted)]">确保多轨转场、调色、字幕与对白精准同步导出</div>
                </div>
                <StudioSwitch
                  ariaLabel="专业电影级多轨合成引擎"
                  checked={preferMltMelt}
                  onCheckedChange={setPreferMltMelt}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Expert Mode: Fine Parameters + Raw JSON + 16 Editable Workflow Templates */}
      <div className="surface-card overflow-hidden">
        <button
          type="button"
          data-testid="toggle-expert-workflows-btn"
          onClick={() => setShowExpertDrawer((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-6 py-4 text-left transition hover:bg-[var(--surface-hover)]/50"
        >
          <div className="flex items-center gap-2.5">
            {showExpertDrawer ? (
              <ChevronDown className="h-4 w-4 text-[var(--accent)]" />
            ) : (
              <ChevronRight className="h-4 w-4 text-[var(--muted)]" />
            )}
            <div>
              <div className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--text)]">
                <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
                <span>高级自定义与工作流编排（专业用户 / 专家模式）</span>
              </div>
              <div className="mt-0.5 text-[12px] text-[var(--muted)]">
                日常创作无需展开；如需精调细节参数、排除词，或增删改全部 {templates.length} 套底层工作流模板，可随时点此进入。
              </div>
            </div>
          </div>
          <span className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[11.5px] text-[var(--muted)]">
            {showExpertDrawer ? '收起专家面板' : `展开（${templates.length} 套模板）`}
          </span>
        </button>

        {showExpertDrawer && (
          <div className="space-y-5 border-t border-[var(--border-subtle)] p-6">
            {/* Fine-Grained Technical Controls + Raw JSON Toggle */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13.5px] font-semibold text-[var(--text)]">精细参数与负向排除词</span>
                <button
                  type="button"
                  onClick={() => setShowRawSettings((v) => !v)}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  <span>{showRawSettings ? '返回常规表单' : '查看/编辑完整 JSON'}</span>
                </button>
              </div>

              {showRawSettings ? (
                <textarea
                  value={rawSettingsJson}
                  onChange={(e) => setRawSettingsJson(e.target.value)}
                  rows={12}
                  spellCheck={false}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[12px] text-[var(--text)]"
                />
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <label className="space-y-1 text-[12px]">
                    <span className="text-[var(--muted)]">视频原生生成帧率 / 步长 / 单段上限</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      <input
                        type="number"
                        value={genFps}
                        onChange={(e) => setGenFps(e.target.value)}
                        title="生成帧率"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]"
                      />
                      <input
                        type="number"
                        value={frameCadence}
                        onChange={(e) => setFrameCadence(e.target.value)}
                        title="帧步长"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]"
                      />
                      <input
                        type="number"
                        value={maxSinglePassFrames}
                        onChange={(e) => setMaxSinglePassFrames(e.target.value)}
                        title="单段最大帧数"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]"
                      />
                    </div>
                  </label>
                  <label className="space-y-1 text-[12px]">
                    <span className="text-[var(--muted)]">字幕字体名称</span>
                    <input
                      type="text"
                      value={subtitleFont}
                      onChange={(e) => setSubtitleFont(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                    />
                  </label>
                  <label className="space-y-1 text-[12px]">
                    <span className="text-[var(--muted)]">显卡加速注意力模式</span>
                    <input
                      type="text"
                      value={sageMode}
                      onChange={(e) => setSageMode(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text)]"
                    />
                  </label>
                  <label className="space-y-1 text-[12px] md:col-span-3">
                    <span className="text-[var(--muted)]">全局画面排除词（生成时自动避开这些瑕疵）</span>
                    <input
                      type="text"
                      value={negPrompt}
                      onChange={(e) => setNegPrompt(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)]"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* External Editable Workflow Templates Browser */}
            <div className="space-y-3 border-t border-[var(--border-subtle)] pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[14px] font-semibold">
                  <Workflow className="h-4 w-4 text-[var(--accent)]" />
                  <span>可自由增删改的工作流模板库（共 {templates.length} 套）</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={newTplId}
                    onChange={(e) => setNewTplId(e.target.value)}
                    placeholder="新模板名称（如 custom_video_flow）"
                    className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px] text-[var(--text)]"
                  />
                  <select
                    value={newTplKind}
                    onChange={(e) => setNewTplKind(e.target.value as 'comfyui_workflow' | 'pipeline_dag')}
                    className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12px] text-[var(--text)]"
                  >
                    <option value="comfyui_workflow">画面/视频工作流</option>
                    <option value="pipeline_dag">自动成片流程编排</option>
                  </select>
                  <button
                    type="button"
                    disabled={!newTplId.trim() || savingTpl}
                    title={!newTplId.trim() ? '请先在左侧输入框填写新模板名称' : savingTpl ? '正在处理模板请求…' : '新建自定义工作流模板'}
                    onClick={handleCreateTemplate}
                    className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>新建</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingTpl}
                    onClick={handleResetTemplates}
                    className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>恢复出厂模板</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
                <div
                  data-testid="workflow-template-list"
                  className="max-h-72 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 p-2 lg:col-span-4"
                >
                  {templates.length === 0 ? (
                    <div className="p-3 text-[12px] text-[var(--muted)]">暂未读取到工作流模板（请确认服务在线）。</div>
                  ) : (
                    templates.map((tpl) => {
                      const tid = String(tpl.id || '');
                      const active = tid === selectedTplId;
                      return (
                        <button
                          key={tid}
                          type="button"
                          onClick={() => handleSelectTemplate(tpl)}
                          className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                              : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--text)]">
                            <span className="truncate">{String(tpl.name || tid)}</span>
                            <span className="shrink-0 rounded-full bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                              {TEMPLATE_KIND_LABELS[String(tpl.kind || '')] || '自定义'}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--muted-dim)]">{tid}</div>
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="space-y-2 lg:col-span-8">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-medium text-[var(--text)]">
                      正在编辑：{String(templates.find((x) => String(x.id) === selectedTplId)?.name || selectedTplId || '请选择左侧模板')}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!selectedTplId || savingTpl}
                        title={!selectedTplId ? '请先在左侧列表选择一个模板' : savingTpl ? '正在处理模板请求…' : '删除当前选中的工作流模板'}
                        onClick={handleDeleteTemplate}
                        className="flex items-center gap-1 rounded-lg border border-[var(--error)]/40 px-2.5 py-1 text-[12px] text-[var(--error)] hover:bg-[var(--error)]/10 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>删除</span>
                      </button>
                      <button
                        type="button"
                        data-testid="save-workflow-template-btn"
                        disabled={!selectedTplId || savingTpl}
                        title={!selectedTplId ? '请先在左侧列表选择一个模板' : savingTpl ? '正在保存模板修改…' : '保存当前工作流模板修改'}
                        onClick={handleSaveTemplate}
                        className="btn-iris flex items-center gap-1 rounded-lg px-3.5 py-1 text-[12px] font-medium disabled:opacity-40"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>保存修改</span>
                      </button>
                    </div>
                  </div>
                  <textarea
                    data-testid="workflow-template-editor"
                    value={tplJsonDraft}
                    onChange={(e) => setTplJsonDraft(e.target.value)}
                    rows={12}
                    spellCheck={false}
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text)]"
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

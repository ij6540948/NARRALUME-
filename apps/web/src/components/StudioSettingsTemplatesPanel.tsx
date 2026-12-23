import React, { useEffect, useMemo, useState } from 'react';
import { Code2, Plus, RotateCcw, Save, SlidersHorizontal, Trash2, Workflow } from 'lucide-react';

import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export const StudioSettingsTemplatesPanel: React.FC = () => {
  const { setToast } = useStudioStore();
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [templates, setTemplates] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // Quick-form fields hydrated directly from config/studio_settings.json (ZERO hardcoded defaults)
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

  // Workflow templates editor state
  const [selectedTplId, setSelectedTplId] = useState<string>('');
  const [tplJsonDraft, setTplJsonDraft] = useState<string>('{}');
  const [newTplId, setNewTplId] = useState<string>('');
  const [newTplKind, setNewTplKind] = useState<'comfyui_workflow' | 'pipeline_dag'>('comfyui_workflow');
  const [savingTpl, setSavingTpl] = useState(false);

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

  const loadAll = async () => {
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
        const keep = items.find((x) => String(x.id) === selectedTplId) || items[0];
        setSelectedTplId(String(keep.id));
        setTplJsonDraft(JSON.stringify(keep, null, 2));
      } else {
        setSelectedTplId('');
        setTplJsonDraft('{}');
      }
    } catch {
      // Backend offline — keep clean empty state without inventing hardcoded fallbacks
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const resolutionPresetEntries = useMemo(() => {
    const raw = (settings.resolution_presets as Record<string, Record<string, unknown>>) || {};
    return Object.entries(raw);
  }, [settings]);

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
      setToast('全局制片参数已实时保存并写入 config/studio_settings.json');
    } catch (err) {
      setToast(`保存全局参数失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResetSettings = async () => {
    setSavingSettings(true);
    try {
      const res = await narralumeApi.resetStudioSettings();
      hydrateSettingsForm(res.settings || {});
      setToast('已恢复 config/studio_settings.json 出厂默认参数');
    } catch (err) {
      setToast(`恢复默认参数失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSelectTemplate = (tpl: Record<string, unknown>) => {
    setSelectedTplId(String(tpl.id || ''));
    setTplJsonDraft(JSON.stringify(tpl, null, 2));
  };

  const handleSaveTemplate = async () => {
    if (!selectedTplId.trim()) return;
    setSavingTpl(true);
    try {
      const parsed = JSON.parse(tplJsonDraft) as Record<string, unknown>;
      await narralumeApi.saveWorkflowTemplate(selectedTplId, parsed);
      await loadAll();
      setToast(`工作流模板 ${selectedTplId} 已保存，下次派单立即生效`);
    } catch (err) {
      setToast(`保存工作流模板失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingTpl(false);
    }
  };

  const handleCreateTemplate = async () => {
    const tid = newTplId.trim();
    if (!tid) return;
    setSavingTpl(true);
    try {
      const skeleton: Record<string, unknown> =
        newTplKind === 'pipeline_dag'
          ? { id: tid, name: tid, kind: 'pipeline_dag', schema_version: 'narralume-dag/v1', nodes: [], edges: [] }
          : { id: tid, name: tid, kind: 'comfyui_workflow', capability: 'video.generate', workflow: {} };
      await narralumeApi.saveWorkflowTemplate(tid, skeleton);
      setNewTplId('');
      setSelectedTplId(tid);
      await loadAll();
      setToast(`已新建可编辑工作流模板：${tid}`);
    } catch (err) {
      setToast(`新建模板失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingTpl(false);
    }
  };

  const handleDeleteTemplate = async () => {
    if (!selectedTplId.trim()) return;
    setSavingTpl(true);
    try {
      await narralumeApi.deleteWorkflowTemplate(selectedTplId);
      setSelectedTplId('');
      await loadAll();
      setToast(`已删除工作流模板：${selectedTplId}`);
    } catch (err) {
      setToast(`删除模板失败：${err instanceof Error ? err.message : String(err)}`);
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
      setToast(`已恢复全部 ${items.length} 份出厂工作流模板`);
    } catch (err) {
      setToast(`恢复工作流模板失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingTpl(false);
    }
  };

  return (
    <section data-testid="studio-settings-templates-panel" className="surface-card space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[16px] font-semibold">
            <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
            <span>全局制片参数与外置工作流模板中心（全配置外置 · 实时生效）</span>
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--muted)]">
            分辨率档位、帧率/步长、响度/字幕、MLT 渲染优先、质检阈值与全部 ComfyUI / DAG JSON 工作流均可在线增删改，零代码写死。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowRawSettings((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>{showRawSettings ? '返回表单视图' : '编辑完整 JSON'}</span>
          </button>
          <button
            type="button"
            disabled={savingSettings}
            onClick={handleResetSettings}
            className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>重置参数</span>
          </button>
          <button
            type="button"
            data-testid="save-studio-settings-btn"
            disabled={savingSettings || loading}
            onClick={handleSaveSettings}
            className="flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            <span>保存全局参数</span>
          </button>
        </div>
      </div>

      {loading ? (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 p-4 text-[12.5px] text-[var(--muted)]">
          正在读取外部配置文件 `config/studio_settings.json` 与 `config/workflow_templates/*.json`…
        </div>
      ) : showRawSettings ? (
        <textarea
          value={rawSettingsJson}
          onChange={(e) => setRawSettingsJson(e.target.value)}
          rows={14}
          spellCheck={false}
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[12px] text-[var(--text)]"
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="space-y-1 text-[12px]">
            <span className="text-[var(--muted)]">默认分辨率策略</span>
            <select
              value={defaultResMode}
              onChange={(e) => setDefaultResMode(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
            >
              {resolutionPresetEntries.map(([key, val]) => (
                <option key={key} value={key}>
                  {String(val?.label || key)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[12px]">
            <span className="text-[var(--muted)]">工程帧率 (FPS) / 生成帧率</span>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="1"
                value={projectFps}
                onChange={(e) => setProjectFps(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                placeholder="24"
              />
              <input
                type="number"
                step="1"
                value={genFps}
                onChange={(e) => setGenFps(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                placeholder="16"
              />
            </div>
          </label>
          <label className="space-y-1 text-[12px]">
            <span className="text-[var(--muted)]">单段最大帧数 / 步长 / 默认镜头帧</span>
            <div className="grid grid-cols-3 gap-1.5">
              <input
                type="number"
                value={maxSinglePassFrames}
                onChange={(e) => setMaxSinglePassFrames(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]"
              />
              <input
                type="number"
                value={frameCadence}
                onChange={(e) => setFrameCadence(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]"
              />
              <input
                type="number"
                value={defaultShotFrames}
                onChange={(e) => setDefaultShotFrames(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]"
              />
            </div>
          </label>
          <label className="space-y-1 text-[12px]">
            <span className="text-[var(--muted)]">母版响度目标 (LUFS) / 角色一致性阈值</span>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.5"
                value={loudnessLufs}
                onChange={(e) => setLoudnessLufs(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
              />
              <input
                type="number"
                step="0.05"
                value={charThreshold}
                onChange={(e) => setCharThreshold(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
              />
            </div>
          </label>
          <label className="space-y-1 text-[12px]">
            <span className="text-[var(--muted)]">字幕默认字体 / 字号</span>
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                value={subtitleFont}
                onChange={(e) => setSubtitleFont(e.target.value)}
                className="col-span-2 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
              />
              <input
                type="number"
                value={subtitleSize}
                onChange={(e) => setSubtitleSize(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
              />
            </div>
          </label>
          <label className="space-y-1 text-[12px]">
            <span className="text-[var(--muted)]">Blackwell SageAttention 模式</span>
            <input
              type="text"
              value={sageMode}
              onChange={(e) => setSageMode(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text)]"
            />
          </label>
          <label className="space-y-1 text-[12px] md:col-span-2">
            <span className="text-[var(--muted)]">全局默认负向提示词（ComfyUI）</span>
            <input
              type="text"
              value={negPrompt}
              onChange={(e) => setNegPrompt(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
            />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-2 text-[12px]">
            <span className="text-[var(--text-secondary)]">优先使用 Shotcut MLT (melt.exe) 原生渲染</span>
            <input
              type="checkbox"
              checked={preferMltMelt}
              onChange={(e) => setPreferMltMelt(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
          </label>
        </div>
      )}

      {/* External Editable Workflow Templates Browser & JSON Editor */}
      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[14px] font-semibold">
            <Workflow className="h-4 w-4 text-[var(--accent)]" />
            <span>外置工作流模板库（{templates.length} 份 ComfyUI API / Pipeline DAG JSON）</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newTplId}
              onChange={(e) => setNewTplId(e.target.value)}
              placeholder="新建模板 ID（如 custom_wan_i2v）"
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px] text-[var(--text)]"
            />
            <select
              value={newTplKind}
              onChange={(e) => setNewTplKind(e.target.value as 'comfyui_workflow' | 'pipeline_dag')}
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12px] text-[var(--text)]"
            >
              <option value="comfyui_workflow">ComfyUI API 工作流</option>
              <option value="pipeline_dag">Pipeline DAG 编排</option>
            </select>
            <button
              type="button"
              disabled={!newTplId.trim() || savingTpl}
              onClick={handleCreateTemplate}
              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建</span>
            </button>
            <button
              type="button"
              disabled={savingTpl}
              onClick={handleResetTemplates}
              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重置全部模板</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div
            data-testid="workflow-template-list"
            className="max-h-72 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 p-2 lg:col-span-4"
          >
            {templates.length === 0 ? (
              <div className="p-3 text-[12px] text-[var(--muted)]">未加载到工作流模板（请确认后端在线）。</div>
            ) : (
              templates.map((tpl) => {
                const tid = String(tpl.id || '');
                const active = tid === selectedTplId;
                return (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => handleSelectTemplate(tpl)}
                    className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-transparent hover:border-[var(--border)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[12px] font-medium">
                      <span className="truncate font-mono">{tid}</span>
                      <span className="shrink-0 rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                        {String(tpl.kind || 'template')}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]">{String(tpl.name || tid)}</div>
                  </button>
                );
              })
            )}
          </div>

          <div className="space-y-2 lg:col-span-8">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[12px] text-[var(--muted)]">
                当前编辑：{selectedTplId || '未选择'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!selectedTplId || savingTpl}
                  onClick={handleDeleteTemplate}
                  className="flex items-center gap-1 rounded-lg border border-[var(--error)]/40 px-2.5 py-1 text-[12px] text-[var(--error)] hover:bg-[var(--error)]/10 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>删除模板</span>
                </button>
                <button
                  type="button"
                  data-testid="save-workflow-template-btn"
                  disabled={!selectedTplId || savingTpl}
                  onClick={handleSaveTemplate}
                  className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-40"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>保存模板 JSON</span>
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
    </section>
  );
};

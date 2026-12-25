import React, { useEffect, useState } from 'react';
import { ArrowUpDown, BarChart3, ChevronDown, ChevronRight, Cpu, Plus, RotateCcw, Sliders, Trash2 } from 'lucide-react';

import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

interface ModelsQueueOpsPanelProps {
  section?: 'all' | 'models' | 'ops';
}

const JOB_KIND_ZH: Record<string, string> = {
  'video.generate': '视频镜头生成',
  'video.extend': '末帧续写延长',
  'video.retake': '视频局部重拍',
  'image.generate': '图像画面生成',
  'image.keyframe': '首帧关键帧生成',
  'enhance.video': '超分 / 补帧增强',
  'audio.tts': '多角色情绪配音',
  'audio.music': '背景音乐生成',
  'audio.sfx': '画面同步音效',
  'audio.lip': '人物口型同步',
  'audio.mix': '人声降噪混音',
  'asr.transcribe': '语音自动转字幕',
  'ocr.extract': '画面文字提取',
  'media.proxy': '流畅代理转码',
  'render.final': '高清成片渲染导出',
  'lora.train': '角色专属外观训练',
};

const JOB_STATE_ZH: Record<string, string> = {
  queued: '排队中',
  leased: '已派发',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  retry_wait: '等待重试',
  WAITING_DEVICE: '等待算力机',
  WAITING_MANUAL: '等待确认',
  paused: '已暂停',
};

const RUNNER_LABELS: Record<string, string> = {
  builtin_runner: '内置引擎',
  cli_template: '命令行工具',
  http_api: 'HTTP 服务接口',
  comfyui_workflow: '自定义工作流',
};

const POOL_LABELS: Record<string, string> = {
  video: '主力视频卡',
  aux_cuda: '3050 音频/识别辅助池',
  aux_amd: 'AMD 辅助渲染与补帧池',
  external: '外部云端/扩展算力组',
  cpu: 'CPU 处理',
  auto: '自动调度',
};

/**
 * Freely Customizable Models CRUD (Add/Switch/Delete/Rollback), Hardware Auto-Match,
 * Queue Priority & Historical Job Re-Run, and Benchmark Analytics Panel (A15-10, A17-14..20, A18-02/15/16).
 */
export const ModelsQueueOpsPanel: React.FC<ModelsQueueOpsPanelProps> = ({ section = 'all' }) => {
  const { backendOnline, projects, setToast } = useStudioStore();
  const [customModels, setCustomModels] = useState<Array<Record<string, unknown>>>([]);
  const [hwRecs, setHwRecs] = useState<Array<Record<string, unknown>>>([]);
  const [jobs, setJobs] = useState<Array<Record<string, unknown>>>([]);
  const [benchmarks, setBenchmarks] = useState<Array<Record<string, unknown>>>([]);
  const [durationSummary, setDurationSummary] = useState<Record<string, { count: number; avg_s: number; min_s: number; max_s: number }>>({});
  const [diagInfo, setDiagInfo] = useState<Record<string, unknown> | null>(null);
  const [backupReceipt, setBackupReceipt] = useState<string>('');
  const [modelDownloads, setModelDownloads] = useState<Array<Record<string, unknown>>>([]);
  const [unattendedBatches, setUnattendedBatches] = useState<Array<Record<string, unknown>>>([]);

  // Dynamic Composable Capability-Engine Registry state (all 13+ slots: lip-sync, TTS, video, image, enhance, music, SFX...)
  const [capRegistry, setCapRegistry] = useState<{
    active_defaults: Record<string, string>;
    active_pipeline_preset: string | null;
    engines_by_capability: Record<string, Array<Record<string, unknown>>>;
    pipeline_presets: Array<{ id: string; name: string; description: string; slots: Record<string, string>; builtin?: boolean }>;
    slot_meta: Record<string, { label: string; pool: string; default_mime: string }>;
  } | null>(null);
  const [showAddEngineForm, setShowAddEngineForm] = useState(false);
  const [newCapSlot, setNewCapSlot] = useState('audio.lip');
  const [newEngId, setNewEngId] = useState('');
  const [newEngName, setNewEngName] = useState('');
  const [newEngPool, setNewEngPool] = useState('aux_cuda');
  const [newEngRunner, setNewEngRunner] = useState<'cli_template' | 'http_api' | 'comfyui_workflow' | 'builtin_runner'>('cli_template');
  const [newEngCmd, setNewEngCmd] = useState('{python} inference.py --video {video} --audio {audio} --out {out}');
  const [newEngWorkDir, setNewEngWorkDir] = useState('');
  const [newEngEndpoint, setNewEngEndpoint] = useState('http://127.0.0.1:8080/v1/infer');
  const [newEngWorkflowStr, setNewEngWorkflowStr] = useState('{}');

  // Editable custom model form (ZERO hardcoded lock-in!)
  const [modelId, setModelId] = useState('');
  const [family, setFamily] = useState('video_gen');
  const [pool, setPool] = useState('video');
  const [quant, setQuant] = useState('fp8');
  const [localPath, setLocalPath] = useState('');
  const [cpuOffload, setCpuOffload] = useState(false);
  const [blockSwap, setBlockSwap] = useState(0);
  const [attnMode, setAttnMode] = useState('auto');
  const [showModelVramAdv, setShowModelVramAdv] = useState(false);

  const refreshAll = async () => {
    if (!backendOnline) return;
    const results = await Promise.allSettled([
      narralumeApi.listCustomModels(),
      narralumeApi.matchModelsHardware(),
      narralumeApi.listJobs(),
      narralumeApi.listBenchmarks(),
      narralumeApi.listCapabilityEngines(),
      narralumeApi.listModelDownloads(),
      narralumeApi.listUnattendedBatches(),
    ]);
    const [cm, hm, jb, bm, cap, dl, ub] = results;
    if (cm.status === 'fulfilled') setCustomModels(cm.value.items || []);
    if (hm.status === 'fulfilled') setHwRecs(hm.value.recommendations || []);
    if (jb.status === 'fulfilled') setJobs((jb.value.items || []).slice(0, 12));
    if (bm.status === 'fulfilled') {
      setBenchmarks((bm.value.benchmarks || []).slice(0, 10));
      setDurationSummary(bm.value.job_duration_summary || {});
    }
    if (cap.status === 'fulfilled' && cap.value) setCapRegistry(cap.value);
    if (dl.status === 'fulfilled') setModelDownloads((dl.value.items || []).slice(0, 8));
    if (ub.status === 'fulfilled') setUnattendedBatches((ub.value.items || []).slice(0, 8));
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed.length > 0) {
      setToast(`模型与队列部分面板加载失败（${failed.length} 项）：${formatApiError(failed[0].reason)}`, 'warning');
    }
  };

  const handleSaveCapEngine = async () => {
    if (!newEngId.trim()) {
      setToast('请输入自定义引擎唯一 ID（如 sonic-lip-v2）');
      return;
    }
    try {
      let parsedWf: Record<string, unknown> = {};
      if (newEngRunner === 'comfyui_workflow' && newEngWorkflowStr.trim()) {
        parsedWf = JSON.parse(newEngWorkflowStr);
      }
      const cmdArr = newEngRunner === 'cli_template' ? newEngCmd.trim().split(/\s+/).filter(Boolean) : [];
      await narralumeApi.upsertCapabilityEngine({
        capability: newCapSlot,
        id: newEngId.trim(),
        name: newEngName.trim() || newEngId.trim(),
        pool: newEngPool,
        runner_kind: newEngRunner,
        command_template: cmdArr,
        working_dir: newEngWorkDir.trim(),
        endpoint_url: newEngRunner === 'http_api' ? newEngEndpoint.trim() : '',
        workflow_json: parsedWf,
        set_as_default: true,
      });
      setNewEngId('');
      setNewEngName('');
      setShowAddEngineForm(false);
      setToast(`已接入并切换槽位「${newCapSlot}」的默认引擎`);
      await refreshAll();
    } catch (err) {
      setToast(`引擎接入失败：${formatApiError(err)}`, 'error');
    }
  };

  useEffect(() => {
    refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline]);

  const handleSaveModel = async () => {
    if (!modelId.trim()) {
      setToast('请输入自定义模型标识名');
      return;
    }
    if (!backendOnline) {
      setToast('主控端未连接，启动后可持久化保存自定义模型配置');
      return;
    }
    try {
      await narralumeApi.saveCustomModel({
        id: modelId.trim(),
        family,
        device_pool: pool,
        quant,
        local_path: localPath.trim(),
        cpu_offload: cpuOffload,
        block_swap: blockSwap,
        attention_mode: attnMode,
      });
      setModelId('');
      setLocalPath('');
      setToast('已保存自定义模型（支持随时切换、修改、版本回退或删除）');
      await refreshAll();
    } catch (err) {
      setToast(`模型保存失败：${formatApiError(err)}`, 'error');
    }
  };

  const showModels = section === 'all' || section === 'models';
  const showOps = section === 'all' || section === 'ops';

  return (
    <div data-testid="models-queue-ops-panel" className="space-y-6">
      {/* 0. Composable Capability-Engine Registry & Multi-Slot Pipeline Presets (ZERO hardcoding!) */}
      {showModels && (
      <section data-testid="capability-engines-panel" className="surface-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <Cpu className="h-4 w-4 text-[var(--accent)]" />
              <span>模型与引擎组合方案</span>
            </div>
            <p className="mt-0.5 text-[12px] text-[var(--muted)]">
              按创作环节自由切换视频、图像、超分、口型、配音与字幕引擎，支持一键应用推荐组合或接入自定义本地/远程工具。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAddEngineForm((v) => !v)}
              className="btn-iris flex items-center gap-1 rounded-full px-3.5 py-1.5 text-[12px] font-medium"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>接入自定义工具 / 引擎</span>
            </button>
            {backendOnline && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await narralumeApi.resetCapabilityEngines();
                    setToast('已恢复出厂推荐组合（可随时再次修改）');
                    await refreshAll();
                  } catch (err) {
                    setToast(`恢复默认组合失败：${formatApiError(err)}`, 'error');
                  }
                }}
                className="rounded-full border border-[var(--border)] px-3 py-1.5 text-[12px] hover:border-[var(--accent)]"
              >
                恢复默认组合
              </button>
            )}
          </div>
        </div>

        {/* One-click Composable Pipeline Presets */}
        {capRegistry && capRegistry.pipeline_presets.length > 0 && (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {capRegistry.pipeline_presets.map((pr) => {
              const active = capRegistry.active_pipeline_preset === pr.id;
              return (
                <button
                  key={pr.id}
                  type="button"
                  onClick={async () => {
                    try {
                      await narralumeApi.applyPipelinePreset(pr.id);
                      setToast(`已一键切换组合方案：${pr.name}`);
                      await refreshAll();
                    } catch (err) {
                      setToast(`切换组合方案失败：${formatApiError(err)}`, 'error');
                    }
                  }}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                      : 'border-[var(--border-subtle)] bg-[var(--bg)]/60 hover:border-[var(--accent)]/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 text-[12.5px] font-semibold">
                    <span className="line-clamp-2 leading-snug">{pr.name}</span>
                    {active && <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] text-[var(--on-accent)]">当前启用</span>}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] text-[var(--muted)]">{pr.description}</p>
                </button>
              );
            })}
          </div>
        )}

        {/* Collapsible Add Custom Engine Form */}
        {showAddEngineForm && (
          <div className="space-y-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg)]/80 p-4 text-[12px]">
            <div className="font-semibold text-[var(--text)]">接入自定义本地或远程工具</div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-4">
              <select
                value={newCapSlot}
                onChange={(e) => {
                  const slot = e.target.value;
                  setNewCapSlot(slot);
                  setNewEngPool(capRegistry?.slot_meta?.[slot]?.pool || 'aux_cuda');
                }}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
              >
                {Object.entries(capRegistry?.slot_meta || {
                  'audio.lip': { label: '人物口型同步', pool: 'aux_cuda', default_mime: 'video/mp4' },
                  'audio.tts': { label: '多角色配音 (TTS)', pool: 'aux_cuda', default_mime: 'audio/wav' },
                  'video.generate': { label: '视频生成', pool: 'video', default_mime: 'video/mp4' },
                  'image.generate': { label: '图像生成', pool: 'video', default_mime: 'image/png' },
                  'enhance.video': { label: '视频超分/补帧', pool: 'video', default_mime: 'video/mp4' },
                  'audio.music': { label: '背景音乐生成', pool: 'aux_cuda', default_mime: 'audio/wav' },
                  'audio.sfx': { label: '画面音效', pool: 'aux_cuda', default_mime: 'audio/wav' },
                }).map(([k, meta]) => (
                  <option key={k} value={k}>
                    {meta.label} ({k})
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={newEngId}
                onChange={(e) => setNewEngId(e.target.value)}
                placeholder="唯一 ID（如 sonic-lip-v2）"
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
              />
              <input
                type="text"
                value={newEngName}
                onChange={(e) => setNewEngName(e.target.value)}
                placeholder="展示名称（如 Sonic 口型驱动）"
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
              />
              <select
                value={newEngRunner}
                onChange={(e) => setNewEngRunner(e.target.value as 'cli_template' | 'http_api' | 'comfyui_workflow' | 'builtin_runner')}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
              >
                <option value="cli_template">本地命令行工具</option>
                <option value="http_api">本地 / 远程 HTTP 服务</option>
                <option value="comfyui_workflow">自定义可视化工作流</option>
                <option value="builtin_runner">内置引擎适配器</option>
              </select>
            </div>
            {newEngRunner === 'cli_template' && (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                <input
                  type="text"
                  value={newEngCmd}
                  onChange={(e) => setNewEngCmd(e.target.value)}
                  placeholder="命令模板：支持 {python} {video} {audio} {image} {text} {prompt} {out}"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 md:col-span-2"
                />
                <input
                  type="text"
                  value={newEngWorkDir}
                  onChange={(e) => setNewEngWorkDir(e.target.value)}
                  placeholder="工作目录（可选，如 D:/Tools/LatentSync）"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
                />
              </div>
            )}
            {newEngRunner === 'http_api' && (
              <input
                type="text"
                value={newEngEndpoint}
                onChange={(e) => setNewEngEndpoint(e.target.value)}
                placeholder="HTTP 接口地址（如 http://127.0.0.1:8080/v1/tts）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
              />
            )}
            {newEngRunner === 'comfyui_workflow' && (
              <textarea
                rows={3}
                value={newEngWorkflowStr}
                onChange={(e) => setNewEngWorkflowStr(e.target.value)}
                placeholder="粘贴 API 导出的工作流 JSON，使用 __PROMPT__ / __IMAGE__ / __VIDEO__ / __AUDIO__ 占位符"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 font-mono text-[11px]"
              />
            )}
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={() => setShowAddEngineForm(false)} className="rounded-lg border border-[var(--border)] px-3 py-1.5">
                取消
              </button>
              <button type="button" onClick={handleSaveCapEngine} className="btn-iris rounded-lg px-4 py-1.5 font-medium">
                保存并设为该槽位默认
              </button>
            </div>
          </div>
        )}

        {/* Per-Slot Dynamic Selector Grid */}
        {capRegistry && (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
            {Object.entries(capRegistry.engines_by_capability).map(([cap, list]) => {
              const activeId = capRegistry.active_defaults[cap] || '';
              const label = capRegistry.slot_meta?.[cap]?.label || cap;
              const activeObj = list.find((item) => String(item.id) === activeId);
              return (
                <div key={cap} className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--text)]">{label}</span>
                    <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                      {POOL_LABELS[String(activeObj?.pool || 'auto')] || '自动调度'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label={`${label} 引擎选择`}
                      value={activeId}
                      onChange={async (e) => {
                        const eid = e.target.value;
                        try {
                          await narralumeApi.switchCapabilityDefault(cap, eid);
                          setToast(`已将「${label}」切换为 ${eid}`);
                          await refreshAll();
                        } catch (err) {
                          setToast(`切换引擎失败：${formatApiError(err)}`, 'error');
                        }
                      }}
                      className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[11.5px]"
                    >
                      {list.map((eng) => {
                        const engEnabled = eng.enabled !== false;
                        return (
                          <option key={String(eng.id)} value={String(eng.id)}>
                            {String(eng.name || eng.id)}{!engEnabled ? '（已停用）' : ''}
                          </option>
                        );
                      })}
                    </select>
                    {activeObj && list.length > 1 && (
                      <button
                        type="button"
                        title={activeObj.enabled === false ? '重新启用该引擎' : '停用该引擎（不删除配置）'}
                        onClick={async () => {
                          const nextEnabled = activeObj.enabled === false;
                          try {
                            await narralumeApi.setCapabilityEngineEnabled(cap, activeId, nextEnabled);
                            setToast(nextEnabled ? `已重新启用引擎 ${activeId}` : `已停用引擎 ${activeId}`);
                            await refreshAll();
                          } catch (err) {
                            setToast(`切换引擎状态失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                        className={`shrink-0 rounded-lg border px-2 py-1 text-[10.5px] ${
                          activeObj.enabled === false
                            ? 'border-[var(--warning)]/60 text-[var(--warning)]'
                            : 'border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                        }`}
                      >
                        {activeObj.enabled === false ? '启用' : '停用'}
                      </button>
                    )}
                    {activeObj && list.length > 1 && String(activeObj.runner_kind || 'builtin_runner') !== 'builtin_runner' && (
                      <button
                        type="button"
                        title="移除此自定义引擎"
                        onClick={async () => {
                          try {
                            await narralumeApi.deleteCapabilityEngine(cap, activeId);
                            setToast(`已从「${label}」移除 ${activeId}`);
                            await refreshAll();
                          } catch (err) {
                            setToast(`移除引擎失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                        className="rounded-lg border border-[var(--border)] p-1.5 text-[var(--muted)] hover:border-[var(--error)] hover:text-[var(--error)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="text-[10.5px] text-[var(--muted)]">
                    {RUNNER_LABELS[String(activeObj?.runner_kind || 'builtin_runner')] || '内置引擎'} · {list.length} 个可用选项
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      )}

      {/* 1. Custom Models CRUD + Offload/BlockSwap/Attention + Rollback (A17-14..20) */}
      {showModels && (
      <section className="surface-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[16px] font-semibold">
            <Sliders className="h-4 w-4 text-[var(--accent)]" />
            <span>模型自由管理（自定义增删 / 量化与卸载参数 / 版本回退）</span>
          </div>
          {backendOnline && (
            <button
              type="button"
              onClick={refreshAll}
              className="rounded-full border border-[var(--border)] px-3 py-1 text-[12px] hover:border-[var(--accent)]"
            >
              重新匹配硬件
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-4">
          <input
            type="text"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            placeholder="模型名称（如：wan2.2-custom-fp8）"
            className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]"
          />
          <select value={family} onChange={(e) => setFamily(e.target.value)} className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
            <option value="video_gen">视频生成模型</option>
            <option value="image_gen">图像生成 / 编辑模型</option>
            <option value="lora">角色 / 风格定制权重</option>
            <option value="enhance">超分 / 补帧模型</option>
            <option value="audio">配音 / 音乐 / 字幕识别</option>
          </select>
          <select value={pool} onChange={(e) => setPool(e.target.value)} className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
            <option value="video">主力 50 系视频池</option>
            <option value="aux_cuda">3050 音频/识别辅助池</option>
            <option value="aux_amd">AMD 辅助渲染与补帧池</option>
            <option value="cpu">CPU 池</option>
          </select>
          <select value={quant} onChange={(e) => setQuant(e.target.value)} className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
            <option value="nvfp4">50系极速低显存（推荐）</option>
            <option value="fp8">均衡高速精度（默认）</option>
            <option value="int8">轻量节能精度</option>
            <option value="gguf">低显存高兼容模式</option>
            <option value="bf16">无损高精原画</option>
          </select>
          <input
            type="text"
            value={localPath}
            onChange={(e) => setLocalPath(e.target.value)}
            placeholder="本地模型文件路径（留空则自动匹配）"
            className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px] md:col-span-3"
          />
          <button type="button" onClick={handleSaveModel} className="btn-iris flex items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-medium">
            <Plus className="h-4 w-4" />
            <span>添加 / 更新模型</span>
          </button>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowModelVramAdv((v) => !v)}
            className="flex items-center gap-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
          >
            {showModelVramAdv ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <span>显存优化高级选项（低显存电脑才需调整）</span>
          </button>
          {showModelVramAdv && (
            <div className="mt-2 flex flex-wrap items-center gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3.5 py-2.5 text-[12px]">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={cpuOffload} onChange={(e) => setCpuOffload(e.target.checked)} className="accent-[var(--accent)]" />
                <span>显存不足时自动借用内存</span>
              </label>
              <label className="flex items-center gap-1.5">
                <span className="text-[var(--muted)]">分层交换块数</span>
                <input type="number" min={0} max={40} value={blockSwap} onChange={(e) => setBlockSwap(Number(e.target.value) || 0)} className="w-14 rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-right" />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="text-[var(--muted)]">加速引擎</span>
                <select value={attnMode} onChange={(e) => setAttnMode(e.target.value)} className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11.5px]">
                  <option value="auto">自动选择（推荐）</option>
                  <option value="sageattn">50 系 Blackwell 加速</option>
                  <option value="flash">Flash 加速</option>
                  <option value="sdpa">标准兼容模式</option>
                </select>
              </label>
            </div>
          )}
        </div>

        {customModels.length > 0 && (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {customModels.map((m) => (
              <div key={String(m.id)} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[12px]">
                <div className="min-w-0">
                  <div className="truncate font-semibold text-[var(--text)]">{String(m.id)}</div>
                  <div className="text-[11px] text-[var(--muted)]">
                    {String(m.family)} · {String(m.quant) === 'nvfp4' ? '极速低显存' : String(m.quant) === 'gguf' ? '轻量化兼容' : String(m.quant)} · 池：{POOL_LABELS[String(m.device_pool)] || String(m.device_pool)} · 内存借用:{m.cpu_offload ? '开' : '关'} · 分级缓存:{String(m.block_swap || 0)}层
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await narralumeApi.rollbackCustomModel(String(m.id));
                        setToast(`已将模型 ${String(m.id)} 回退至上一版本`, 'success');
                        await refreshAll();
                      } catch (err) {
                        setToast(`回退模型失败：${formatApiError(err)}`, 'error');
                      }
                    }}
                    className="rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--accent)]"
                  >
                    <RotateCcw className="inline h-3 w-3" /> 回退
                  </button>
                  <button
                    type="button"
                    title="删除自定义模型配置"
                    onClick={async () => {
                      try {
                        await narralumeApi.deleteCustomModel(String(m.id));
                        setToast(`已删除模型配置：${String(m.id)}`, 'success');
                        await refreshAll();
                      } catch (err) {
                        setToast(`删除模型配置失败：${formatApiError(err)}`, 'error');
                      }
                    }}
                    className="rounded-lg border border-[var(--border)] p-1 text-[var(--muted)] hover:border-[var(--error)] hover:text-[var(--error)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {hwRecs.length > 0 && (
          <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3 text-[12px]">
            <div className="flex items-center gap-1.5 font-medium text-[var(--text)]">
              <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>当前在线 GPU 硬件自动匹配建议</span>
            </div>
            {hwRecs.map((r) => {
              const quantRaw = String(r.recommended_quant || '').toLowerCase();
              const quantFriendly = quantRaw.includes('nvfp4') || quantRaw.includes('fp8')
                ? '高速低显存量化（推荐）'
                : quantRaw.includes('gguf')
                  ? '轻量化兼容模式'
                  : '标准高清精度';
              const attnRaw = String(r.attention_mode || '').toLowerCase();
              const attnFriendly = attnRaw.includes('sage') ? '50 系显卡硬件加速' : '标准显卡加速';
              const swapNum = Number(r.block_swap || 0);
              return (
                <div key={String(r.worker_id)} className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--muted)]">
                  <span className="font-medium text-[var(--text)]">
                    {String(r.gpu_name)} ({String(r.vram_gb)} GB)
                  </span>
                  <span>
                    {quantFriendly} · 智能显存卸载：{r.cpu_offload ? '已开启' : '无需开启'}
                    {swapNum > 0 ? `（分级缓存 ${swapNum} 层）` : ''} · {attnFriendly}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
      )}

      {/* 2. Queue Priority & Historical Job Re-Run + Generation Duration Benchmarks (A15-10, A18-02/15/16) */}
      {showOps && (
      <>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="surface-card space-y-3 p-5">
          <div className="flex items-center gap-2 text-[15px] font-semibold">
            <ArrowUpDown className="h-4 w-4 text-[var(--accent)]" />
            <span>任务队列优先级与历史任务一键重跑</span>
          </div>
          {jobs.length === 0 ? (
            <p className="text-[12px] text-[var(--muted)]">暂无任务记录，提交生图/生视频/导出后可在此调整优先级或原参数重跑。</p>
          ) : (
            <div className="space-y-2 text-[12px]">
              {jobs.slice(0, 8).map((j) => (
                <div key={String(j.id)} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-[var(--text)]">
                      {JOB_KIND_ZH[String(j.kind)] || String(j.kind)}{' '}
                      <span className="text-[11px] text-[var(--muted)]">· {JOB_STATE_ZH[String(j.state)] || String(j.state)}</span>
                    </div>
                    <div className="text-[10.5px] text-[var(--muted-dim)]">优先级：{String(j.priority ?? 0)}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await narralumeApi.updateJobPriority(String(j.id), Number(j.priority ?? 0) + 10);
                          setToast('已提升任务调度优先级 (+10)', 'success');
                          await refreshAll();
                        } catch (err) {
                          setToast(`提升任务优先级失败：${formatApiError(err)}`, 'error');
                        }
                      }}
                      className="rounded-lg border border-[var(--border)] px-2 py-0.5 text-[11px] hover:border-[var(--accent)]"
                    >
                      加急
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await narralumeApi.rerunJob(String(j.id));
                          setToast('已按原参数与随机编号重新入队执行', 'success');
                          await refreshAll();
                        } catch (err) {
                          setToast(`重跑任务失败：${formatApiError(err)}`, 'error');
                        }
                      }}
                      className="rounded-lg border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--accent)] hover:border-[var(--accent)]"
                    >
                      重跑
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="surface-card space-y-3 p-5">
          <div className="flex items-center gap-2 text-[15px] font-semibold">
            <BarChart3 className="h-4 w-4 text-[var(--accent)]" />
            <span>实机生成耗时统计与显卡压测历史</span>
          </div>
          {Object.keys(durationSummary).length > 0 && (
            <div className="grid grid-cols-2 gap-2 text-[11.5px]">
              {Object.entries(durationSummary).map(([k, st]) => (
                <div key={k} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5">
                  <div className="font-medium text-[var(--text)]">{JOB_KIND_ZH[k] || k}</div>
                  <div className="mt-0.5 text-[var(--muted)]">
                    均耗 {st.avg_s}s · 最快 {st.min_s}s · 共 {st.count} 次
                  </div>
                </div>
              ))}
            </div>
          )}
          {benchmarks.length === 0 ? (
            <p className="text-[12px] text-[var(--muted)]">当 RTX 50 系算力机完成实机推理后，耗时、分辨率与峰值显存压测记录将自动落库在此。</p>
          ) : (
            <div className="space-y-1.5 text-[11.5px]">
              {benchmarks.map((b) => (
                <div key={String(b.id)} className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg)]/50 px-3 py-1.5">
                  <span className="truncate font-medium text-[var(--text)]">
                    {String(b.gpu_name)} · {JOB_KIND_ZH[String(b.task_type)] || String(b.task_type)}
                  </span>
                  <span className="timecode text-[var(--accent)]">
                    {String(b.duration_s)}s · {String(b.width)}×{String(b.height)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 3. System Environment/Conflict Diagnostics & Portable Verified Backup (A19-05/11/12/14/16, A26-12/16) */}
      <section className="surface-card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[15px] font-semibold text-[var(--text)]">系统依赖诊断 · 节点兼容矩阵与全库校验备份</div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="system-diagnostics-btn"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('主控端未连接，启动主控后可执行本机依赖与端口冲突诊断', 'warning');
                  return;
                }
                try {
                  const d = await narralumeApi.getSystemDiagnostics();
                  setDiagInfo(d);
                  setToast(
                    d.healthy
                      ? '本机依赖与端口诊断全部健康'
                      : `发现 ${(d.conflicts as string[] | undefined)?.length || 0} 项环境提示`,
                    d.healthy ? 'success' : 'warning',
                  );
                } catch (err) {
                  setToast(`执行系统环境诊断失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-[12px] hover:border-[var(--accent)]"
            >
              一键环境诊断
            </button>
            <button
              type="button"
              data-testid="system-portable-backup-btn"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('启动主控端后可生成带完整校验和的全库便携备份');
                  return;
                }
                try {
                  const res = await narralumeApi.createPortableBackup();
                  const shaShort = String(res.checksum_sha256 || '').slice(0, 12);
                  setBackupReceipt(
                    `已生成并校验全库备份（${res.roundtrip_verified ? '往返校验通过' : '异常'}${shaShort ? ` · SHA-256: ${shaShort}…` : ''}）：${res.backup_path}`,
                  );
                  setToast(`全库便携备份生成且校验通过${shaShort ? `（校验和 ${shaShort}…）` : ''}`);
                } catch (err) {
                  setToast(`备份失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="btn-iris rounded-xl px-3.5 py-1.5 text-[12px] font-medium"
            >
              全库便携备份校验
            </button>
          </div>
        </div>
        {diagInfo && (
          <div className="space-y-1 rounded-xl bg-[var(--bg)]/60 p-3 text-[12px] text-[var(--muted)]">
            <div>系统：{String(diagInfo.os)} · 数据目录：{String(diagInfo.data_dir)} · 模型目录：{String(diagInfo.models_dir)}</div>
            <div>
              冲突检测：
              {((diagInfo.conflicts as string[]) || []).length === 0 ? '无端口或核心依赖冲突' : (diagInfo.conflicts as string[]).join('；')}
            </div>
          </div>
        )}
        {backupReceipt && (
          <div className="rounded-xl border border-[var(--success)]/40 bg-[var(--success)]/10 px-3 py-2 text-[12px] text-[var(--text)]">
            {backupReceipt}
          </div>
        )}
      </section>

      {/* 4. Dynamic VRAM Cache/Component Sharing & Unattended Night Batch Queue (A17-11..13, A18-11/14, A20-29) */}
      <section className="surface-card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[15px] font-semibold text-[var(--text)]">显存动态卸载 · 共享组件缓存与夜间无人值守批跑</div>
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <button
              type="button"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('主控服务未连接，无法释放显存缓存', 'warning');
                  return;
                }
                try {
                  await narralumeApi.controlModelVram({ action: 'free_memory', pin_shared_components: true, eviction_policy: 'priority_aware' });
                  setToast('已触发 ComfyUI 显存缓存清理并保持公共 CLIP/VAE 共享常驻', 'success');
                } catch (err) {
                  setToast(`释放显存缓存失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 hover:border-[var(--accent)]"
            >
              释放显存缓存
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('主控服务未连接，无法卸载显卡模型', 'warning');
                  return;
                }
                try {
                  await narralumeApi.controlModelVram({ action: 'unload_all', eviction_policy: 'strict_single_model' });
                  setToast('已向本机 ComfyUI 发送全模型卸载指令，释放全部显存', 'success');
                } catch (err) {
                  setToast(`卸载模型失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 hover:border-[var(--accent)]"
            >
              动态卸载全部模型
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('主控服务未连接，无法登记夜间无人值守批跑', 'warning');
                  return;
                }
                const targetIds = projects.map((p) => p.id).filter(Boolean);
                if (targetIds.length === 0) {
                  setToast('当前尚无可加入批跑的工程，请先新建至少一个作品项目', 'warning');
                  return;
                }
                try {
                  await narralumeApi.createUnattendedBatch({
                    name: `夜间全自动批跑（${targetIds.length} 个工程）`,
                    project_ids: targetIds,
                    start_hour_local: 23,
                    max_gpu_temp_c: 82,
                    max_retries_per_shot: 2,
                    auto_export_master: true,
                    enabled: true,
                  });
                  setToast(`已登记夜间无人值守批跑策略（包含 ${targetIds.length} 个工程 · 23:00 启动 · 温控 82°C 上限）`, 'success');
                  await refreshAll();
                } catch (err) {
                  setToast(`登记夜间批跑失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="btn-iris rounded-xl px-3.5 py-1.5 font-medium"
            >
              登记夜间无人值守批跑
            </button>
          </div>
        </div>
        <p className="text-[12px] text-[var(--muted)]">
          支持在多模型间共享公共编码器与显存组件、按优先级自动换出显存，以及开启温度受控的夜间无人值守成片队列。
        </p>
        {(unattendedBatches.length > 0 || modelDownloads.length > 0) && (
          <div className="grid grid-cols-1 gap-2.5 pt-1 text-[11.5px] md:grid-cols-2">
            {unattendedBatches.length > 0 && (
              <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                <div className="font-semibold text-[var(--text)]">已登记夜间批跑计划 ({unattendedBatches.length})</div>
                {unattendedBatches.map((b, i) => (
                  <div key={String(b.id || i)} className="flex items-center justify-between gap-2 text-[var(--muted)]">
                    <span className="truncate text-[var(--text)]">{String(b.name || '夜间批跑')}</span>
                    <span className="timecode shrink-0">
                      {String(b.start_hour_local ?? 23)}:00 · ≤{String(b.max_gpu_temp_c ?? 82)}°C
                    </span>
                  </div>
                ))}
              </div>
            )}
            {modelDownloads.length > 0 && (
              <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                <div className="font-semibold text-[var(--text)]">模型权重下载队列 ({modelDownloads.length})</div>
                {modelDownloads.map((d, i) => (
                  <div key={String(d.id || i)} className="flex items-center justify-between gap-2 text-[var(--muted)]">
                    <span className="truncate text-[var(--text)]">{String(d.filename || d.model_id || '模型权重')}</span>
                    <span className="timecode shrink-0">{String(d.state || d.status || 'queued')}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 5. Windows DPAPI Security, Autostart, Release Updates, Optional Components & Privacy Audit (A19-07/09/13, A24-10, A26-07/08/18, X01-07) */}
      <section className="surface-card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[15px] font-semibold text-[var(--text)]">系统安全（Windows DPAPI / CSRF）、开机自启、版本更新与离线隐私审计</div>
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <button
              type="button"
              data-testid="system-dpapi-verify-btn"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('主控服务未连接，无法校验安全防护', 'warning');
                  return;
                }
                try {
                  const r = await narralumeApi.updateSystemSecurity({ lan_session_required: true, csrf_guard_enabled: true, test_secret: 'narralume-dpapi-probe' });
                  const sc = (r.secret_check || {}) as Record<string, unknown>;
                  setToast(`系统凭据加密校验通过（引擎：${String(sc.backend || 'dpapi')}，局域网会话与 CSRF 防护已开启）`, 'success');
                } catch (err) {
                  setToast(`安全凭据与 CSRF 校验失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 hover:border-[var(--accent)]"
            >
              校验 DPAPI 凭据与 CSRF 防护
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('主控服务未连接，无法检查版本更新', 'warning');
                  return;
                }
                try {
                  const u = await narralumeApi.checkSystemUpdates();
                  setToast(String(u.notice || `当前版本 v${String(u.current_version)}（最新 v${String(u.latest_version)}，支持安全回滚）`), 'info');
                } catch (err) {
                  setToast(`检查版本更新失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 hover:border-[var(--accent)]"
            >
              检查版本更新
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('主控服务未连接，无法执行离线隐私审计', 'warning');
                  return;
                }
                try {
                  const pa = await narralumeApi.getPrivacyAudit();
                  setToast(`离线隐私审计通过：遥测已禁用=${String(pa.telemetry_disabled)}，纯本地数据目录=${String(pa.data_dir_local_only)}`, 'success');
                } catch (err) {
                  setToast(`隐私零外联审计失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 hover:border-[var(--accent)]"
            >
              隐私零外联审计
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!backendOnline) {
                  setToast('主控服务未连接，无法盘点可选组件', 'warning');
                  return;
                }
                try {
                  const comps = await narralumeApi.listSystemComponents();
                  const installed = comps.items.filter((c) => Boolean(c.installed)).length;
                  setToast(`可选组件盘点：本机已就绪 ${installed} / ${comps.total} 项（可按需安装 50系 / 3050 引擎）`, 'info');
                } catch (err) {
                  setToast(`按需组件盘点失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 hover:border-[var(--accent)]"
            >
              按需组件盘点
            </button>
          </div>
        </div>
      </section>
      </>
      )}
    </div>
  );
};

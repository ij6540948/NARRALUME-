import React, { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, Cpu, HardDriveDownload, Loader2, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { OfflineBundlePlanResponse, QuantValidateResponse } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const BTN = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FIELD = 'h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const plainQuantText = (raw: string) =>
  raw
    .replace(/comfyui/gi, '主力节点图引擎')
    .replace(/nvfp4/gi, '新一代四位高压缩')
    .replace(/gguf/gi, '轻量化通用压缩格式')
    .replace(/lora/gi, '专属模型')
    .replace(/\bjson\b/gi, '结构化数据');

export const QUANT_OPTIONS = [
  { value: 'fp16', label: '标准十六位精度' },
  { value: 'bf16', label: '高动态十六位精度' },
  { value: 'fp8', label: '八位平衡精度' },
  { value: 'int8', label: '八位整数压缩' },
  { value: 'int4', label: '四位整数压缩' },
  { value: 'nvfp4', label: '新一代四位高压缩（新架构）' },
  { value: 'gguf', label: '轻量化通用压缩格式' },
  { value: 'w6a8', label: '混合六位权重精度' },
];
const BACKEND_OPTIONS = [{ value: 'comfyui', label: '主力节点图引擎' }, { value: 'wangp', label: '轻量化第二引擎' }];
const LOADER_BY_PAIR: Record<string, Array<{ value: string; label: string }>> = {
  'fp16:comfyui': [{ value: 'checkpoint_loader_simple', label: '标准模型加载器' }, { value: 'unet_loader_default', label: '默认网络加载器' }],
  'bf16:comfyui': [{ value: 'checkpoint_loader_simple', label: '标准模型加载器' }, { value: 'diffusion_model_loader', label: '扩散模型加载器' }],
  'fp8:comfyui': [{ value: 'unet_loader_fp8', label: '八位缩放加载器' }, { value: 'comfy_fp8_scaled_loader', label: '八位平衡加载器' }],
  'gguf:comfyui': [{ value: 'unet_loader_gguf', label: '轻量通用加载器' }],
  'int8:comfyui': [{ value: 'comfy_int8_loader', label: '八位整数加载器' }],
  'int4:comfyui': [{ value: 'comfy_int4_loader', label: '四位整数加载器' }],
  'nvfp4:comfyui': [{ value: 'comfy_nvfp4_loader', label: '新一代四位加载器' }, { value: 'unet_loader_nvfp4', label: '新架构四位网络加载器' }],
  'w6a8:comfyui': [{ value: 'comfy_w6a8_loader', label: '混合六位加载器' }],
  'fp16:wangp': [{ value: 'wangp_fp16_loader', label: '第二引擎十六位加载器' }],
  'bf16:wangp': [{ value: 'wangp_bf16_loader', label: '第二引擎高动态加载器' }],
  'fp8:wangp': [{ value: 'wangp_fp8_loader', label: '第二引擎八位加载器' }],
  'gguf:wangp': [{ value: 'wangp_gguf_loader', label: '第二引擎轻量加载器' }],
  'int8:wangp': [{ value: 'wangp_int8_loader', label: '第二引擎整数八位加载器' }],
  'int4:wangp': [{ value: 'wangp_int4_loader', label: '第二引擎整数四位加载器' }],
  'nvfp4:wangp': [{ value: 'wangp_nvfp4_loader', label: '第二引擎四位高压缩加载器' }],
  'w6a8:wangp': [{ value: 'wangp_w6a8_loader', label: '第二引擎混合六位加载器' }],
};
const GPU_ARCH_OPTIONS = [
  { value: 'sm_120_blackwell', label: '新一代 50 系显卡架构（16GB+）' },
  { value: 'cuda', label: '主流独显架构（40/30 系）' },
  { value: 'cuda_aux', label: '辅助轻量显卡（8GB）' },
  { value: 'vulkan', label: '通用图形接口显卡' },
  { value: 'cpu_only', label: '仅处理器模式' },
];

/** 模型精度与显卡兼容性预检 + 离线模型分发计划。 */
export const QuantAndOfflineTab: React.FC = () => {
  const { t } = useTranslation();
  const setToast = useStudioStore((s) => s.setToast);
  const [quantFormat, setQuantFormat] = useState('fp8');
  const [backend, setBackend] = useState('comfyui');
  const [loader, setLoader] = useState('unet_loader_fp8');
  const [gpuArch, setGpuArch] = useState('sm_120_blackwell');
  const [vramGb, setVramGb] = useState('16');
  const [quantRes, setQuantRes] = useState<QuantValidateResponse | null>(null);
  const [bundlePlan, setBundlePlan] = useState<OfflineBundlePlanResponse | null>(null);

  const loaders = LOADER_BY_PAIR[`${quantFormat}:${backend}`] ?? [{ value: 'checkpoint_loader_simple', label: '标准模型加载器' }];
  const allLoaders = [...loaders, { value: 'incompatible_loader_test', label: '模拟不匹配加载器（验证拦截）' }];
  const activeLoader = allLoaders.some((x) => x.value === loader) ? loader : loaders[0].value;

  const checkQuant = useMutation({
    mutationFn: () => narralumeApi.validateQuant({ quant_format: quantFormat, backend, loader: activeLoader, gpu_arch: gpuArch, vram_gb: vramGb ? Number(vramGb) : null }),
    onSuccess: (res) => { setQuantRes(res); setToast(res.valid ? t('governance.quantOk', { defaultValue: '精度与显卡兼容预检通过' }) : t('governance.quantBlocked', { defaultValue: '发现硬件或加载器不兼容，已按规则拦截' })); },
    onError: (err: Error) => setToast(err.message),
  });
  const planBundle = useMutation({
    mutationFn: () => narralumeApi.planOfflineModelBundle({}),
    onSuccess: (res) => { setBundlePlan(res); setToast(t('governance.bundlePlanned', { defaultValue: '离线模型分发与校验清单已生成' })); },
    onError: (err: Error) => setToast(err.message),
  });

  return (
    <div className="space-y-4">
      <div className="surface-card space-y-3.5 p-5">
        <h3 className="flex items-center gap-1.5 font-semibold"><Cpu className="h-4 w-4 text-[var(--accent)]" />{t('governance.quantTitle', { defaultValue: '模型精度与显卡兼容性预检' })}</h3>
        <p className="text-[12px] text-[var(--muted)]">{t('governance.quantHint', { defaultValue: '校验精度格式、执行引擎、加载器与显卡显存是否匹配；冲突时直接拦截并给出明确替代建议，绝不偷偷降质。' })}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <StudioSelect ariaLabel="模型精度格式" value={quantFormat} onValueChange={(v) => { setQuantFormat(v); const next = LOADER_BY_PAIR[`${v}:${backend}`]?.[0]?.value; if (next) setLoader(next); }} options={QUANT_OPTIONS} />
          <StudioSelect ariaLabel="执行引擎" value={backend} onValueChange={(v) => { setBackend(v); const next = LOADER_BY_PAIR[`${quantFormat}:${v}`]?.[0]?.value; if (next) setLoader(next); }} options={BACKEND_OPTIONS} />
          <StudioSelect ariaLabel="加载器" value={activeLoader} onValueChange={setLoader} options={allLoaders} />
          <StudioSelect ariaLabel="显卡架构" value={gpuArch} onValueChange={setGpuArch} options={GPU_ARCH_OPTIONS} />
          <input type="number" min={1} max={192} value={vramGb} onChange={(e) => setVramGb(e.target.value)} aria-label="显存大小 GB" placeholder="显存 GB" className={FIELD} />
        </div>
        <button type="button" data-testid="validate-quant-btn" disabled={checkQuant.isPending} onClick={() => checkQuant.mutate()} className={BTN}>
          {checkQuant.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{t('governance.quantRun', { defaultValue: '执行兼容性预检' })}
        </button>
        {quantRes && (
          <div data-testid="validate-quant-result" className={`space-y-1.5 rounded-xl border p-3 text-[12.5px] ${quantRes.valid ? 'border-[var(--success)]/50 bg-[var(--bg)]' : 'border-[var(--warning)]/60 bg-[var(--bg)]'}`}>
            <p className={`flex items-center gap-1.5 font-medium ${quantRes.valid ? 'text-[var(--success)]' : 'text-[var(--warning)]'}`}>
              {quantRes.valid ? <CheckCircle2 className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
              {quantRes.valid ? `兼容通过（最低显存要求 ${quantRes.min_vram_gb} GB）` : '不兼容拦截（严禁静默降质）'}
            </p>
            {quantRes.reasons.map((r, i) => <p key={i} className="text-[var(--text)]">• {plainQuantText(r)}</p>)}
            {quantRes.safe_fallback_suggestions.length > 0 && (
              <p className="text-[12px] text-[var(--muted)]">可选替代方案：{quantRes.safe_fallback_suggestions.map((s) => `${QUANT_OPTIONS.find((q) => q.value === s.quant_format.toLowerCase())?.label ?? s.quant_format}（需 ${s.min_vram_gb} GB 显存）`).join(' / ')}</p>
            )}
          </div>
        )}
      </div>

      <div className="surface-card space-y-3.5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-semibold"><HardDriveDownload className="h-4 w-4 text-[var(--accent)]" />{t('governance.offlineBundleTitle', { defaultValue: '离线模型分发清单与校验计划' })}</h3>
          <button type="button" data-testid="offline-bundle-btn" disabled={planBundle.isPending} onClick={() => planBundle.mutate()} className={BTN}>
            {planBundle.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{t('governance.offlineBundleRun', { defaultValue: '生成离线分发计划' })}
          </button>
        </div>
        {bundlePlan && (
          <div data-testid="offline-bundle-result" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[12px]">
            <p className="text-[var(--text)]">
              清单模型数：{Number(bundlePlan.total_models ?? (Array.isArray(bundlePlan.items) ? bundlePlan.items.length : Array.isArray(bundlePlan.files) ? bundlePlan.files.length : 0))}
              {bundlePlan.verified_hash_count != null ? ` · 已锁定校验 ${Number(bundlePlan.verified_hash_count)} 项` : ''}
              {bundlePlan.pending_hash_count != null ? ` · 待首次播种 ${Number(bundlePlan.pending_hash_count)} 项` : ''}
              {bundlePlan.bundle_sha256 ? ` · 摘要 ${String(bundlePlan.bundle_sha256).slice(0, 12)}` : ''}
            </p>
            {Array.isArray(bundlePlan.verification_steps ?? bundlePlan.steps) && (bundlePlan.verification_steps ?? bundlePlan.steps)!.length > 0 && (
              <ol className="list-decimal space-y-1 pl-5 text-[var(--muted)]">{(bundlePlan.verification_steps ?? bundlePlan.steps)!.map((s, i) => <li key={i}>{plainQuantText(s)}</li>)}</ol>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

/** 发行前全项健康、锁版与脱敏自检面板。 */
export const ReleaseVerifyTab: React.FC = () => {
  const { t } = useTranslation();
  const verify = useQuery({ queryKey: ['release-verify'], queryFn: narralumeApi.getReleaseVerify });
  const d = verify.data;
  return (
    <div data-testid="release-verify-panel" className="surface-card space-y-3.5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-semibold"><ShieldCheck className="h-4 w-4 text-[var(--accent)]" />{t('governance.releaseVerifyTitle', { defaultValue: '发行前全项健康与锁版自检' })}</h3>
        <button type="button" onClick={() => void verify.refetch()} className={BTN}>
          <RefreshCw className={`h-3.5 w-3.5 ${verify.isFetching ? 'animate-spin' : ''}`} />{t('governance.refresh', { defaultValue: '重新检查' })}
        </button>
      </div>
      {verify.error && <p role="alert" className="text-[var(--error)]">{(verify.error as Error).message}</p>}
      {d && (
        <div className="space-y-3 text-[12.5px]">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3.5 py-2.5">
            <span className={d.ok ? 'font-medium text-[var(--success)]' : 'font-medium text-[var(--warning)]'}>{d.ok ? '全项门禁自检通过' : '存在待处理检查项'}</span>
            <span className="metric-num text-[12px] text-[var(--muted)]">清单摘要 {d.manifest_sha256.slice(0, 12)} · 路由 {d.routes_count} 条</span>
          </div>
          <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
            <li className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3"><span className="block text-[11.5px] text-[var(--muted)]">上游与运行时锁版</span><span className={`metric-num mt-0.5 block font-medium ${d.locks.ok ? 'text-[var(--success)]' : 'text-[var(--warning)]'}`}>{d.locks.ok ? `已锁定（${d.locks.vendor_commits_count} 源）` : `${d.locks.issues.length} 项异常`}</span></li>
            <li className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3"><span className="block text-[11.5px] text-[var(--muted)]">前端空按钮扫描</span><span className={`mt-0.5 block font-medium ${d.fake_buttons_disabled_ok ? 'text-[var(--success)]' : 'text-[var(--warning)]'}`}>{d.fake_buttons_disabled_ok ? '零假按钮' : '需核查'}</span></li>
            <li className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3"><span className="block text-[11.5px] text-[var(--muted)]">适配器红线</span><span className={`mt-0.5 block font-medium ${d.adapters_ok ? 'text-[var(--success)]' : 'text-[var(--warning)]'}`}>{d.adapters_ok ? '全部达标' : '存在超限'}</span></li>
            <li className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3"><span className="block text-[11.5px] text-[var(--muted)]">敏感日志脱敏</span><span className={`mt-0.5 block font-medium ${d.sensitive_log_audit.ok ? 'text-[var(--success)]' : 'text-[var(--error)]'}`}>{d.sensitive_log_audit.ok ? '零泄露' : '发现疑似泄露'}</span></li>
          </ul>
          {d.locks.issues.length > 0 && <ul className="list-disc pl-5 text-[12px] text-[var(--warning)]">{d.locks.issues.map((x, i) => <li key={i}>{x}</li>)}</ul>}
        </div>
      )}
    </div>
  );
};

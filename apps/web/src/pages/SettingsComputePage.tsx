import React, { useEffect, useState } from 'react';
import { AlertTriangle, Cpu, Moon, ShieldCheck, Sun } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export const SettingsComputePage: React.FC = () => {
  const { theme, toggleTheme, backendOnline, hardwareNotice } = useStudioStore();
  const [pools, setPools] = useState<Array<Record<string, unknown>>>([]);
  const [models, setModels] = useState<Array<Record<string, unknown>>>([]);

  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi.getClusterPools().then((r) => setPools((r.pools as Array<Record<string, unknown>>) || [])).catch(() => {});
    narralumeApi.listModels().then((r) => setModels(r.items || [])).catch(() => {});
  }, [backendOnline]);

  return (
    <AppShell>
      <div className="mx-auto max-w-[1280px] space-y-6 px-8 py-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold text-[var(--text)]">设置 · 算力与模型管理</h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              所有高级设备、硬件隔离策略、商业模型许可与单订阅配置统一收纳于此，保持创作者主界面零干扰。
            </p>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            <span>当前主题：{theme === 'dark' ? '矿物黑 (#17181B)' : '霜瓷白 (#F2F4F8)'}</span>
          </button>
        </div>

        {/* Honest Hardware Pool Status */}
        <section className="surface-card space-y-4 p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <Cpu className="h-4 w-4 text-[var(--accent)]" />
              <span>本地多机算力池与硬隔离路由（route_guard.py）</span>
            </div>
            <span className="rounded-full bg-[var(--surface-raised)] px-3 py-1 text-[12px] text-[var(--muted)]">
              {hardwareNotice}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {(pools.length > 0
              ? pools.slice(0, 4)
              : [
                  {
                    pool_id: 'video',
                    devices_spec: ['RTX 5080 16GB', 'RTX 5070 Ti 16GB ×4', 'RTX 5060 Ti 16GB'],
                    hold_reason: 'WAITING_DEVICE: 等待 6×16GB RTX 50 系算力机接入（严禁承接 ASR/OCR/代理杂活）',
                  },
                  {
                    pool_id: 'aux_cuda',
                    devices_spec: ['RTX 3050 8GB'],
                    hold_reason: 'WAITING_DEVICE: 专职配音/配乐/ASR/OCR/切镜/降噪，严禁承接任何视频生成',
                  },
                ]
            ).map((pool) => (
              <div key={String(pool.pool_id)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--text)]">设备池：{String(pool.pool_id)}</span>
                  <span className="text-[11.5px] text-[var(--warning)]">
                    {pool.hold_reason ? '等待硬件上线' : '在线就绪'}
                  </span>
                </div>
                <div className="mt-1.5 text-[12px] text-[var(--muted)]">
                  规划硬件：{Array.isArray(pool.devices_spec) ? pool.devices_spec.join(' / ') : ''}
                </div>
                {Boolean(pool.hold_reason) && (
                  <div className="mt-2 text-[12px] text-[var(--muted-dim)]">{String(pool.hold_reason)}</div>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Commercial Model Compliance Catalog */}
        <section className="surface-card space-y-4 p-5">
          <div className="flex items-center gap-2 text-[16px] font-semibold">
            <ShieldCheck className="h-4 w-4 text-[var(--success)]" />
            <span>海外商业发行模型许可清单（美/欧/英/韩合规锁定）</span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {(models.length > 0
              ? models
              : [
                  { id: 'wan-2.2-14b-nvfp4-lightx2v', family: 'Wan 2.2 (Apache-2.0)', default_commercial: true, quantization: 'NVFP4 + LightX2V 4-step + KJNodes SageAttention' },
                  { id: 'ltx-2.3-nvfp4', family: 'LTX-2.3 / 2.5', default_commercial: true, quantization: 'NVFP4 / FP8 (12–14GB 稳锁)' },
                  { id: 'hunyuanvideo-1.5-fp8', family: 'HunyuanVideo 1.5', default_commercial: true, quantization: 'FP8 + Tiling (~8GB VRAM)' },
                  {
                    id: 'minimax-h3-w6a8-optional',
                    family: 'MiniMax H3（可选对照）',
                    default_commercial: false,
                    license_warning: '社区协议明文排除美/欧/英/韩商用，未获单独授权前禁止用于受限区商业发行',
                    quantization: 'W6A8 + FastH3 8-step',
                  },
                ]
            ).map((m) => (
              <div
                key={String(m.id)}
                className={`rounded-xl border p-4 ${
                  m.license_warning
                    ? 'border-[var(--error)]/60 bg-[var(--error)]/8'
                    : 'border-[var(--border-subtle)] bg-[var(--bg)]/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text)]">{String(m.family)}</span>
                  {m.license_warning ? (
                    <span className="flex items-center gap-1 rounded-full bg-[var(--error)]/20 px-2.5 py-0.5 text-[11px] font-medium text-[var(--error)]">
                      <AlertTriangle className="h-3 w-3" />
                      美/欧/英/韩商用受限
                    </span>
                  ) : (
                    <span className="rounded-full bg-[var(--success)]/20 px-2.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
                      商业主力默认
                    </span>
                  )}
                </div>
                <div className="mt-1.5 text-[12px] text-[var(--muted)]">{String(m.quantization || '')}</div>
                {Boolean(m.license_warning) && (
                  <p className="mt-1.5 text-[12px] text-[var(--error)]">{String(m.license_warning)}</p>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  );
};

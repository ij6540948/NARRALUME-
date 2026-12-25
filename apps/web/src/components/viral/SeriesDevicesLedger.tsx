import React from 'react';
import { BookMarked, BookOpen, Cpu, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';

import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { ClusterWorker, SeriesLedgerView, SeriesProductionStatus } from '@/lib/types';
import { PILL } from '@/pages/media/ui';

function poolLabel(pool?: string | null): string {
  if (!pool) return '通用算力节点';
  if (pool === 'video') return '主力出片显卡池';
  if (pool === 'cpu') return '辅助剪辑与处理池';
  return sanitizeVisibleText(pool);
}

export interface SeriesDevicesLedgerProps {
  workers: ClusterWorker[];
  activeDevices: SeriesProductionStatus['active_devices'];
  ledger?: SeriesLedgerView;
  ledgerRevision: number;
  onOpenCommit: () => void;
  onOpenBible: () => void;
}

/** Right column of SeriesLiveMonitor: participating GPUs/aux nodes and dynamic script/ledger summary. */
export const SeriesDevicesLedger: React.FC<SeriesDevicesLedgerProps> = ({
  workers,
  activeDevices,
  ledger,
  ledgerRevision,
  onOpenCommit,
  onOpenBible,
}) => {
  const confirmed = (ledger?.confirmed_state ?? {}) as Record<string, unknown>;
  const staticBible = (ledger?.static_bible ?? {}) as Record<string, unknown>;
  const charStates = (confirmed.character_states ?? {}) as Record<string, unknown>;
  const foreshadowing = Array.isArray(confirmed.foreshadowing) ? confirmed.foreshadowing : [];
  const propOwnership = (confirmed.prop_ownership ?? {}) as Record<string, unknown>;
  const styleLock = (staticBible.style_lock ?? {}) as Record<string, unknown>;
  const glossary = (staticBible.glossary ?? {}) as Record<string, unknown>;

  return (
    <div className="space-y-5">
      <section data-testid="monitor-devices-panel" className="surface-card space-y-3.5 p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
            <Cpu className="h-4 w-4 text-[var(--accent)]" />
            <span>参战显卡与辅助算力机</span>
          </h3>
          <span className="metric-num text-[12px] text-[var(--muted)]">
            在线 {workers.filter((w) => w.health === 'online').length} / {workers.length} 台
          </span>
        </div>

        {workers.length === 0 && activeDevices.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--border)] px-4 py-5 text-center text-[12.5px] text-[var(--muted)]">
            暂无已注册算力机。可前往{' '}
            <Link to="/settings?at=machines" className="text-[var(--accent)] underline underline-offset-2">
              算力设置
            </Link>{' '}
            配对本机或局域网显卡。
          </p>
        ) : (
          <ul className="space-y-2.5">
            {workers.map((w) => {
              const dev = activeDevices.find((d) => d.worker_id === w.id);
              const activeCount = dev?.active_job_ids.length ?? 0;
              const vram = w.vram_bytes > 0 ? `${Math.round(w.vram_bytes / 1024 ** 3)} GB 显存` : '通用处理器';
              return (
                <li key={w.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3.5 py-2.5 text-[12.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-[var(--text)]">{w.gpu_name || w.id}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${w.health === 'online' ? 'bg-[var(--badge-done-bg)] text-[var(--badge-done-fg)]' : 'bg-[var(--surface-raised)] text-[var(--muted)]'}`}>
                      {w.health === 'online' ? '在线' : '离线'}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--muted)]">
                    <span>{poolLabel(w.pool)} / {vram}</span>
                    <span className="metric-num">本剧在跑 {activeCount} 项</span>
                  </div>
                  {w.throttle_reason && (
                    <p className="mt-1 text-[11.5px] text-[var(--warning)]">限流提示：{sanitizeVisibleText(w.throttle_reason)}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section data-testid="monitor-ledger-panel" className="surface-card space-y-3.5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
            <BookMarked className="h-4 w-4 text-[var(--accent)]" />
            <span>全剧设定与剧情连续记录</span>
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" data-testid="series-bible-open-btn" onClick={onOpenBible} className={PILL}>
              <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>全剧设定档案</span>
            </button>
            <button type="button" data-testid="ledger-commit-open-btn" onClick={onOpenCommit} className={PILL}>
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>记录新进展</span>
            </button>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-2.5 text-[12.5px]">
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
            <dt className="text-[11.5px] text-[var(--muted)]">当前确认版本</dt>
            <dd className="metric-num mt-0.5 font-semibold text-[var(--text)]">第 {ledger?.ledger_revision ?? ledgerRevision} 版</dd>
          </div>
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
            <dt className="text-[11.5px] text-[var(--muted)]">待确认草稿</dt>
            <dd className="metric-num mt-0.5 font-semibold text-[var(--text)]">{ledger?.draft_updates?.length ?? 0} 条</dd>
          </div>
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
            <dt className="text-[11.5px] text-[var(--muted)]">角色状态与道具</dt>
            <dd className="metric-num mt-0.5 font-semibold text-[var(--text)]">角色 {Object.keys(charStates).length} / 道具 {Object.keys(propOwnership).length}</dd>
          </div>
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2">
            <dt className="text-[11.5px] text-[var(--muted)]">伏笔 / 术语 / 风格锁</dt>
            <dd className="metric-num mt-0.5 font-semibold text-[var(--text)]">伏笔 {foreshadowing.length} / 术语 {Object.keys(glossary).length} / 风格 {Object.keys(styleLock).length}</dd>
          </div>
        </dl>

        {typeof staticBible.world_rules === 'string' && staticBible.world_rules.trim() && (
          <p className="rounded-xl bg-[var(--bg)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--muted)]">
            全剧世界观设定：{sanitizeVisibleText(staticBible.world_rules)}
          </p>
        )}
      </section>
    </div>
  );
};

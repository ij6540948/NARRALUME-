import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

import { StudioSlider } from '@/components/StudioControls';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { SeriesControlResponse, SeriesProductionStatus } from '@/lib/types';
import { PILL, PRIMARY } from '@/pages/media/ui';

const FIELD =
  'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)] focus:outline-none';

export interface SeriesMonitorDialogsProps {
  busyAction: string;
  episodes: SeriesProductionStatus['episodes'];
  ledgerRevision: number;
  policyOpen: boolean;
  onPolicyOpen: (v: boolean) => void;
  policyPilot: number;
  onPolicyPilot: (n: number) => void;
  policyBudget: number;
  onPolicyBudget: (n: number) => void;
  policyWatermark: number;
  onPolicyWatermark: (n: number) => void;
  policyMaxActive: number;
  onPolicyMaxActive: (n: number) => void;
  onSavePolicy: () => void;
  reconcileOpen: boolean;
  onReconcileOpen: (v: boolean) => void;
  reconcileEpisodes: number[];
  onToggleReconcileEp: (num: number) => void;
  reconcileCost: number;
  onReconcileCost: (n: number) => void;
  reconcileReason: string;
  onReconcileReason: (s: string) => void;
  reconcileResult: SeriesControlResponse | null;
  onSubmitReconcile: (confirmToken?: string) => void;
  ledgerCommitOpen: boolean;
  onLedgerCommitOpen: (v: boolean) => void;
  ledgerEpisode: number;
  onLedgerEpisode: (n: number) => void;
  ledgerAuthor: string;
  onLedgerAuthor: (s: string) => void;
  ledgerEndingNote: string;
  onLedgerEndingNote: (s: string) => void;
  onSubmitLedgerCommit: () => void;
  previewAsset: { title: string; assetId: string } | null;
  onClosePreview: () => void;
}

/** Modal dialogs for live policy edit, T1/T2 cross-episode reconcile, ledger commit, and film preview. */
export const SeriesMonitorDialogs: React.FC<SeriesMonitorDialogsProps> = (p) => (
  <>
    <Dialog.Root open={p.policyOpen} onOpenChange={p.onPolicyOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/60" />
        <Dialog.Content data-testid="series-policy-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[91] w-[min(480px,94vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <header className="flex items-center justify-between">
            <Dialog.Title className="text-[16px] font-semibold">在线调整整剧生产策略</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>
          <div className="space-y-4 text-[13px]">
            <div className="space-y-1.5">
              <div className="flex justify-between"><span className="text-[var(--muted)]">先试拍确认集数</span><span className="metric-num font-semibold">{p.policyPilot === 0 ? '直通' : `第 ${p.policyPilot} 集后确认`}</span></div>
              <StudioSlider ariaLabel="先试拍确认集数" min={0} max={10} step={1} value={p.policyPilot} onValueChange={p.onPolicyPilot} />
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between"><span className="text-[var(--muted)]">整剧生成上限</span><span className="metric-num font-semibold">{p.policyBudget} 份生成</span></div>
              <StudioSlider ariaLabel="整剧生成上限" min={4} max={200} step={2} value={p.policyBudget} onValueChange={p.onPolicyBudget} />
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between"><span className="text-[var(--muted)]">同时排拍镜头上限</span><span className="metric-num font-semibold">{p.policyWatermark} 个同时排队</span></div>
              <StudioSlider ariaLabel="同时排拍镜头上限" min={2} max={32} step={1} value={p.policyWatermark} onValueChange={p.onPolicyWatermark} />
              <p className="text-[12px] text-[var(--muted)]">同时排队的镜头达到上限时自动放慢，避免卡顿。</p>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between"><span className="text-[var(--muted)]">最大并行集数</span><span className="metric-num font-semibold">{p.policyMaxActive === 0 ? '按算力自动调节' : `${p.policyMaxActive} 集`}</span></div>
              <StudioSlider ariaLabel="最大并行集数" min={0} max={12} step={1} value={p.policyMaxActive} onValueChange={p.onPolicyMaxActive} />
            </div>
          </div>
          <footer className="flex justify-end gap-2 pt-2">
            <Dialog.Close className={PILL}>取消</Dialog.Close>
            <button type="button" data-testid="series-policy-save" disabled={p.busyAction === 'update_policy'} onClick={p.onSavePolicy} className={PRIMARY}>
              {p.busyAction === 'update_policy' ? '保存中…' : '应用策略'}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>

    <Dialog.Root open={p.reconcileOpen} onOpenChange={p.onReconcileOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/60" />
        <Dialog.Content data-testid="series-reconcile-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[91] w-[min(540px,94vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <header className="flex items-center justify-between">
            <Dialog.Title className="text-[16px] font-semibold">改设定同步重拍影响检查</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>
          <div className="space-y-3.5 text-[13px]">
            <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
              常规改动无冲突时自动生效；涉及已锁定镜头或将超出预算上限时，会弹出确认后再重拍。
            </p>
            {p.episodes.length > 0 && (
              <div className="space-y-1.5">
                <span className="block text-[12px] text-[var(--muted)]">指定检查分集（不选默认整剧）</span>
                <div className="flex flex-wrap gap-1.5">
                  {p.episodes.map((ep) => (
                    <button key={ep.project_id} type="button" aria-pressed={p.reconcileEpisodes.includes(ep.episode_number)} onClick={() => p.onToggleReconcileEp(ep.episode_number)} className={PILL}>
                      第 {ep.episode_number} 集
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label className="block space-y-1">
              <span className="text-[12px] text-[var(--muted)]">预计新增重拍量（用于核对预算上限）</span>
              <input type="number" min={0} value={p.reconcileCost} onChange={(e) => p.onReconcileCost(Math.max(0, Number(e.target.value) || 0))} className={FIELD} />
            </label>
            <label className="block space-y-1">
              <span className="text-[12px] text-[var(--muted)]">变更说明</span>
              <input value={p.reconcileReason} onChange={(e) => p.onReconcileReason(e.target.value)} placeholder="例如：第 2 集起主角换装并更新台词称呼" className={FIELD} />
            </label>
            {p.reconcileResult && (
              <div data-testid="reconcile-result-box" className={`space-y-1.5 rounded-xl border p-3.5 text-[12.5px] ${p.reconcileResult.requires_confirmation ? 'border-[var(--warning)] bg-[var(--warning-soft)]' : 'border-[var(--success)] bg-[var(--success-soft)]'}`}>
                <p className="font-semibold text-[var(--text)]">
                  {p.reconcileResult.requires_confirmation ? '命中高风险保护（需你确认）' : p.reconcileResult.tier === 'T2_CONFIRMED_EXECUTED' ? '已确认并执行同步重拍' : '无冲突，已自动完成同步更新'}
                </p>
                {p.reconcileResult.message && <p className="text-[var(--text)]">{sanitizeVisibleText(p.reconcileResult.message)}</p>}
                {(p.reconcileResult.locked_shot_ids?.length ?? 0) > 0 && <p className="text-[var(--muted)]">涉及已锁定镜头：{p.reconcileResult.locked_shot_ids!.length} 个</p>}
                {p.reconcileResult.budget_exceeded && <p className="text-[var(--warning)]">预计超出剧集预算上限。</p>}
              </div>
            )}
          </div>
          <footer className="flex justify-end gap-2 pt-2">
            <Dialog.Close className={PILL}>关闭</Dialog.Close>
            {p.reconcileResult?.requires_confirmation ? (
              <button type="button" data-testid="reconcile-force-confirm" disabled={p.busyAction === 'reconcile_change'} onClick={() => p.onSubmitReconcile(`confirm-${Date.now()}`)} className="rounded-full bg-[var(--warning)] px-5 py-2 text-[13px] font-medium text-[var(--on-accent)] hover:opacity-90 disabled:opacity-50">
                确认影响并执行
              </button>
            ) : (
              <button type="button" data-testid="reconcile-submit" disabled={p.busyAction === 'reconcile_change'} onClick={() => p.onSubmitReconcile()} className={PRIMARY}>
                {p.busyAction === 'reconcile_change' ? '检查中…' : '执行影响核查'}
              </button>
            )}
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>

    <Dialog.Root open={p.ledgerCommitOpen} onOpenChange={p.onLedgerCommitOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/60" />
        <Dialog.Content data-testid="ledger-commit-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[91] w-[min(460px,94vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <header className="flex items-center justify-between">
            <Dialog.Title className="text-[16px] font-semibold">记录本集剧情连续进展</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>
          <div className="space-y-3 text-[13px]">
            <p className="text-[12.5px] text-[var(--muted)]">当前确认版本：第 {p.ledgerRevision} 版。保存后下一集会自动接着这里的剧情拍。</p>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1"><span className="text-[12px] text-[var(--muted)]">对应集数</span><input type="number" min={1} value={p.ledgerEpisode} onChange={(e) => p.onLedgerEpisode(Math.max(1, Number(e.target.value) || 1))} className={FIELD} /></label>
              <label className="space-y-1"><span className="text-[12px] text-[var(--muted)]">登记人</span><input value={p.ledgerAuthor} onChange={(e) => p.onLedgerAuthor(e.target.value)} className={FIELD} /></label>
            </div>
            <label className="block space-y-1">
              <span className="text-[12px] text-[var(--muted)]">本集结尾状态与连续性摘要</span>
              <textarea rows={3} value={p.ledgerEndingNote} onChange={(e) => p.onLedgerEndingNote(e.target.value)} placeholder="例如：主角在码头识破密信真伪，怀表交由女二保管。" className={FIELD} />
            </label>
          </div>
          <footer className="flex justify-end gap-2 pt-2">
            <Dialog.Close className={PILL}>取消</Dialog.Close>
            <button type="button" data-testid="ledger-commit-submit" disabled={p.busyAction === 'ledger_commit' || !p.ledgerEndingNote.trim()} onClick={p.onSubmitLedgerCommit} className={PRIMARY}>
              {p.busyAction === 'ledger_commit' ? '提交中…' : '确认写入新版本'}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>

    <Dialog.Root open={Boolean(p.previewAsset)} onOpenChange={(open) => !open && p.onClosePreview()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[95] bg-black/75" />
        <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[96] w-[min(860px,94vw)] -translate-x-1/2 -translate-y-1/2 space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)] shadow-2xl">
          <header className="flex items-center justify-between gap-3">
            <Dialog.Title className="truncate text-[15px] font-semibold">{p.previewAsset?.title}</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>
          {p.previewAsset && <video controls autoPlay playsInline src={`/api/v1/assets/${p.previewAsset.assetId}/content`} className="aspect-video w-full rounded-xl bg-black" />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>
);

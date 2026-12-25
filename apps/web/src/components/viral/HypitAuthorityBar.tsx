import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, FileCode2, GitFork, Layers, Loader2, Sparkles, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { HypitAuthorityStatus, HypitSvmlBundle } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY } from '@/pages/media/ui';

function resolveAuthorityKind(status?: HypitAuthorityStatus): 'native' | 'derived' | 'openreel' | 'standard' {
  const raw = String(status?.authority || status?.editing_authority || '').toLowerCase();
  if (status?.is_hypit_native || raw === 'hypit' || raw === 'native' || raw === 'script') return 'native';
  if (status?.is_derived || raw === 'derived_openreel' || raw === 'derived' || Boolean(status?.source_project_id)) return 'derived';
  if (raw === 'openreel') return 'openreel';
  return 'standard';
}

function formatNativeScript(bundle: HypitSvmlBundle | null): string {
  if (!bundle) return '';
  if (bundle.files && Object.keys(bundle.files).length > 0) {
    return Object.entries(bundle.files)
      .map(([name, body]) => `【${sanitizeVisibleText(name)}】\n${sanitizeVisibleText(body)}`)
      .join('\n\n');
  }
  const direct = bundle.content ?? bundle.script ?? bundle.source ?? (typeof bundle.svml === 'string' ? bundle.svml : '');
  if (direct) return sanitizeVisibleText(direct);
  if (bundle.svml && typeof bundle.svml === 'object') {
    return sanitizeVisibleText(JSON.stringify(bundle.svml, null, 2));
  }
  if (Array.isArray(bundle.shots) && bundle.shots.length > 0) {
    return bundle.shots
      .map((sh, i) => `镜头 ${i + 1}：${sanitizeVisibleText(String(sh.title ?? sh.shot_id ?? ''))}`)
      .join('\n');
  }
  return '当前工程尚未生成原生脚本正文，可先点击「只读预览镜头」同步镜头清单。';
}

export interface HypitAuthorityBarProps {
  projectId: string;
  projectTitle?: string;
}

/** Non-destructive authority indicator and copy-on-write OpenReel fork toolbar. */
export const HypitAuthorityBar: React.FC<HypitAuthorityBarProps> = ({ projectId, projectTitle }) => {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { backendOnline, bootstrap, setToast } = useStudioStore();

  const authQuery = useQuery({
    queryKey: ['hypit-authority', projectId],
    queryFn: () => narralumeApi.getHypitAuthority(projectId),
    enabled: backendOnline && Boolean(projectId),
    retry: false,
  });

  const [busy, setBusy] = useState<'materialize' | 'svml' | 'fork' | ''>('');
  const [scriptOpen, setScriptOpen] = useState(false);
  const [scriptBundle, setScriptBundle] = useState<HypitSvmlBundle | null>(null);
  const [forkOpen, setForkOpen] = useState(false);
  const [forkTitle, setForkTitle] = useState('');

  const status = authQuery.data;
  const kind = resolveAuthorityKind(status);
  const badgeLabel =
    kind === 'native'
      ? '原生脚本工程'
      : kind === 'derived'
        ? '派生时间线工程'
        : kind === 'openreel'
          ? '专业时间线工程'
          : '标准时间线';
  const badgeTone =
    kind === 'native'
      ? 'bg-[var(--badge-active-bg)] text-[var(--badge-active-fg)]'
      : kind === 'derived' || kind === 'openreel'
        ? 'bg-[var(--badge-done-bg)] text-[var(--badge-done-fg)]'
        : 'bg-[var(--surface-raised)] text-[var(--muted)]';

  const canMaterialize = kind === 'native';
  const canViewScript = Boolean(status?.svml_available);
  const canFork = status?.can_fork_openreel ?? (kind === 'native');

  const sharedCount = status?.shared_shot_count ?? status?.shared_shots?.length ?? 0;
  const hasMotion = Boolean(status?.has_native_motion || status?.effects_summary?.motion);
  const hasCaptions = Boolean(status?.has_native_captions || status?.effects_summary?.captions);

  const handleMaterialize = async () => {
    setBusy('materialize');
    try {
      const res = await narralumeApi.materializeHypit(projectId, {
        plan_id: status?.plan_id ?? undefined,
        variant_id: status?.variant_id ?? undefined,
        read_only: true,
      });
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['hypit-authority', projectId] }),
        cache.invalidateQueries({ queryKey: ['reference-compare', projectId] }),
      ]);
      toast(res.message ? sanitizeVisibleText(res.message) : `已只读物化 ${res.shots_count ?? 0} 个镜头用于预览，原脚本未改动`);
    } catch (err) {
      setToast(sanitizeVisibleText(err instanceof Error ? err.message : '只读预览镜头未能生成'));
    } finally {
      setBusy('');
    }
  };

  const handleViewScript = async () => {
    setBusy('svml');
    try {
      const bundle = await narralumeApi.getHypitSvml(projectId);
      setScriptBundle(bundle);
      setScriptOpen(true);
    } catch (err) {
      setToast(sanitizeVisibleText(err instanceof Error ? err.message : '读取原生脚本失败'));
    } finally {
      setBusy('');
    }
  };

  const handleFork = async () => {
    setBusy('fork');
    try {
      const res = await narralumeApi.forkHypitOpenreel(projectId, {
        ...(forkTitle.trim() ? { title: forkTitle.trim() } : {}),
      });
      const derivedId = res.derived_project_id || res.project_id;
      await bootstrap();
      setForkOpen(false);
      setForkTitle('');
      toast('已写时复制派生独立时间线，原脚本与共享镜头完整保留');
      if (derivedId) navigate(`/projects/${derivedId}/manual`);
    } catch (err) {
      setToast(sanitizeVisibleText(err instanceof Error ? err.message : '派生独立时间线失败'));
    } finally {
      setBusy('');
    }
  };

  return (
    <section data-testid="hypit-authority-bar" className="surface-card flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
      <div className="flex flex-wrap items-center gap-2.5 text-[12.5px]">
        <Layers className="h-4 w-4 text-[var(--accent)]" />
        <span data-testid="hypit-authority-badge" className={`rounded-full px-3 py-0.5 text-[12px] font-medium ${badgeTone}`}>
          {badgeLabel}
        </span>
        <span className="metric-num text-[var(--muted)]">共享镜头 {sharedCount} 个</span>
        {(hasMotion || hasCaptions) && (
          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11.5px] text-[var(--accent)]">
            <Sparkles className="h-3 w-3" />
            <span>{[hasMotion ? '原生动效' : '', hasCaptions ? '原生动态字幕' : ''].filter(Boolean).join(' / ')}</span>
          </span>
        )}
        {status?.warning && <span className="text-[var(--warning)]">{sanitizeVisibleText(status.warning)}</span>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="hypit-materialize-btn"
          disabled={Boolean(busy) || !canMaterialize}
          title={!canMaterialize ? '仅原生脚本工程支持只读物化预览' : undefined}
          onClick={() => void handleMaterialize()}
          className={PILL}
        >
          {busy === 'materialize' ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Eye className="h-3.5 w-3.5" />}
          <span>只读预览镜头</span>
        </button>
        <button
          type="button"
          data-testid="hypit-svml-btn"
          disabled={Boolean(busy) || !canViewScript}
          title={!canViewScript ? '当前工程暂无可查看的原生脚本' : undefined}
          onClick={() => void handleViewScript()}
          className={PILL}
        >
          {busy === 'svml' ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <FileCode2 className="h-3.5 w-3.5" />}
          <span>查看原生脚本</span>
        </button>
        <button
          type="button"
          data-testid="hypit-fork-btn"
          disabled={Boolean(busy) || !canFork}
          title={!canFork ? '仅原生脚本工程支持写时复制派生独立时间线' : undefined}
          onClick={() => (setForkTitle(projectTitle ? `${projectTitle}（独立精剪）` : ''), setForkOpen(true))}
          className={PRIMARY}
        >
          <GitFork className="h-3.5 w-3.5" />
          <span>派生独立时间线编辑</span>
        </button>
      </div>

      <Dialog.Root open={scriptOpen} onOpenChange={setScriptOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/65" />
          <Dialog.Content data-testid="hypit-script-modal" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[91] flex max-h-[82vh] w-[min(760px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
            <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
              <Dialog.Title className="text-[15.5px] font-semibold">只读原生脚本视图</Dialog.Title>
              <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
            </header>
            <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-[var(--bg)] p-5 text-[12.5px] leading-relaxed text-[var(--text)]">
              {formatNativeScript(scriptBundle)}
            </pre>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={forkOpen} onOpenChange={setForkOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/65" />
          <Dialog.Content data-testid="hypit-fork-modal" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[91] w-[min(480px,94vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] shadow-[var(--shadow-elevated)]">
            <header className="flex items-center justify-between">
              <Dialog.Title className="text-[16px] font-semibold">派生独立时间线编辑</Dialog.Title>
              <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
            </header>
            <p className="text-[13px] leading-relaxed text-[var(--muted)]">
              将采用写时复制创建全新的独立时间线工程并打开专业剪辑台。原工程的原生脚本、共享镜头与其他批量版本均保持完整不变。
            </p>
            <label className="block space-y-1.5 text-[12.5px]">
              <span className="text-[var(--muted)]">派生工程名称（可选）</span>
              <input data-testid="hypit-fork-title-input" value={forkTitle} onChange={(e) => setForkTitle(e.target.value)} placeholder="留空自动命名" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13.5px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none" />
            </label>
            <footer className="flex justify-end gap-2 pt-1">
              <Dialog.Close className={PILL}>取消</Dialog.Close>
              <button type="button" data-testid="hypit-fork-confirm" disabled={busy === 'fork'} onClick={() => void handleFork()} className={PRIMARY}>
                {busy === 'fork' ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <GitFork className="h-4 w-4" />}
                <span>{busy === 'fork' ? '正在派生…' : '确认派生并进入剪辑'}</span>
              </button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlobeLock, Loader2, ShieldCheck, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { EgressConsentState } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const BTN = 'inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';

const consentSyncKey = (projectId: string, d: EgressConsentState): string =>
  `${projectId}|${d.updated_at ?? ''}|${d.allow_external}|${d.mode}|${(d.approved_providers ?? []).join(',')}|${(d.approved_asset_ids ?? []).join(',')}|${d.reason ?? ''}`;

/** 项目级外部数据出境授权卡片：默认严格仅本机处理，支持按项目授权范围与素材持久化。 */
export const EgressConsentCard: React.FC<{ projectId: string; projectTitle?: string }> = ({ projectId, projectTitle }) => {
  const { t } = useTranslation();
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const consentQuery = useQuery({ queryKey: ['egress-consent', projectId], queryFn: () => narralumeApi.getEgressConsent(projectId), enabled: Boolean(projectId) });
  const providersQuery = useQuery({ queryKey: ['v3-providers'], queryFn: narralumeApi.listProviders });
  const assetsQuery = useQuery({ queryKey: ['assets', projectId], queryFn: () => narralumeApi.listAssets(projectId), enabled: Boolean(projectId) });

  const [mode, setMode] = useState<EgressConsentState['mode']>('local_only');
  const [approvedProviders, setApprovedProviders] = useState<string[]>([]);
  const [approvedAssetIds, setApprovedAssetIds] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const lastProjectRef = useRef(projectId);
  const syncedKeyRef = useRef('');
  const dirtyRef = useRef(false);

  const applyServerState = (d: EgressConsentState) => {
    setMode(d.allow_external ? d.mode : 'local_only');
    setApprovedProviders(d.approved_providers ?? []);
    setApprovedAssetIds(d.approved_asset_ids ?? []);
    setReason(d.reason ?? '');
  };

  useEffect(() => {
    if (lastProjectRef.current !== projectId) {
      lastProjectRef.current = projectId;
      syncedKeyRef.current = '';
      dirtyRef.current = false;
    }
    const d = consentQuery.data;
    if (!d) return;
    const key = consentSyncKey(projectId, d);
    if (syncedKeyRef.current === key) return;
    syncedKeyRef.current = key;
    if (dirtyRef.current) return;
    applyServerState(d);
  }, [projectId, consentQuery.data]);

  const save = useMutation({
    mutationFn: () =>
      narralumeApi.updateEgressConsent(projectId, {
        allow_external: mode !== 'local_only',
        mode,
        approved_providers: mode === 'local_only' ? [] : approvedProviders,
        approved_asset_ids: mode === 'full_media' ? approvedAssetIds : [],
        reason: reason.trim(),
      }),
    onSuccess: (next) => {
      dirtyRef.current = false;
      syncedKeyRef.current = consentSyncKey(projectId, next);
      applyServerState(next);
      cache.setQueryData(['egress-consent', projectId], next);
      setToast(next.allow_external ? t('egress.savedExternal', { defaultValue: '已保存该项目外发数据授权' }) : t('egress.savedLocal', { defaultValue: '已锁定为严格仅本机处理' }));
    },
    onError: (err: Error) => setToast(err.message),
  });

  const clients = providersQuery.data?.clients ?? [];
  const assets = assetsQuery.data?.items ?? [];
  const toggleItem = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <div data-testid="egress-consent-card" className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] text-[var(--text)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium">
          <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
          {projectTitle ? t('egress.projectTitle', { title: projectTitle, defaultValue: '《{{title}}》外发数据授权' }) : t('egress.title', { defaultValue: '项目外发数据授权' })}
        </span>
        <span className={mode === 'local_only' ? 'text-[12px] text-[var(--success)]' : 'text-[12px] text-[var(--warning)]'}>
          {mode === 'local_only' ? t('egress.badgeLocal', { defaultValue: '默认严格：仅本机处理' }) : mode === 'text_and_keyframes' ? t('egress.badgeTextFrames', { defaultValue: '已授权：仅文字与关键帧' }) : t('egress.badgeFullMedia', { defaultValue: '已授权：指定素材可外发' })}
        </span>
      </div>
      {consentQuery.error && <p role="alert" className="text-[12.5px] text-[var(--error)]">{(consentQuery.error as Error).message}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12.5px] text-[var(--muted)]">{t('egress.modeLabel', { defaultValue: '数据处理范围' })}</span>
        <StudioSelect
          testId="egress-mode-select"
          ariaLabel={t('egress.modeLabel', { defaultValue: '数据处理范围' })}
          value={mode}
          onValueChange={(v) => {
            dirtyRef.current = true;
            setMode(v as EgressConsentState['mode']);
          }}
          options={[
            { value: 'local_only', label: t('egress.modeLocal', { defaultValue: '仅本机处理（严禁外发）' }) },
            { value: 'text_and_keyframes', label: t('egress.modeTextFrames', { defaultValue: '仅允许文字与关键帧' }) },
            { value: 'full_media', label: t('egress.modeFullMedia', { defaultValue: '仅允许下方勾选的指定素材' }) },
          ]}
        />
      </div>
      {mode !== 'local_only' && (
        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
          <p className="text-[12px] text-[var(--muted)]">{t('egress.pickProviders', { defaultValue: '勾选允许接收数据的已登记服务商（必选）' })}</p>
          <div className="flex flex-wrap gap-2">
            {(clients.length ? clients.map((c) => ({ id: c.id, name: c.name })) : [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'gemini', name: 'Gemini' }]).map((p) => (
              <label key={p.id} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-[12px]">
                <input
                  type="checkbox"
                  checked={approvedProviders.includes(p.id)}
                  onChange={() => {
                    dirtyRef.current = true;
                    setApprovedProviders((prev) => toggleItem(prev, p.id));
                  }}
                  className="accent-[var(--accent)]"
                />
                {p.name}
              </label>
            ))}
          </div>
          {mode === 'full_media' && (
            <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
              <p className="text-[12px] text-[var(--muted)]">{t('egress.pickAssets', { count: approvedAssetIds.length, defaultValue: '勾选允许外发的指定素材（已选 {{count}} 项）' })}</p>
              <ul className="max-h-[140px] space-y-1 overflow-y-auto">
                {assets.slice(0, 50).map((a) => (
                  <li key={a.id}>
                    <label className="flex items-center gap-2 rounded-lg px-2 py-1 text-[12px] hover:bg-[var(--surface-hover)]">
                      <input
                        type="checkbox"
                        checked={approvedAssetIds.includes(a.id)}
                        onChange={() => {
                          dirtyRef.current = true;
                          setApprovedAssetIds((prev) => toggleItem(prev, a.id));
                        }}
                        className="accent-[var(--accent)]"
                      />
                      <span className="truncate">{a.original_name}</span>
                    </label>
                  </li>
                ))}
                {assets.length === 0 && <li className="text-[12px] text-[var(--muted)]">{t('egress.noAssets', { defaultValue: '该项目暂无可选素材，请先上传或关联素材。' })}</li>}
              </ul>
            </div>
          )}
        </div>
      )}
      <input
        value={reason}
        onChange={(e) => {
          dirtyRef.current = true;
          setReason(e.target.value);
        }}
        aria-label={t('egress.reasonLabel', { defaultValue: '授权备注' })}
        placeholder={t('egress.reasonPlaceholder', { defaultValue: '授权说明或审计备注（可选）' })}
        className={FIELD}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] text-[var(--muted)]">{consentQuery.data?.updated_at ? `上次更新：${new Date(consentQuery.data.updated_at).toLocaleString('zh-CN')}` : t('egress.auditHint', { defaultValue: '所有变更均记入脱敏审计台账' })}</span>
        <button type="button" data-testid="egress-save-btn" disabled={save.isPending} onClick={() => save.mutate()} className={BTN}>
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t('egress.saveBtn', { defaultValue: '保存外发授权' })}
        </button>
      </div>
    </div>
  );
};

/** 创作顶栏弹窗入口：随时查看或收紧当前项目的外发数据授权。 */
export const EgressConsentButton: React.FC<{ projectId: string; projectTitle: string }> = ({ projectId, projectTitle }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" data-testid="topbar-egress-btn" title={t('egress.topbarTitle', { defaultValue: '外发数据授权' })} aria-label={t('egress.topbarTitle', { defaultValue: '外发数据授权' })} className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]">
          <GlobeLock className="h-4 w-4" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content data-testid="egress-consent-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 w-[min(560px,94vw)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-5 text-[var(--text)] shadow-2xl">
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="text-[16px] font-semibold">{t('egress.dialogTitle', { defaultValue: '外发数据授权设置' })}</Dialog.Title>
            <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <EgressConsentCard projectId={projectId} projectTitle={projectTitle} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

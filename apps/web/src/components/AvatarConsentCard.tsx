import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, FileCheck2, ImagePlus, Loader2, ShieldAlert, ShieldCheck, Upload, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type AvatarSubjectType } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const PILL = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';

export interface AvatarConsentCardProps {
  castId: string;
  castName?: string;
  sampleCandidates?: string[];
  compact?: boolean;
}

/** Digital avatar authorization & human sample review card (A09-11). */
export const AvatarConsentCard: React.FC<AvatarConsentCardProps> = ({ castId, castName, sampleCandidates = [], compact = false }) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { setToast } = useStudioStore();
  const proofRef = useRef<HTMLInputElement>(null);
  const sampleRef = useRef<HTMLInputElement>(null);

  const consentQuery = useQuery({ queryKey: ['avatar-consent', castId], queryFn: () => narralumeApi.getAvatarConsent(castId), enabled: Boolean(castId) });
  const assetsQuery = useQuery({ queryKey: ['assets', 'avatar-consent'], queryFn: () => narralumeApi.listAssets(), staleTime: 20_000 });

  const [authorized, setAuthorized] = useState(false);
  const [subjectType, setSubjectType] = useState<AvatarSubjectType>('self');
  const [proofAssetId, setProofAssetId] = useState<string | null>(null);
  const [sampleIds, setSampleIds] = useState<string[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [notes, setNotes] = useState('');
  const [uploading, setUploading] = useState<'proof' | 'sample' | null>(null);

  useEffect(() => {
    const rec = consentQuery.data;
    if (!rec) return;
    setAuthorized(Boolean(rec.authorized));
    setSubjectType(rec.subject_type === 'licensed_talent' ? 'licensed_talent' : 'self');
    setProofAssetId(rec.consent_proof_asset_id ?? null);
    setSampleIds(Array.isArray(rec.sample_asset_ids) ? rec.sample_asset_ids : []);
    setReviewed(Boolean(rec.reviewed_by_human));
    setNotes(rec.notes ?? '');
  }, [consentQuery.data, castId]);

  const saveMutation = useMutation({
    mutationFn: () => narralumeApi.updateAvatarConsent(castId, {
      authorized, subject_type: subjectType, consent_proof_asset_id: proofAssetId,
      sample_asset_ids: sampleIds, reviewed_by_human: reviewed, notes: notes.trim(),
    }),
    onSuccess: (saved) => {
      cache.setQueryData(['avatar-consent', castId], saved);
      setToast(saved.authorized ? t('avatarConsent.savedAuthorized', { defaultValue: '已保存并启用数字分身出镜授权' }) : t('avatarConsent.savedDraft', { defaultValue: '数字分身授权草稿已保存' }));
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const handleUpload = async (kind: 'proof' | 'sample', files: FileList | null) => {
    if (!files?.length) return;
    setUploading(kind);
    try {
      const ids: string[] = [];
      for (const f of Array.from(files)) {
        const added = await narralumeApi.uploadAssetFile(f);
        if (added?.id) ids.push(added.id);
      }
      if (kind === 'proof' && ids[0]) setProofAssetId(ids[0]);
      if (kind === 'sample') setSampleIds((prev) => Array.from(new Set([...prev, ...ids])));
      await cache.invalidateQueries({ queryKey: ['assets', 'avatar-consent'] });
      setToast(kind === 'proof' ? t('avatarConsent.proofUploaded', { defaultValue: '授权证明文件已上传' }) : t('avatarConsent.sampleUploaded', { count: ids.length, defaultValue: '已上传 {{count}} 份审看样片' }));
    } catch (err) {
      setToast(sanitizeVisibleText((err as Error).message));
    } finally {
      setUploading(null);
    }
  };

  const toggleSample = (aid: string) => setSampleIds((prev) => (prev.includes(aid) ? prev.filter((x) => x !== aid) : [...prev, aid]));
  const allAssets = assetsQuery.data?.items ?? [];
  const proofAsset = allAssets.find((a) => a.id === proofAssetId);
  const missing = [!proofAssetId && '授权证明素材', sampleIds.length === 0 && '至少 1 份审看样片', !reviewed && '人工审看确认'].filter(Boolean) as string[];

  return (
    <section data-testid="avatar-consent-card" className={compact ? 'space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[12.5px]' : 'space-y-3 border-t border-[var(--border-subtle)] pt-5 text-[12.5px]'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {authorized ? <ShieldCheck className="h-4 w-4 text-[var(--success)]" aria-hidden="true" /> : <ShieldAlert className="h-4 w-4 text-[var(--warning)]" aria-hidden="true" />}
          <h3 className="text-[14.5px] font-semibold text-[var(--text)]">{t('avatarConsent.title', { defaultValue: '数字分身授权与样片审查' })}{castName ? `（${castName}）` : ''}</h3>
        </div>
        <span data-testid="avatar-consent-status" className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium ${authorized ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>
          {authorized ? '已授权并经人工审看' : '未启用分身授权'}
        </span>
      </div>

      <p className="leading-relaxed text-[var(--muted)]">{t('avatarConsent.desc', { defaultValue: '仅限本人或已签书面授权的合作演员出镜；启用前必须补齐证明、样片与人工审看确认。' })}</p>
      {consentQuery.error && <p role="alert" className="text-[var(--error)]">{sanitizeVisibleText((consentQuery.error as Error).message)}</p>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[var(--muted)]">{t('avatarConsent.subjectType', { defaultValue: '出镜主体类别' })}</span>
        <StudioSelect ariaLabel="出镜主体类别" testId="avatar-subject-select" value={subjectType} onValueChange={(v) => setSubjectType(v as AvatarSubjectType)} options={[{ value: 'self', label: '创作者本人出镜' }, { value: 'licensed_talent', label: '已签授权合作演员' }]} className="min-w-[168px]" />
      </div>

      <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-[var(--text)]">{t('avatarConsent.proofLabel', { defaultValue: '1. 授权证明素材' })}</span>
          <button type="button" data-testid="avatar-upload-proof-btn" disabled={uploading === 'proof'} onClick={() => proofRef.current?.click()} className={PILL}>
            {uploading === 'proof' ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Upload className="h-3.5 w-3.5" />}
            <span>{proofAssetId ? '更换证明' : '上传授权证明'}</span>
          </button>
          <input ref={proofRef} type="file" hidden accept="image/*,.pdf" onChange={(e) => { void handleUpload('proof', e.target.files); e.target.value = ''; }} />
        </div>
        {allAssets.length > 0 && (
          <StudioSelect ariaLabel="关联已有素材作为授权证明" testId="avatar-proof-asset-select" value={proofAssetId ?? '__none__'} onValueChange={(v) => setProofAssetId(v === '__none__' ? null : v)} options={[{ value: '__none__', label: '从素材库关联已有证明（可选）' }, ...allAssets.slice(0, 40).map((a) => ({ value: a.id, label: a.original_name || `素材 ${a.id.slice(0, 8)}` }))]} className="w-full" />
        )}
        {proofAssetId ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 text-[var(--text)]"><FileCheck2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" aria-hidden="true" /><span className="truncate">{proofAsset?.original_name || `已绑定证明 ${proofAssetId.slice(0, 8)}`}</span></span>
            <button type="button" aria-label="移除授权证明" onClick={() => setProofAssetId(null)} className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--error)]"><X className="h-3 w-3" /></button>
          </div>
        ) : <p className="text-[11.5px] text-[var(--muted)]">尚未上传本人身份或演员出镜授权书。</p>}
      </div>

      <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-[var(--text)]">{t('avatarConsent.samplesLabel', { count: sampleIds.length, defaultValue: '2. 可审查分身样片（已选 {{count}} 份）' })}</span>
          <button type="button" data-testid="avatar-upload-sample-btn" disabled={uploading === 'sample'} onClick={() => sampleRef.current?.click()} className={PILL}>
            {uploading === 'sample' ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <ImagePlus className="h-3.5 w-3.5" />}<span>上传样片</span>
          </button>
          <input ref={sampleRef} type="file" hidden multiple accept="image/*,video/*" onChange={(e) => { void handleUpload('sample', e.target.files); e.target.value = ''; }} />
        </div>
        {sampleCandidates.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {sampleCandidates.slice(0, 8).map((aid) => {
              const picked = sampleIds.includes(aid);
              return (
                <button key={aid} type="button" aria-pressed={picked} onClick={() => toggleSample(aid)} className={`relative overflow-hidden rounded-lg border-2 ${picked ? 'border-[var(--accent)]' : 'border-transparent opacity-75 hover:opacity-100'}`}>
                  <img src={`/api/v1/assets/${aid}/thumbnail`} alt="候选样片" className="h-12 w-12 object-cover object-top" />
                  {picked && <span className="absolute bottom-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-strong)] text-[var(--on-accent)]"><Check className="h-2.5 w-2.5" /></span>}
                </button>
              );
            })}
          </div>
        )}
        {sampleIds.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {sampleIds.map((aid) => (
              <li key={aid} className="relative">
                <img src={`/api/v1/assets/${aid}/thumbnail`} alt="已选审看样片" className="h-14 w-14 rounded-lg border border-[var(--border)] object-cover object-top" />
                <button type="button" aria-label="移除该样片" onClick={() => toggleSample(aid)} className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/75 text-white"><X className="h-2.5 w-2.5" /></button>
              </li>
            ))}
          </ul>
        ) : <p className="text-[11.5px] text-[var(--muted)]">请至少选择或上传 1 份样片供人工目视审查。</p>}
      </div>

      <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2.5">
        <span className="text-[var(--text)]">3. 我已逐一人工审看样片，确认外观与授权无误</span>
        <StudioSwitch testId="avatar-reviewed-switch" ariaLabel="人工审看确认" checked={reviewed} onCheckedChange={setReviewed} />
      </div>
      <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2.5">
        <div><span className="block font-medium text-[var(--text)]">启用数字分身出镜授权</span><span className="block text-[11.5px] text-[var(--muted)]">未满上述三项前置条件时主控将拒绝启用</span></div>
        <StudioSwitch testId="avatar-authorized-switch" ariaLabel="启用数字分身出镜授权" checked={authorized} onCheckedChange={setAuthorized} />
      </div>
      {authorized && missing.length > 0 && <p role="alert" data-testid="avatar-consent-missing" className="rounded-xl border border-[var(--warning)]/50 bg-[var(--warning-soft)] px-3 py-2 text-[12px] text-[var(--warning)]">启用前请补齐：{missing.join('、')}。</p>}

      <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="授权范围与有效期备注" placeholder="授权范围、有效期或特别限制说明（可选）" className={FIELD} />
      <div className="flex items-center justify-between gap-2">
        <span className="metric-num text-[11.5px] text-[var(--muted)]">{consentQuery.data?.updated_at ? `上次保存：${new Date(consentQuery.data.updated_at).toLocaleString('zh-CN')}` : '尚未保存授权记录'}</span>
        <button type="button" data-testid="avatar-consent-save-btn" disabled={saveMutation.isPending} onClick={() => saveMutation.mutate()} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
          {saveMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
          <span>{t('avatarConsent.saveBtn', { defaultValue: '保存分身授权' })}</span>
        </button>
      </div>
    </section>
  );
};

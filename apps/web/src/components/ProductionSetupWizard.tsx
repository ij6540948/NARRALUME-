import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Loader2, Paperclip, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { CameraStylePicker, CAMERA_MOTION_PRESETS, VISUAL_STYLE_SWATCHES, type CameraMotionId } from '@/components/CameraStylePicker';
import { StudioSelect, StudioSlider, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const PILL = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FALLBACK_TYPES = [
  { id: 'drama', name: '短剧故事', description: '快节奏剧情冲突与人物推进' },
  { id: 'ad', name: '品牌广告', description: '突出产品卖点与视觉节奏' },
  { id: 'documentary', name: '纪实短片', description: '旁白与真实画面叙事' },
  { id: 'animation', name: '动画短片', description: '风格化美术与分镜表演' },
];

export interface ProductionSetupWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPrompt?: string;
  initialFiles?: File[];
}

/** 4-step guided production setup wizard calling POST /api/v1/projects/one-click (补01 / 做025). */
export const ProductionSetupWizard: React.FC<ProductionSetupWizardProps> = ({ open, onOpenChange, initialPrompt = '', initialFiles = [] }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { bootstrap, setToast } = useStudioStore();
  const platform = usePlatformOptions().data;
  const typesQuery = useQuery({ queryKey: ['production-types'], queryFn: narralumeApi.listProductionTypes, enabled: open, staleTime: 60_000 });
  const fileRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [idea, setIdea] = useState(initialPrompt);
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [productionType, setProductionType] = useState('drama');
  const [cameraMotion, setCameraMotion] = useState<CameraMotionId | ''>('dolly_in');
  const [styleId, setStyleId] = useState('cinematic_realism');
  const [aspect, setAspect] = useState('16:9');
  const [durationSeconds, setDurationSeconds] = useState(30);
  const [files, setFiles] = useState<File[]>(initialFiles);
  const [budgetCap, setBudgetCap] = useState(12);
  const [confirmOnce, setConfirmOnce] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    if (initialPrompt.trim()) setIdea(initialPrompt);
    if (initialFiles.length) setFiles(initialFiles);
    if (typeof platform?.defaults.aspect === 'string') setAspect(platform.defaults.aspect);
  }, [open, initialPrompt, initialFiles, platform?.defaults.aspect]);

  const prodTypes = typesQuery.data?.items?.length ? typesQuery.data.items : FALLBACK_TYPES;
  const aspects = platform?.aspects?.length ? platform.aspects.map((a) => ({ value: a.id, label: a.id })) : [{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }, { value: '1:1', label: '1:1' }, { value: '4:5', label: '4:5' }];
  const pickedMotion = CAMERA_MOTION_PRESETS.find((m) => m.id === cameraMotion);
  const pickedStyle = VISUAL_STYLE_SWATCHES.find((s) => s.id === styleId);

  const submit = async () => {
    if (!idea.trim() && files.length === 0) {
      setToast(t('wizard.needIdea', { defaultValue: '请先在第 1 步写一句创意或添加初始素材' }));
      setStep(1);
      return;
    }
    setBusy(true);
    try {
      const assetIds: string[] = [];
      for (const f of files) {
        const asset = await narralumeApi.uploadAssetFile(f, undefined, { rightsBasis: 'owned' });
        if (asset?.id) assetIds.push(asset.id);
      }
      const composedIdea = [idea.trim() || files.map((f) => f.name).join('、'), pickedMotion?.promptPhrase, pickedStyle?.promptPhrase].filter(Boolean).join('；');
      const res = await narralumeApi.oneClickProject({
        idea: composedIdea,
        title: title.trim() || undefined,
        goal: goal.trim(),
        production_type: productionType,
        style_skill: styleId || undefined,
        aspect,
        duration_seconds: durationSeconds,
        asset_ids: assetIds,
        budget_cap: budgetCap,
        confirm_storyboard_before_generate: confirmOnce,
      });
      await bootstrap();
      onOpenChange(false);
      setToast(t('wizard.started', { defaultValue: '已按你的配置启动一键成片流程' }));
      if (res.project?.id) navigate(`/projects/${res.project.id}/auto`);
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('wizard.failed', { defaultValue: '一键成片启动失败' }));
    } finally {
      setBusy(false);
    }
  };

  const steps = [[1, t('wizard.step1', { defaultValue: '创意与目标' })], [2, t('wizard.step2', { defaultValue: '运镜与风格' })], [3, t('wizard.step3', { defaultValue: '画幅与素材' })], [4, t('wizard.step4', { defaultValue: '预算与把关' })]] as const;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/65" />
        <Dialog.Content data-testid="production-setup-wizard" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] flex max-h-[88vh] w-[min(780px,95vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
            <div>
              <Dialog.Title className="text-[17px] font-semibold">{t('wizard.title', { defaultValue: '分步配好再自动做' })}</Dialog.Title>
              <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">{t('wizard.subtitle', { defaultValue: '四步选清目标、运镜风格、画幅素材与预算上限，系统自动推进成片。' })}</p>
            </div>
            <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
          </header>

          <nav aria-label={t('wizard.stepsNav', { defaultValue: '成片设置步骤' })} className="grid shrink-0 grid-cols-4 gap-2 border-b border-[var(--border-subtle)] bg-[var(--rail-bg)] px-6 py-3">
            {steps.map(([num, label]) => (
              <button key={num} type="button" data-testid={`wizard-step-${num}`} aria-current={step === num ? 'step' : undefined} onClick={() => setStep(num)} className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-[12.5px] font-medium transition-colors ${step === num ? 'border-[var(--accent)] bg-[var(--surface-raised)] text-[var(--text)]' : 'border-transparent text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'}`}>
                <span className={`metric-num flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${step >= num ? 'bg-[var(--accent-strong)] text-[var(--on-accent)]' : 'bg-[var(--surface)] text-[var(--muted)]'}`}>
                  {step > num ? <Check className="h-3 w-3" /> : num}
                </span>
                <span className="truncate">{label}</span>
              </button>
            ))}
          </nav>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6 text-[13px]">
            {step === 1 && (
              <div className="space-y-4">
                <label className="block space-y-1.5"><span className="font-medium text-[var(--text)]">{t('wizard.ideaLabel', { defaultValue: '你想拍什么故事或主题？' })}</span><textarea rows={3} data-testid="wizard-prompt-input" value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="写下你的想法，一句话或整段梗概都可以……" className={FIELD} /></label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1.5"><span className="text-[12.5px] text-[var(--muted)]">{t('wizard.titleLabel', { defaultValue: '作品名称（可选，留空自动起名）' })}</span><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：雨夜旧书店" className={FIELD} /></label>
                  <label className="block space-y-1.5"><span className="text-[12.5px] text-[var(--muted)]">{t('wizard.goalLabel', { defaultValue: '成片目标 / 给谁看（可选）' })}</span><input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="例如：短视频完播、新品种草、情绪共鸣" className={FIELD} /></label>
                </div>
                <div className="space-y-2">
                  <span className="text-[12.5px] font-medium text-[var(--muted)]">{t('wizard.typeLabel', { defaultValue: '成片类型' })}</span>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {prodTypes.map((pt) => (
                      <button key={pt.id} type="button" aria-pressed={productionType === pt.id} onClick={() => setProductionType(pt.id)} className={`rounded-xl border p-3 text-left transition-colors ${productionType === pt.id ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)] hover:border-[var(--border-strong)]'}`}>
                        <span className="block text-[13px] font-semibold text-[var(--text)]">{pt.name}</span>
                        <span className="mt-0.5 block line-clamp-2 text-[11.5px] text-[var(--muted)]">{pt.description}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {step === 2 && <CameraStylePicker compact cameraMotion={cameraMotion} onCameraMotionChange={setCameraMotion} styleId={styleId} onStyleChange={(id) => setStyleId(id)} />}

            {step === 3 && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5"><span className="text-[12.5px] text-[var(--muted)]">{t('wizard.aspectLabel', { defaultValue: '输出画幅' })}</span><StudioSelect ariaLabel="输出画幅" value={aspect} onValueChange={setAspect} options={aspects} className="w-full" /></div>
                  <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3.5">
                    <div className="flex justify-between text-[12.5px]"><span className="text-[var(--muted)]">{t('wizard.durationLabel', { defaultValue: '目标成片时长' })}</span><span className="metric-num font-semibold text-[var(--text)]">{durationSeconds} 秒</span></div>
                    <StudioSlider ariaLabel="目标成片时长" min={10} max={180} step={5} value={durationSeconds} onValueChange={setDurationSeconds} />
                  </div>
                </div>
                <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-medium text-[var(--text)]">{t('wizard.assetsLabel', { defaultValue: '初始参考素材（可选）' })}</span>
                    <button type="button" onClick={() => fileRef.current?.click()} className={PILL}><Paperclip className="h-3.5 w-3.5" />添加图片/视频/音频</button>
                    <input ref={fileRef} type="file" hidden multiple accept="video/*,image/*,audio/*" onChange={(e) => { setFiles((c) => [...c, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
                  </div>
                  {files.length === 0 ? (
                    <p className="text-[12px] text-[var(--muted)]">不上传素材也可以，系统会按你的描述自动完成编剧、分镜与画面制作。</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {files.map((f, idx) => (
                        <span key={`${f.name}-${idx}`} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] py-1 pl-3 pr-1.5 text-[12px]">
                          <span className="max-w-[180px] truncate">{f.name}</span>
                          <button type="button" aria-label={`移除 ${f.name}`} onClick={() => setFiles((cur) => cur.filter((_, i) => i !== idx))} className="rounded-full p-0.5 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-3 w-3" /></button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {step === 4 && (
              <div className="space-y-4">
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-4">
                  <div className="flex justify-between text-[12.5px]"><span className="font-medium text-[var(--text)]">{t('wizard.budgetLabel', { defaultValue: '单部成片预算上限（防失控预算帽）' })}</span><span className="metric-num font-semibold text-[var(--accent)]">上限 {budgetCap} 次生成</span></div>
                  <StudioSlider ariaLabel="生成预算上限" min={4} max={48} step={2} value={budgetCap} onValueChange={setBudgetCap} />
                  <p className="text-[12px] text-[var(--muted)]">达到上限自动暂停并汇报，绝不超额空耗算力或擅自切换付费渠道。</p>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-4 py-3">
                  <div><p className="font-medium text-[var(--text)]">{t('wizard.confirmOnceLabel', { defaultValue: '仅在分镜处确认一次' })}</p><p className="text-[12px] text-[var(--muted)]">剧本与拆分镜自动完成，在开拍画面前停下让你看一眼，点头后全自动出片配音剪辑。</p></div>
                  <StudioSwitch testId="wizard-confirm-once" ariaLabel="仅在分镜处确认一次" checked={confirmOnce} onCheckedChange={setConfirmOnce} />
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3.5 text-[12.5px] text-[var(--muted)]">
                  <p className="font-medium text-[var(--text)]">配置确认摘要</p>
                  <p className="mt-1">类型：{prodTypes.find((x) => x.id === productionType)?.name ?? productionType} ｜ 运镜：{pickedMotion?.label ?? '自动决定'} ｜ 风格：{pickedStyle?.label ?? '照描述来'} ｜ 画幅：{aspect} ｜ 时长：{durationSeconds} 秒 ｜ 预算帽：{budgetCap}</p>
                </div>
              </div>
            )}
          </div>

          <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-6 py-3.5">
            <button type="button" disabled={step === 1 || busy} onClick={() => setStep((s) => (Math.max(1, s - 1) as 1 | 2 | 3 | 4))} className={PILL}><ArrowLeft className="h-3.5 w-3.5" />上一步</button>
            <div className="flex items-center gap-2">
              {step < 4 ? (
                <button type="button" data-testid="wizard-next-btn" onClick={() => setStep((s) => (Math.min(4, s + 1) as 1 | 2 | 3 | 4))} className="btn-iris inline-flex h-9 items-center gap-1.5 rounded-full px-5 text-[13px] font-medium">下一步<ArrowRight className="h-3.5 w-3.5" /></button>
              ) : (
                <button type="button" data-testid="wizard-submit-btn" disabled={busy} onClick={() => void submit()} className="btn-iris inline-flex h-9 items-center gap-2 rounded-full px-5 text-[13px] font-medium disabled:opacity-50">
                  {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Sparkles className="h-4 w-4" />}
                  {busy ? '正在启动…' : t('wizard.submit', { defaultValue: '一键直通成片' })}
                </button>
              )}
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

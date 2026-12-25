import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { monitorForExternal } from '@atlaskit/pragmatic-drag-and-drop/external/adapter';
import { containsFiles } from '@atlaskit/pragmatic-drag-and-drop/external/file';
import { AlertTriangle, AudioLines, BookOpen, Eye, History, Images, Layers2, ListChecks, Loader2, Lock, Palette, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Pencil, Play, Plus, RefreshCw, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Unlock, Users, X } from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';

import { Better } from '@/components/Better';
import { AppShell } from '@/components/AppShell';
import { Chapters } from '@/components/Chapters';
import { ColorAndMotionButton } from '@/components/ColorAndMotionPanel';
import { Blind } from '@/components/Blind';
import { Compare, Differences, type Side } from '@/components/Compare';
import { Continuity } from '@/components/Continuity';
import { Director } from '@/components/Director';
import { DirectorConsoleButton } from '@/components/DirectorConsolePanel';
import { NeedsYou, ShotLive } from '@/components/LiveStage';
import { Frame } from '@/components/Frame';
import { PlainHint } from '@/components/PlainHint';
import { useProject } from '@/components/ProjectRoute';
import { ResizableGroup, ResizableHandle, ResizablePanel, usePanelRef } from '@/components/ResizableShell';
import { RevisionList } from '@/components/RevisionList';
import { ShotActionDock } from '@/components/ShotActionDock';
import { AssetTray, useDropOn } from '@/components/ShotBoard';
import { ShotPlayer } from '@/components/ShotPlayer';
import { ShotClips } from '@/components/ShotClips';
import { FilmLook, OutOfDate, ShotWords } from '@/components/ShotWords';
import { StageKit } from '@/components/StageKit';
import { HypitAuthorityBar } from '@/components/viral/HypitAuthorityBar';
import { narralumeApi } from '@/lib/api';
import { openPreviewChannel, type PreviewChannelHandle } from '@/lib/previewChannel';
import { toHotkeysHookBinding } from '@/lib/shortcuts';
import { formatShortDuration, fpsOf } from '@/lib/time';
import { StudioSelect } from '@/components/StudioControls';
import { useActivity } from '@/lib/useActivity';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { DirectorTip, ProjectRecord, ShotItem, ShotTake } from '@/lib/types';

interface AffectedAssetItem {
  id: string;
  original_name?: string;
  stale?: { stale?: boolean; reason?: string } | null;
}

interface PreviewOnlyMedia {
  assetId: string | null;
  url: string;
  label: string;
  isVideo: boolean;
  isBlob?: boolean;
}

const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const PILL = 'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-raised)]/80 px-2.5 text-[12px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] disabled:opacity-40';
const GHOST_BTN = 'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] disabled:opacity-40';
const DOCK_BTN = 'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)] aria-expanded:bg-[var(--accent-soft)] aria-expanded:text-[var(--text)] disabled:opacity-40';
const Spin = () => <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />;

/** 用一句话改这个镜头：导演给出改好的样子，用户点了才换。 */
const EditShot: React.FC<{ project: ProjectRecord; shot: ShotItem; onClose: () => void }> = ({ project, shot, onClose }) => {
  const { t } = useTranslation();
  const { updateShot, submitShotGenerate, setToast } = useStudioStore();
  const [request, setRequest] = useState('');
  const [prompt, setPrompt] = useState(shot.prompt);
  const [references, setReferences] = useState((shot.camera.references as string[] | undefined) ?? []);
  const [seedInput, setSeedInput] = useState('');
  const [tip, setTip] = useState<DirectorTip | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = async () => {
    setAsking(true);
    try {
      const res = await narralumeApi.directorTip(project.id, shot.id, request);
      setTip(res);
      setPrompt(res.change.prompt ?? shot.prompt);
      setReferences((res.change.camera?.references as string[] | undefined) ?? references);
    } catch (err) {
      setToast(err instanceof Error ? err.message : '导演没有回应');
    } finally {
      setAsking(false);
    }
  };
  const save = async (again: boolean) => {
    let parsedSeed: number | undefined;
    if (again && seedInput.trim()) {
      const n = Number(seedInput.trim());
      if (!Number.isInteger(n) || n < 0 || n > 2147483647) {
        setToast(t('assisted.invalidSeed', { defaultValue: '随机种子需要是非负整数' }));
        return;
      }
      parsedSeed = n;
    }
    await updateShot(project.id, shot.id, { ...tip?.change, prompt, camera: { ...shot.camera, ...tip?.change.camera, references } });
    if (again) await submitShotGenerate(project.id, shot.id, parsedSeed);
    onClose();
  };
  return (
    <div className="space-y-2.5">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <input value={request} onChange={(e) => setRequest(e.target.value)} aria-label="想怎么改" placeholder="想怎么改？比如：换成深蓝雨衣，镜头再近一点" className={FIELD} />
        <button type="submit" disabled={asking || !request.trim()} className={`${PILL} shrink-0`}>
          {asking ? <Spin /> : <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />}
          <span>{asking ? '导演在改' : '让导演改'}</span>
        </button>
      </form>
      {tip && <p className="text-[12.5px] leading-relaxed text-[var(--text)]">{tip.advice}</p>}
      <ShotWords project={project} prompt={prompt} references={references} onChange={(p, r) => (setPrompt(p), setReferences(r))} />
      <ShotClips projectId={project.id} shot={shot} />
      <Better kind="video" text={prompt} shotId={shot.id} onChange={setPrompt} />
      <details data-testid="advanced-settings" className="studio-disclosure text-[12.5px]">
        <summary>{t('assisted.advancedSettings', { defaultValue: '高级设置：随机种子与模型工作流' })}</summary>
        <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-subtle)] px-3.5 py-2.5">
          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--muted)]">
            <span>{t('assisted.seedLabel', { defaultValue: '随机种子' })}</span>
            <input
              type="number"
              min={0}
              max={2147483647}
              data-testid="shot-seed-input"
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
              placeholder={t('assisted.seedPlaceholder', { defaultValue: '留空自动随机' })}
              className="metric-num w-36 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
            />
            <PlainHint why={t('assisted.seedWhy', { defaultValue: '填入固定数字可在相同设置下尽量复现结果，留空则每次随机生成' })} label="随机种子说明" />
          </label>
          <StageKit stage="video.generate" projectId={project.id} />
        </div>
      </details>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={GHOST_BTN}>
          收起
        </button>
        <button type="button" onClick={() => void save(false)} className={PILL}>
          只保存
        </button>
        <button type="button" onClick={() => void save(true)} className="btn-iris rounded-full px-4 py-1.5 text-[12.5px] font-medium">
          保存并重拍
        </button>
      </div>
    </div>
  );
};

const side = (t: ShotTake, label: string): Side => ({ asset: t.asset_id!, url: t.preview_url!, video: Boolean(t.mime?.startsWith('video/')), label });

/** 这个镜头出过的每一版：点一版就和在用的并着看，满意了再换。 */
export const CompareTakes: React.FC<{ project: ProjectRecord; shot: ShotItem }> = ({ project, shot }) => {
  const { jobs, selectTake } = useStudioStore();
  const [look, setLook] = useState('');
  const states = (jobs[project.id] ?? []).filter((j) => j.params.shot_id === shot.id).map((j) => j.state);
  const { data } = useQuery({ queryKey: ['takes', shot.id, shot.selected_take_id, ...states], queryFn: () => narralumeApi.listTakes(project.id, shot.id) });
  const ready = data?.items.filter((t) => t.preview_url) ?? [];
  const now = ready.find((t) => t.selected);
  const other = ready.find((t) => t.id === look && !t.selected) ?? ready.find((t) => !t.selected);
  const sheets = project.script_data?.sheets ?? {};
  const names = ((shot.camera.references as string[] | undefined) ?? []).filter((n) => sheets[n]?.asset_id);
  const [base, setBase] = useState('');
  const basis = names.includes(base) ? sheets[base].asset_id! : '';
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
      <Blind key={shot.id} project={project} shot={shot} />
      {ready.length === 0 && <p className="text-[12.5px] text-[var(--muted)]">这个镜头还没有出过画面。</p>}
      {ready.length === 1 && <p className="text-[12.5px] text-[var(--muted)]">只有这一版。再出一版就能并着比。</p>}
      {now && names.length > 0 && (
        <div data-testid="against-basis" className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
            <span className="text-[var(--muted)]">和基准图比：</span>
            {names.map((n) => (
              <button key={n} type="button" aria-pressed={n === base} onClick={() => setBase(n === base ? '' : n)} className={`${PILL} aria-pressed:border-[var(--accent)]`}>
                {n}
              </button>
            ))}
          </div>
          {basis && <Compare key={`${basis}${now.id}`} left={{ asset: basis, url: `/api/v1/assets/${basis}/content`, video: false, label: `${base}的基准图` }} right={side(now, '在用的')} />}
        </div>
      )}
      {now && other && !basis && (
        <Compare key={`${now.id}${other.id}`} left={side(now, '在用的')} right={side(other, '选中的')}>
          <button type="button" data-testid="use-take" disabled={shot.locked} onClick={() => void selectTake(project.id, shot.id, other.id)} className="btn-iris rounded-full px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-50">
            换成右边这版
          </button>
        </Compare>
      )}
      {now?.job_id && other?.job_id && <Differences left={now.job_id} right={other.job_id} />}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {ready.map((t, i) => (
          <button key={t.id} type="button" aria-pressed={t === other} onClick={() => setLook(t.id)} className={`overflow-hidden rounded-xl border text-left ${t.selected || t === other ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border)]'}`}>
            <Frame src={t.preview_url} alt={`第 ${ready.length - i} 版`} className="aspect-video w-full object-cover" />
            <span className="flex items-center justify-between px-2.5 py-1.5 text-[12px] text-[var(--text)]">
              <span className="min-w-0 truncate">
                {t.own_media ? '我的素材' : `第 ${ready.length - i} 版`}
                {t.made_with && <span className="ml-1.5 text-[var(--muted)]">{t.made_with}</span>}
              </span>
              {t.selected && <span className="text-[var(--accent)]">在用</span>}
            </span>
            {t.checks.length > 0 && (
              <span title={t.checks.map((c) => `${c.name}：${c.value !== undefined ? c.value : c.ok ? '没有问题' : c.detail || '有问题'}`).join('\n')} className="block truncate px-2.5 pb-2 text-[12px] text-[var(--muted)]">
                {t.passed ? '检查过了' : t.checks.filter((c) => !c.ok).map((c) => c.name).join('、')}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};

const Characters: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const queryKey = ['characters', project.id, project.current_revision];
  const { data } = useQuery({ queryKey, queryFn: () => narralumeApi.listCharacters(project.id) });
  const save = async (e: React.FormEvent<HTMLFormElement>, id?: string) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const body = { name: String(f.get('name')).trim(), appearance: String(f.get('appearance')), costume: String(f.get('costume')) };
    if (!body.name) return;
    try {
      await (id ? narralumeApi.updateCharacter(id, body) : narralumeApi.createCharacter({ ...body, project_id: project.id, role: '' }));
      if (!id) form.reset();
      await cache.invalidateQueries({ queryKey });
      setToast('角色已保存');
    } catch (err) {
      setToast(`角色没有保存：${(err as Error).message}`);
    }
  };
  const rows = [...(data?.items ?? []), null];
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
      <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">导演写镜头时会照着这里的人物来，前后保持一个样子。</p>
      <Link to="/media?at=cast" data-testid="assisted-cast-shortcut" className={`${PILL} w-fit`}>
        <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>去造型室建角色 / 练专属画风</span>
      </Link>
      {rows.map((c) => (
        <form key={c ? String(c.id) : 'new'} onSubmit={(e) => void save(e, c ? String(c.id) : undefined)} className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <div className="flex gap-2">
            <input name="name" defaultValue={String(c?.name ?? '')} aria-label="名字" placeholder="新角色的名字" className={FIELD} />
            <button type="submit" className={`${PILL} shrink-0`}>
              {c ? '保存' : '添加'}
            </button>
          </div>
          <textarea name="appearance" rows={c ? 3 : 1} defaultValue={String(c?.appearance ?? '')} aria-label="长相" placeholder="长相、年龄、气质" className={FIELD} />
          <input name="costume" defaultValue={String(c?.costume ?? '')} aria-label="服装" placeholder="服装" className={FIELD} />
        </form>
      ))}
    </div>
  );
};

const TABS = [
  { id: 'chat', label: 'AI 导演', icon: Sparkles },
  { id: 'people', label: '角色', icon: BookOpen },
  { id: 'match', label: '连贯检查', icon: ListChecks },
  { id: 'assets', label: '素材', icon: Images },
  { id: 'history', label: '版本', icon: History },
] as const;

export const AssistedPage: React.FC = () => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const project = useProject();
  const { backendOnline, addShot, updateShot, submitShotGenerate, putAssetOnShot, useOwnMedia, rollbackProjectRevision, setTouching, setToast, jobs, shortcuts } = useStudioStore();
  const platform = usePlatformOptions().data;
  const [params] = useSearchParams();
  const [shotId, setShotId] = useState(params.get('shot') ?? '');
  const previewDropRef = useRef<HTMLDivElement>(null);
  const replaceDropRef = useRef<HTMLDivElement>(null);
  const leftPanelRef = usePanelRef();
  const rightPanelRef = usePanelRef();
  const channelRef = useRef<PreviewChannelHandle | null>(null);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('chat');
  const [drawer, setDrawer] = useState<'edit' | 'takes' | null>(null);
  const [rolling, setRolling] = useState(false);
  const [draggingMedia, setDraggingMedia] = useState(false);
  const [previewOnly, setPreviewOnly] = useState<PreviewOnlyMedia | null>(null);
  const [ackingStale, setAckingStale] = useState(false);
  const [lookChaptersOpen, setLookChaptersOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewText, setReviewText] = useState('');
  const activity = useActivity(project.id);
  const assetsQuery = useQuery({ queryKey: ['assets', ''], queryFn: () => narralumeApi.listAssets(), staleTime: 15_000 });
  const affectedQuery = useQuery({ queryKey: ['affected-assets', project.id, project.current_revision], queryFn: () => narralumeApi.projectAffectedAssets(project.id) });
  const hypitAuthQuery = useQuery({ queryKey: ['hypit-authority', project.id], queryFn: () => narralumeApi.getHypitAuthority(project.id), enabled: backendOnline && Boolean(project.id), retry: false });
  const shots = project.shots ?? [];
  const fps = fpsOf(project);
  const at = Math.max(0, shots.findIndex((s) => s.id === shotId));
  const shot = shots[at];
  const job = jobs[project.id]?.find((j) => j.params.shot_id === shot?.id && !JOB_ENDED.includes(j.state));
  const total = shots.reduce((n, s) => n + s.duration_frames, 0);
  const currentShotAssetId = shot?.preview_url?.match(/\/assets\/([^/]+)\//)?.[1] ?? '';
  const hasNativeAuthority = useMemo(() => {
    const cfg = project.settings?.hypit;
    return Boolean((cfg && typeof cfg === 'object' && Object.keys(cfg as Record<string, unknown>).length > 0) || project.settings?.derived_from_project_id || hypitAuthQuery.data?.is_hypit_native || hypitAuthQuery.data?.is_derived || hypitAuthQuery.data?.svml_available);
  }, [project.settings, hypitAuthQuery.data]);
  const openColorMotion = () => (document.querySelector('[data-testid="open-color-motion"]') as HTMLButtonElement | null)?.click();
  const runAiReview = async () => {
    setReviewing(true);
    try { setReviewText((await narralumeApi.aiReview(project.id)).overall); } catch (err) { setToast((err as Error).message); } finally { setReviewing(false); }
  };
  const drawableShot = (s: ShotItem) => {
    const j = jobs[project.id]?.find((x) => x.params.shot_id === s.id);
    return !s.locked && !['needs_media', 'needs_design'].includes(s.status) && (!j || JOB_ENDED.includes(j.state));
  };
  const affectedItems = useMemo<AffectedAssetItem[]>(() => {
    const raw = (affectedQuery.data as { items?: unknown } | undefined)?.items;
    return Array.isArray(raw) ? (raw as AffectedAssetItem[]) : [];
  }, [affectedQuery.data]);
  const currentStale = useMemo(() => affectedItems.find((item) => item.id === currentShotAssetId) ?? null, [affectedItems, currentShotAssetId]);
  const clearPreviewOnly = () => setPreviewOnly((prev) => (prev?.isBlob && URL.revokeObjectURL(prev.url), null));
  useEffect(() => () => clearPreviewOnly(), []);

  // Second-screen BroadcastChannel sync (A01-11)
  const syncRef = useRef({ shotId: null as string | null, assetId: null as string | null, playing: false });
  syncRef.current = { shotId: shot?.id ?? null, assetId: previewOnly?.assetId ?? null, playing: rolling };
  useEffect(() => {
    const ch = openPreviewChannel(project.id);
    channelRef.current = ch;
    const unsub = ch.subscribe((msg) => msg.type === 'ping' && ch.post({ type: 'state', ...syncRef.current, currentTime: 0, source: 'workspace' }));
    return () => (unsub(), ch.close(), (channelRef.current = null), undefined);
  }, [project.id]);
  useEffect(() => {
    channelRef.current?.post({ type: 'state', ...syncRef.current, currentTime: 0, source: 'workspace' });
  }, [shot?.id, previewOnly?.assetId, rolling]);

  // Dual drop zones: Preview Only vs Replace Shot with lock guard (A01-04)
  useEffect(() => {
    const stopEl = monitorForElements({ canMonitor: ({ source }) => Boolean(source.data.assetId), onDragStart: () => setDraggingMedia(true), onDrop: () => setDraggingMedia(false) });
    const stopExt = monitorForExternal({ canMonitor: containsFiles, onDragStart: () => setDraggingMedia(true), onDrop: () => setDraggingMedia(false) });
    return () => (stopEl(), stopExt());
  }, []);
  const overPreview = useDropOn(previewDropRef, {
    onAsset: (assetId) => {
      const found = assetsQuery.data?.items.find((a) => a.id === assetId);
      setPreviewOnly((prev) => (prev?.isBlob && URL.revokeObjectURL(prev.url), { assetId, url: found?.proxy_url || `/api/v1/assets/${assetId}/content`, label: found?.original_name || '临时预览素材', isVideo: !found || found.mime.startsWith('video/') }));
    },
    onFiles: (files) => files[0] && setPreviewOnly((prev) => (prev?.isBlob && URL.revokeObjectURL(prev.url), { assetId: null, url: URL.createObjectURL(files[0]), label: files[0].name, isVideo: files[0].type.startsWith('video/'), isBlob: true })),
  });
  const overReplace = useDropOn(replaceDropRef, {
    onAsset: (assetId) => {
      if (!shot) return setToast(t('assisted.noShotToReplace', { defaultValue: '请先选中一个镜头再替换画面' }));
      if (shot.locked) return setToast(t('assisted.shotLockedReject', { defaultValue: '当前镜头已锁定，无法替换画面，请先解锁' }));
      clearPreviewOnly();
      void putAssetOnShot(project.id, shot.id, assetId);
    },
    onFiles: (files) => {
      if (!files[0]) return;
      if (!shot) return setToast(t('assisted.noShotToReplace', { defaultValue: '请先选中一个镜头再替换画面' }));
      if (shot.locked) return setToast(t('assisted.shotLockedReject', { defaultValue: '当前镜头已锁定，无法替换画面，请先解锁' }));
      clearPreviewOnly();
      void useOwnMedia(project.id, shot.id, files[0]);
    },
  });

  // Workspace hotkeys (A01-10)
  const playBinding = toHotkeysHookBinding(shortcuts['playback.toggle']);
  const undoBinding = toHotkeysHookBinding(shortcuts['edit.undo']);
  const saveBinding = toHotkeysHookBinding(shortcuts['project.save']);
  useHotkeys(playBinding || 'space', () => shot && setRolling((v) => !v), { scopes: ['workspace'], enableOnFormTags: false, preventDefault: true, enabled: Boolean(playBinding && shot) }, [shot?.id, playBinding]);
  useHotkeys(
    undoBinding || 'mod+z',
    () => {
      void narralumeApi.listRevisions(project.id).then(({ items }) => {
        const cur = items.find((r) => r.id === project.current_revision) ?? items[0];
        const target = cur?.parent_id ?? items[1]?.id;
        return target ? rollbackProjectRevision(project.id, target) : setToast(t('assisted.noEarlierRevision', { defaultValue: '没有更早的版本可以撤销' }));
      }).catch((err: Error) => setToast(err.message));
    },
    { scopes: ['workspace'], enableOnFormTags: false, preventDefault: true, enabled: Boolean(undoBinding) },
    [project.id, project.current_revision, undoBinding],
  );
  useHotkeys(saveBinding || 'mod+s', () => setToast(t('assisted.savedNotice', { defaultValue: '项目与镜头改动已保存' })), { scopes: ['workspace'], enableOnFormTags: true, preventDefault: true, enabled: Boolean(saveBinding) }, [saveBinding]);

  const togglePanel = (ref: typeof leftPanelRef, setCol: (v: boolean) => void) => {
    const p = ref.current;
    if (!p) return;
    if (p.isCollapsed()) { p.expand(); setCol(false); } else { p.collapse(); setCol(true); }
  };
  const acknowledgeStale = async (assetId: string) => {
    setAckingStale(true);
    try {
      await narralumeApi.acknowledgeAssetStale(assetId);
      await cache.invalidateQueries({ queryKey: ['affected-assets', project.id] });
      setToast(t('assisted.staleAcked', { defaultValue: '已确认当前画面，过期标记已清除' }));
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('assisted.staleAckFailed', { defaultValue: '确认失败' }));
    } finally {
      setAckingStale(false);
    }
  };
  const go = (i: number) => {
    const next = shots[Math.min(shots.length - 1, Math.max(0, i))];
    if (next) (clearPreviewOnly(), setShotId(next.id));
  };
  const strip = (s: ShotItem, i: number, className: string, showTime: boolean) => (
    <button
      key={s.id}
      type="button"
      aria-label={`第 ${i + 1} 个镜头，${s.title}`}
      aria-current={i === at}
      onClick={() => (clearPreviewOnly(), setShotId(s.id))}
      className={`relative shrink-0 overflow-hidden rounded-lg border transition-colors ${className} ${
        i === at ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border)]'
      }`}
    >
      <Frame src={s.preview_url} alt={s.title} empty="" className="h-full w-full object-cover" />
      <span className="timecode absolute bottom-0.5 left-1 rounded bg-black/65 px-1 text-[10.5px] leading-tight text-white">
        {String(i + 1).padStart(2, '0')}
        {showTime && <span className="ml-1 opacity-85">{formatShortDuration(s.duration_frames, fps)}</span>}
      </span>
    </button>
  );

  return (
    <AppShell inWorkspace actions={<ColorAndMotionButton project={project} />}>
      <div className="mx-auto flex h-full min-h-[600px] max-w-[1600px] flex-col gap-2.5 px-4 py-2.5">
        <div className="flex min-h-[38px] shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[var(--text)]">
              {project.title}
            </h1>
            {shots.length > 0 && (
              <span className="metric-num shrink-0 rounded-md bg-[var(--surface-well)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--muted)]">
                第 {at + 1} / {shots.length} 镜
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <DirectorConsoleButton project={project} activeShot={shot} />
            <button type="button" data-testid="assisted-look-chapters-btn" onClick={() => setLookChaptersOpen(true)} className={GHOST_BTN}>
              <Palette className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              <span>全片气质与分章</span>
            </button>
            <button type="button" data-testid="assisted-ai-review" title="让已连接的 AI 通看全片已出画面，指出哪里不对以及如何调整" disabled={reviewing || !shots.some((s) => s.selected_take_id)} onClick={() => void runAiReview()} className={GHOST_BTN}>
              {reviewing ? <Spin /> : <Eye className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />}
              <span>{reviewing ? 'AI 正在审片' : 'AI 审片'}</span>
            </button>
            <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />
            <button type="button" data-testid="toggle-left-panel" onClick={() => togglePanel(leftPanelRef, setLeftCollapsed)} className={GHOST_BTN}>
              {leftCollapsed ? <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" /> : <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{leftCollapsed ? t('assisted.showShots', { defaultValue: '显示镜头栏' }) : t('assisted.hideShots', { defaultValue: '收起镜头栏' })}</span>
            </button>
            <button type="button" data-testid="toggle-right-panel" onClick={() => togglePanel(rightPanelRef, setRightCollapsed)} className={GHOST_BTN}>
              {rightCollapsed ? <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" /> : <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{rightCollapsed ? t('assisted.showDirector', { defaultValue: '显示导演栏' }) : t('assisted.hideDirector', { defaultValue: '收起导演栏' })}</span>
            </button>
          </div>
        </div>

        {reviewText && (
          <div role="status" data-testid="assisted-ai-review-result" className="flex shrink-0 items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-2.5 text-[13px] text-[var(--text)]">
            <p className="leading-relaxed">{reviewText}</p>
            <button type="button" aria-label="收起审片结论" onClick={() => setReviewText('')} className="shrink-0 rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></button>
          </div>
        )}

        {hasNativeAuthority && <HypitAuthorityBar projectId={project.id} projectTitle={project.title} />}

        <NeedsYou project={project} items={activity?.attention ?? []} />
        <OutOfDate project={project} />

        <ResizableGroup orientation="horizontal" storageId="narralume-assisted-3pane" className="min-h-0 flex-1">
          <ResizablePanel id="assisted-left" panelRef={leftPanelRef} collapsible collapsedSize={0} defaultSize={148} minSize={112} maxSize={260} onResize={(s) => setLeftCollapsed(s.inPixels <= 24)} className="pr-1">
            <aside className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)]">
              <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
                <h2 className="text-[12.5px] font-medium text-[var(--text)]">镜头列表</h2>
                <span className="metric-num text-[11.5px] text-[var(--muted)]">{shots.length}</span>
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
                {shots.map((s, i) => strip(s, i, 'aspect-video w-full', false))}
                <button type="button" onClick={() => void addShot(project.id)} className="flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-dashed border-[var(--border)] text-[12px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)]">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>新增镜头</span>
                </button>
              </div>
            </aside>
          </ResizablePanel>
          <ResizableHandle orientation="horizontal" label="调整镜头条宽度" />

          <ResizablePanel id="assisted-center" minSize={360} className="px-1">
            <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)]">
              {currentStale && (
                <div data-testid="stale-asset-banner" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3.5 py-2 text-[12px] text-[var(--warning)]">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{t('assisted.staleBanner', { reason: currentStale.stale?.reason || '上游参考已变化，当前镜头画面可能已过期', defaultValue: '素材已过期：{{reason}}' })}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <button type="button" data-testid="ack-stale-asset-btn" disabled={ackingStale} onClick={() => void acknowledgeStale(currentStale.id)} className="rounded-md border border-[var(--warning)]/40 bg-[var(--surface)] px-2 py-0.5 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40">{t('assisted.ackStale', { defaultValue: '确认已阅' })}</button>
                    {shot && (
                      <button type="button" data-testid="reshoot-stale-asset-btn" disabled={shot.locked || Boolean(job)} onClick={() => void submitShotGenerate(project.id, shot.id)} className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-strong)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--on-accent)] disabled:opacity-40">
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        <span>{t('assisted.reshootStale', { defaultValue: '重拍' })}</span>
                      </button>
                    )}
                  </span>
                </div>
              )}

              {previewOnly && (
                <div data-testid="temp-preview-bar" className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3.5 py-1.5 text-[12px] text-[var(--text)]">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span className="truncate">{t('assisted.previewOnlyBar', { name: previewOnly.label, defaultValue: '临时预览：{{name}}（未修改镜头数据）' })}</span>
                  </span>
                  <button type="button" onClick={clearPreviewOnly} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11.5px] hover:border-[var(--accent)]">
                    <X className="h-3 w-3" aria-hidden="true" />
                    <span>{t('assisted.exitPreview', { defaultValue: '回到镜头画面' })}</span>
                  </button>
                </div>
              )}

              {shot && drawer === 'takes' && (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3.5">
                  <CompareTakes project={project} shot={shot} />
                </div>
              )}

              <div data-testid="ai-stage" className={`relative flex min-h-[260px] flex-1 bg-[var(--stage-bg)] ${draggingMedia ? 'ring-2 ring-inset ring-[var(--accent)]' : ''} ${drawer === 'takes' ? 'hidden' : ''}`}>
                {previewOnly ? (
                  previewOnly.isVideo ? (
                    <video key={previewOnly.url} data-testid="temp-preview-video" src={previewOnly.url} controls autoPlay className="h-full min-h-[260px] w-full flex-1 bg-[var(--stage-bg)] object-contain" />
                  ) : (
                    <img data-testid="temp-preview-image" src={previewOnly.url} alt={previewOnly.label} className="h-full min-h-[260px] w-full flex-1 bg-[var(--stage-bg)] object-contain" />
                  )
                ) : (
                  <ShotPlayer
                    shot={shot}
                    autoPlay={rolling}
                    onEnded={() => (rolling && at < shots.length - 1 ? go(at + 1) : setRolling(false))}
                    empty={shot ? (job ? (job.state === 'WAITING_DEVICE' ? '已排队，等显卡机上线' : '正在出片') : '这个镜头还没有画面') : '还没有镜头，跟导演说说想拍什么'}
                    className="h-full min-h-[260px] w-full flex-1"
                  />
                )}
                <ShotLive item={activity?.items.find((i) => i.shot_id === shot?.id)} />
                <div className={`absolute inset-2.5 z-20 grid grid-cols-2 gap-3 transition-opacity ${draggingMedia ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'}`}>
                  <div ref={previewDropRef} data-testid="drop-zone-preview" className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed p-4 text-center backdrop-blur-sm ${overPreview ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border)] bg-[var(--bg)]/85'} text-[var(--text)]`}>
                    <Eye className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
                    <span className="text-[13.5px] font-semibold">{t('assisted.dropPreviewOnly', { defaultValue: '仅在此预览' })}</span>
                    <span className="text-[11.5px] text-[var(--muted)]">{t('assisted.dropPreviewDesc', { defaultValue: '临时查看素材，不改镜头数据' })}</span>
                  </div>
                  <div ref={replaceDropRef} data-testid="drop-zone-replace" className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed p-4 text-center backdrop-blur-sm ${shot?.locked ? 'border-[var(--warning)] bg-[var(--bg)]/90 text-[var(--warning)]' : overReplace ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border)] bg-[var(--bg)]/85 text-[var(--text)]'}`}>
                    {shot?.locked ? <Lock className="h-5 w-5" aria-hidden="true" /> : <Sparkles className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />}
                    <span className="text-[13.5px] font-semibold">{t('assisted.dropReplaceShot', { defaultValue: '替换当前镜头画面' })}</span>
                    <span className="text-[11.5px] text-[var(--muted)]">{shot?.locked ? t('assisted.dropReplaceLocked', { defaultValue: '镜头已锁定，放下将提示拒绝替换' }) : t('assisted.dropReplaceDesc', { defaultValue: '把拖入素材应用为当前镜头画面' })}</span>
                  </div>
                </div>
              </div>

              {shot && (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 py-2">
                  <div className="min-w-[140px] flex-1">
                    <div className="truncate text-[13.5px] font-semibold leading-snug text-[var(--text)]">{shot.title}</div>
                    <p className="line-clamp-1 text-[12px] leading-snug text-[var(--muted)]">{String(shot.camera.summary ?? shot.prompt)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-0.5">
                    <StageKit stage="video.generate" projectId={project.id} className={DOCK_BTN} />
                    <button type="button" data-testid="ai-quick-edit-btn" aria-expanded={drawer === 'edit'} disabled={shot.locked} onClick={() => setDrawer(drawer === 'edit' ? null : 'edit')} className={DOCK_BTN}>
                      <Pencil className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                      <span>改这个镜头</span>
                    </button>
                    {shot.preview_url && !shot.locked && (
                      <button type="button" data-testid="ai-touchup" title="变清楚、补帧、擦掉东西、换人演、去停顿、转文字" onClick={() => setTouching({ title: shot.title, assets: [{ id: shot.preview_url!.split('/').at(-2)!, mime: shot.preview_mime ?? 'image/png' }], projectId: project.id, shotId: shot.id })} className={DOCK_BTN}>
                        <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                        <span>处理画面</span>
                      </button>
                    )}
                    <Link to={`/projects/${project.id}/sound`} data-testid="ai-sound" title="对白配音、音效、配乐" className={DOCK_BTN}>
                      <AudioLines className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                      <span>配声音</span>
                    </Link>
                    <button type="button" data-testid="ai-takes-compare-btn" aria-expanded={drawer === 'takes'} onClick={() => setDrawer(drawer === 'takes' ? null : 'takes')} className={DOCK_BTN}>
                      <Layers2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                      <span>对比各版</span>
                    </button>
                    {platform && !shot.locked && (
                      <StudioSelect
                        ariaLabel="这个镜头的清晰度"
                        testId="shot-size"
                        className="h-7 min-w-[84px] border-transparent bg-[var(--surface-well)] px-2 text-[12px]"
                        value={String(shot.camera.size ?? platform.shot_size_unset.id)}
                        onValueChange={(size) => void updateShot(project.id, shot.id, { camera: { ...shot.camera, size: size === platform.shot_size_unset.id ? undefined : size } })}
                        options={[platform.shot_size_unset, ...platform.shot_sizes].map((x) => ({ value: x.id, label: x.name }))}
                      />
                    )}
                    <button
                      type="button"
                      aria-pressed={shot.locked}
                      aria-label={shot.locked ? '解锁当前镜头' : '锁定当前镜头'}
                      title={shot.locked ? '已锁定，点击解锁' : '锁定当前镜头'}
                      onClick={() => void updateShot(project.id, shot.id, { locked: !shot.locked })}
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:bg-[var(--surface-hover)] ${shot.locked ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
                    >
                      {shot.locked ? <Lock className="h-3.5 w-3.5" aria-hidden="true" /> : <Unlock className="h-3.5 w-3.5" aria-hidden="true" />}
                    </button>
                    {!shot.locked && (
                      <>
                        <span aria-hidden="true" className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
                        <ShotActionDock
                          compact
                          variant="popover"
                          projectId={project.id}
                          shotId={shot.id}
                          assetId={currentShotAssetId || null}
                          assetName={shot.title}
                          mime={shot.preview_mime ?? null}
                          retouchHref={shot.preview_url ? `/projects/${project.id}/canvas?shot=${shot.id}` : undefined}
                          stageHref={`/projects/${project.id}/stage?shot=${shot.id}`}
                          onOpenColorMotion={openColorMotion}
                        />
                      </>
                    )}
                  </div>
                </div>
              )}

              {shot && drawer === 'edit' && (
                <div className="max-h-[46%] shrink-0 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--surface-well)]/75 px-3.5 py-3">
                  <EditShot key={shot.id} project={project} shot={shot} onClose={() => setDrawer(null)} />
                </div>
              )}
            </section>
          </ResizablePanel>
          <ResizableHandle orientation="horizontal" label="调整导演栏宽度" />

          <ResizablePanel id="assisted-right" panelRef={rightPanelRef} collapsible collapsedSize={0} defaultSize={376} minSize={280} maxSize={560} onResize={(s) => setRightCollapsed(s.inPixels <= 24)} className="pl-1">
            <aside className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3">
              <Tabs.Root value={tab} onValueChange={(v) => setTab(v as (typeof TABS)[number]['id'])} className="flex min-h-0 flex-1 flex-col">
                <Tabs.List className="mb-3 flex shrink-0 items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-well)] p-1 text-[11.5px]">
                  {TABS.map(({ id, label, icon: Icon }) => (
                    <Tabs.Trigger
                      key={id}
                      value={id}
                      data-testid={`ai-right-tab-${id}`}
                      className="flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1.5 font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] data-[state=active]:bg-[var(--surface)] data-[state=active]:text-[var(--text)] data-[state=active]:shadow-[var(--shadow-tab-active)]"
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{label}</span>
                    </Tabs.Trigger>
                  ))}
                </Tabs.List>
                <Tabs.Content value="chat" className="flex min-h-0 flex-1 flex-col">
                  <Director project={project} shot={shot} fps={fps} writing={activity?.writing ?? null} />
                </Tabs.Content>
                <Tabs.Content value="people" className="flex min-h-0 flex-1 flex-col">
                  <Characters project={project} />
                </Tabs.Content>
                <Tabs.Content value="match" className="flex min-h-0 flex-1 flex-col gap-3">
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5 text-[12px] text-[var(--muted)]">
                    <span>统一全片气质锁或按章节分段拍摄与导出</span>
                    <button type="button" onClick={() => setLookChaptersOpen(true)} className={`${PILL} h-7 shrink-0`}>
                      <Palette className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                      <span>全片气质与分章</span>
                    </button>
                  </div>
                  <Continuity project={project} />
                </Tabs.Content>
                <Tabs.Content value="assets" className="flex min-h-0 flex-1 flex-col">
                  <p className="mb-3 text-[12.5px] text-[var(--muted)]">拖到中间预览区，可选“仅预览”或“替换当前镜头”。</p>
                  <AssetTray projectId={project.id} className="flex-1" />
                </Tabs.Content>
                <Tabs.Content value="history" className="min-h-0 flex-1 overflow-y-auto pr-1">
                  <RevisionList project={project} />
                </Tabs.Content>
              </Tabs.Root>
            </aside>
          </ResizablePanel>
        </ResizableGroup>

        <div className="flex h-[54px] shrink-0 items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3.5">
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" data-testid="ai-play-btn" aria-label="从这里连着看" disabled={!shot} onClick={() => setRolling(!rolling)} className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text)] transition-colors hover:border-[var(--accent)] disabled:opacity-40">
              <Play className={`h-3.5 w-3.5 ${rolling ? 'text-[var(--accent)]' : ''}`} aria-hidden="true" />
            </button>
            <button type="button" aria-label="上一个镜头" onClick={() => go(at - 1)} className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
              <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button type="button" aria-label="下一个镜头" onClick={() => go(at + 1)} className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
              <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span data-testid="ai-total" className="timecode whitespace-nowrap pl-1 text-[12px] text-[var(--muted)]">
              共 {formatShortDuration(total, fps)}
            </span>
          </div>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5">
            {shots.map((s, i) => strip(s, i, 'h-[38px] w-[72px]', true))}
          </div>
          <button type="button" data-testid="ai-generate" disabled={!shot || shot.locked || Boolean(job)} onClick={() => shot && void submitShotGenerate(project.id, shot.id)} className="btn-iris flex h-9 shrink-0 items-center gap-2 rounded-full px-4 text-[13px] font-medium disabled:opacity-50">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{job ? '正在出片' : '生成当前镜头'}</span>
          </button>
        </div>

        <Dialog.Root open={lookChaptersOpen} onOpenChange={setLookChaptersOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/65" />
            <Dialog.Content data-testid="assisted-look-chapters-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] flex max-h-[86vh] w-[min(820px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
              <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-6 py-4">
                <div>
                  <Dialog.Title className="text-[16px] font-semibold text-[var(--text)]">全片气质与章节划分</Dialog.Title>
                  <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">锁定统一参考画面气质，或将长片拆分为多章分别补拍与导出。</p>
                </div>
                <Dialog.Close aria-label="关闭" className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
              </header>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
                <FilmLook project={project} />
                <div className="surface-card p-4">
                  <Chapters project={project} fps={fps} drawable={drawableShot} onPick={(ids) => { if (ids[0]) { clearPreviewOnly(); setShotId(ids[0]); } setLookChaptersOpen(false); setToast(`已定位到该章待拍镜头（共 ${ids.length} 个未出片）`); }} />
                </div>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </AppShell>
  );
};

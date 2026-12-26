import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Check,
  Clock,
  Download,
  ExternalLink,
  Film,
  FolderArchive,
  GripHorizontal,
  Image as ImageIcon,
  Layers,
  Lock,
  MapPin,
  MessageSquarePlus,
  MoreHorizontal,
  Package,
  Palette,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Square,
  Trash2,
  Unlock,
  UserCheck,
  Users,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';

import { AppShell } from '@/components/AppShell';
import { ContextualActionBar } from '@/components/ContextualActionBar';
import { ExportModal, type ExportFormatId } from '@/components/ExportModal';
import { LiveExecutionDock } from '@/components/LiveExecutionDock';
import { LiveSamplingOverlay } from '@/components/LiveSamplingOverlay';
import { MediaPreview } from '@/components/MediaPreview';
import { StudioDropdownMenu, StudioSelect, StudioSlider } from '@/components/StudioControls';
import { VoiceDictationButton } from '@/components/VoiceDictationButton';
import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';
import { useLiveJobPreview } from '@/hooks/useLiveJobPreview';
import { formatApiError, narralumeApi } from '@/lib/api';
import { formatShortDuration } from '@/lib/nleCore';
import {
  isBackendProjectId,
  useStudioStore,
  type StudioObjectPackData,
  type StudioPackType,
} from '@/store/useStudioStore';
import type { ShotItem } from '@/lib/types';

const GUIDED_PACK_META: Record<
  StudioPackType,
  { label: string; icon: React.ComponentType<{ className?: string }> }
> = {
  character: { label: '角色', icon: UserCheck },
  scene: { label: '场景', icon: MapPin },
  product: { label: '道具', icon: Package },
  style: { label: '风格', icon: Palette },
};

const MOOD_STAGE_ATMOSPHERE: Record<string, { gradient: string; note: string; artwork: string }> = {
  冷调电影感: {
    gradient: 'radial-gradient(ellipse at 25% 18%, rgba(100, 132, 168, 0.28), transparent 62%), radial-gradient(ellipse at 82% 88%, rgba(42, 62, 84, 0.34), transparent 58%), linear-gradient(155deg, #10151C 0%, #0C0F14 54%, #111316 100%)',
    note: '低饱和冷青电影胶片 · 克制逆光层次',
    artwork: '/studio-art/cinema-coast-hero.jpg',
  },
  纪录片自然光: {
    gradient: 'radial-gradient(ellipse at 30% 20%, rgba(168, 176, 172, 0.24), transparent 60%), radial-gradient(ellipse at 78% 85%, rgba(88, 96, 92, 0.25), transparent 58%), linear-gradient(155deg, #161817 0%, #101211 56%, #141514 100%)',
    note: '真实自然日光质感 · 手持纪实呼吸感',
    artwork: '/studio-art/cinema-wuxia-inn.jpg',
  },
  都市悬疑短剧: {
    gradient: 'radial-gradient(ellipse at 75% 22%, rgba(44, 134, 140, 0.28), transparent 58%), radial-gradient(ellipse at 22% 84%, rgba(200, 75, 49, 0.22), transparent 55%), linear-gradient(155deg, #0D1417 0%, #0A0D10 55%, #121011 100%)',
    note: '高对比暗调都市霓虹 · 强情绪钩子切镜',
    artwork: '/studio-art/cinema-rain-drama.jpg',
  },
  温暖抒情胶片: {
    gradient: 'radial-gradient(ellipse at 28% 24%, rgba(196, 118, 92, 0.24), transparent 60%), radial-gradient(ellipse at 80% 82%, rgba(118, 86, 74, 0.26), transparent 58%), linear-gradient(155deg, #1B1513 0%, #12100F 56%, #161312 100%)',
    note: '柔和胶片暗部过渡 · 细腻人像情感张力',
    artwork: '/studio-art/cinema-portrait-actress.jpg',
  },
};

const STEPS = [
  { num: 1, label: '创意' },
  { num: 2, label: '剧本' },
  { num: 3, label: '分镜' },
  { num: 4, label: '生成' },
  { num: 5, label: '成片' },
];

interface EditableScene {
  scene_id: string;
  title: string;
  location: string;
  summary: string;
  dialogues: Array<{ speaker: string; line: string }>;
}

interface CharacterLockItem {
  id: string;
  name: string;
  role: string;
  appearance: string;
  costume: string;
  voice?: string;
  expression?: string;
  isDb?: boolean;
}

const VOICE_PRESET_LABELS: Record<string, string> = {
  cool_female: '清冷女声',
  warm_narrator: '温柔旁白',
  steady_male: '沉稳男声',
  youth_bright: '少年清亮',
  noir_deep: '低沉悬疑',
  anchor_clear: '清晰口播',
};

function getShotBoundCharacterNames(shot: ShotItem): string[] {
  const fromCamera = Array.isArray((shot.camera as Record<string, unknown> | undefined)?.cast_character_names)
    ? ((shot.camera as Record<string, unknown>).cast_character_names as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const fromStates = Array.isArray(shot.character_states)
    ? shot.character_states
        .map((st) => String((st as Record<string, unknown>)?.name || (st as Record<string, unknown>)?.character_name || '').trim())
        .filter(Boolean)
    : [];
  return Array.from(new Set([...fromCamera, ...fromStates]));
}

function extractAssetIdFromPreviewUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const m = url.match(/\/api\/v1\/assets\/([^/?#]+)/i);
  if (!m || !m[1]) return undefined;
  try {
    return decodeURIComponent(m[1]).trim() || undefined;
  } catch {
    return m[1].trim() || undefined;
  }
}

function resolveShotRealAssetId(shot?: Pick<ShotItem, 'asset_id' | 'preview_url'> | null): string | undefined {
  if (!shot) return undefined;
  const raw = shot.asset_id?.trim();
  if (raw && !raw.startsWith('placeholder') && !raw.startsWith('clip-') && !raw.startsWith('local-')) {
    return raw;
  }
  return extractAssetIdFromPreviewUrl(shot.preview_url);
}

function isPreviewUrlVideo(url?: string | null, mime?: string | null, shotStatus?: string | null): boolean {
  const m = (mime || '').toLowerCase().trim();
  if (m.startsWith('video/')) return true;
  if (m.startsWith('image/')) return false;
  const u = (url || '').trim();
  if (/\.(mp4|mov|webm|mkv|avi|m4v)(\?.*)?$/i.test(u)) return true;
  if (/\.(png|jpe?g|webp|gif|bmp|avif|svg)(\?.*)?$/i.test(u)) return false;
  const st = (shotStatus || '').toLowerCase();
  if (st.includes('video') || st.includes('render')) return true;
  return false;
}

const DraggableShotCard: React.FC<{
  shot: ShotItem;
  index: number;
  editing: boolean;
  characters: CharacterLockItem[];
  onToggleEdit: () => void;
  onUpdate: (patch: Partial<ShotItem>) => void;
  onOptimizePrompt?: () => void;
  optimizingPrompt?: boolean;
  canUndoPrompt?: boolean;
  onUndoPrompt?: () => void;
  onOpenCamera?: () => void;
  onGenerateShot?: () => void;
  onRefineShot?: () => void;
  onDecomposeLayers?: () => void;
  onOpenDirector?: () => void;
  onInspectShot?: () => void;
  isInspecting?: boolean;
  onDeleteShot?: () => void;
  onGoToCharacters?: () => void;
  onDropReorder: (fromId: string, toId: string) => void;
}> = ({
  shot,
  index,
  editing,
  characters,
  onToggleEdit,
  onUpdate,
  onOptimizePrompt,
  optimizingPrompt,
  canUndoPrompt,
  onUndoPrompt,
  onOpenCamera,
  onGenerateShot,
  onRefineShot,
  onDecomposeLayers,
  onOpenDirector,
  onInspectShot,
  isInspecting,
  onDeleteShot,
  onGoToCharacters,
  onDropReorder,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [over, setOver] = useState(false);
  const boundCharNames = getShotBoundCharacterNames(shot);

  const toggleCharacterBinding = (ch: CharacterLockItem) => {
    const exists = boundCharNames.includes(ch.name);
    const nextNames = exists ? boundCharNames.filter((n) => n !== ch.name) : [...boundCharNames, ch.name];
    const nextMatched = characters.filter((c) => nextNames.includes(c.name));
    const nextStates = nextNames.map((nm) => {
      const found = nextMatched.find((c) => c.name === nm);
      return {
        character_id: found?.id || nm,
        name: nm,
        role: found?.role || '角色',
        costume: found?.costume || '',
        appearance: found?.appearance || '',
      };
    });
    const nextIds = nextMatched.map((c) => c.id);
    onUpdate({
      character_states: nextStates,
      camera: {
        ...(shot.camera || {}),
        cast_character_names: nextNames,
        cast_character_ids: nextIds,
      },
    });
  };

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const cleanDrag = draggable({
      element: el,
      getInitialData: () => ({ shotId: shot.id }),
    });
    const cleanDrop = dropTargetForElements({
      element: el,
      onDragEnter: () => setOver(true),
      onDragLeave: () => setOver(false),
      onDrop: ({ source }) => {
        setOver(false);
        const fromId = String(source.data.shotId || '');
        if (fromId && fromId !== shot.id) {
          onDropReorder(fromId, shot.id);
        }
      },
    });
    return () => {
      cleanDrag();
      cleanDrop();
    };
  }, [shot.id, onDropReorder]);

  return (
    <div
      ref={cardRef}
      className={`surface-card-interactive group overflow-hidden rounded-2xl border bg-[var(--surface)] transition-all ${
        over
          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40'
          : isInspecting
            ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/40'
            : shot.locked
              ? 'border-[var(--accent)]/70'
              : 'border-[var(--border-subtle)]'
      }`}
    >
      <div className="cinema-monitor relative aspect-[16/9] w-full overflow-hidden">
        <MediaPreview
          src={shot.preview_url}
          alt={shot.title}
          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
        />
        <span className="timecode pointer-events-none absolute left-2.5 top-2.5 rounded-full border border-white/15 bg-black/62 px-2.5 py-0.5 text-[10px] font-semibold tracking-wider text-white/92 backdrop-blur-md">
          SHOT {String(index + 1).padStart(2, '0')}
        </span>
        {shot.locked && (
          <span className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full bg-black/72 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-200 backdrop-blur-md">
            <Lock className="h-3 w-3" />
            <span>已锁定</span>
          </span>
        )}
        {onInspectShot && (
          <button
            type="button"
            data-testid={`guided-shot-inspector-btn-${shot.id}`}
            title="原地打开镜头操控台（调运镜、换装精修、超分或存为角色包）"
            onClick={(e) => {
              e.stopPropagation();
              onInspectShot();
            }}
            className={`absolute bottom-2 left-2.5 inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium backdrop-blur-md transition ${
              isInspecting
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                : 'border-white/20 bg-black/68 text-white/92 hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>镜头操控台</span>
          </button>
        )}
        <span className="timecode pointer-events-none absolute bottom-2 right-2.5 rounded bg-black/68 px-1.5 py-0.5 text-[10px] text-white/88 backdrop-blur-sm">
          {formatShortDuration(shot.duration_frames)}
        </span>
      </div>

      {editing ? (
        <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3">
          <input
            type="text"
            value={shot.title}
            onChange={(e) => onUpdate({ title: e.target.value })}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] text-[var(--text)]"
          />
          <textarea
            rows={2}
            value={shot.prompt}
            onChange={(e) => onUpdate({ prompt: e.target.value })}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--muted)]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <div className="flex items-center gap-1 text-[var(--muted)]">
              <span>单镜时长：</span>
              {[3, 5, 6, 8].map((sec) => {
                const fr = sec * 24;
                const active = Math.abs((shot.duration_frames || 144) - fr) < 12;
                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => onUpdate({ duration_frames: fr })}
                    className={`rounded-md px-2 py-0.5 transition-colors ${
                      active
                        ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                        : 'border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {sec}秒
                  </button>
                );
              })}
            </div>
          </div>
          <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)]/75 p-2 text-[11.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-medium text-[var(--text)]">
                <UserCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>出场角色绑定（点击多选锁定外观服装）</span>
              </span>
              {characters.length === 0 && onGoToCharacters && (
                <button
                  type="button"
                  onClick={onGoToCharacters}
                  className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                >
                  去第 2 步新增角色 →
                </button>
              )}
            </div>
            {characters.length === 0 ? (
              <div className="text-[11px] text-[var(--muted)]">当前工程尚未登记角色锁，返回第 2 步新增角色后可在此逐镜勾选出场人物。</div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {characters.map((ch) => {
                  const selected = boundCharNames.includes(ch.name);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      data-testid={`shot-char-bind-${shot.id}-${ch.name}`}
                      onClick={() => toggleCharacterBinding(ch)}
                      title={ch.costume ? `${ch.name} · 服装锁：${ch.costume}` : ch.name}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                      }`}
                    >
                      {selected && <Check className="h-2.5 w-2.5" />}
                      <span>{ch.name}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {onOptimizePrompt && (
                <button
                  type="button"
                  data-testid={`guided-shot-optimize-btn-${shot.id}`}
                  disabled={Boolean(optimizingPrompt)}
                  title={optimizingPrompt ? '正在由提示词精修师优化画面描述…' : '由「提示词精修师」补全景别、光影与镜头语言，支持随时撤回原文'}
                  onClick={onOptimizePrompt}
                  className="flex items-center gap-1 rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-1 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-50"
                >
                  <Sparkles className={`h-3 w-3 ${optimizingPrompt ? 'animate-spin' : ''}`} />
                  <span>{optimizingPrompt ? '精修中…' : 'AI 优化提示词'}</span>
                </button>
              )}
              {canUndoPrompt && onUndoPrompt && (
                <button
                  type="button"
                  data-testid={`guided-shot-undo-prompt-btn-${shot.id}`}
                  onClick={onUndoPrompt}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                >
                  撤回原文
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onToggleEdit}
              className="btn-iris rounded-full px-3.5 py-1 text-[12px] font-medium"
            >
              完成编辑
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5 px-4 py-3 text-[13px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                title="拖拽镜头卡片调整排序"
                className="flex cursor-grab items-center gap-1 text-[var(--muted-dim)] hover:text-[var(--text)]"
              >
                <GripHorizontal className="h-3.5 w-3.5 shrink-0" />
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[12px] font-semibold text-[var(--text)]">
                  {index + 1}
                </span>
              </span>
              <span className="truncate font-medium text-[var(--text)]">{shot.title}</span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 text-[12px] text-[var(--muted)]">
              <button
                type="button"
                onClick={onToggleEdit}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11.5px] text-[var(--text)] transition hover:border-[var(--accent)]"
              >
                <Pencil className="h-3 w-3" />
                <span>编辑</span>
              </button>
              {onOpenCamera && (
                <button
                  type="button"
                  onClick={onOpenCamera}
                  title="打开 3D 导演运镜调整机位与景别"
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11.5px] text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                >
                  <span>3D 运镜</span>
                </button>
              )}
              {onGenerateShot && (
                <button
                  type="button"
                  disabled={shot.locked}
                  title={shot.locked ? '当前镜头已锁定，请先在菜单中解锁后再生成' : '立即提交当前单镜生成'}
                  onClick={onGenerateShot}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/55 bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-45"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>单镜生成</span>
                </button>
              )}
              <StudioDropdownMenu
                align="end"
                side="bottom"
                contentClassName="w-[214px]"
                items={[
                  {
                    id: 'lock',
                    label: shot.locked ? '解锁镜头' : '锁定镜头',
                    desc: shot.locked ? '恢复允许重拆与重生成' : '保护满意镜头不被误改',
                    icon: shot.locked ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />,
                    onSelect: () => onUpdate({ locked: !shot.locked }),
                  },
                  ...(onRefineShot
                    ? [
                        {
                          id: 'refine',
                          label: '局部改图 / 精修',
                          desc: '原地打开创作工坊局部重绘、换装或去物',
                          icon: <Wand2 className="h-3.5 w-3.5" />,
                          onSelect: onRefineShot,
                        },
                      ]
                    : []),
                  ...(onDecomposeLayers
                    ? [
                        {
                          id: 'layers',
                          label: '拆透明图层',
                          desc: '将主体、前景与背景自动拆分为独立图层',
                          icon: <Layers className="h-3.5 w-3.5" />,
                          onSelect: onDecomposeLayers,
                        },
                      ]
                    : []),
                  ...(onOpenDirector
                    ? [
                        {
                          id: 'director',
                          label: 'AI 导演细调',
                          desc: '携带当前镜头进入 AI 辅助导演精细打磨',
                          icon: <Sparkles className="h-3.5 w-3.5" />,
                          onSelect: onOpenDirector,
                        },
                      ]
                    : []),
                  ...(onDeleteShot
                    ? [
                        {
                          id: 'delete',
                          label: '删除镜头',
                          desc: shot.locked ? '请先解锁后再删除' : '从分镜表中移除本镜头',
                          icon: <Trash2 className="h-3.5 w-3.5" />,
                          danger: true,
                          disabled: shot.locked,
                          separatorBefore: true,
                          onSelect: onDeleteShot,
                        },
                      ]
                    : []),
                ]}
                trigger={
                  <button
                    type="button"
                    aria-label={`镜头 ${index + 1} 更多操作`}
                    title="更多镜头操作（锁定、局部精修、拆图层、AI 导演细调、删除）"
                    className="flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                }
              />
            </div>
          </div>
          {boundCharNames.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pl-8 text-[11px]">
              <span className="text-[var(--muted-dim)]">出场角色：</span>
              {boundCharNames.map((nm) => (
                <span
                  key={nm}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]"
                >
                  <UserCheck className="h-2.5 w-2.5" />
                  <span>{nm}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const GuidedPage: React.FC = () => {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId?: string }>();
  const {
    projects,
    activeProjectId,
    selectProject,
    updateGuidedStep,
    addShot,
    updateShot,
    reorderShots,
    submitShotGenerate,
    generateAllShots,
    updateScriptOutline,
    updateProjectSettings,
    openStudioDrawer,
    inspectStudioObject,
    selectedStudioObject,
    studioObjectsVersion,
    setActiveShotId,
    workflowRuns,
    backendOnline,
    videoWorkersOnline,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [editingShotId, setEditingShotId] = useState<string | null>(null);
  const [optimizingShotId, setOptimizingShotId] = useState<string | null>(null);
  const [promptUndoByShotId, setPromptUndoByShotId] = useState<Record<string, string>>({});

  useEffect(() => {
    setPromptUndoByShotId({});
    setOptimizingShotId(null);
  }, [project?.id]);
  const [tipApplied, setTipApplied] = useState(false);
  const [ideaText, setIdeaText] = useState(project?.prompt || '');
  const [aiConcepts, setAiConcepts] = useState<Array<Record<string, string>>>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [genCapability, setGenCapability] = useState<'video.generate' | 'image.keyframe'>('video.generate');
  const [seriesTitle, setSeriesTitle] = useState(project?.title || '短剧系列 · 第一季');
  const [genre, setGenre] = useState(String(project?.settings?.genre || 'cinema_short'));
  const [mood, setMood] = useState(String(project?.settings?.style_mood || '冷调电影感'));
  const [exportOpen, setExportOpen] = useState(false);
  const [exportDefaultFormat, setExportDefaultFormat] = useState<ExportFormatId>('mp4_1080p');
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewFrame, setPreviewFrame] = useState(0);
  const [step1ChangedForScript, setStep1ChangedForScript] = useState(false);
  const [scriptChangedForStoryboard, setScriptChangedForStoryboard] = useState(false);
  const [awaitingBatchConfirm, setAwaitingBatchConfirm] = useState(false);
  const [characters, setCharacters] = useState<CharacterLockItem[]>([]);
  const [charFormOpen, setCharFormOpen] = useState(false);
  const [editingCharName, setEditingCharName] = useState<string | null>(null);
  const [editingCharId, setEditingCharId] = useState<string | null>(null);
  const [charNameInput, setCharNameInput] = useState('');
  const [charRoleInput, setCharRoleInput] = useState('主角');
  const [charAppearanceInput, setCharAppearanceInput] = useState('');
  const [charCostumeInput, setCharCostumeInput] = useState('');
  const [charSaving, setCharSaving] = useState(false);
  const [projectAssets, setProjectAssets] = useState<Array<{ id: string; mime?: string; name?: string }>>([]);
  const [studioPacks, setStudioPacks] = useState<StudioObjectPackData[]>([]);
  const [studioPacksLoading, setStudioPacksLoading] = useState(false);

  const [scenes, setScenes] = useState<EditableScene[]>([]);
  const loadedProjectIdRef = useRef<string | null>(null);
  const ideaDirtyRef = useRef(false);
  const titleDirtyRef = useRef(false);
  const scenesDirtyRef = useRef(false);
  const ideaTextRef = useRef(ideaText);
  ideaTextRef.current = ideaText;
  const seriesTitleRef = useRef(seriesTitle);
  seriesTitleRef.current = seriesTitle;
  const voiceDictationWrapRef = useRef<HTMLDivElement | null>(null);
  const dictationFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, backendOnline, selectProject]);

  useEffect(() => {
    if (!project) return;
    const isNewProject = loadedProjectIdRef.current !== project.id;
    if (isNewProject) {
      loadedProjectIdRef.current = project.id;
      ideaDirtyRef.current = false;
      titleDirtyRef.current = false;
      scenesDirtyRef.current = false;
      setStep1ChangedForScript(false);
      setScriptChangedForStoryboard(false);
      setAwaitingBatchConfirm(false);
      setCharFormOpen(false);
      setEditingCharName(null);
      setEditingCharId(null);
      setIdeaText(project.prompt || '');
      setSeriesTitle(project.title || '短剧系列 · 第一季');
      setGenre(String(project.settings?.genre || 'cinema_short'));
      setMood(String(project.settings?.style_mood || '冷调电影感'));
    } else {
      if (!ideaDirtyRef.current && project.prompt && !ideaText) {
        setIdeaText(project.prompt);
      }
      if (!titleDirtyRef.current && project.title && !seriesTitle) {
        setSeriesTitle(project.title);
      }
    }
    const srcScenes = project.script_data?.scenes || project.script_data?.outline;
    if (isNewProject || !scenesDirtyRef.current) {
      if (srcScenes && srcScenes.length > 0) {
        setScenes(
          srcScenes.map((sc, idx) => ({
            scene_id: sc.scene_id || `scene-0${idx + 1}`,
            title: sc.title || `第 ${idx + 1} 场`,
            location: sc.location || '主场景',
            summary: sc.summary || '',
            dialogues:
              sc.dialogues && sc.dialogues.length > 0
                ? sc.dialogues.map((d) => ({ speaker: d.speaker || '主角', line: d.line || '' }))
                : [{ speaker: '旁白', line: sc.summary || '' }],
          })),
        );
      } else if (isNewProject) {
        setScenes([]);
      }
    }
  }, [project?.id, project?.prompt, project?.title, project?.script_data]);

  const loadCharacters = async (targetProjectId?: string) => {
    const idToLoad = targetProjectId || project?.id;
    if (!idToLoad) return;
    const mergedByName = new Map<string, CharacterLockItem>();
    const scriptChars = (project?.script_data as Record<string, unknown> | undefined)?.characters;
    if (Array.isArray(scriptChars)) {
      for (let i = 0; i < scriptChars.length; i++) {
        const sc = scriptChars[i] as Record<string, unknown>;
        const nm = String(sc?.name || '').trim();
        if (!nm) continue;
        mergedByName.set(nm.toLowerCase(), {
          id: `script-char-${i}-${nm}`,
          name: nm,
          role: String(sc?.role || '角色'),
          appearance: String(sc?.appearance || ''),
          costume: String(sc?.costume || ''),
        });
      }
    }
    if (backendOnline && idToLoad !== 'workspace-default' && idToLoad !== 'coast-light' && !idToLoad.startsWith('proj-')) {
      try {
        const res = await narralumeApi.listCharacters(idToLoad);
        for (const item of res.items || []) {
          const nm = String(item.name || '').trim();
          if (!nm) continue;
          // Keep newest DB entry per character name so edits supersede earlier records cleanly
          mergedByName.set(nm.toLowerCase(), {
            id: String(item.id || nm),
            name: nm,
            role: String(item.role || '主角'),
            appearance: String(item.appearance || ''),
            costume: String(item.costume || ''),
            isDb: Boolean(item.id),
          });
        }
      } catch (err) {
        setToast(`读取角色定妆锁列表失败：${formatApiError(err)}`, 'warning');
      }
    }
    const settingsChars = (project?.settings as Record<string, unknown> | undefined)?.characters;
    if (Array.isArray(settingsChars)) {
      for (let i = 0; i < settingsChars.length; i++) {
        const sc = settingsChars[i] as Record<string, unknown>;
        const nm = String(sc?.name || '').trim();
        if (!nm) continue;
        const key = nm.toLowerCase();
        const prev = mergedByName.get(key);
        mergedByName.set(key, {
          id: prev?.id || String(sc?.id || `settings-char-${i}-${nm}`),
          name: nm,
          role: prev?.role || String(sc?.role || '角色'),
          appearance: prev?.appearance || String(sc?.appearance || ''),
          costume: String(sc?.costume || '') || prev?.costume || '',
          voice: sc?.voice ? String(sc.voice) : prev?.voice,
          expression: sc?.expression ? String(sc.expression) : prev?.expression,
        });
      }
    }
    setCharacters(Array.from(mergedByName.values()));
  };

  useEffect(() => {
    void loadCharacters(project?.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, backendOnline, project?.script_data, project?.settings?.characters]);

  // Load real studio character/scene/product/style packs for Step 1 Live Cast & Scene Binder
  useEffect(() => {
    if (!backendOnline) {
      setStudioPacks([]);
      return;
    }
    let alive = true;
    setStudioPacksLoading(true);
    narralumeApi
      .listReferencePacks()
      .then((res) => {
        if (!alive) return;
        const parsed: StudioObjectPackData[] = (res.items || [])
          .map((raw) => {
            const pt = String(raw.pack_type || 'character');
            const packType: StudioPackType =
              pt === 'character' || pt === 'product' || pt === 'scene' || pt === 'style' ? pt : 'character';
            return {
              id: String(raw.id || ''),
              project_id: raw.project_id ? String(raw.project_id) : null,
              pack_type: packType,
              name: String(raw.name || '未命名对象包'),
              description: raw.description ? String(raw.description) : '',
              ref_asset_ids: Array.isArray(raw.ref_asset_ids)
                ? (raw.ref_asset_ids as unknown[]).map((x) => String(x || '')).filter(Boolean)
                : [],
              ref_weights:
                raw.ref_weights && typeof raw.ref_weights === 'object'
                  ? (raw.ref_weights as Record<string, number>)
                  : {},
              attributes:
                raw.attributes && typeof raw.attributes === 'object'
                  ? (raw.attributes as Record<string, unknown>)
                  : {},
              shot_states: Array.isArray(raw.shot_states)
                ? (raw.shot_states as Array<{ shot_label: string; wardrobe: string; expression: string; note: string }>)
                : [],
            };
          })
          .filter((p) => Boolean(p.id));
        setStudioPacks(parsed);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setStudioPacksLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [backendOnline, studioObjectsVersion]);

  // Hydrate real project asset metadata in Steps 4 & 5 so ContextualActionBar receives accurate MIME & real assetId
  useEffect(() => {
    if (!backendOnline || !project?.id || !isBackendProjectId(project.id)) {
      setProjectAssets([]);
      return;
    }
    if (project.guided_step !== 4 && project.guided_step !== 5) return;
    let alive = true;
    narralumeApi
      .listAssets(project.id)
      .then((res) => {
        if (!alive) return;
        const mapped = (res.items || [])
          .map((a) => ({
            id: String(a.id || '').trim(),
            mime: String(a.mime || a.media_type || '').trim() || undefined,
            name: String(a.original_name || a.filename || '').trim() || undefined,
          }))
          .filter((a) => Boolean(a.id));
        setProjectAssets(mapped);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [backendOnline, project?.id, project?.guided_step, project?.current_revision]);

  const assetMimeById = new Map(projectAssets.map((a) => [a.id, a.mime || '']));

  const shots = project?.shots ?? [];
  const v1Track = (project?.timeline_data?.tracks ?? []).find((t) => t.id === 'V1' || t.kind === 'video');
  const v1ReadyClips = (v1Track?.clips ?? []).filter(
    (c) => Boolean(c.preview_url) || (Boolean(c.asset_id) && !c.asset_id.startsWith('placeholder')),
  );
  const renderedShotCount = shots.filter((s) => Boolean(s.preview_url)).length;
  const timelineReadyCount = v1ReadyClips.length;
  const hasReadyStep5Media = renderedShotCount > 0 || timelineReadyCount > 0;
  const step5PreviewItems =
    renderedShotCount > 0
      ? shots.map((s) => ({
          id: s.id,
          title: s.title,
          asset_id: resolveShotRealAssetId(s),
          preview_url: s.preview_url || undefined,
          duration_frames: Math.max(24, s.duration_frames || 144),
        }))
      : timelineReadyCount > 0
        ? v1ReadyClips.map((c, idx) => ({
            id: c.id || `v1-clip-${idx}`,
            title: c.label || `时间线视频片段 ${idx + 1}`,
            asset_id:
              (c.asset_id && !c.asset_id.startsWith('placeholder') && !c.asset_id.startsWith('clip-') ? c.asset_id : undefined) ||
              extractAssetIdFromPreviewUrl(c.preview_url),
            preview_url: c.preview_url || (c.asset_id ? `/api/v1/assets/${c.asset_id}/content` : undefined),
            duration_frames: Math.max(24, c.timeline_duration_frames || 120),
          }))
        : shots.map((s) => ({
            id: s.id,
            title: s.title,
            asset_id: resolveShotRealAssetId(s),
            preview_url: s.preview_url || undefined,
            duration_frames: Math.max(24, s.duration_frames || 144),
          }));
  const totalFrames = Math.max(120, step5PreviewItems.reduce((acc, s) => acc + (s.duration_frames || 144), 0));

  // Poll live project shot results when in Step 4 and any shot is queued/running
  useEffect(() => {
    if (!backendOnline || !project?.id || project.guided_step !== 4) return;
    const hasPending = (project.shots ?? []).some((s) => ['queued', 'running', 'leased', 'waiting_device'].includes(s.status));
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      selectProject(project.id);
    }, 4500);
    return () => window.clearInterval(timer);
  }, [backendOnline, project?.id, project?.guided_step, project?.shots, selectProject]);

  useEffect(() => {
    if (!previewPlaying) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (now - last >= 1000 / 24) {
        last = now;
        setPreviewFrame((f) => (f + 1 >= totalFrames ? 0 : f + 1));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [previewPlaying, totalFrames]);

  const step = project?.guided_step || 1;
  const hasActiveGuidedJobs = shots.some((s) =>
    ['running', 'generating', 'leased', 'queued'].includes(String(s.status || '').toLowerCase()),
  );
  const livePreview = useLiveJobPreview(project?.id, backendOnline, hasActiveGuidedJobs);

  useEffect(() => {
    if (!project) return;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const mainEl = document.querySelector('main');
    if (mainEl) mainEl.scrollTop = 0;
  }, [step, project?.id]);

  useEffect(() => {
    return () => {
      if (dictationFlushTimerRef.current) {
        clearTimeout(dictationFlushTimerRef.current);
        dictationFlushTimerRef.current = null;
      }
    };
  }, []);

  // Flush voice-dictated ideaText immediately when VoiceDictationButton stops recording/listening or finishes transcribing
  useEffect(() => {
    if (step !== 1 || !project?.id) return;
    const wrap = voiceDictationWrapRef.current;
    const btn = wrap?.querySelector('button');
    if (!btn || typeof MutationObserver === 'undefined') return;
    let wasPressed = btn.getAttribute('aria-pressed') === 'true';
    let wasDisabled = btn.hasAttribute('disabled');
    const flushDictatedIdea = () => {
      if (!ideaDirtyRef.current) return;
      if (dictationFlushTimerRef.current) {
        clearTimeout(dictationFlushTimerRef.current);
        dictationFlushTimerRef.current = null;
      }
      const snapshot = ideaTextRef.current;
      void updateProjectSettings(project.id, { prompt: snapshot }).then(() => {
        if (ideaTextRef.current === snapshot) ideaDirtyRef.current = false;
      });
    };
    const obs = new MutationObserver(() => {
      const nowPressed = btn.getAttribute('aria-pressed') === 'true';
      const nowDisabled = btn.hasAttribute('disabled');
      if ((wasPressed && !nowPressed) || (wasDisabled && !nowDisabled)) {
        flushDictatedIdea();
      }
      wasPressed = nowPressed;
      wasDisabled = nowDisabled;
    });
    obs.observe(btn, { attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
    return () => obs.disconnect();
  }, [step, project?.id, updateProjectSettings]);

  if (!project) return null;

  const isCoastProject = project.id === 'coast-light' || project.title.includes('海岸');
  const aspect = String(project.settings.aspect || '16:9');
  const durationSec = String(project.settings.duration_seconds || 60);
  const durationNum = Math.max(5, Number(durationSec) || 60);
  const estimatedShotCount = Math.max(3, Math.round(durationNum / 5));
  const boundPackIds = Array.isArray((project.settings as Record<string, unknown> | undefined)?.bound_pack_ids)
    ? ((project.settings as Record<string, unknown>).bound_pack_ids as unknown[]).map((x) => String(x || '')).filter(Boolean)
    : [];
  const moodAtmosphere = MOOD_STAGE_ATMOSPHERE[mood] || MOOD_STAGE_ATMOSPHERE['冷调电影感'];
  const aspectResolutionLabel = aspect === '9:16' ? '1080×1920' : aspect === '1:1' ? '1080×1080' : '1920×1080';

  const handleToggleBindPack = async (pack: StudioObjectPackData) => {
    const exists = boundPackIds.includes(pack.id);
    const nextIds = exists ? boundPackIds.filter((id) => id !== pack.id) : [...boundPackIds, pack.id];
    await updateProjectSettings(project.id, { bound_pack_ids: nextIds });
    if (!exists && pack.pack_type === 'character') {
      const hasChar = characters.some((c) => c.name.trim().toLowerCase() === pack.name.trim().toLowerCase());
      if (!hasChar) {
        const attrs = (pack.attributes || {}) as Record<string, unknown>;
        const costume = String(attrs.costume || pack.description || '随角色参考包保持一致');
        const appearance = String(pack.description || '已在工作室角色参考包锁定五官与造型');
        if (backendOnline && isBackendProjectId(project.id)) {
          try {
            await narralumeApi.createCharacter({
              project_id: project.id,
              name: pack.name,
              role: '绑定角色',
              appearance,
              costume,
            });
            await loadCharacters(project.id);
          } catch {
            // fallback local character state below
          }
        }
        setCharacters((prev) =>
          prev.some((c) => c.name.trim().toLowerCase() === pack.name.trim().toLowerCase())
            ? prev
            : [...prev, { id: pack.id, name: pack.name, role: '绑定角色', appearance, costume }],
        );
      }
    }
    setToast(exists ? `已取消绑定「${pack.name}」` : `已将「${pack.name}」绑定至当前工程，剧本与分镜将自动沿用`, 'success');
  };

  const openNewCharacterForm = () => {
    setEditingCharName(null);
    setEditingCharId(null);
    setCharNameInput('');
    setCharRoleInput('主角');
    setCharAppearanceInput('');
    setCharCostumeInput('');
    setCharFormOpen(true);
  };

  const openEditCharacterForm = (ch: CharacterLockItem) => {
    setEditingCharName(ch.name);
    const hasDbId =
      Boolean(ch.isDb) ||
      (Boolean(ch.id) &&
        !ch.id.startsWith('script-char-') &&
        !ch.id.startsWith('char-') &&
        !ch.id.startsWith('local-') &&
        ch.id !== ch.name);
    setEditingCharId(hasDbId ? ch.id : null);
    setCharNameInput(ch.name);
    setCharRoleInput(ch.role || '主角');
    setCharAppearanceInput(ch.appearance || '');
    setCharCostumeInput(ch.costume || '');
    setCharFormOpen(true);
  };

  const handleSaveCharacter = async () => {
    const cleanName = charNameInput.trim();
    if (!cleanName) {
      setToast('请先填写角色姓名后再保存角色与服装锁', 'warning');
      return;
    }
    const cleanRole = charRoleInput.trim() || '主角';
    const cleanApp = charAppearanceInput.trim() || '保持跨镜头五官、发型与神态一致';
    const cleanCostume = charCostumeInput.trim() || '保持标志性服装款式与配色一致';
    setCharSaving(true);
    try {
      let resolvedId = editingCharId || `char-${Date.now().toString(36)}`;
      let persistedInDb = Boolean(editingCharId);
      if (backendOnline && project.id !== 'workspace-default' && project.id !== 'coast-light' && !project.id.startsWith('proj-')) {
        if (editingCharId) {
          const updated = await narralumeApi.updateCharacter(editingCharId, {
            name: cleanName,
            role: cleanRole,
            appearance: cleanApp,
            costume: cleanCostume,
          });
          if (updated && typeof updated.id === 'string' && updated.id) {
            resolvedId = updated.id;
          }
          persistedInDb = true;
        } else {
          const created = await narralumeApi.createCharacter({
            project_id: project.id,
            name: cleanName,
            role: cleanRole,
            appearance: cleanApp,
            costume: cleanCostume,
          });
          if (created && typeof created.id === 'string' && created.id) {
            resolvedId = created.id;
            persistedInDb = true;
          }
        }
      }
      const nextItem: CharacterLockItem = {
        id: resolvedId,
        name: cleanName,
        role: cleanRole,
        appearance: cleanApp,
        costume: cleanCostume,
        isDb: persistedInDb,
      };
      setCharacters((prev) => {
        const prevKey = (editingCharName || cleanName).toLowerCase();
        const filtered = prev.filter((c) => c.name.toLowerCase() !== prevKey && c.name.toLowerCase() !== cleanName.toLowerCase());
        return [...filtered, nextItem];
      });
      setCharFormOpen(false);
      setEditingCharName(null);
      setEditingCharId(null);
      setCharNameInput('');
      setCharAppearanceInput('');
      setCharCostumeInput('');
      setToast(`${editingCharName ? '已更新' : '已保存'}角色「${cleanName}」人设与服装锁`, 'success');
      if (backendOnline) {
        void loadCharacters(project.id);
      }
    } catch (err) {
      setToast(`保存角色设定失败：${formatApiError(err)}`, 'error');
    } finally {
      setCharSaving(false);
    }
  };

  // Resolve current preview item & in-clip seek offset in Step 5 from previewFrame (supports both generated shots & imported V1 clips)
  let accF = 0;
  let previewShot = step5PreviewItems[0];
  let previewShotIdx = 0;
  let previewShotStartFrame = 0;
  for (let i = 0; i < step5PreviewItems.length; i++) {
    const dur = step5PreviewItems[i].duration_frames || 144;
    const isLast = i === step5PreviewItems.length - 1;
    if ((previewFrame >= accF && previewFrame < accF + dur) || (isLast && previewFrame >= accF)) {
      previewShot = step5PreviewItems[i];
      previewShotIdx = i;
      previewShotStartFrame = accF;
      break;
    }
    accF += dur;
  }
  const previewSeekSec = Math.max(0, (previewFrame - previewShotStartFrame) / 24);
  const exportedVideoAsset = projectAssets.find(
    (a) =>
      (a.mime || '').toLowerCase().startsWith('video/') &&
      /(export|final|master|render|成片)/i.test(a.name || ''),
  );
  const anyVideoAsset = projectAssets.find((a) => (a.mime || '').toLowerCase().startsWith('video/'));
  const step5MasterAssetId =
    workflowRuns[project.id]?.outputs?.master_asset_id ||
    exportedVideoAsset?.id ||
    previewShot?.asset_id ||
    step5PreviewItems.find((it) => Boolean(it.asset_id))?.asset_id ||
    anyVideoAsset?.id ||
    undefined;
  const step5MasterPreviewUrl =
    workflowRuns[project.id]?.outputs?.download_url ||
    (step5MasterAssetId ? `/api/v1/assets/${step5MasterAssetId}/content` : previewShot?.preview_url);

  const handleDeleteGuidedShot = async (shot: ShotItem) => {
    if (shot.locked) {
      setToast('当前镜头已锁定受保护，请先解锁后再删除', 'warning');
      return;
    }
    const remaining = shots.filter((s) => s.id !== shot.id);
    if (editingShotId === shot.id) setEditingShotId(null);
    useStudioStore.setState((s) => ({
      projects: s.projects.map((p) => (p.id === project.id ? { ...p, shots: remaining } : p)),
    }));
    if (backendOnline && isBackendProjectId(project.id)) {
      try {
        const res = await narralumeApi.projectCommand(project.id, {
          expected_revision: project.current_revision,
          command: 'delete_shot',
          payload: { shot_id: shot.id },
        });
        if (res?.project) {
          useStudioStore.setState((s) => ({
            projects: s.projects.map((p) =>
              p.id === project.id
                ? { ...p, current_revision: res.revision?.id || res.project.current_revision, shots: res.project.shots ?? remaining }
                : p,
            ),
          }));
        }
      } catch (err) {
        setToast(`删除镜头同步失败：${formatApiError(err)}`, 'error');
        void selectProject(project.id);
        return;
      }
    }
    setToast(`已删除镜头「${shot.title}」`, 'success');
  };

  const flushCurrentStepEdits = async () => {
    if (dictationFlushTimerRef.current) {
      clearTimeout(dictationFlushTimerRef.current);
      dictationFlushTimerRef.current = null;
    }
    if (step === 1 && (ideaDirtyRef.current || titleDirtyRef.current)) {
      const latestIdea = ideaTextRef.current;
      const latestTitle = seriesTitleRef.current;
      ideaDirtyRef.current = false;
      titleDirtyRef.current = false;
      await updateProjectSettings(project.id, {
        style_mood: mood,
        genre,
        series_title: latestTitle,
        title: latestTitle,
        prompt: latestIdea,
      });
    } else if (step === 2 && scenesDirtyRef.current && scenes.length > 0) {
      scenesDirtyRef.current = false;
      await updateScriptOutline(
        project.id,
        ideaTextRef.current || project.title,
        scenes.map((sc, idx) => ({
          scene_no: idx + 1,
          scene_id: sc.scene_id,
          title: sc.title,
          location: sc.location,
          summary: sc.summary,
          dialogues: sc.dialogues,
        })),
      );
    }
  };

  const handleGoToStep = async (targetStep: number) => {
    if (targetStep === step) return;
    await flushCurrentStepEdits();
    await updateGuidedStep(project.id, targetStep);
  };

  const handleDropReorder = (fromId: string, toId: string) => {
    const ids = shots.map((s) => s.id);
    const fi = ids.indexOf(fromId);
    const ti = ids.indexOf(toId);
    if (fi < 0 || ti < 0) return;
    const next = [...ids];
    const [moved] = next.splice(fi, 1);
    next.splice(ti, 0, moved);
    reorderShots(project.id, next);
  };

  const openExportWithFormat = (fmt: ExportFormatId) => {
    setExportDefaultFormat(fmt);
    setExportOpen(true);
  };

  const handleAiIdeate = async () => {
    setAiBusy(true);
    try {
      if (backendOnline) {
        const res = await narralumeApi.aiIdeate(project.id, { prompt: ideaText || project.title, genre });
        setAiConcepts(res.concepts || []);
        setToast(`AI 已结合编剧规则生成 ${(res.concepts || []).length} 组创意方向`, 'success');
      } else {
        setToast('启动主控端后即可一键由 AI 构思多组创意方案', 'warning');
      }
    } catch (err) {
      setToast(`创意构思失败：${formatApiError(err)}`, 'error');
    } finally {
      setAiBusy(false);
    }
  };

  const handleAiGenerateScript = async () => {
    setAiBusy(true);
    try {
      if (backendOnline) {
        scenesDirtyRef.current = false;
        await narralumeApi.aiGenerateScript(project.id, {
          prompt: ideaText || project.prompt || project.title,
          genre,
          mood,
          duration_seconds: durationNum,
          aspect,
        });
        await selectProject(project.id);
        await loadCharacters(project.id);
        setStep1ChangedForScript(false);
        setScriptChangedForStoryboard(true);
        setToast('AI 编剧已按最新创意与目标时长生成分场剧本与角色锁', 'success');
      } else {
        setToast('主控服务未连接，已保留当前本地可编辑分场剧本', 'warning');
      }
    } catch (err) {
      setToast(`AI 编剧生成失败：${formatApiError(err)}`, 'error');
    } finally {
      setAiBusy(false);
    }
  };

  const handleAiGenerateStoryboard = async () => {
    setAiBusy(true);
    try {
      if (backendOnline) {
        const res = await narralumeApi.aiGenerateStoryboard(project.id, {
          duration_seconds: durationNum,
          aspect,
          mood,
        });
        await selectProject(project.id);
        setScriptChangedForStoryboard(false);
        setToast(
          res.gpu_pacing?.summary
            ? `${res.gpu_pacing.summary}（共 ${res.gpu_pacing.shot_count ?? (res.project?.shots?.length || 0)} 镜 / ${res.total_frames} 帧）`
            : `AI 分镜完成（共 ${res.total_frames} 帧，已同步时间线并保护锁定镜头）`,
          'success',
        );
      } else {
        setToast('离线预览模式下可直接拖拽或编辑分镜卡片', 'warning');
      }
    } catch (err) {
      setToast(`AI 分镜拆解失败：${formatApiError(err)}`, 'error');
    } finally {
      setAiBusy(false);
    }
  };

  const suggestedTipShot =
    shots.find((s) => !s.locked && (s.prompt || '').trim().length < 36) ||
    shots.find((s) => !s.locked && !s.preview_url) ||
    shots[0];
  const suggestedTipIdx = suggestedTipShot ? shots.indexOf(suggestedTipShot) : -1;

  const isStepReallyDone = (num: number): boolean => {
    if (num === 1) return Boolean((ideaText || project.prompt || '').trim());
    if (num === 2) return scenes.length > 0;
    if (num === 3) return shots.length > 0 || timelineReadyCount > 0;
    if (num === 4) {
      return (
        timelineReadyCount > 0 ||
        shots.some(
          (s) => Boolean(s.preview_url) || ['generated', 'ready', 'succeeded'].includes(String(s.status || '').toLowerCase()),
        )
      );
    }
    return false;
  };

  const handleApplyDirectorTip = async () => {
    const target = suggestedTipShot;
    if (!target) {
      setToast('请先在第 3 步生成或新增至少一个镜头，再执行 AI 导演精修', 'warning');
      return;
    }
    if (backendOnline) {
      try {
        const opt = await narralumeApi.aiOptimizePrompt(project.id, target.prompt, target.id, genCapability);
        await updateShot(project.id, target.id, {
          prompt: opt.optimized_prompt,
          ...(typeof opt.negative_prompt === 'string' && opt.negative_prompt.trim()
            ? { negative_prompt: opt.negative_prompt.trim() }
            : {}),
        });
        setTipApplied(true);
        setToast(`已由 AI 导演精修第 ${shots.indexOf(target) + 1} 镜画面语言`, 'success');
        return;
      } catch (err) {
        setToast(`AI 导演精修接口暂不可用（${formatApiError(err)}），已应用本地镜头构图润色`, 'warning');
      }
    }
    await updateShot(project.id, target.id, {
      title: target.title || '特写 · 情绪近景',
      prompt: `${target.prompt} 镜头再推近至肩上特写，放大微表情与环境光影层次。`,
    });
    setTipApplied(true);
    if (!backendOnline) {
      setToast('已应用本地导演建议并更新镜头构图', 'success');
    }
  };

  const handleConfirmNext = async () => {
    if (step === 1) {
      if (dictationFlushTimerRef.current) {
        clearTimeout(dictationFlushTimerRef.current);
        dictationFlushTimerRef.current = null;
      }
      const promptTrimmed = ideaText.trim();
      const existingLogline = String(project.script_data?.logline || '').trim();
      const needsScriptSync =
        scenes.length === 0 ||
        step1ChangedForScript ||
        (Boolean(promptTrimmed) && Boolean(existingLogline) && promptTrimmed !== existingLogline && ideaDirtyRef.current);
      ideaDirtyRef.current = false;
      titleDirtyRef.current = false;
      await updateProjectSettings(project.id, {
        style_mood: mood,
        genre,
        aspect,
        duration_seconds: durationNum,
        series_title: seriesTitle,
        title: seriesTitle,
        prompt: ideaText,
      });
      if (backendOnline && needsScriptSync) {
        scenesDirtyRef.current = false;
        setAiBusy(true);
        try {
          await narralumeApi.aiGenerateScript(project.id, {
            prompt: ideaText || project.prompt || project.title,
            genre,
            mood,
            duration_seconds: durationNum,
            aspect,
          });
          await selectProject(project.id);
          await loadCharacters(project.id);
          setStep1ChangedForScript(false);
          setScriptChangedForStoryboard(true);
          setToast('已按最新创意与目标时长同步生成分场剧本与角色锁', 'success');
        } catch (err) {
          setToast(`按最新创意自动生成剧本失败：${formatApiError(err)}（可在第 2 步手动编辑或重试）`, 'error');
        } finally {
          setAiBusy(false);
        }
      }
      await updateGuidedStep(project.id, 2);
      return;
    }
    if (step === 2) {
      const hadDirtyScenes = scenesDirtyRef.current;
      if (scenes.length > 0) {
        scenesDirtyRef.current = false;
        await updateScriptOutline(
          project.id,
          ideaText || project.title,
          scenes.map((sc, idx) => ({
            scene_no: idx + 1,
            scene_id: sc.scene_id,
            title: sc.title,
            location: sc.location,
            summary: sc.summary,
            dialogues: sc.dialogues,
          })),
        );
      }
      if (backendOnline && (shots.length === 0 || scriptChangedForStoryboard || hadDirtyScenes)) {
        setAiBusy(true);
        try {
          await narralumeApi.aiGenerateStoryboard(project.id, {
            duration_seconds: durationNum,
            aspect,
            mood,
          });
          await selectProject(project.id);
          setScriptChangedForStoryboard(false);
          setToast(`已按最新剧本与 ${durationNum} 秒目标时长同步拆解分镜`, 'success');
        } catch (err) {
          setToast(`按剧本自动拆解分镜失败：${formatApiError(err)}（可在第 3 步手动添加或重试）`, 'error');
        } finally {
          setAiBusy(false);
        }
      }
      await updateGuidedStep(project.id, 3);
      return;
    }
    if (step === 3) {
      setAwaitingBatchConfirm(true);
      await updateGuidedStep(project.id, 4);
      setToast('已确认分镜并进入第 4 步生成准备区，请核对出图/出视频模式后点击「立即开始批量生成」', 'info');
      return;
    }
    if (step === 4) {
      await updateGuidedStep(project.id, 5);
      return;
    }
    navigate(`/projects/${project.id}/manual`);
  };

  const renderLiveSamplingNote = () => {
    if (livePreview.hasLivePreview) {
      return `引擎已推回第 ${livePreview.step}/${livePreview.totalSteps || '?'} 步实时采样预览帧，渲染完成后将自动写入当前分镜与时间线。`;
    }
    if (!livePreview.livePreviewEnabled || livePreview.engineNote.includes('已手动关闭')) {
      return (
        <>
          实时预览已按省流模式暂停（
          <button
            type="button"
            onClick={() => livePreview.setLivePreviewEnabled(true)}
            className="font-medium text-[var(--accent)] underline hover:opacity-80"
          >
            点击随时开启
          </button>
          ）
        </>
      );
    }
    return livePreview.engineNote || '已提交推理队列，等待显卡回传采样预览帧。';
  };

  return (
    <AppShell inWorkspace>
      <div className={`flex min-h-full flex-col bg-[var(--bg)] ${step === 4 && hasActiveGuidedJobs ? 'pb-24' : ''}`}>
        {/* Razor-Slim 44px Unified Hairline Stepper Bar (Zero stacked ribbons above workspace) */}
        <div className="sticky top-0 z-20 flex h-[44px] shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--surface)]/80 px-5 backdrop-blur-md">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
            {STEPS.map((s, idx) => {
              const done = s.num < step && isStepReallyDone(s.num);
              const skipped = s.num < step && !isStepReallyDone(s.num);
              const current = s.num === step;
              return (
                <React.Fragment key={s.num}>
                  <button
                    type="button"
                    data-testid={`guided-step-${s.num}`}
                    onClick={() => void handleGoToStep(s.num)}
                    title={skipped ? `「${s.label}」尚未补齐内容，点击可返回完善` : undefined}
                    className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-medium transition-colors ${
                      current
                        ? 'bg-[var(--accent)] text-[var(--on-accent)] shadow-2xs'
                        : done
                          ? 'text-[var(--text)] hover:bg-[var(--surface-raised)]'
                          : skipped
                            ? 'text-[var(--warning)] hover:bg-[var(--surface-raised)]'
                            : 'text-[var(--muted-dim)] hover:text-[var(--muted)]'
                    }`}
                  >
                    <span
                      className={`timecode flex h-4.5 w-4.5 items-center justify-center rounded-full text-[10px] font-semibold ${
                        current
                          ? 'bg-white/20 text-[var(--on-accent)]'
                          : done
                            ? 'bg-[var(--success)] text-white'
                            : skipped
                              ? 'border border-[var(--warning)] bg-[var(--warning)]/15 text-[var(--warning)]'
                              : 'border border-[var(--border)] text-[var(--muted-dim)]'
                      }`}
                    >
                      {done ? <Check className="h-2.5 w-2.5" /> : s.num}
                    </span>
                    <span className="whitespace-nowrap">{s.label}</span>
                  </button>
                  {idx < STEPS.length - 1 && (
                    <div
                      className={`h-px w-5 shrink-0 transition-colors sm:w-8 ${
                        s.num < step ? 'bg-[var(--accent)]/55' : 'bg-[var(--border-subtle)]'
                      }`}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </div>
          <div className="hidden shrink-0 items-center gap-2.5 text-[11.5px] text-[var(--muted)] md:flex">
            <span className="timecode">{aspect} · {durationNum}s</span>
            <span className="h-3 w-px bg-[var(--border-subtle)]" />
            <span>第 {project.episode_number || 1} 集</span>
            {boundPackIds.length > 0 && (
              <>
                <span className="h-3 w-px bg-[var(--border-subtle)]" />
                <span className="text-[var(--text)]">已绑 {boundPackIds.length} 对象</span>
              </>
            )}
          </div>
        </div>

        {/* Workspace Stage Container */}
        <div className="mx-auto flex w-full max-w-[1360px] flex-1 flex-col gap-5 px-5 py-6 md:px-7">
        {/* Step 1: Spacious Editorial Brief Canvas + Live Aspect Preview & Real Studio Cast/Scene Binder */}
        {step === 1 && (
          <div className="mx-auto w-full max-w-[1280px] space-y-6">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_380px] lg:items-start">
            {/* Left: Clean Editorial Brief Canvas (Zero heavy nested boxes) */}
            <div className="min-w-0 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text)]">1. 核心创意与系列题材设定</h2>
                  <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--muted)]">
                    第 {project.episode_number || 1} 集
                  </span>
                </div>
                <span className="text-[11.5px] text-[var(--muted-dim)]">
                  自动按剧本节奏与本机算力拆解单镜（3–5 秒/镜）
                </span>
              </div>

              {/* Single Crisp 4-Field Metadata Row */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="space-y-1.5 text-[11.5px] text-[var(--muted)]">
                  <span>所属系列 / 短剧名称</span>
                  <input
                    type="text"
                    value={seriesTitle}
                    onChange={(e) => {
                      titleDirtyRef.current = true;
                      setStep1ChangedForScript(true);
                      setSeriesTitle(e.target.value);
                    }}
                    onBlur={() => {
                      if (titleDirtyRef.current) {
                        const snapshot = seriesTitleRef.current;
                        void updateProjectSettings(project.id, { title: snapshot, series_title: snapshot }).then(() => {
                          if (seriesTitleRef.current === snapshot) titleDirtyRef.current = false;
                        });
                      }
                    }}
                    className="h-[34px] w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 text-[13px] text-[var(--text)] transition focus:border-[var(--accent)]"
                  />
                </label>
                <div className="space-y-1.5 text-[11.5px] text-[var(--muted)]">
                  <span>作品题材</span>
                  <StudioSelect
                    value={genre}
                    onValueChange={(v) => {
                      setGenre(v);
                      setStep1ChangedForScript(true);
                      void updateProjectSettings(project.id, { genre: v, prompt: ideaText, title: seriesTitle });
                    }}
                    className="w-full"
                    options={[
                      { value: 'cinema_short', label: '电影感剧情短片' },
                      { value: 'short_drama', label: '多集竖屏短剧' },
                      { value: 'documentary', label: '自然人文纪实' },
                      { value: 'brand_film', label: '商业品牌短片' },
                    ]}
                  />
                </div>
                <div className="space-y-1.5 text-[11.5px] text-[var(--muted)]">
                  <span>输出画幅</span>
                  <StudioSelect
                    testId="guided-aspect-select"
                    value={aspect}
                    onValueChange={(v) => {
                      setStep1ChangedForScript(true);
                      setScriptChangedForStoryboard(true);
                      void updateProjectSettings(project.id, {
                        aspect: v,
                        prompt: ideaText,
                        title: seriesTitle,
                        genre,
                        style_mood: mood,
                      });
                    }}
                    className="w-full whitespace-nowrap"
                    options={[
                      { value: '16:9', label: '16:9 横屏' },
                      { value: '9:16', label: '9:16 竖屏' },
                      { value: '1:1', label: '1:1 方屏' },
                    ]}
                  />
                </div>
                <div className="space-y-1.5 text-[11.5px] text-[var(--muted)]">
                  <span>单集总时长</span>
                  <StudioSelect
                    testId="guided-duration-select"
                    value={durationSec}
                    onValueChange={(v) => {
                      setStep1ChangedForScript(true);
                      setScriptChangedForStoryboard(true);
                      void updateProjectSettings(project.id, {
                        duration_seconds: Number(v),
                        prompt: ideaText,
                        title: seriesTitle,
                        genre,
                        style_mood: mood,
                      });
                    }}
                    className="w-full whitespace-nowrap"
                    options={(() => {
                      const base = [
                        { value: '15', label: '15 秒' },
                        { value: '30', label: '30 秒' },
                        { value: '60', label: '60 秒' },
                        { value: '90', label: '90 秒' },
                        { value: '180', label: '3 分钟' },
                      ];
                      return base.some((o) => o.value === durationSec)
                        ? base
                        : [{ value: durationSec, label: `${durationSec} 秒` }, ...base];
                    })()}
                  />
                </div>
              </div>

              {/* Generous Editorial Story Brief Surface */}
              <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] transition focus-within:border-[var(--accent)]">
                <textarea
                  rows={7}
                  data-testid="guided-idea-textarea"
                  value={ideaText}
                  onChange={(e) => {
                    ideaDirtyRef.current = true;
                    setStep1ChangedForScript(true);
                    setIdeaText(e.target.value);
                  }}
                  onBlur={() => {
                    if (ideaDirtyRef.current) {
                      const snapshot = ideaTextRef.current;
                      void updateProjectSettings(project.id, { prompt: snapshot }).then(() => {
                        if (ideaTextRef.current === snapshot) ideaDirtyRef.current = false;
                      });
                    }
                  }}
                  placeholder="用自然语言描述你想拍的故事、人物关系、情绪起伏与关键视觉画面……"
                  className="composer-input w-full resize-y bg-transparent px-5 pt-4 pb-3 text-[15px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg)]/40 px-4 py-2 text-[11.5px] text-[var(--muted)]">
                  <span className="timecode">
                    目标 {durationNum}s · 预估 ~{estimatedShotCount} 镜 · {ideaText.trim().length} 字
                  </span>
                  <div ref={voiceDictationWrapRef} className="inline-flex">
                    <VoiceDictationButton
                      value={ideaText}
                      onChange={(nextText) => {
                        ideaDirtyRef.current = true;
                        setStep1ChangedForScript(true);
                        ideaTextRef.current = nextText;
                        setIdeaText(nextText);
                        if (dictationFlushTimerRef.current) clearTimeout(dictationFlushTimerRef.current);
                        dictationFlushTimerRef.current = setTimeout(() => {
                          dictationFlushTimerRef.current = null;
                          if (!ideaDirtyRef.current) return;
                          const snapshot = ideaTextRef.current;
                          void updateProjectSettings(project.id, { prompt: snapshot }).then(() => {
                            if (ideaTextRef.current === snapshot) ideaDirtyRef.current = false;
                          });
                        }, 550);
                      }}
                      variant="pill"
                      tone="surface"
                      label="麦克风口述创意"
                      testId="guided-voice-dictation-btn"
                    />
                  </div>
                </div>
              </div>

              {/* Mood Chips */}
              <div className="space-y-2">
                <div className="text-[12px] font-medium text-[var(--muted)]">影片氛围定调</div>
                <div className="flex flex-wrap items-center gap-2">
                  {['冷调电影感', '纪录片自然光', '都市悬疑短剧', '温暖抒情胶片'].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setMood(m);
                        setStep1ChangedForScript(true);
                        void updateProjectSettings(project.id, { style_mood: m, prompt: ideaText, title: seriesTitle });
                      }}
                      className={`rounded-full px-4 py-1.5 text-[12.5px] font-medium transition ${
                        mood === m
                          ? 'btn-iris'
                          : 'border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              {/* Primary Step 1 Actions right in reach (No duplicate bottom footer on Step 1) */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await flushCurrentStepEdits();
                      navigate('/');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--muted)] transition hover:border-[var(--border)] hover:text-[var(--text)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>返回首页</span>
                  </button>
                  <button
                    type="button"
                    disabled={aiBusy}
                    title={aiBusy ? 'AI 正在构思创意方向，请稍候…' : '由 AI 结合当前题材生成 3 组可选创意'}
                    onClick={handleAiIdeate}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-40"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>{aiBusy ? '构思中…' : 'AI 构思 3 组创意'}</span>
                  </button>
                </div>
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={handleConfirmNext}
                  className="btn-iris inline-flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium disabled:opacity-50"
                >
                  <span>{aiBusy ? '正在保存并同步…' : '保存并进入下一步'}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>

              {aiConcepts.length > 0 && (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                  {aiConcepts.map((c) => (
                    <button
                      key={c.concept_id || c.title}
                      type="button"
                      onClick={() => {
                        const nextTxt = `${c.logline}\n开场钩子：${c.hook_3s || ''}`;
                        ideaDirtyRef.current = true;
                        setStep1ChangedForScript(true);
                        setIdeaText(nextTxt);
                        void updateProjectSettings(project.id, { prompt: nextTxt });
                        setToast(`已选用创意方向：${c.title}`, 'success');
                      }}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5 text-left text-[12px] transition hover:border-[var(--accent)]"
                    >
                      <div className="font-semibold text-[var(--text)]">{c.title}</div>
                      <p className="mt-1 line-clamp-3 leading-relaxed text-[var(--muted)]">{c.logline}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Right (380px): Live Interactive Aspect Preview + Real Studio Cast/Scene Binder */}
            <aside className="space-y-5">
              {/* Live Interactive Aspect Composition Stage */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text)]">实时画幅与视觉定调</span>
                  <span className="timecode text-[11px] text-[var(--muted)]">
                    {aspect} · {aspectResolutionLabel}
                  </span>
                </div>
                <div className="flex min-h-[218px] items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3">
                  <div
                    className={`relative overflow-hidden rounded-xl border border-white/12 shadow-xl transition-all duration-300 ${
                      aspect === '9:16'
                        ? 'aspect-[9/16] h-[236px]'
                        : aspect === '1:1'
                          ? 'aspect-square h-[214px]'
                          : 'aspect-[16/9] w-full'
                    }`}
                    style={
                      shots[0]?.preview_url || project.cover_url
                        ? undefined
                        : { background: moodAtmosphere.gradient }
                    }
                  >
                    {shots[0]?.preview_url || project.cover_url ? (
                      <MediaPreview src={shots[0]?.preview_url || project.cover_url} alt={seriesTitle || project.title} className="h-full w-full object-cover" />
                    ) : (
                      <>
                        <img
                          src={moodAtmosphere.artwork}
                          alt={mood}
                          className="absolute inset-0 h-full w-full object-cover opacity-55 transition-opacity duration-500"
                        />
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/78 via-black/28 to-black/35" />
                        {/* Subtle Rule-of-Thirds Cinema Composition Guides */}
                        <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-20">
                          <div className="border-r border-b border-white/25" />
                          <div className="border-r border-b border-white/25" />
                          <div className="border-b border-white/25" />
                          <div className="border-r border-b border-white/25" />
                          <div className="border-r border-b border-white/25" />
                          <div className="border-b border-white/25" />
                          <div className="border-r border-white/25" />
                          <div className="border-r border-white/25" />
                          <div />
                        </div>
                        <div className="pointer-events-none absolute left-3 top-2.5 flex items-center gap-1.5 text-[10px] text-white/75">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--cinema-mark)]" />
                          <span className="timecode font-medium tracking-wider">{aspect} · {durationNum}s</span>
                        </div>
                        <div className="pointer-events-none absolute inset-x-3.5 top-1/2 -translate-y-1/2 space-y-1 text-center">
                          <div className="text-[10.5px] font-medium tracking-wide text-white/60">{moodAtmosphere.note}</div>
                          {ideaText.trim() && (
                            <p className="mx-auto line-clamp-2 max-w-[92%] text-[11.5px] leading-relaxed text-white/85">
                              “{ideaText.trim()}”
                            </p>
                          )}
                        </div>
                      </>
                    )}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/82 via-black/35 to-transparent px-3.5 pb-2.5 pt-7 text-white">
                      <div className="flex items-center justify-between gap-2 text-[10.5px] text-white/70">
                        <span>{mood}</span>
                        <span>第 {project.episode_number || 1} 集</span>
                      </div>
                      <div className="mt-0.5 truncate text-[13.5px] font-semibold tracking-tight">
                        {seriesTitle || project.title}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Single Quiet Pacing Readout Strip */}
                <div className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] py-2 text-center">
                  <div className="px-2">
                    <div className="text-[10.5px] text-[var(--muted)]">预估镜头</div>
                    <div data-testid="guided-estimated-shots" className="timecode mt-0.5 text-[13.5px] font-semibold text-[var(--text)]">
                      ~{estimatedShotCount} 镜
                    </div>
                  </div>
                  <div className="px-2">
                    <div className="text-[10.5px] text-[var(--muted)]">单镜节奏</div>
                    <div className="timecode mt-0.5 text-[13.5px] font-semibold text-[var(--text)]">3–5 秒</div>
                  </div>
                  <div className="px-2">
                    <div className="text-[10.5px] text-[var(--muted)]">分场剧本</div>
                    <div className="timecode mt-0.5 text-[13.5px] font-semibold text-[var(--text)]">{scenes.length} 场</div>
                  </div>
                </div>
              </div>

              {/* Real Studio Cast / Scene Pack Binder (narralumeApi.listReferencePacks) */}
              <div
                data-testid="guided-step1-cast-binder"
                className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span className="text-[13px] font-semibold text-[var(--text)]">角色与场景参考绑定</span>
                    {studioPacks.length > 0 && (
                      <span className="timecode rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                        {studioPacks.length}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('/media?tab=packs')}
                    className="inline-flex items-center gap-1 text-[11.5px] text-[var(--muted)] transition hover:text-[var(--text)]"
                  >
                    <span>参考库</span>
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </div>

                {studioPacksLoading && studioPacks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-4 text-center text-[11.5px] text-[var(--muted)]">
                    正在同步工作室角色与场景参考包…
                  </div>
                ) : studioPacks.length > 0 ? (
                  <div className="max-h-[250px] space-y-1.5 overflow-y-auto pr-0.5">
                    {studioPacks.slice(0, 8).map((pack) => {
                      const meta = GUIDED_PACK_META[pack.pack_type] || GUIDED_PACK_META.character;
                      const PackIcon = meta.icon;
                      const coverAssetId = pack.ref_asset_ids?.[0];
                      const coverUrl = coverAssetId ? `/api/v1/assets/${coverAssetId}/content` : undefined;
                      const isBound = boundPackIds.includes(pack.id);
                      const isInspectingPack = selectedStudioObject?.kind === 'pack' && selectedStudioObject.id === pack.id;
                      return (
                        <div
                          key={pack.id}
                          data-testid={`guided-step1-pack-${pack.id}`}
                          className={`group flex items-center gap-2.5 rounded-xl border p-2 transition ${
                            isInspectingPack
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--surface)] hover:border-[var(--border)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              inspectStudioObject({
                                kind: 'pack',
                                id: pack.id,
                                packType: pack.pack_type,
                                name: pack.name,
                                projectId: project.id,
                                pack,
                              })
                            }
                            title="点击打开对象操控台预览或微调角色/场景设定"
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--surface-raised)]">
                              {coverUrl ? (
                                <MediaPreview compact src={coverUrl} alt={pack.name} className="h-full w-full object-cover" />
                              ) : (
                                <PackIcon className="h-4 w-4 text-[var(--muted)]" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12.5px] font-medium text-[var(--text)]">{pack.name}</span>
                                <span className="shrink-0 rounded bg-[var(--surface-raised)] px-1.5 py-0.5 text-[9.5px] text-[var(--muted)]">
                                  {meta.label}
                                </span>
                              </div>
                              <div className="mt-0.5 truncate text-[11px] text-[var(--muted-dim)]">
                                {pack.description || (pack.ref_asset_ids?.length ? `${pack.ref_asset_ids.length} 张参考图 · 点击精调` : '点击打开对象操控台')}
                              </div>
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleBindPack(pack)}
                            className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                              isBound
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                            }`}
                          >
                            {isBound ? '已绑定' : '绑定'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-2.5 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--surface)]/60 p-3.5 text-[11.5px] text-[var(--muted)]">
                    {characters.length > 0 ? (
                      <div className="space-y-1.5">
                        <div className="font-medium text-[var(--text)]">当前工程已登记角色锁</div>
                        <div className="flex flex-wrap gap-1.5">
                          {characters.slice(0, 4).map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() =>
                                inspectStudioObject({
                                  kind: 'character_bible',
                                  id: c.id || c.name,
                                  name: c.name,
                                  role: c.role,
                                  appearance: c.appearance,
                                  costume: c.costume,
                                  voice: c.voice,
                                  expression: c.expression,
                                  projectId: project.id,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                            >
                              <Lock className="h-2.5 w-2.5 text-[var(--accent)]" />
                              <span>{c.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <p className="leading-relaxed">
                        {isCoastProject
                          ? '可在参考库创建主角与场景参考包，从第 1 步即锁定跨镜人物外形与视觉基调。'
                          : '从第 1 步即可绑定已有角色、服装或场景参考包；若暂未建库，第 2 步也会按剧本自动生成角色锁。'}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => navigate('/media?tab=packs')}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        <Plus className="h-3 w-3" />
                        <span>新建角色 / 场景包</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openStudioDrawer('image', {
                            promptPrefill: `${seriesTitle || project.title} 概念定妆与视觉氛围图：${ideaText || mood}`,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                      >
                        <ImageIcon className="h-3 w-3" />
                        <span>AI 生成氛围图</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </div>

          {/* Living Project Filmstrip Blueprint below Step 1 so the user sees their actual work at a glance */}
          {shots.length > 0 && (
            <section className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
              <div className="flex items-center justify-between gap-2 text-[12.5px]">
                <span className="font-semibold text-[var(--text)]">当前工程已建立分镜蓝图（共 {shots.length} 镜）</span>
                <button
                  type="button"
                  onClick={() => void handleGoToStep(3)}
                  className="text-[12px] font-medium text-[var(--accent)] hover:underline"
                >
                  直接进入分镜板精调 →
                </button>
              </div>
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {shots.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => void handleGoToStep(3)}
                    className="group relative aspect-[16/10] w-[164px] shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#10100F] text-left hover:border-[var(--accent)]"
                  >
                    <MediaPreview compact src={s.preview_url} alt={s.title} className="h-full w-full object-cover opacity-85 group-hover:opacity-100" />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/82 via-transparent to-transparent" />
                    <span className="timecode absolute left-2 top-1.5 rounded bg-black/68 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <div className="absolute inset-x-2 bottom-1.5 truncate text-[11px] font-medium text-white">{s.title}</div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Quiet Collapsible Footer Slot for AI Creative Ideator (Zero stacked top ribbon) */}
          <div className="border-t border-[var(--border-subtle)] pt-3">
            <WorkstationAgentStrip
              compact
              station="guided_step1"
              projectId={project.id}
              agents={[
                {
                  role: 'creative_ideator',
                  label: '爆款创意策划',
                  actionLabel: 'AI 创意策划专家',
                  hint: '根据当前题材、画幅与目标时长，生成高完播率创意方向与 3 秒开场钩子',
                },
              ]}
              buildPrompt={() =>
                `项目名称：《${seriesTitle || project.title}》\n题材：${genre}，氛围：${mood}，画幅：${aspect}，目标时长：${durationNum} 秒（约 ${estimatedShotCount} 镜）。\n当前创意文案：${ideaText || project.prompt || '尚未填写具体故事'}\n请帮我提炼更具视觉冲突与情绪钩子的创意方向与开场画面。`
              }
              buildContext={() => ({
                title: seriesTitle,
                genre,
                mood,
                aspect,
                duration_seconds: durationNum,
                estimated_shots: estimatedShotCount,
              })}
              onApplyResult={(_role, data) => {
                const sd = data.structured_data || {};
                const concepts = Array.isArray(sd.concepts) ? (sd.concepts as Array<Record<string, unknown>>) : [];
                const first = concepts[0];
                let nextText = '';
                if (first) {
                  const logline = String(first.logline || first.summary || '').trim();
                  const hook = String(first.hook_3s || first.hook || '').trim();
                  nextText = [logline, hook ? `开场钩子：${hook}` : ''].filter(Boolean).join('\n');
                } else {
                  nextText = [data.summary, ...(data.suggestions || []).slice(0, 2)].filter(Boolean).join('\n');
                }
                if (nextText) {
                  ideaDirtyRef.current = true;
                  ideaTextRef.current = nextText;
                  setIdeaText(nextText);
                  setStep1ChangedForScript(true);
                  void updateProjectSettings(project.id, { prompt: nextText, aspect, duration_seconds: durationNum });
                }
              }}
              applyLabel="一键填入创意文案"
            />
          </div>
          </div>
        )}

        {/* Step 2: Editable Multi-Scene, Dialogue Script Editor & Character/Costume Lock */}
        {step === 2 && (
          <div className="space-y-4">
            {step1ChangedForScript && scenes.length > 0 && (
              <div className="surface-card flex flex-wrap items-center justify-between gap-3 border-[var(--accent)]/50 bg-[var(--accent-soft)]/50 px-4 py-3 text-[12.5px]">
                <span className="text-[var(--text)]">
                  检测到第 1 步创意文案、画幅（{aspect}）或目标时长（{durationNum} 秒）已更新，当前剧本可能仍为旧内容。
                </span>
                <button
                  type="button"
                  disabled={aiBusy}
                  title={aiBusy ? 'AI 编剧正在重新生成剧本，请稍候…' : '按第 1 步最新创意与目标时长重新生成分场剧本与角色锁'}
                  onClick={handleAiGenerateScript}
                  className="btn-iris shrink-0 rounded-full px-3.5 py-1 text-[12px] font-medium disabled:opacity-40"
                >
                  {aiBusy ? '重新生成中…' : '一键按最新创意重写剧本'}
                </button>
              </div>
            )}

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_290px]">
            <div className="space-y-3.5">
              {/* Step 2 Character Bible & Costume Lock Cards */}
              <section
                data-testid="guided-character-lock-panel"
                className="surface-card scroll-mt-16 space-y-3 p-4 md:p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-[var(--accent)]" />
                    <h3 className="text-[15px] font-semibold text-[var(--text)]">角色人设与服装锁</h3>
                    <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                      {characters.length} 位角色已锁定
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="guided-add-character-btn"
                    onClick={openNewCharacterForm}
                    className="flex items-center gap-1 rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-1 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>新增角色锁</span>
                  </button>
                </div>

                {charFormOpen && (
                  <div className="space-y-2.5 rounded-xl border border-[var(--accent)]/50 bg-[var(--bg)]/80 p-3.5 text-[12.5px]">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--text)]">
                        {editingCharName ? `编辑角色锁：${editingCharName}` : '新增角色人设与服装定妆锁'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setCharFormOpen(false)}
                        className="text-[var(--muted)] hover:text-[var(--text)]"
                        aria-label="关闭角色编辑表单"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        data-testid="guided-char-name-input"
                        value={charNameInput}
                        onChange={(e) => setCharNameInput(e.target.value)}
                        placeholder="角色姓名（如：林澈 / 主角）"
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] text-[var(--text)]"
                      />
                      <input
                        type="text"
                        data-testid="guided-char-role-input"
                        value={charRoleInput}
                        onChange={(e) => setCharRoleInput(e.target.value)}
                        placeholder="角色定位（如：主角 / 配角 / 记者）"
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] text-[var(--text)]"
                      />
                    </div>
                    <input
                      type="text"
                      data-testid="guided-char-appearance-input"
                      value={charAppearanceInput}
                      onChange={(e) => setCharAppearanceInput(e.target.value)}
                      placeholder="外观特征（年龄、发型、五官与气质，例如：26岁东亚女性，齐肩微卷黑发，眼神坚毅）"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] text-[var(--text)]"
                    />
                    <input
                      type="text"
                      data-testid="guided-char-costume-input"
                      value={charCostumeInput}
                      onChange={(e) => setCharCostumeInput(e.target.value)}
                      placeholder="标志服装与道具锁（例如：锈棕连帽防风大衣 + 复古胶片相机，全程保持不变）"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] text-[var(--text)]"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setCharFormOpen(false)}
                        className="rounded-lg border border-[var(--border)] px-3 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        data-testid="guided-char-save-btn"
                        disabled={charSaving}
                        title={charSaving ? '正在保存角色人设与服装锁，请稍候…' : '保存角色外观与服装定妆锁并供第 3 步分镜绑定'}
                        onClick={() => void handleSaveCharacter()}
                        className="btn-iris rounded-lg px-4 py-1 text-[12px] font-medium disabled:opacity-40"
                      >
                        {charSaving ? '保存中…' : '保存角色锁'}
                      </button>
                    </div>
                  </div>
                )}

                {characters.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/45 px-4 py-3 text-[12px] text-[var(--muted)]">
                    尚未检测到角色设定卡片。点击右上角「新增角色锁」或运行「AI 按创意生成分场剧本」后，角色外观与服装锁将清晰呈现在此，供第 3 步逐镜绑定。
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {(() => {
                      const savedSettingsChars = Array.isArray((project.settings as Record<string, unknown> | undefined)?.characters)
                        ? ((project.settings as Record<string, unknown>).characters as Array<Record<string, unknown>>)
                        : [];
                      return characters.map((ch) => {
                        const savedChar = savedSettingsChars.find(
                          (sc) =>
                            String(sc.id || '').trim() === String(ch.id || '').trim() ||
                            String(sc.name || '').trim().toLowerCase() === ch.name.trim().toLowerCase(),
                        );
                        const chRaw = ch as unknown as Record<string, unknown>;
                        const savedVoice =
                          (savedChar?.voice ? String(savedChar.voice).trim() : '') ||
                          (chRaw.voice ? String(chRaw.voice).trim() : '') ||
                          undefined;
                        const savedExpression =
                          (savedChar?.expression ? String(savedChar.expression).trim() : '') ||
                          (chRaw.expression ? String(chRaw.expression).trim() : '') ||
                          undefined;
                        const effectiveCostume =
                          (savedChar?.costume ? String(savedChar.costume).trim() : '') || ch.costume;
                        const charKeyId = ch.id || ch.name;
                        const isInspectingChar =
                          selectedStudioObject?.kind === 'character_bible' &&
                          (selectedStudioObject.id === charKeyId || selectedStudioObject.name === ch.name);
                        return (
                          <div
                            key={ch.id}
                            className={`flex flex-col justify-between gap-2 rounded-xl border bg-[var(--bg)]/60 p-3 text-[12px] transition ${
                              isInspectingChar
                                ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/35'
                                : 'border-[var(--border-subtle)]'
                            }`}
                          >
                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <Lock className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                  <span className="truncate font-semibold text-[var(--text)]">{ch.name}</span>
                                  <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                                    {ch.role}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openEditCharacterForm({ ...ch, costume: effectiveCostume })}
                                  className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--accent)]"
                                >
                                  <Pencil className="h-3 w-3" />
                                  <span>编辑</span>
                                </button>
                              </div>
                              <div className="text-[11.5px] text-[var(--muted)]">
                                <strong className="text-[var(--text)]/85">外观：</strong>
                                {ch.appearance || '保持人物五官与发色跨镜一致'}
                              </div>
                              <div className="text-[11.5px] text-[var(--muted)]">
                                <strong className="text-[var(--text)]/85">服装：</strong>
                                {effectiveCostume || '保持标志性服装款式一致'}
                              </div>
                              {(savedVoice || savedExpression) && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                  {savedVoice && (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                                      <Volume2 className="h-2.5 w-2.5" />
                                      <span>声线：{VOICE_PRESET_LABELS[savedVoice] || savedVoice}</span>
                                    </span>
                                  )}
                                  {savedExpression && (
                                    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">
                                      <Smile className="h-2.5 w-2.5 text-[var(--accent)]" />
                                      <span>表情：{savedExpression}</span>
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2">
                              <button
                                type="button"
                                data-testid={`guided-char-inspector-btn-${charKeyId}`}
                                title="原地调锁脸强度、服装造型、专属声线与表情"
                                onClick={() => {
                                  const existingSettingsChars = Array.isArray(
                                    (project.settings as Record<string, unknown> | undefined)?.characters,
                                  )
                                    ? ((project.settings as Record<string, unknown>).characters as Array<Record<string, unknown>>)
                                    : [];
                                  const alreadyPresent = existingSettingsChars.some(
                                    (c) =>
                                      String(c.id || c.name || '') === charKeyId ||
                                      String(c.name || '') === ch.name,
                                  );
                                  if (!alreadyPresent) {
                                    useStudioStore.setState((s) => ({
                                      projects: s.projects.map((p) =>
                                        p.id === project.id
                                          ? {
                                              ...p,
                                              settings: {
                                                ...p.settings,
                                                characters: [
                                                  ...existingSettingsChars,
                                                  {
                                                    id: charKeyId,
                                                    name: ch.name,
                                                    role: ch.role,
                                                    appearance: ch.appearance,
                                                    costume: effectiveCostume,
                                                    ...(savedVoice ? { voice: savedVoice } : {}),
                                                    ...(savedExpression ? { expression: savedExpression } : {}),
                                                  },
                                                ],
                                              },
                                            }
                                          : p,
                                      ),
                                    }));
                                  }
                                  inspectStudioObject({
                                    kind: 'character_bible',
                                    id: charKeyId,
                                    name: ch.name,
                                    role: ch.role,
                                    appearance: ch.appearance,
                                    costume: effectiveCostume,
                                    voice: savedVoice,
                                    expression: savedExpression,
                                    projectId: project.id,
                                  });
                                }}
                                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                                  isInspectingChar
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                    : 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]'
                                }`}
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                <span>人物操控台</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openStudioDrawer('image', {
                                    promptPrefill: `角色定妆图：${ch.name}（${ch.role}），外观：${ch.appearance || '五官清晰、气质鲜明'}，服装：${effectiveCostume || '标志性服装'}，电影人物设定图，半身正面棚拍柔光，跨镜外观一致`,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                              >
                                <ImageIcon className="h-3 w-3" />
                                <span>AI 生成定妆图</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => navigate('/media?tab=packs')}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>前往角色参考库</span>
                              </button>
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                )}
              </section>

              {scenes.length === 0 && (
                <div className="surface-card scroll-mt-16 flex flex-col items-center justify-center gap-3 p-8 text-center">
                  <Sparkles className="h-7 w-7 text-[var(--accent)]" />
                  <div className="text-[15px] font-semibold text-[var(--text)]">还没有分场剧本</div>
                  <p className="max-w-[420px] text-[12.5px] text-[var(--muted)]">
                    根据您的创意「{(ideaText || project.title).slice(0, 40)}」，一键让 AI 编剧拆出分场与对白，或手动新增第一场。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={aiBusy}
                      title={aiBusy ? 'AI 编剧正在生成分场剧本，请稍候…' : '根据第 1 步创意与时长一键生成分场剧本和角色锁'}
                      onClick={handleAiGenerateScript}
                      className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>{aiBusy ? '正在生成剧本…' : 'AI 一键生成分场剧本'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        scenesDirtyRef.current = true;
                        setScriptChangedForStoryboard(true);
                        setScenes([
                          {
                            scene_id: 'scene-01',
                            title: '第一场 · 开场建立',
                            location: '主场景 · 日/夜',
                            summary: ideaText || '开场建立人物处境与视觉悬念。',
                            dialogues: [{ speaker: characters[0]?.name || '主角', line: '' }],
                          },
                        ]);
                      }}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      手动创建第一场
                    </button>
                  </div>
                </div>
              )}
              {scenes.map((sc, idx) => (
                <div key={sc.scene_id} className="surface-card scroll-mt-16 space-y-3 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input
                      type="text"
                      value={sc.title}
                      onChange={(e) => {
                        scenesDirtyRef.current = true;
                        setScriptChangedForStoryboard(true);
                        setScenes((prev) => prev.map((it, i) => (i === idx ? { ...it, title: e.target.value } : it)));
                      }}
                      className="min-w-[200px] flex-1 bg-transparent text-[15.5px] font-semibold text-[var(--text)] focus:outline-none"
                    />
                    <input
                      type="text"
                      value={sc.location}
                      onChange={(e) => {
                        scenesDirtyRef.current = true;
                        setScriptChangedForStoryboard(true);
                        setScenes((prev) => prev.map((it, i) => (i === idx ? { ...it, location: e.target.value } : it)));
                      }}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1 text-[11.5px] text-[var(--muted)]"
                    />
                  </div>
                  <textarea
                    rows={2}
                    value={sc.summary}
                    onChange={(e) => {
                      scenesDirtyRef.current = true;
                      setScriptChangedForStoryboard(true);
                      setScenes((prev) => prev.map((it, i) => (i === idx ? { ...it, summary: e.target.value } : it)));
                    }}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[13px] leading-relaxed text-[var(--text)]"
                  />

                  {/* Dialogue Lines Editor */}
                  <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 p-3">
                    <div className="flex items-center justify-between text-[11.5px] text-[var(--muted)]">
                      <span>场次对白 / 旁白</span>
                      <button
                        type="button"
                        onClick={() => {
                          scenesDirtyRef.current = true;
                          setScriptChangedForStoryboard(true);
                          setScenes((prev) =>
                            prev.map((it, i) =>
                              i === idx
                                ? { ...it, dialogues: [...it.dialogues, { speaker: characters[0]?.name || '主角', line: '' }] }
                                : it,
                            ),
                          );
                        }}
                        className="flex items-center gap-1 text-[var(--accent)] hover:underline"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                        <span>添加台词</span>
                      </button>
                    </div>
                    {sc.dialogues.map((dlg, dIdx) => (
                      <div key={dIdx} className="grid grid-cols-1 gap-2 sm:grid-cols-[120px_1fr]">
                        <input
                          type="text"
                          value={dlg.speaker}
                          onChange={(e) => {
                            scenesDirtyRef.current = true;
                            setScriptChangedForStoryboard(true);
                            setScenes((prev) =>
                              prev.map((it, i) =>
                                i === idx
                                  ? {
                                      ...it,
                                      dialogues: it.dialogues.map((d, j) => (j === dIdx ? { ...d, speaker: e.target.value } : d)),
                                    }
                                  : it,
                              ),
                            );
                          }}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text)]"
                        />
                        <input
                          type="text"
                          value={dlg.line}
                          onChange={(e) => {
                            scenesDirtyRef.current = true;
                            setScriptChangedForStoryboard(true);
                            setScenes((prev) =>
                              prev.map((it, i) =>
                                i === idx
                                  ? {
                                      ...it,
                                      dialogues: it.dialogues.map((d, j) => (j === dIdx ? { ...d, line: e.target.value } : d)),
                                    }
                                  : it,
                              ),
                            );
                          }}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] text-[var(--text)]"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={() => {
                  scenesDirtyRef.current = true;
                  setScriptChangedForStoryboard(true);
                  setScenes((prev) => [
                    ...prev,
                    {
                      scene_id: `scene-0${prev.length + 1}`,
                      title: `第 ${prev.length + 1} 场 · 剧情推进`,
                      location: '主场景',
                      summary: '延续前场因果逻辑与角色造型，推进核心冲突。',
                      dialogues: [{ speaker: characters[0]?.name || '主角', line: '' }],
                    },
                  ]);
                }}
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Plus className="h-4 w-4" />
                <span>添加场次</span>
              </button>
            </div>
            <aside className="surface-card space-y-3 p-5">
              <h2 className="text-[15px] font-semibold">AI 编剧与连续性检查</h2>
              <button
                type="button"
                data-testid="guided-save-script-btn"
                disabled={scenes.length === 0}
                title={scenes.length === 0 ? '请先生成或手动新增至少一场剧本，再保存修改' : '保存当前所有场次与对白到工程版本历史'}
                onClick={async () => {
                  scenesDirtyRef.current = false;
                  await updateScriptOutline(
                    project.id,
                    ideaText || project.title,
                    scenes.map((sc, idx) => ({
                      scene_no: idx + 1,
                      scene_id: sc.scene_id,
                      title: sc.title,
                      location: sc.location,
                      summary: sc.summary,
                      dialogues: sc.dialogues,
                    })),
                  );
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--accent)]/60 bg-[var(--accent-soft)] py-2 text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                <span>保存当前剧本修改</span>
              </button>
              <button
                type="button"
                disabled={aiBusy}
                title={aiBusy ? 'AI 编剧正在生成分场剧本，请稍候…' : '按第 1 步最新创意与目标时长生成分场剧本与角色锁'}
                onClick={handleAiGenerateScript}
                className="btn-iris flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-[13px] font-medium disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>{aiBusy ? 'AI 编剧中…' : 'AI 按创意生成分场剧本'}</span>
              </button>
              <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
                剧本场次与对白修改会自动同步到当前工程版本历史；若后续仅改动单场台词，已锁定的其他镜头不会被误删或重跑。
              </p>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[12px] text-[var(--muted)]">
                <div>当前场次：{scenes.length} 场</div>
                <div className="mt-1">总台词句数：{scenes.reduce((n, s) => n + s.dialogues.length, 0)} 句</div>
                <div className="mt-1">已锁角色数：{characters.length} 位</div>
              </div>
            </aside>
          </div>
          <div className="border-t border-[var(--border-subtle)] pt-3">
            <WorkstationAgentStrip
              compact
              station="guided_step2"
              projectId={project.id}
              agents={[
                { role: 'scriptwriter', label: '首席编剧', actionLabel: '首席编剧建议', hint: '审阅并扩充当前分场结构与戏剧转折' },
                { role: 'dialogue_coach', label: '对白润色', actionLabel: '对白润色指导', hint: '打磨角色台词的口语节奏、潜台词与情绪张力，支持一键填入首场对白' },
                { role: 'character_designer', label: '角色服装圣经', actionLabel: '角色定妆设计', hint: '提取或细化主角与配角的外貌、服装与辨识特征，支持一键写入角色锁' },
              ]}
              buildPrompt={(role) => {
                const sceneDigest = scenes.map((sc, i) => `第${i + 1}场 ${sc.title}（${sc.location}）：${sc.summary}；台词：${sc.dialogues.map((d) => `${d.speaker}：「${d.line}」`).join(' / ')}`).join('\n');
                const charDigest = characters.map((c) => `${c.name}（${c.role}）- 外观：${c.appearance}；服装：${c.costume}`).join('；');
                return `作品：《${seriesTitle || project.title}》（${aspect} · ${durationNum}秒 · ${mood}）\n核心创意：${ideaText || project.prompt}\n现有角色：${charDigest || '暂无'}\n现有分场剧本：\n${sceneDigest || '尚未拆场'}\n请以【${role}】身份给出可直接落地的专业方案。`;
              }}
              buildContext={() => ({
                aspect,
                duration_seconds: durationNum,
                mood,
                scene_count: scenes.length,
                characters: characters.map((c) => ({ name: c.name, role: c.role, costume: c.costume })),
              })}
              onApplyResult={(role, data) => {
                const sd = data.structured_data || {};
                if (role === 'dialogue_coach') {
                  const rawDlgs = Array.isArray(sd.dialogues) ? (sd.dialogues as Array<Record<string, unknown> | string>) : [];
                  const parsedDlgs = rawDlgs
                    .map((item) => {
                      if (typeof item === 'string') {
                        const parts = item.split(/[：:]/);
                        return parts.length >= 2
                          ? { speaker: parts[0].trim() || '主角', line: parts.slice(1).join('：').trim() }
                          : { speaker: '主角', line: item.trim() };
                      }
                      return {
                        speaker: String(item.speaker || item.character || '主角').trim(),
                        line: String(item.line || item.text || item.dialogue || '').trim(),
                      };
                    })
                    .filter((d) => Boolean(d.line));
                  const fallbackLines =
                    parsedDlgs.length > 0
                      ? parsedDlgs
                      : (data.suggestions || [])
                          .map((s) => s.replace(/^[\d.\-、\s]+/, '').trim())
                          .filter(Boolean)
                          .slice(0, 3)
                          .map((line) => ({ speaker: characters[0]?.name || '主角', line }));
                  if (fallbackLines.length > 0) {
                    scenesDirtyRef.current = true;
                    setScriptChangedForStoryboard(true);
                    setScenes((prev) => {
                      if (prev.length === 0) {
                        return [
                          {
                            scene_id: 'scene-01',
                            title: '第一场 · 对白精修',
                            location: '主场景',
                            summary: ideaText || data.summary,
                            dialogues: fallbackLines,
                          },
                        ];
                      }
                      return prev.map((sc, i) => (i === 0 ? { ...sc, dialogues: fallbackLines } : sc));
                    });
                  }
                } else if (role === 'character_designer') {
                  const rawChars = Array.isArray(sd.characters) ? (sd.characters as Array<Record<string, unknown>>) : [];
                  const parsed = rawChars
                    .map((c, idx) => ({
                      id: `agent-char-${Date.now()}-${idx}`,
                      name: String(c.name || '').trim(),
                      role: String(c.role || '主角').trim(),
                      appearance: String(c.appearance || c.look || '保持人物轮廓与发型一致').trim(),
                      costume: String(c.costume || c.wardrobe || '保持标志服装一致').trim(),
                    }))
                    .filter((c) => Boolean(c.name));
                  if (parsed.length > 0) {
                    setCharacters((prev) => {
                      const map = new Map(prev.map((c) => [c.name.toLowerCase(), c]));
                      for (const p of parsed) map.set(p.name.toLowerCase(), p);
                      return Array.from(map.values());
                    });
                    if (backendOnline && project.id !== 'workspace-default' && project.id !== 'coast-light' && !project.id.startsWith('proj-')) {
                      void Promise.allSettled(
                        parsed.map((p) =>
                          narralumeApi.createCharacter({
                            project_id: project.id,
                            name: p.name,
                            role: p.role,
                            appearance: p.appearance,
                            costume: p.costume,
                          }),
                        ),
                      ).then(() => loadCharacters(project.id));
                    }
                  } else {
                    setEditingCharName(null);
                    setCharNameInput(characters[0]?.name || '主角');
                    setCharAppearanceInput(data.summary.slice(0, 80));
                    setCharCostumeInput((data.suggestions[0] || '').slice(0, 80));
                    setCharFormOpen(true);
                  }
                } else if (role === 'scriptwriter') {
                  const rawScenes = Array.isArray(sd.scenes) ? (sd.scenes as Array<Record<string, unknown>>) : [];
                  if (rawScenes.length > 0) {
                    scenesDirtyRef.current = true;
                    setScriptChangedForStoryboard(true);
                    setScenes(
                      rawScenes.map((sc, idx) => ({
                        scene_id: String(sc.scene_id || `scene-0${idx + 1}`),
                        title: String(sc.title || `第 ${idx + 1} 场`),
                        location: String(sc.location || '主场景'),
                        summary: String(sc.summary || ''),
                        dialogues: Array.isArray(sc.dialogues) && sc.dialogues.length > 0
                          ? (sc.dialogues as Array<Record<string, unknown>>).map((d) => ({
                              speaker: String(d.speaker || '主角'),
                              line: String(d.line || ''),
                            }))
                          : [{ speaker: '旁白', line: String(sc.summary || '') }],
                      })),
                    );
                  } else if (data.summary) {
                    scenesDirtyRef.current = true;
                    setScriptChangedForStoryboard(true);
                    setScenes((prev) => [
                      ...prev,
                      {
                        scene_id: `scene-0${prev.length + 1}`,
                        title: `第 ${prev.length + 1} 场 · AI 编剧建议场次`,
                        location: '主场景',
                        summary: data.summary,
                        dialogues: [{ speaker: characters[0]?.name || '主角', line: data.suggestions[0] || '' }],
                      },
                    ]);
                  }
                }
              }}
              applyLabel="一键填入剧本/角色"
            />
          </div>
          </div>
        )}

        {/* Step 3: 1:1 Storyboard matching reference 02_引导制作.png + Per-Shot Lock & Character Binding */}
        {step === 3 && (
          <div className="space-y-4">
            {scriptChangedForStoryboard && shots.length > 0 && (
              <div className="surface-card flex flex-wrap items-center justify-between gap-3 border-[var(--accent)]/50 bg-[var(--accent-soft)]/50 px-4 py-3 text-[12.5px]">
                <span className="text-[var(--text)]">
                  检测到剧本内容或目标时长（{durationNum} 秒 / 约 {estimatedShotCount} 镜）已更新，点击可按最新剧本重拆未锁定分镜。
                </span>
                <button
                  type="button"
                  disabled={aiBusy}
                  title={aiBusy ? 'AI 分镜导演正在拆解分镜，请稍候…' : '按最新剧本与目标时长重新拆解未锁定分镜（已锁定镜头受保护）'}
                  onClick={handleAiGenerateStoryboard}
                  className="btn-iris shrink-0 rounded-full px-3.5 py-1 text-[12px] font-medium disabled:opacity-40"
                >
                  {aiBusy ? '拆镜中…' : '按最新剧本重拆未锁定分镜'}
                </button>
              </div>
            )}

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_270px]">
            {/* T10 Real-Time Sampling Broadcast Monitor for Step 3 Active Generation */}
            {hasActiveGuidedJobs && livePreview.activeJobId && (
              <div className="surface-card col-span-full grid grid-cols-1 gap-4 p-4 md:grid-cols-[1.15fr_1fr]">
                <div className="cinema-monitor relative aspect-[16/9] overflow-hidden rounded-xl bg-[#0D0D0C]">
                  <MediaPreview
                    src={shots.find((s) => s.id === livePreview.shotId)?.preview_url || shots[0]?.preview_url}
                    alt="当前渲染镜头"
                    className="h-full w-full object-cover"
                  />
                  {livePreview.activeJobId !== 'preview-paused' && <LiveSamplingOverlay preview={livePreview} />}
                </div>
                <div className="flex flex-col justify-center gap-2 px-1">
                  <div className="text-[15px] font-semibold text-[var(--text)]">正在实时渲染镜头画面</div>
                  <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">{renderLiveSamplingNote()}</p>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {shots.length === 0 && (
                <div className="surface-card col-span-full flex flex-col items-center justify-center gap-3 p-10 text-center">
                  <Film className="h-8 w-8 text-[var(--accent)]" />
                  <div className="text-[15.5px] font-semibold text-[var(--text)]">分镜表尚未生成</div>
                  <p className="max-w-[440px] text-[12.5px] text-[var(--muted)]">
                    点击下方按钮由 AI 分镜导演自动把剧本拆解为带景别、运镜与时长的镜头卡片，或手动添加第一个镜头。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={aiBusy}
                      title={aiBusy ? 'AI 分镜导演正在拆解分镜，请稍候…' : '根据当前剧本与目标时长自动拆解分镜表'}
                      onClick={handleAiGenerateStoryboard}
                      className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-2 text-[13px] font-medium disabled:opacity-40"
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>{aiBusy ? '拆镜中…' : 'AI 自动拆解分镜'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addShot(project.id)}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      + 手动添加镜头
                    </button>
                  </div>
                </div>
              )}
              {shots.map((shot, idx) => (
                <DraggableShotCard
                  key={shot.id}
                  shot={shot}
                  index={idx}
                  editing={editingShotId === shot.id}
                  characters={characters}
                  onToggleEdit={() => setEditingShotId(editingShotId === shot.id ? null : shot.id)}
                  onUpdate={(patch) => updateShot(project.id, shot.id, patch)}
                  optimizingPrompt={optimizingShotId === shot.id}
                  canUndoPrompt={Boolean(promptUndoByShotId[shot.id])}
                  onUndoPrompt={async () => {
                    const prev = promptUndoByShotId[shot.id];
                    if (!prev) return;
                    await updateShot(project.id, shot.id, { prompt: prev });
                    setPromptUndoByShotId((curr) => {
                      const next = { ...curr };
                      delete next[shot.id];
                      return next;
                    });
                    setToast(`已恢复第 ${idx + 1} 镜优化前的原始提示词`, 'info');
                  }}
                  onOptimizePrompt={async () => {
                    const originalPrompt = shot.prompt;
                    setOptimizingShotId(shot.id);
                    if (!backendOnline) {
                      setPromptUndoByShotId((curr) => ({ ...curr, [shot.id]: curr[shot.id] ?? originalPrompt }));
                      updateShot(project.id, shot.id, { prompt: `${shot.prompt}（35mm 电影镜头，层次光影与细节特写）` });
                      setOptimizingShotId(null);
                      setToast('已优化镜头提示词（可随时点击「撤回原文」）', 'success');
                      return;
                    }
                    try {
                      const opt = await narralumeApi.aiOptimizePrompt(project.id, shot.prompt, shot.id, genCapability);
                      setPromptUndoByShotId((curr) => ({ ...curr, [shot.id]: curr[shot.id] ?? originalPrompt }));
                      await updateShot(project.id, shot.id, {
                        prompt: opt.optimized_prompt,
                        ...(typeof opt.negative_prompt === 'string' && opt.negative_prompt.trim()
                          ? { negative_prompt: opt.negative_prompt.trim() }
                          : {}),
                      });
                      setToast(`AI 提示词精修师已优化第 ${idx + 1} 镜画面描述（可随时撤回原文）`, 'success');
                    } catch (err) {
                      setToast(`提示词优化失败：${formatApiError(err)}`, 'error');
                    } finally {
                      setOptimizingShotId(null);
                    }
                  }}
                  onOpenCamera={() => {
                    setActiveShotId(shot.id);
                    openStudioDrawer('camera', {
                      shotId: shot.id,
                      assetId: resolveShotRealAssetId(shot),
                      previewUrl: shot.preview_url || undefined,
                      promptPrefill: shot.prompt,
                    });
                  }}
                  onGenerateShot={() => {
                    setActiveShotId(shot.id);
                    void submitShotGenerate(project.id, shot.id, genCapability);
                  }}
                  onRefineShot={() => {
                    setActiveShotId(shot.id);
                    const aid = resolveShotRealAssetId(shot);
                    const isVid = isPreviewUrlVideo(shot.preview_url, aid ? assetMimeById.get(aid) : undefined, shot.status);
                    openStudioDrawer(isVid ? 'video' : 'image', {
                      shotId: shot.id,
                      assetId: aid,
                      previewUrl: shot.preview_url || undefined,
                      subMode: isVid ? 'video_edit' : 'image_edit',
                      promptPrefill: shot.prompt,
                    });
                  }}
                  onDecomposeLayers={() => {
                    setActiveShotId(shot.id);
                    openStudioDrawer('image', {
                      shotId: shot.id,
                      assetId: resolveShotRealAssetId(shot),
                      previewUrl: shot.preview_url || undefined,
                      subMode: 'image_layers',
                      promptPrefill: shot.prompt,
                    });
                  }}
                  onOpenDirector={() => {
                    setActiveShotId(shot.id);
                    navigate(`/projects/${project.id}/assisted`);
                  }}
                  isInspecting={selectedStudioObject?.kind === 'shot' && selectedStudioObject.id === shot.id}
                  onInspectShot={() => {
                    setActiveShotId(shot.id);
                    inspectStudioObject({
                      kind: 'shot',
                      id: shot.id,
                      projectId: project.id,
                      title: shot.title,
                      prompt: shot.prompt,
                      assetId: resolveShotRealAssetId(shot),
                      previewUrl: shot.preview_url || undefined,
                      status: shot.status,
                      locked: shot.locked,
                      durationFrames: shot.duration_frames,
                    });
                  }}
                  onDeleteShot={() => void handleDeleteGuidedShot(shot)}
                  onGoToCharacters={() => void handleGoToStep(2)}
                  onDropReorder={handleDropReorder}
                />
              ))}
            </div>

            <aside className="surface-card flex flex-col gap-4 p-5">
              <h2 className="text-[16px] font-semibold text-[var(--text)]">导演提示</h2>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-4">
                <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">
                  {suggestedTipShot
                    ? `建议强化第 ${suggestedTipIdx + 1} 镜「${suggestedTipShot.title}」的景别与光影提示词，提升关键情节点的视觉冲击力。`
                    : '先点击下方「AI 按剧本自动拆解分镜」生成镜头列表，随后即可由 AI 导演逐镜精修构图与景别。'}
                </p>
                <button
                  type="button"
                  disabled={shots.length === 0}
                  title={shots.length === 0 ? '请先生成或新增至少一个分镜后，再一键精修关键镜头' : '由 AI 导演精修关键镜头的景别、光影与构图描述'}
                  onClick={handleApplyDirectorTip}
                  className="btn-iris mt-4 w-full rounded-xl py-2 text-[13.5px] font-medium disabled:opacity-40"
                >
                  {tipApplied ? '已应用导演精修' : '一键 AI 精修关键镜'}
                </button>
              </div>

              <button
                type="button"
                disabled={aiBusy}
                title={aiBusy ? 'AI 分镜导演正在拆解分镜，请稍候…' : '按第 2 步剧本与目标时长拆解分镜（已锁定镜头受保护）'}
                onClick={handleAiGenerateStoryboard}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--accent)]/60 bg-[var(--accent-soft)] py-2.5 text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-40"
              >
                <Sparkles className="h-4 w-4" />
                <span>{aiBusy ? '拆镜中…' : 'AI 按剧本自动拆解分镜'}</span>
              </button>

              <button
                type="button"
                onClick={() => addShot(project.id)}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
              >
                <Plus className="h-4 w-4" />
                <span>添加镜头</span>
              </button>

              <button
                type="button"
                data-testid="guided-open-previs-btn"
                title="进入 Toonflow 三维白模预演工作台：先用 3D 白模摆位与机位走位验证构图，再批量生成正式分镜"
                onClick={() => navigate(`/projects/${project.id}/manual?tool=previs`)}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
              >
                <Box className="h-4 w-4 text-[var(--accent)]" />
                <span>三维白模预演</span>
              </button>

              <div className="mt-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5 text-[12px] text-[var(--muted)]">
                <div className="font-medium text-[var(--text)]">当前阶段：{STEPS[step - 1]?.label}</div>
                <p className="mt-1 leading-relaxed">
                  共 {shots.length} 个分镜（已锁定 {shots.filter((s) => s.locked).length} 镜），点单镜「编辑」可绑定出场角色锁，随时切入 AI 辅助或专业精剪。
                </p>
              </div>
            </aside>
          </div>
          <div className="border-t border-[var(--border-subtle)] pt-3">
            <WorkstationAgentStrip
              compact
              station="guided_step3"
              projectId={project.id}
              agents={[
                { role: 'storyboard', label: '分镜运镜导演', actionLabel: '分镜运镜建议', hint: '审视当前分镜景别、运镜衔接与总时长节奏' },
                { role: 'prompt_engineer', label: '画面提示词精修', actionLabel: '提示词精修专家', hint: '强化当前选中/编辑镜头的电影光影、材质与镜头语言，支持一键填入' },
              ]}
              buildPrompt={(role) => {
                const focusShot = shots.find((s) => s.id === editingShotId) || suggestedTipShot || shots[0];
                const charList = characters.map((c) => `${c.name}（${c.costume || c.appearance}）`).join('、');
                return `作品：《${seriesTitle || project.title}》（${aspect} · ${durationNum}秒 · ${mood}）\n角色锁：${charList || '无'}\n当前共 ${shots.length} 镜；焦点镜头：${focusShot ? `「${focusShot.title}」描述：${focusShot.prompt}` : '尚未拆镜'}\n请以【${role}】身份给出可直接填入镜头的电影感画面描述与运镜优化建议。`;
              }}
              buildContext={() => ({
                aspect,
                duration_seconds: durationNum,
                mood,
                shot_count: shots.length,
                editing_shot_id: editingShotId,
              })}
              onApplyResult={(role, data) => {
                const sd = data.structured_data || {};
                const targetShot = shots.find((s) => s.id === editingShotId) || suggestedTipShot || shots[0];
                if (role === 'prompt_engineer') {
                  const refined =
                    (typeof sd.optimized_prompt === 'string' && sd.optimized_prompt.trim()) ||
                    (data.suggestions[0] && data.suggestions[0].trim()) ||
                    data.summary.trim();
                  if (targetShot && refined) {
                    void updateShot(project.id, targetShot.id, { prompt: refined });
                    setEditingShotId(targetShot.id);
                  } else if (!targetShot) {
                    setToast('请先添加或拆解至少一个镜头，再填入精修提示词', 'warning');
                  }
                } else if (role === 'storyboard') {
                  const rawShots = Array.isArray(sd.shots) ? (sd.shots as Array<Record<string, unknown>>) : [];
                  if (rawShots.length > 0 && rawShots[0]?.prompt) {
                    const first = rawShots[0];
                    if (targetShot && !targetShot.locked) {
                      void updateShot(project.id, targetShot.id, {
                        title: String(first.title || targetShot.title),
                        prompt: String(first.prompt),
                      });
                    } else {
                      void addShot(project.id, String(first.title || 'AI 建议新镜头'), String(first.prompt));
                    }
                  } else if (targetShot && !targetShot.locked && (data.suggestions[0] || data.summary)) {
                    void updateShot(project.id, targetShot.id, {
                      prompt: `${targetShot.prompt}；${(data.suggestions[0] || data.summary).slice(0, 120)}`,
                    });
                  }
                }
              }}
              applyLabel="一键填入当前镜头"
            />
          </div>
          </div>
        )}

        {/* Step 4: Honest Per-Shot Generation Monitor & Unified Batch Control Bar */}
        {step === 4 && (() => {
          const unlockedShotsCount = shots.filter((s) => !s.locked).length;
          const lockedShotsCount = shots.length - unlockedShotsCount;
          const showConfirmHighlight = awaitingBatchConfirm && unlockedShotsCount > 0 && !hasActiveGuidedJobs;
          return (
          <div className={`space-y-4 ${hasActiveGuidedJobs ? 'pb-24' : 'pb-4'}`}>
            <div
              data-testid={showConfirmHighlight ? 'guided-batch-confirm-banner' : 'guided-batch-control-bar'}
              className={`surface-card flex flex-wrap items-center justify-between gap-3 p-4 ${
                showConfirmHighlight ? 'border-[var(--accent)]/55 bg-[var(--accent-soft)]/55' : ''
              }`}
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text)]">
                  <Clock className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span>
                    {showConfirmHighlight
                      ? `分镜已确认，尚未推送算力队列 · 准备生成 ${unlockedShotsCount} 镜（已锁 ${lockedShotsCount} 镜受保护）`
                      : videoWorkersOnline > 0
                        ? `已连接 ${videoWorkersOnline} 台本地主力算力机，可直接并发生成镜头`
                        : '等待算力机上线：镜头任务可先持久化入队，待显卡节点上线后自动接管渲染'}
                  </span>
                </div>
                {showConfirmHighlight && (
                  <p className="text-[12px] text-[var(--muted)]">
                    {videoWorkersOnline > 0
                      ? `本地 ${videoWorkersOnline} 台主力算力机在线 · 建议先核对右侧模式（可先出高清首帧关键帧预览构图，再生成动态视频）。`
                      : '当前暂无算力机在线，提交后任务将安全排队待显卡上线自动接管；也可先选「先出高清首帧关键帧」预览构图。'}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StudioSelect
                  value={genCapability}
                  onValueChange={(v) => setGenCapability(v as 'video.generate' | 'image.keyframe')}
                  ariaLabel="生成阶段模式"
                  options={[
                    { value: 'video.generate', label: '生成完整动态视频' },
                    { value: 'image.keyframe', label: '先出高清首帧关键帧' },
                  ]}
                />
                {showConfirmHighlight && (
                  <button
                    type="button"
                    onClick={() => setAwaitingBatchConfirm(false)}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
                  >
                    稍后逐镜提交
                  </button>
                )}
                {hasActiveGuidedJobs && (
                  <button
                    type="button"
                    data-testid="guided-step4-stop-btn"
                    onClick={async () => {
                      if (!backendOnline) {
                        setToast('已停止当前引导生成队列', 'info');
                        return;
                      }
                      try {
                        const res = await narralumeApi.listJobs(project.id);
                        const pending = (res.items || []).filter((j) =>
                          ['queued', 'waiting_device', 'running', 'leased'].includes(String(j.state || '').toLowerCase()),
                        );
                        const cancelRes = await Promise.allSettled(
                          pending.map((j) => narralumeApi.cancelJob(String(j.id), 'guided_stopped')),
                        );
                        const failedCancelCount = cancelRes.filter((r) => r.status === 'rejected').length;
                        for (const sh of shots) {
                          if (['queued', 'waiting_device', 'running', 'generating', 'leased'].includes(String(sh.status || '').toLowerCase())) {
                            await updateShot(project.id, sh.id, { status: 'storyboard_ready' });
                          }
                        }
                        await selectProject(project.id);
                        setToast(
                          failedCancelCount > 0
                            ? `已停止 ${pending.length - failedCancelCount} 项任务，另有 ${failedCancelCount} 项待同步`
                            : `已停止全部 ${pending.length} 个未完成镜头生成任务，已出片画面完整保留`,
                          failedCancelCount > 0 ? 'warning' : 'success',
                        );
                      } catch (err) {
                        setToast(`停止镜头生成失败：${formatApiError(err)}`, 'error');
                      }
                    }}
                    className="flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-3.5 py-1.5 text-[12.5px] font-medium text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-300"
                  >
                    <Square className="h-3 w-3" />
                    <span>停止生成</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="guided-confirm-start-batch-btn"
                  disabled={unlockedShotsCount === 0}
                  title={
                    shots.length === 0
                      ? '当前工程尚未建立分镜，请先返回第 3 步拆镜'
                      : unlockedShotsCount === 0
                        ? '全部镜头均已锁定受保护，请先解锁需要重新生成的镜头'
                        : '按当前所选模式批量提交全部未锁定镜头至生成队列'
                  }
                  onClick={async () => {
                    setAwaitingBatchConfirm(false);
                    await generateAllShots(project.id, genCapability);
                  }}
                  className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[13px] font-medium disabled:opacity-40"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    {unlockedShotsCount > 0 ? `立即开始批量生成（${unlockedShotsCount} 镜）` : '立即开始批量生成'}
                  </span>
                </button>
              </div>
            </div>
            {/* T10 Real-Time Sampling Broadcast Monitor for Step 4 Active Generation */}
            {hasActiveGuidedJobs && livePreview.activeJobId && (
              <div className="surface-card col-span-full grid grid-cols-1 gap-4 p-4 md:grid-cols-[1.15fr_1fr]">
                <div className="cinema-monitor relative aspect-[16/9] overflow-hidden rounded-xl bg-[#0D0D0C]">
                  <MediaPreview
                    src={shots.find((s) => s.id === livePreview.shotId)?.preview_url || shots[0]?.preview_url}
                    alt="当前渲染镜头"
                    className="h-full w-full object-cover"
                  />
                  {livePreview.activeJobId !== 'preview-paused' && <LiveSamplingOverlay preview={livePreview} />}
                </div>
                <div className="flex flex-col justify-center gap-2 px-1">
                  <div className="text-[15px] font-semibold text-[var(--text)]">正在实时渲染镜头画面</div>
                  <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">{renderLiveSamplingNote()}</p>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {shots.length === 0 && (
                <div className="surface-card col-span-full flex flex-col items-center justify-center gap-2.5 p-8 text-center">
                  <div className="text-[14.5px] font-semibold text-[var(--text)]">当前工程还没有可生成的分镜</div>
                  <p className="text-[12.5px] text-[var(--muted)]">请先返回第 3 步「分镜」拆出镜头，再回来批量生成动态画面。</p>
                  <button
                    type="button"
                    onClick={() => updateGuidedStep(project.id, 3)}
                    className="btn-iris rounded-full px-4 py-1.5 text-[12.5px] font-medium"
                  >
                    返回第 3 步拆解分镜
                  </button>
                </div>
              )}
              {shots.map((shot, idx) => {
                const shotAssetId = resolveShotRealAssetId(shot);
                const shotMime = shotAssetId ? assetMimeById.get(shotAssetId) : undefined;
                const shotIsVideo = isPreviewUrlVideo(shot.preview_url, shotMime, shot.status);
                return (
                <div key={shot.id} className="surface-card space-y-2.5 p-3.5">
                  <div className="flex items-center gap-4">
                    <div className="h-20 w-36 shrink-0 overflow-hidden rounded-xl bg-[#151515]">
                      <MediaPreview compact src={shot.preview_url} mime={shotMime} alt={shot.title} className="h-full w-full object-cover" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-[var(--text)]">
                          {idx + 1}. {shot.title}
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                          {shot.locked
                            ? '已锁定受保护'
                            : ['generated', 'ready', 'succeeded'].includes(String(shot.status || '').toLowerCase())
                              ? '已生成'
                              : ['running', 'generating', 'leased'].includes(String(shot.status || '').toLowerCase())
                                ? '生成中'
                                : String(shot.status || '').toLowerCase() === 'queued'
                                  ? '已排队'
                                  : String(shot.status || '').toLowerCase() === 'waiting_device'
                                    ? '等待算力机上线'
                                    : String(shot.status || '').toLowerCase() === 'failed'
                                      ? '生成失败'
                                      : '待生成'}
                        </span>
                      </div>
                      <p className="line-clamp-1 text-[12px] text-[var(--muted)]">{shot.prompt}</p>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={shot.locked}
                          title={shot.locked ? '当前镜头已锁定受保护，请先点击右侧「已锁定」解锁后再提交生成' : '提交当前镜头至算力队列生成'}
                          onClick={() => submitShotGenerate(project.id, shot.id, genCapability)}
                          className="flex items-center gap-1 rounded-lg border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-1 text-[12px] text-[var(--text)] disabled:opacity-40"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>{String(shot.status || '').toLowerCase() === 'waiting_device' ? '重新入队' : '提交生成'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => updateShot(project.id, shot.id, { locked: !shot.locked })}
                          className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
                        >
                          {shot.locked ? <Lock className="h-3.5 w-3.5 text-[var(--accent)]" /> : <Unlock className="h-3.5 w-3.5" />}
                          <span>{shot.locked ? '已锁定' : '锁定镜头'}</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`guided-step4-shot-inspector-btn-${shot.id}`}
                          title="原地打开镜头操控台（精修、补帧超分、配音或存为参考包）"
                          onClick={() => {
                            setActiveShotId(shot.id);
                            inspectStudioObject({
                              kind: 'shot',
                              id: shot.id,
                              projectId: project.id,
                              title: shot.title,
                              prompt: shot.prompt,
                              assetId: shotAssetId,
                              previewUrl: shot.preview_url || undefined,
                              mime: shotMime,
                              status: shot.status,
                              locked: shot.locked,
                              durationFrames: shot.duration_frames,
                            });
                          }}
                          className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition ${
                            selectedStudioObject?.kind === 'shot' && selectedStudioObject.id === shot.id
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                              : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                          }`}
                        >
                          <SlidersHorizontal className="h-3 w-3" />
                          <span>镜头操控台</span>
                        </button>
                      </div>
                    </div>
                  </div>
                  {shot.preview_url && (
                    <div className="border-t border-[var(--border-subtle)] pt-2">
                      <ContextualActionBar
                        compact
                        objectType={shotIsVideo ? 'video' : 'image'}
                        projectId={project.id}
                        assetId={shotAssetId}
                        mime={shotMime}
                        shotId={shot.id}
                        previewUrl={shot.preview_url}
                        prompt={shot.prompt}
                        label={shot.title}
                        onExtendShot={() => submitShotGenerate(project.id, shot.id, 'video.extend')}
                      />
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          </div>
          );
        })()}

        {/* Step 5: Playable Sequence Preview (Supporting Both Generated Shots & Imported V1 Timeline Clips) & Commercial Export Hub */}
        {step === 5 && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.25fr_1fr]">
            <div className="surface-card flex flex-col gap-3 overflow-hidden p-4">
              <div className="cinema-monitor relative flex min-h-[280px] items-center justify-center overflow-hidden rounded-xl bg-[#0D0D0C] p-3">
                <div
                  data-testid="guided-step5-preview-frame"
                  className={`relative overflow-hidden rounded-lg border border-white/15 bg-black shadow-2xl ${
                    aspect === '9:16'
                      ? 'aspect-[9/16] h-[440px] max-h-[58vh]'
                      : aspect === '1:1'
                        ? 'aspect-square h-[360px] max-h-[54vh]'
                        : 'aspect-[16/9] w-full'
                  }`}
                >
                  <MediaPreview
                    src={previewShot?.preview_url}
                    alt={previewShot?.title || '成片预览'}
                    playing={previewPlaying}
                    seekTimeSec={previewSeekSec}
                    className="h-full w-full bg-black object-contain"
                  />
                  <div className="absolute left-3 top-3 rounded-full bg-black/70 px-3 py-1 text-[11.5px] text-white backdrop-blur-sm">
                    {renderedShotCount > 0
                      ? `镜头 ${previewShotIdx + 1} / ${step5PreviewItems.length} · ${previewShot?.title}`
                      : timelineReadyCount > 0
                        ? `时间线片段 ${previewShotIdx + 1} / ${timelineReadyCount} · ${previewShot?.title}`
                        : shots.length > 0
                          ? `分镜 ${previewShotIdx + 1} / ${shots.length} · ${previewShot?.title}`
                          : '尚未生成或导入画面 · 可返回第 3 步拆镜或导入本地视频'}
                  </div>
                  <div className="timecode absolute right-3 top-3 rounded-full bg-black/68 px-2 py-0.5 text-[10.5px] text-white/85 backdrop-blur-sm">
                    {aspect}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3 text-[12px] text-[var(--muted)]">
                <button
                  type="button"
                  onClick={() => setPreviewPlaying((p) => !p)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                >
                  {previewPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </button>
                <span className="timecode">{formatShortDuration(previewFrame)} / {formatShortDuration(totalFrames)}</span>
                <StudioSlider
                  value={previewFrame}
                  min={0}
                  max={totalFrames}
                  step={1}
                  ariaLabel="成片预演进度"
                  className="flex-1"
                  onValueChange={(val) => setPreviewFrame(Math.round(val))}
                />
              </div>
            </div>
            <div className="surface-card flex flex-col justify-between gap-4 p-6">
              <div className="space-y-3">
                <h2 className="text-[20px] font-semibold text-[var(--text)]">成片预演与多格式商业导出</h2>
                {!hasReadyStep5Media ? (
                  <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--text)]">
                    <div className="font-semibold text-[var(--warning)]">
                      当前尚未生成或导入动态视频画面（0 / {shots.length} 镜已完成）
                    </div>
                    <p className="mt-1 text-[var(--muted)]">
                      请先返回「第 4 步 · 生成」渲染镜头画面，或进入专业多轨导入自有视频素材；目前也可先导出时间线草稿包（.otio）与字幕（.srt）。
                    </p>
                  </div>
                ) : (
                  <div
                    data-testid="guided-step5-ready-summary"
                    className="space-y-2 rounded-xl border border-emerald-500/35 bg-emerald-500/8 px-3.5 py-3 text-[12.5px] leading-relaxed"
                  >
                    <div className="flex items-center gap-2 font-semibold text-[var(--text)]">
                      <span className="h-2 w-2 rounded-full bg-[var(--success)]" />
                      <span>
                        {renderedShotCount === 0 && timelineReadyCount > 0
                          ? `时间线已就绪 · V1 主轨包含 ${timelineReadyCount} 段真实视频片段（总长 ${formatShortDuration(totalFrames)}）`
                          : timelineReadyCount > 0
                            ? `画面已就绪 · 已完成 ${renderedShotCount} / ${shots.length} 镜，V1 主轨已装配 ${timelineReadyCount} 段片段`
                            : `画面已就绪 · 已完成 ${renderedShotCount} / ${shots.length} 个镜头画面`}
                      </span>
                    </div>
                    <p className="text-[var(--muted)]">
                      {renderedShotCount === 0 && timelineReadyCount > 0
                        ? '已检测到工程时间线 V1 轨存在本地/导入视频片段，无需重复生成即可直接交付高清 MP4 成片或导出剪映专业版草稿 (.zip)。'
                        : '已同步完整多轨时间线（画面、叠加、字幕、对白与配乐），可直接交付高清 MP4 成片、9:16 竖屏短剧、Premiere/达芬奇 .otio 或剪映专业版草稿 (.zip)。'}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2.5">
                {hasReadyStep5Media ? (
                  <>
                    <button
                      type="button"
                      data-testid="guided-export-hd-btn"
                      onClick={() => openExportWithFormat('mp4_1080p')}
                      className="btn-iris flex items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-semibold"
                    >
                      <Download className="h-4 w-4" />
                      <span>导出高清成片</span>
                    </button>
                    <button
                      type="button"
                      data-testid="guided-export-jianying-btn"
                      title="打开导出面板并预选剪映专业版草稿 (.zip)，支持多轨时间线与字幕兼容打包"
                      onClick={() => openExportWithFormat('jianying')}
                      className="flex items-center justify-center gap-2 rounded-xl border border-[var(--accent)]/60 bg-[var(--accent-soft)] py-2.5 text-[14px] font-semibold text-[var(--text)] transition hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                    >
                      <FolderArchive className="h-4 w-4" />
                      <span>导出剪映专业版草稿 (.zip)</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => updateGuidedStep(project.id, 4)}
                      className="btn-iris flex items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-medium"
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>返回第 4 步生成镜头画面</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openExportWithFormat('otio')}
                      className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[13.5px] text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      <Download className="h-4 w-4" />
                      <span>导出工程草稿 / 字幕包（.otio / .srt）</span>
                    </button>
                    <button
                      type="button"
                      data-testid="guided-export-jianying-btn"
                      title="打开导出面板并预选剪映专业版草稿 (.zip)，支持多轨时间线与字幕兼容打包"
                      onClick={() => openExportWithFormat('jianying')}
                      className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
                    >
                      <FolderArchive className="h-4 w-4 text-[var(--accent)]" />
                      <span>导出剪映专业版草稿 (.zip)</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => navigate(`/projects/${project.id}/manual`)}
                  className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <Film className="h-4 w-4" />
                  <span>进入专业多轨精剪</span>
                </button>
              </div>

              <div className="border-t border-[var(--border-subtle)] pt-3">
                <div className="mb-1.5 text-[11.5px] font-medium text-[var(--muted)]">成片之后，还可以继续做什么</div>
                <ContextualActionBar
                  objectType="export"
                  projectId={project.id}
                  assetId={step5MasterAssetId}
                  previewUrl={step5MasterPreviewUrl}
                  label={project.title}
                />
              </div>
            </div>
          </div>
        )}

        </div>

        {/* Hairline Docked Bottom Stepper Footer (Steps 2-5; Step 1 has primary actions inline in brief canvas) */}
        {step > 1 && (
        <div className="mt-auto border-t border-[var(--border-subtle)] bg-[var(--surface)]/65 px-5 py-3 md:px-7">
          <div className="mx-auto flex w-full max-w-[1280px] items-center justify-between gap-3">
            <button
              type="button"
              onClick={async () => {
                await flushCurrentStepEdits();
                if (step > 1) {
                  await updateGuidedStep(project.id, step - 1);
                } else {
                  navigate('/');
                }
              }}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[13px] font-medium text-[var(--text)] hover:bg-[var(--surface-raised)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>上一步</span>
            </button>

            <span className="hidden text-[12px] text-[var(--muted)] sm:inline">
              第 {step} / 5 步 · {STEPS[step - 1]?.label}
            </span>

            <button
              type="button"
              disabled={aiBusy}
              title={aiBusy ? 'AI 正在同步生成内容，请稍候…' : undefined}
              onClick={handleConfirmNext}
              className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[13.5px] font-medium disabled:opacity-50"
            >
              <span>
                {step === 3
                  ? `确认分镜，进入生成准备（${shots.filter((s) => !s.locked).length} 镜）`
                  : step < 5
                    ? aiBusy
                      ? '正在保存并同步…'
                      : '保存并进入下一步'
                    : '进入专业精剪'}
              </span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        )}

        <ExportModal
          open={exportOpen}
          onOpenChange={setExportOpen}
          project={project}
          defaultFormat={exportDefaultFormat}
        />

        {/* Live Visual Execution Dock on Step 4 (Generation) for effortless Start / Pause / Takeover */}
        <LiveExecutionDock
          visible={step === 4}
          modeLabel="引导制作 · 镜头生成"
          statusTitle={
            shots.some((s) => s.status === 'waiting_device' || s.status === 'generating')
              ? `正在生成分镜画面（共 ${shots.length} 镜）`
              : `分镜已就绪（共 ${shots.length} 镜 · 已锁定 ${shots.filter((s) => s.locked).length} 镜）`
          }
          statusSubtitle={
            videoWorkersOnline > 0
              ? `本地 ${videoWorkersOnline} 台主力显卡在线 · 支持一键全镜生成、单镜锁定或随时切入专业精剪`
              : '可一键提交全部未锁定镜头，随时暂停或切入专业手动时间轴微调'
          }
          previewUrl={shots[0]?.preview_url}
          rationale={`按「${genCapability === 'video.generate' ? '完整动态视频' : '高清首帧关键帧'}」模式并发生成未锁定镜头（已保护 ${shots.filter((s) => s.locked).length} 镜），可随时暂停、停止或切入多轨精剪`}
          capabilities={[
            genCapability === 'video.generate' ? '动态视频生成引擎' : '高清关键帧生图',
            videoWorkersOnline > 0 ? `本地主力算力 ×${videoWorkersOnline}` : '算力机排队调度',
            '角色与服装一致锁',
          ]}
          deliverablesSummary={`共 ${shots.length} 镜 · 已产出 ${shots.filter((s) => Boolean(s.preview_url)).length} 镜`}
          qcSummary={`已锁定保护 ${shots.filter((s) => s.locked).length} 镜`}
          nextStep="第 5 步 · 成片预览与导出"
          isRunning={shots.some((s) => ['generating', 'running', 'queued', 'leased', 'waiting_device'].includes(String(s.status || '').toLowerCase()))}
          stages={STEPS.map((s) => ({
            id: String(s.num),
            label: s.label,
            state: s.num < step ? 'done' : s.num === step ? 'active' : 'pending',
          }))}
          onStartOrResume={() => {
            setAwaitingBatchConfirm(false);
            void generateAllShots(project.id, genCapability);
          }}
          onStop={async () => {
            if (!backendOnline) {
              setToast('已停止当前引导生成队列', 'info');
              return;
            }
            try {
              const res = await narralumeApi.listJobs(project.id);
              const pending = (res.items || []).filter((j) =>
                ['queued', 'waiting_device', 'running', 'leased'].includes(String(j.state || '').toLowerCase()),
              );
              const cancelRes = await Promise.allSettled(
                pending.map((j) => narralumeApi.cancelJob(String(j.id), 'guided_stopped')),
              );
              const failedCancelCount = cancelRes.filter((r) => r.status === 'rejected').length;
              for (const sh of shots) {
                if (['queued', 'waiting_device', 'running', 'generating', 'leased'].includes(String(sh.status || '').toLowerCase())) {
                  await updateShot(project.id, sh.id, { status: 'storyboard_ready' });
                }
              }
              await selectProject(project.id);
              setToast(
                failedCancelCount > 0
                  ? `已停止 ${pending.length - failedCancelCount} 项任务，另有 ${failedCancelCount} 项取消未获确认`
                  : `已停止并撤回 ${pending.length} 个未完成镜头生成任务`,
                failedCancelCount > 0 ? 'warning' : 'success',
              );
            } catch (err) {
              setToast(`停止镜头生成失败：${formatApiError(err)}`, 'error');
            }
          }}
          onPause={async () => {
            if (!backendOnline) {
              setToast('已暂停当前引导生成队列', 'info');
              return;
            }
            try {
              const res = await narralumeApi.listJobs(project.id);
              const pending = (res.items || []).filter((j) =>
                ['queued', 'waiting_device', 'running', 'leased'].includes(String(j.state || '').toLowerCase()),
              );
              const cancelRes = await Promise.allSettled(
                pending.map((j) => narralumeApi.cancelJob(String(j.id), 'guided_paused')),
              );
              const failedCancelCount = cancelRes.filter((r) => r.status === 'rejected').length;
              for (const sh of shots) {
                if (['queued', 'waiting_device', 'running', 'generating', 'leased'].includes(String(sh.status || '').toLowerCase())) {
                  await updateShot(project.id, sh.id, { status: 'storyboard_ready' });
                }
              }
              await selectProject(project.id);
              if (failedCancelCount > 0) {
                setToast(`已暂停并撤回 ${pending.length - failedCancelCount} 项任务，另有 ${failedCancelCount} 项取消未获确认`, 'warning');
              } else {
                setToast(`已暂停并撤回 ${pending.length} 个未完成镜头生成任务`, 'success');
              }
            } catch (err) {
              setToast(`暂停镜头生成失败：${formatApiError(err)}`, 'error');
            }
          }}
          onTakeover={() => navigate(`/projects/${project.id}/manual`)}
        />
        {step === 4 && hasActiveGuidedJobs && <div className="h-20" />}
      </div>
    </AppShell>
  );
};

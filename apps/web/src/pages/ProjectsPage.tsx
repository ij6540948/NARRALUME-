import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileText,
  Film,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import {
  StudioConfirmDialog,
  StudioDropdownMenu,
  type StudioDropdownMenuItem,
} from '@/components/StudioControls';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { CreationMode, ProjectRecord } from '@/lib/types';

const MODE_OPTIONS: Array<{ id: CreationMode; shortLabel: string; label: string }> = [
  { id: 'guided', shortLabel: '引导', label: '引导制作' },
  { id: 'assisted', shortLabel: '辅助', label: 'AI 辅助' },
  { id: 'manual', shortLabel: '手动', label: '专业手动' },
  { id: 'auto', shortLabel: '自动', label: '自动成片' },
];

function getModeLabel(mode?: string): string {
  return MODE_OPTIONS.find((m) => m.id === mode)?.label || '引导制作';
}

const PROJECT_FALLBACK_ART = [
  '/studio-art/cinema-coast-hero.jpg',
  '/studio-art/cinema-rain-drama.jpg',
  '/studio-art/cinema-brand-gallery.jpg',
  '/studio-art/cinema-portrait-actress.jpg',
  '/studio-art/cinema-scifi-station.jpg',
  '/studio-art/cinema-wuxia-inn.jpg',
] as const;

export const ProjectsPage: React.FC = () => {
  const navigate = useNavigate();
  const { projects, createProjectFromPrompt, selectProject, bootstrap, backendOnline, setToast } = useStudioStore();
  const [seriesList, setSeriesList] = useState<Array<Record<string, unknown>>>([]);
  const [characters, setCharacters] = useState<Array<Record<string, unknown>>>([]);
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newCharName, setNewCharName] = useState('');
  const [newCharCostume, setNewCharCostume] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingDeleteProject, setPendingDeleteProject] = useState<ProjectRecord | null>(null);
  const [pendingDeleteSeries, setPendingDeleteSeries] = useState<{ id: string; title: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<'all' | 'guided' | 'assisted' | 'manual' | 'auto'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'in_progress' | 'completed'>('all');
  const [universeTab, setUniverseTab] = useState<'series' | 'characters' | null>(null);
  const [instrProject, setInstrProject] = useState<ProjectRecord | null>(null);
  const [instrText, setInstrText] = useState('');
  const [styleNotesText, setStyleNotesText] = useState('');
  const [sbVisualTone, setSbVisualTone] = useState('');
  const [sbLightingRules, setSbLightingRules] = useState('');
  const [sbLensLanguage, setSbLensLanguage] = useState('');
  const [sbColorPaletteText, setSbColorPaletteText] = useState('');
  const [sbForbiddenText, setSbForbiddenText] = useState('');
  const [loadingStyleBible, setLoadingStyleBible] = useState(false);
  const [savingInstr, setSavingInstr] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  useEffect(() => {
    if (!backendOnline) {
      setSeriesList([]);
      setCharacters([]);
      return;
    }
    narralumeApi
      .listSeries()
      .then((r) => setSeriesList(r.items || []))
      .catch((err) => setToast(`加载短剧系列失败：${formatApiError(err)}`, 'warning'));
    narralumeApi
      .listCharacters()
      .then((r) => {
        const seen = new Set<string>();
        const deduped: Array<Record<string, unknown>> = [];
        for (const c of r.items || []) {
          const k = String(c.name || '').trim().toLowerCase();
          if (!k || seen.has(k)) continue;
          seen.add(k);
          deduped.push(c);
        }
        setCharacters(deduped);
      })
      .catch((err) => setToast(`加载角色圣经失败：${formatApiError(err)}`, 'warning'));
  }, [backendOnline, setToast]);

  const handleConfirmRename = async (p: ProjectRecord) => {
    const next = renameDraft.trim();
    setRenamingId(null);
    if (!next || next === p.title) return;
    if (backendOnline) {
      try {
        await narralumeApi.projectCommand(p.id, {
          expected_revision: p.current_revision,
          command: 'update_meta',
          payload: { title: next },
        });
        await bootstrap();
        setToast(`已将工程重命名为《${next}》`);
      } catch (err) {
        setToast(`重命名失败：${formatApiError(err)}`);
      }
    }
  };

  const filteredProjects = projects.filter((p) => {
    const q = searchQuery.trim().toLowerCase();
    const matchText = !q || p.title.toLowerCase().includes(q) || (p.prompt || '').toLowerCase().includes(q);
    const matchMode = modeFilter === 'all' || p.active_mode === modeFilter;
    const isCompleted = p.status === 'completed';
    const matchStatus =
      statusFilter === 'all' || (statusFilter === 'completed' ? isCompleted : !isCompleted);
    return matchText && matchMode && matchStatus;
  });

  const handleAddSeries = async () => {
    if (!newSeriesTitle.trim()) {
      setToast('请先输入新短剧系列名称', 'warning');
      return;
    }
    if (!backendOnline) {
      setToast('主控端未连接，启动主控服务后即可创建短剧系列', 'warning');
      return;
    }
    const item = { title: newSeriesTitle.trim(), logline: '多集短剧系列（共享角色圣经与跨集伏笔）', genre: 'short_drama' };
    try {
      const res = await narralumeApi.createSeries(item);
      setSeriesList((prev) => [res, ...prev]);
      setNewSeriesTitle('');
      setToast(`已创建短剧系列《${item.title}》`, 'success');
    } catch (err) {
      setToast(`创建短剧系列失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleConfirmDeleteSeries = async () => {
    if (!pendingDeleteSeries) return;
    const { id, title } = pendingDeleteSeries;
    try {
      if (backendOnline) {
        await narralumeApi.deleteSeries(id);
      }
      setSeriesList((prev) => prev.filter((s) => String(s.id) !== id));
      setToast(`已删除短剧系列《${title}》`, 'success');
    } catch (err) {
      setToast(`删除短剧系列失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleAddChar = async () => {
    if (!newCharName.trim()) {
      setToast('请先输入角色姓名', 'warning');
      return;
    }
    if (!backendOnline) {
      setToast('主控端未连接，启动主控服务后即可登记角色圣经', 'warning');
      return;
    }
    const item = {
      project_id: projects[0]?.id,
      name: newCharName.trim(),
      role: '主要角色',
      appearance: '电影级自然人像质感',
      costume: newCharCostume.trim() || '系列锁定主服装',
    };
    try {
      const res = await narralumeApi.createCharacter(item);
      setCharacters((prev) => [res, ...prev]);
      setNewCharName('');
      setNewCharCostume('');
      setToast(`已登记角色圣经：${item.name}`, 'success');
    } catch (err) {
      setToast(`登记角色圣经失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleConfirmDeleteProject = async () => {
    if (!pendingDeleteProject) return;
    const p = pendingDeleteProject;
    if (deletingId === p.id) return;
    setDeletingId(p.id);
    try {
      await narralumeApi.deleteProject(p.id);
      await bootstrap();
      setToast(`已删除工程《${p.title}》`, 'success');
    } catch (err) {
      setToast(`删除工程失败：${formatApiError(err)}`, 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const openInstructionsModal = (p: ProjectRecord) => {
    setInstrProject(p);
    setInstrText(String(p.settings?.creative_instructions || ''));
    setStyleNotesText(String(p.settings?.style_bible_notes || ''));
    const cachedSb = (p.settings?.shooting_style_bible as Record<string, unknown> | undefined) || {};
    setSbVisualTone(String(cachedSb.visual_tone || ''));
    setSbLightingRules(String(cachedSb.lighting_rules || ''));
    setSbLensLanguage(String(cachedSb.lens_language || ''));
    setSbColorPaletteText(
      Array.isArray(cachedSb.color_palette) ? (cachedSb.color_palette as string[]).join('，') : '',
    );
    setSbForbiddenText(
      Array.isArray(cachedSb.forbidden_elements) ? (cachedSb.forbidden_elements as string[]).join('，') : '',
    );
    if (backendOnline) {
      setLoadingStyleBible(true);
      narralumeApi
        .getStyleBible(p.id)
        .then((res) => {
          const sb = (res.style_bible || {}) as Record<string, unknown>;
          setSbVisualTone(String(sb.visual_tone || ''));
          setSbLightingRules(String(sb.lighting_rules || ''));
          setSbLensLanguage(String(sb.lens_language || ''));
          setSbColorPaletteText(
            Array.isArray(sb.color_palette) ? (sb.color_palette as string[]).join('，') : '',
          );
          setSbForbiddenText(
            Array.isArray(sb.forbidden_elements) ? (sb.forbidden_elements as string[]).join('，') : '',
          );
        })
        .catch((err) => setToast(`读取拍摄风格圣经失败：${formatApiError(err)}`, 'warning'))
        .finally(() => setLoadingStyleBible(false));
    }
  };

  const handleSaveInstructions = async () => {
    if (!instrProject) return;
    setSavingInstr(true);
    try {
      if (backendOnline) {
        const parseTags = (raw: string) =>
          raw
            .split(/[,，、;；]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        await narralumeApi.updateProjectInstructions(
          instrProject.id,
          instrText,
          instrProject.current_revision,
          styleNotesText,
        );
        await narralumeApi.updateStyleBible(instrProject.id, {
          visual_tone: sbVisualTone.trim(),
          lighting_rules: sbLightingRules.trim(),
          lens_language: sbLensLanguage.trim(),
          color_palette: parseTags(sbColorPaletteText),
          forbidden_elements: parseTags(sbForbiddenText),
        });
        await bootstrap();
      }
      setToast(`已保存《${instrProject.title}》长期创作指令与拍摄风格圣经，所有 AI 导演与分镜将自动遵守`, 'success');
      setInstrProject(null);
    } catch (err) {
      setToast(`保存项目设定失败：${formatApiError(err)}`, 'error');
    } finally {
      setSavingInstr(false);
    }
  };

  const handleOpenProject = async (p: ProjectRecord, targetMode?: CreationMode) => {
    const mode: CreationMode = targetMode || p.active_mode || 'guided';
    await selectProject(p.id);
    navigate(`/projects/${p.id}/${mode}`);
  };

  const handleExportProjectBackup = async (p: ProjectRecord) => {
    try {
      const bk = await narralumeApi.exportProjectBackup(p.id);
      const blob = new Blob([JSON.stringify(bk, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(p.title || p.id).replace(/[\\/:*?"<>|]+/g, '_')}_backup.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setToast(`已开始下载《${p.title}》离线项目备份包`, 'success');
    } catch (err) {
      setToast(`导出项目备份失败：${formatApiError(err)}`, 'error');
    }
  };

  return (
    <AppShell searchValue={searchQuery} onSearchChange={setSearchQuery}>
      <div data-testid="projects-page" className="mx-auto max-w-[1360px] space-y-6 px-4 py-5 md:px-8">
        {/* Compact Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <div className="eyebrow-label">STUDIO PRODUCTIONS</div>
            <h1 className="mt-1 text-[22px] font-semibold tracking-tight text-[var(--text)]">全部作品工程</h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
              直接点击作品继续创作或切换工作模式；系列档案与全局角色圣经收纳在下方按需展开。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {backendOnline && (
              <label
                data-testid="projects-import-backup-btn"
                className="flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[12.5px] font-medium text-[var(--text)] transition hover:border-[var(--accent)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>导入备份恢复</span>
                <input
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      const raw = JSON.parse(await f.text()) as Record<string, unknown>;
                      const res = await narralumeApi.restoreProjectBackup(raw);
                      await bootstrap();
                      setToast(`已校验并恢复项目《${res.title}》`, 'success');
                    } catch (err) {
                      setToast(`备份校验失败：${formatApiError(err)}`, 'error');
                    }
                    e.target.value = '';
                  }}
                />
              </label>
            )}
            <button
              type="button"
              data-testid="projects-new-btn"
              onClick={async () => {
                try {
                  const p = await createProjectFromPrompt('新分集创作项目', 'guided');
                  navigate(`/projects/${p.id}/guided`);
                } catch (err) {
                  setToast(`新建分集项目失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13px] font-medium"
            >
              <Plus className="h-4 w-4" />
              <span>新建作品工程</span>
            </button>
          </div>
        </div>

        {/* Section 1 (Top Above-the-Fold Priority): All Projects Gallery */}
        <section data-testid="projects-gallery-section" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
              <Film className="h-4 w-4 text-[var(--accent)]" />
              <span>作品画廊（{filteredProjects.length} / {projects.length}）</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
                <input
                  type="text"
                  data-testid="projects-search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索作品标题或创意..."
                  className="w-[210px] rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] py-1.5 pl-8 pr-3 text-[12.5px] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div
                data-testid="projects-status-filter"
                className="flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[12px]"
              >
                {(
                  [
                    ['all', '全部状态'],
                    ['in_progress', '制作中'],
                    ['completed', '已完成'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    data-testid={`projects-status-${k}`}
                    onClick={() => setStatusFilter(k)}
                    className={`rounded-full px-3 py-1 transition-colors ${
                      statusFilter === k ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div
                data-testid="projects-mode-filter"
                className="flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[12px]"
              >
                {(
                  [
                    ['all', '全部模式'],
                    ['guided', '引导'],
                    ['assisted', 'AI 辅助'],
                    ['manual', '专业手动'],
                    ['auto', '自动成片'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    data-testid={`projects-mode-${k}`}
                    onClick={() => setModeFilter(k)}
                    className={`rounded-full px-2.5 py-1 transition-colors ${
                      modeFilter === k ? 'btn-iris' : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {filteredProjects.length === 0 ? (
            <div className="surface-card flex flex-col items-center justify-center gap-2.5 py-14 text-center">
              <Film className="h-7 w-7 text-[var(--muted)]" />
              <div className="text-[14.5px] font-semibold text-[var(--text)]">当前筛选条件下暂无匹配工程</div>
              <p className="text-[12.5px] text-[var(--muted)]">可清空关键词或恢复全部模式与状态筛选。</p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setModeFilter('all');
                  setStatusFilter('all');
                }}
                className="mt-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                重置全部筛选
              </button>
            </div>
          ) : (
            <div data-testid="projects-grid" className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {filteredProjects.map((p, idx) => {
                const lastMode: CreationMode = p.active_mode || 'guided';
                const isCompleted = p.status === 'completed';
                const fallbackArt = PROJECT_FALLBACK_ART[idx % PROJECT_FALLBACK_ART.length];
                const rawCover = p.cover_url || p.shots?.[0]?.preview_url || '';
                const resolvedCover = rawCover
                  ? rawCover.replace(/(\/api\/v1\/assets\/[^/?#]+)\/content(\?.*)?$/i, '$1/thumbnail$2')
                  : fallbackArt;

                const overflowItems: StudioDropdownMenuItem[] = [
                  {
                    id: 'instructions-style-bible',
                    label: '长期指令与风格圣经',
                    desc: '设定全片导演规则、光影与视觉风格圣经',
                    icon: <FileText className="h-3.5 w-3.5" />,
                    onSelect: () => openInstructionsModal(p),
                  },
                ];
                if (backendOnline) {
                  overflowItems.push(
                    {
                      id: 'rename',
                      label: '重命名工程',
                      icon: <Pencil className="h-3.5 w-3.5" />,
                      separatorBefore: true,
                      onSelect: () => {
                        setRenamingId(p.id);
                        setRenameDraft(p.title);
                      },
                    },
                    {
                      id: 'duplicate',
                      label: '复制工程',
                      icon: <Copy className="h-3.5 w-3.5" />,
                      onSelect: async () => {
                        try {
                          const dup = await narralumeApi.duplicateProject(p.id);
                          await bootstrap();
                          setToast(`已复制工程《${dup.title}》`, 'success');
                        } catch (err) {
                          setToast(`复制工程失败：${formatApiError(err)}`, 'error');
                        }
                      },
                    },
                    {
                      id: 'backup',
                      label: '导出离线备份',
                      icon: <Download className="h-3.5 w-3.5" />,
                      onSelect: () => void handleExportProjectBackup(p),
                    },
                    {
                      id: 'delete',
                      label: deletingId === p.id ? '删除中…' : '删除工程',
                      icon: <Trash2 className="h-3.5 w-3.5" />,
                      danger: true,
                      disabled: deletingId === p.id,
                      separatorBefore: true,
                      onSelect: () => setPendingDeleteProject(p),
                    },
                  );
                }

                return (
                  <div
                    key={p.id}
                    data-testid={`project-card-${p.id}`}
                    className="surface-card group flex flex-col overflow-hidden transition hover:border-[var(--accent)]/60"
                  >
                    {/* Clickable Cover Preview Stage */}
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => void handleOpenProject(p, lastMode)}
                      onKeyDown={(e) => e.key === 'Enter' && void handleOpenProject(p, lastMode)}
                      className="relative aspect-[16/9] w-full cursor-pointer overflow-hidden bg-[#151515]"
                    >
                      <MediaPreview src={resolvedCover} fallbackSrc={fallbackArt} alt={p.title} className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]" />
                      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/65 to-transparent p-2.5 text-[10.5px]">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-0.5 font-medium text-white backdrop-blur-xs">
                          <span className={`h-1.5 w-1.5 rounded-full ${isCompleted ? 'bg-[var(--success)]' : 'bg-[var(--accent)]'}`} />
                          <span>{isCompleted ? '已完成' : '制作中'} · {getModeLabel(lastMode)}</span>
                        </span>
                        {p.settings?.creative_instructions ? (
                          <span className="rounded-full bg-black/60 px-2 py-0.5 text-white/95 backdrop-blur-xs">
                            已设长期指令
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Clean Card Body */}
                    <div className="flex flex-1 flex-col justify-between space-y-3 p-4">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          {renamingId === p.id ? (
                            <div className="flex flex-1 items-center gap-1.5">
                              <input
                                type="text"
                                autoFocus
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void handleConfirmRename(p);
                                  if (e.key === 'Escape') setRenamingId(null);
                                }}
                                className="min-w-0 flex-1 rounded-lg border border-[var(--accent)] bg-[var(--bg)] px-2 py-0.5 text-[13px] font-semibold text-[var(--text)] focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => void handleConfirmRename(p)}
                                title="确认重命名"
                                className="rounded-md bg-[var(--accent)] p-1 text-[var(--on-accent)]"
                              >
                                <Check className="h-3 w-3" />
                              </button>
                            </div>
                          ) : (
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-[14.5px] font-semibold text-[var(--text)]">{p.title}</span>
                              <span className="timecode shrink-0 rounded bg-[var(--bg)] px-1.5 py-0.5 text-[10px] text-[var(--muted-dim)]">
                                #{p.id.slice(0, 6)}
                              </span>
                            </div>
                          )}
                          <span className="shrink-0 text-[11px] text-[var(--muted-dim)]">{p.updated_at}</span>
                        </div>
                        <p className="mt-1.5 line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                          {p.prompt || '暂无创意简介，点击继续创作完善剧本与分镜。'}
                        </p>
                      </div>

                      {/* Decluttered Action Zone: 1 Clear Primary CTA + Overflow Menu + Compact Mode Capsule */}
                      <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            data-testid={`project-continue-btn-${p.id}`}
                            onClick={() => void handleOpenProject(p, lastMode)}
                            title={`按上次使用的「${getModeLabel(lastMode)}」模式直接继续创作`}
                            className="btn-iris flex flex-1 items-center justify-center gap-1.5 rounded-full px-4 py-1.5 text-[12.5px] font-medium"
                          >
                            <span>继续创作</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>

                          <StudioDropdownMenu
                            align="end"
                            side="bottom"
                            contentClassName="w-[236px]"
                            testId={`project-more-menu-${p.id}`}
                            items={overflowItems}
                            trigger={
                              <button
                                type="button"
                                data-testid={`project-instructions-btn-${p.id}`}
                                aria-label={`管理工程：${p.title}`}
                                title="长期指令与风格圣经、重命名、复制、备份与删除"
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </button>
                            }
                          />
                        </div>

                        {/* Compact 4-Mode Switcher Capsule */}
                        <div
                          aria-label="切换创作模式"
                          className="grid grid-cols-4 gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/75 p-0.5 text-[11px]"
                        >
                          {MODE_OPTIONS.map((m) => {
                            const isCurrent = lastMode === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => void handleOpenProject(p, m.id)}
                                title={`以「${m.label}」模式打开工程`}
                                className={`rounded-full px-1.5 py-1 text-center transition-colors ${
                                  isCurrent
                                    ? 'bg-[var(--surface-raised)] font-semibold text-[var(--accent)]'
                                    : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
                                }`}
                              >
                                {m.shortLabel}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Section 2 (Below Project Gallery): Collapsible Compact Series & Global Character Bible Drawer */}
        <section
          data-testid="projects-series-bible-section"
          className="surface-card overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--surface-raised)] text-[var(--accent)]">
                <BookOpen className="h-4 w-4" />
              </div>
              <div>
                <div className="text-[14px] font-semibold text-[var(--text)]">短剧系列与全局角色圣经</div>
                <div className="text-[11.5px] text-[var(--muted)]">
                  按「系列 → 分集 → 场次」统一管理跨集连载，自动共享角色服装与设定圣经
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="projects-toggle-series-btn"
                onClick={() => setUniverseTab((cur) => (cur === 'series' ? null : 'series'))}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[12px] font-medium transition ${
                  universeTab === 'series'
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>短剧系列（{seriesList.length}）</span>
                {universeTab === 'series' ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>

              <button
                type="button"
                data-testid="projects-toggle-characters-btn"
                onClick={() => setUniverseTab((cur) => (cur === 'characters' ? null : 'characters'))}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[12px] font-medium transition ${
                  universeTab === 'characters'
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                }`}
              >
                <Users className="h-3.5 w-3.5" />
                <span>全局角色圣经（{characters.length}）</span>
                {universeTab === 'characters' ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          {universeTab === 'series' && (
            <div data-testid="projects-series-panel" className="space-y-4 border-t border-[var(--border-subtle)] p-5">
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  data-testid="projects-series-title-input"
                  value={newSeriesTitle}
                  onChange={(e) => setNewSeriesTitle(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleAddSeries()}
                  placeholder="输入新短剧系列名称..."
                  className="min-w-[220px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13px]"
                />
                <button
                  type="button"
                  data-testid="projects-series-create-btn"
                  onClick={handleAddSeries}
                  className="btn-iris rounded-xl px-4 py-2 text-[13px] font-medium"
                >
                  新建系列
                </button>
              </div>
              {seriesList.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-6 text-center text-[12.5px] text-[var(--muted)]">
                  暂未创建短剧系列，输入系列名后即可集中管理多集连载。
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {seriesList.map((s) => {
                    const sid = String(s.id || '');
                    const stitle = String(s.title || '未命名系列');
                    return (
                      <div
                        key={sid}
                        className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--text)]">{stitle}</div>
                          <div className="mt-1 text-[12px] text-[var(--muted)]">{String(s.logline || '')}</div>
                        </div>
                        {backendOnline && sid && (
                          <button
                            type="button"
                            title="删除短剧系列"
                            aria-label={`删除短剧系列：${stitle}`}
                            onClick={() => setPendingDeleteSeries({ id: sid, title: stitle })}
                            className="shrink-0 rounded-lg p-1.5 text-[var(--muted)] transition hover:bg-[var(--error)]/10 hover:text-[var(--error)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {universeTab === 'characters' && (
            <div data-testid="projects-characters-panel" className="space-y-4 border-t border-[var(--border-subtle)] p-5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <input
                  type="text"
                  data-testid="projects-char-name-input"
                  value={newCharName}
                  onChange={(e) => setNewCharName(e.target.value)}
                  placeholder="角色姓名"
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px]"
                />
                <input
                  type="text"
                  data-testid="projects-char-costume-input"
                  value={newCharCostume}
                  onChange={(e) => setNewCharCostume(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleAddChar()}
                  placeholder="锁定服装与外观特征"
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px]"
                />
                <button
                  type="button"
                  data-testid="projects-char-create-btn"
                  onClick={handleAddChar}
                  className="btn-iris rounded-xl px-4 py-2 text-[13px] font-medium"
                >
                  登记角色
                </button>
              </div>
              {characters.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-6 text-center text-[12.5px] text-[var(--muted)]">
                  暂未登记全局角色圣经，添加后可在跨集创作中保持人物外观与主服装一致。
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                  {characters.map((c) => (
                    <div key={String(c.id)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-[var(--text)]">{String(c.name)}</span>
                        <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--accent)]">
                          {String(c.role || '主角')}
                        </span>
                      </div>
                      <div className="mt-1 text-[12px] text-[var(--muted)]">
                        服装锁定：{String(c.costume || '').trim() || '系列默认主服装'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Project-Level Persistent Creative Instructions Modal (A02-10, A14-12) */}
        <Dialog.Root open={Boolean(instrProject)} onOpenChange={(v) => !v && setInstrProject(null)}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
            <Dialog.Content
              data-testid="project-instructions-modal"
              className="fixed left-1/2 top-1/2 z-50 max-h-[88vh] w-[92vw] max-w-[640px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
            >
              <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
                <Dialog.Title className="text-[16px] font-semibold text-[var(--text)]">
                  项目设定与拍摄风格圣经 · {instrProject?.title}
                </Dialog.Title>
                <button type="button" onClick={() => setInstrProject(null)} className="text-[var(--muted)] hover:text-[var(--text)]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-3.5 text-[13px]">
                <p className="text-[12px] text-[var(--muted)]">
                  在此设定本项目长期生效的导演规则与结构化拍摄风格圣经（Style Bible）；所有 AI 导演对话、剧本、分镜与出图都会自动继承。
                </p>
                <div className="space-y-1">
                  <label className="text-[12px] font-medium text-[var(--text)]">长期导演与剧情规则</label>
                  <textarea
                    rows={3}
                    value={instrText}
                    onChange={(e) => setInstrText(e.target.value)}
                    placeholder="例如：全程冷调电影感，前3秒必须有强悬念，对白克制不油腻，主角服装全程保持深锈棕连帽大衣..."
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[12.5px]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[12px] font-medium text-[var(--text)]">补充拍摄备注</label>
                  <textarea
                    rows={2}
                    value={styleNotesText}
                    onChange={(e) => setStyleNotesText(e.target.value)}
                    placeholder="例如：雨夜场景保持地面潮湿反光，转场尽量使用硬切或声画先行..."
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[12.5px]"
                  />
                </div>

                {/* Structured Shooting Style Bible (getStyleBible / updateStyleBible) */}
                <div
                  data-testid="project-style-bible-section"
                  className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-semibold text-[var(--text)]">拍摄风格圣经（结构化视觉锁定）</span>
                    {loadingStyleBible && <span className="text-[11px] text-[var(--muted)]">读取中…</span>}
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label className="space-y-1 text-[12px]">
                      <span className="text-[var(--muted)]">整体视觉影调</span>
                      <input
                        type="text"
                        data-testid="style-bible-visual-tone"
                        value={sbVisualTone}
                        onChange={(e) => setSbVisualTone(e.target.value)}
                        placeholder="如：35mm 悬疑冷调胶片、低饱和高对比"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
                      />
                    </label>
                    <label className="space-y-1 text-[12px]">
                      <span className="text-[var(--muted)]">布光与光影规则</span>
                      <input
                        type="text"
                        data-testid="style-bible-lighting"
                        value={sbLightingRules}
                        onChange={(e) => setSbLightingRules(e.target.value)}
                        placeholder="如：海岸蓝调暮光、侧逆轮廓光、避免平光"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
                      />
                    </label>
                    <label className="space-y-1 text-[12px] sm:col-span-2">
                      <span className="text-[var(--muted)]">镜头语言与机位偏好</span>
                      <input
                        type="text"
                        data-testid="style-bible-lens"
                        value={sbLensLanguage}
                        onChange={(e) => setSbLensLanguage(e.target.value)}
                        placeholder="如：低机位中景跟拍、35mm 叙事中景与 85mm 情绪特写交替"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
                      />
                    </label>
                    <label className="space-y-1 text-[12px]">
                      <span className="text-[var(--muted)]">主色板（逗号分隔）</span>
                      <input
                        type="text"
                        data-testid="style-bible-palette"
                        value={sbColorPaletteText}
                        onChange={(e) => setSbColorPaletteText(e.target.value)}
                        placeholder="如：冷青灰，深铁锈棕，海雾白"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
                      />
                    </label>
                    <label className="space-y-1 text-[12px]">
                      <span className="text-[var(--muted)]">画面禁忌项（逗号分隔）</span>
                      <input
                        type="text"
                        data-testid="style-bible-forbidden"
                        value={sbForbiddenText}
                        onChange={(e) => setSbForbiddenText(e.target.value)}
                        placeholder="如：高饱和网红滤镜，塑料感磨皮，现代字幕水印"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
                      />
                    </label>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setInstrProject(null)}
                    className="rounded-xl border border-[var(--border)] px-4 py-2 text-[12.5px] text-[var(--muted)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    data-testid="project-instructions-save-btn"
                    disabled={savingInstr}
                    onClick={handleSaveInstructions}
                    className="btn-iris rounded-xl px-5 py-2 text-[12.5px] font-medium disabled:opacity-50"
                  >
                    {savingInstr ? '保存中…' : '保存指令与风格圣经'}
                  </button>
                </div>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Commercial Confirm Dialog for Project Deletion */}
        <StudioConfirmDialog
          open={Boolean(pendingDeleteProject)}
          onOpenChange={(v) => !v && setPendingDeleteProject(null)}
          testId="project-delete-confirm-dialog"
          danger
          busy={Boolean(pendingDeleteProject && deletingId === pendingDeleteProject.id)}
          title={`确认删除工程《${pendingDeleteProject?.title || ''}》？`}
          description="删除后该作品的分镜、时间线与项目记录将被移除，建议提前导出离线备份包。"
          confirmLabel="确认删除"
          cancelLabel="取消"
          onConfirm={handleConfirmDeleteProject}
        />

        {/* Commercial Confirm Dialog for Series Deletion */}
        <StudioConfirmDialog
          open={Boolean(pendingDeleteSeries)}
          onOpenChange={(v) => !v && setPendingDeleteSeries(null)}
          testId="series-delete-confirm-dialog"
          danger
          title={`确认删除短剧系列《${pendingDeleteSeries?.title || ''}》？`}
          description="删除后该系列档案将被移除，已有独立分集工程仍保留在作品画廊中。"
          confirmLabel="确认删除"
          cancelLabel="取消"
          onConfirm={handleConfirmDeleteSeries}
        />
      </div>
    </AppShell>
  );
};

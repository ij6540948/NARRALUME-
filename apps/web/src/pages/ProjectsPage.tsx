import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { BookOpen, Check, Copy, Download, FileText, Film, Pencil, Plus, Search, Trash2, Upload, Users, X } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { ProjectRecord } from '@/lib/types';

export const ProjectsPage: React.FC = () => {
  const navigate = useNavigate();
  const { projects, createProjectFromPrompt, selectProject, bootstrap, backendOnline, setToast } = useStudioStore();
  const [seriesList, setSeriesList] = useState<Array<Record<string, unknown>>>([]);
  const [characters, setCharacters] = useState<Array<Record<string, unknown>>>([]);
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newCharName, setNewCharName] = useState('');
  const [newCharCostume, setNewCharCostume] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<'all' | 'guided' | 'assisted' | 'manual' | 'auto'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'in_progress' | 'completed'>('all');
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

  return (
    <AppShell searchValue={searchQuery} onSearchChange={setSearchQuery}>
      <div className="mx-auto max-w-[1360px] space-y-7 px-4 py-6 md:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
          <div>
            <div className="eyebrow-label">STUDIO PRODUCTIONS</div>
            <h1 className="mt-1 text-[24px] font-semibold tracking-tight text-[var(--text)]">项目与多集短剧管理</h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              按「系列 → 分集 → 场次 → 镜头 → 版本」统一管理，全剧自动继承角色圣经与长期创作指令。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {backendOnline && (
              <label className="flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)]">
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
                      setToast(`已校验并恢复项目《${res.title}》`);
                    } catch (err) {
                      setToast(`备份校验失败：${formatApiError(err)}`);
                    }
                    e.target.value = '';
                  }}
                />
              </label>
            )}
            <button
              type="button"
              onClick={async () => {
                try {
                  const p = await createProjectFromPrompt('新分集创作项目', 'guided');
                  navigate(`/projects/${p.id}/guided`);
                } catch (err) {
                  setToast(`新建分集项目失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium"
            >
              <Plus className="h-4 w-4" />
              <span>新建分集项目</span>
            </button>
          </div>
        </div>

        {/* Series & Story Bible */}
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
          <section className="surface-card space-y-4 p-5">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <BookOpen className="h-4 w-4 text-[var(--accent)]" />
              <span>短剧系列（Series）</span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={newSeriesTitle}
                onChange={(e) => setNewSeriesTitle(e.target.value)}
                placeholder="输入新短剧系列名称..."
                className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13px]"
              />
              <button type="button" onClick={handleAddSeries} className="btn-iris rounded-xl px-4 py-2 text-[13px]">
                新建系列
              </button>
            </div>
            <div className="space-y-2.5">
              {seriesList.map((s) => (
                <div key={String(s.id)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
                  <div className="font-medium text-[var(--text)]">{String(s.title)}</div>
                  <div className="mt-1 text-[12px] text-[var(--muted)]">{String(s.logline || '')}</div>
                </div>
              ))}
            </div>
          </section>

          <section className="surface-card space-y-4 p-5">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <Users className="h-4 w-4 text-[var(--accent)]" />
              <span>角色与服装圣经（跨集一致性锁定）</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <input
                type="text"
                value={newCharName}
                onChange={(e) => setNewCharName(e.target.value)}
                placeholder="角色姓名"
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px]"
              />
              <input
                type="text"
                value={newCharCostume}
                onChange={(e) => setNewCharCostume(e.target.value)}
                placeholder="锁定服装与外观特征"
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px]"
              />
              <button type="button" onClick={handleAddChar} className="btn-iris rounded-xl px-4 py-2 text-[13px]">
                登记
              </button>
            </div>
            <div className="space-y-2.5">
              {characters.map((c) => (
                <div key={String(c.id)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--text)]">{String(c.name)}</span>
                    <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--accent)]">
                      {String(c.role || '主角')}
                    </span>
                  </div>
                  <div className="mt-1 text-[12px] text-[var(--muted)]">
                    服装锁定：{String(c.costume || '').trim() || '系列默认主服装'}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* All Projects Search, Filter Chips & Cards (A02-05, A02-10) */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <Film className="h-4 w-4 text-[var(--accent)]" />
              <span>全部工程（{filteredProjects.length} / {projects.length}）</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="筛选项目标题或创意..."
                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] py-1.5 pl-8 pr-3 text-[12.5px] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[12px]">
                {(
                  [
                    ['all', '全部'],
                    ['guided', '引导'],
                    ['assisted', 'AI 辅助'],
                    ['manual', '专业手动'],
                    ['auto', '自动成片'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setModeFilter(k)}
                    className={`rounded-full px-3 py-1 transition-colors ${
                      modeFilter === k ? 'btn-iris' : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[12px]">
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
                    onClick={() => setStatusFilter(k)}
                    className={`rounded-full px-3 py-1 transition-colors ${
                      statusFilter === k ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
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
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {filteredProjects.map((p) => (
              <div key={p.id} className="surface-card overflow-hidden">
                <MediaPreview src={p.cover_url} alt={p.title} className="aspect-[16/9] w-full object-cover" />
                <div className="space-y-3 p-4">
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
                          <span className="truncate font-semibold text-[var(--text)]">{p.title}</span>
                          <span className="timecode shrink-0 rounded bg-[var(--bg)] px-1.5 py-0.5 text-[10px] text-[var(--muted-dim)]">
                            #{p.id.slice(0, 6)}
                          </span>
                          {backendOnline && (
                            <button
                              type="button"
                              title="重命名工程"
                              onClick={() => {
                                setRenamingId(p.id);
                                setRenameDraft(p.title);
                              }}
                              className="shrink-0 rounded p-0.5 text-[var(--muted-dim)] hover:text-[var(--accent)]"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}
                      {p.settings?.creative_instructions ? (
                        <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] text-[var(--accent)]">
                          已设长期指令
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 line-clamp-2 text-[12px] text-[var(--muted)]">{p.prompt}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(['guided', 'assisted', 'manual', 'auto'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={async () => {
                          await selectProject(p.id);
                          navigate(`/projects/${p.id}/${m}`);
                        }}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2.5 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        {m === 'guided' ? '引导' : m === 'assisted' ? 'AI 辅助' : m === 'manual' ? '专业手动' : '自动成片'}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px] text-[var(--muted)]">
                    <button
                      type="button"
                      data-testid={`project-instructions-btn-${p.id}`}
                      onClick={() => openInstructionsModal(p)}
                      className="flex items-center gap-1 text-[var(--accent)] hover:underline"
                    >
                      <FileText className="h-3 w-3" />
                      <span>长期指令与风格圣经</span>
                    </button>
                    {backendOnline && (
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const dup = await narralumeApi.duplicateProject(p.id);
                              await bootstrap();
                              setToast(`已复制工程《${dup.title}》`, 'success');
                            } catch (err) {
                              setToast(`复制工程失败：${formatApiError(err)}`, 'error');
                            }
                          }}
                          className="flex items-center gap-1 hover:text-[var(--text)]"
                        >
                          <Copy className="h-3 w-3" />
                          <span>复制</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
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
                              setToast(`已开始下载《${p.title}》离线项目备份包`);
                            } catch (err) {
                              setToast(`导出项目备份失败：${formatApiError(err)}`);
                            }
                          }}
                          className="flex items-center gap-1 hover:text-[var(--text)]"
                        >
                          <Download className="h-3 w-3" />
                          <span>备份</span>
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === p.id}
                          onClick={async () => {
                            if (deletingId === p.id) return;
                            setDeletingId(p.id);
                            try {
                              await narralumeApi.deleteProject(p.id);
                              await bootstrap();
                              setToast(`已删除工程《${p.title}》`);
                            } catch (err) {
                              setToast(`删除提示：${formatApiError(err)}`);
                            } finally {
                              setDeletingId(null);
                            }
                          }}
                          className="flex items-center gap-1 hover:text-[var(--error)] disabled:opacity-40"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>{deletingId === p.id ? '删除中…' : '删除'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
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
      </div>
    </AppShell>
  );
};

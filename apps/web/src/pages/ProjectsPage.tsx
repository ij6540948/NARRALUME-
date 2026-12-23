import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, Copy, Download, Film, Plus, Trash2, Upload, Users } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { MediaPreview } from '@/components/MediaPreview';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export const ProjectsPage: React.FC = () => {
  const navigate = useNavigate();
  const { projects, createProjectFromPrompt, selectProject, bootstrap, backendOnline, setToast } = useStudioStore();
  const [seriesList, setSeriesList] = useState<Array<Record<string, unknown>>>([]);
  const [characters, setCharacters] = useState<Array<Record<string, unknown>>>([]);
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newCharName, setNewCharName] = useState('');
  const [newCharCostume, setNewCharCostume] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (!backendOnline) {
      setSeriesList([{ id: 'ser-coast', title: '海岸灯塔 · 迷你短剧季', logline: '共 6 集 · 系列级主角服装、海岸外景与音色全剧锁定继承', genre: '悬疑情感短剧' }]);
      setCharacters([{ id: 'ch-1', name: '林汐', role: '主角', appearance: '黑长微卷发、清冷眼神、24岁', costume: '深锈棕色连帽毛呢大衣、深灰围巾、旧帆布斜挎包' }]);
      return;
    }
    narralumeApi.listSeries().then((r) => setSeriesList(r.items || [])).catch(() => {});
    narralumeApi.listCharacters().then((r) => setCharacters(r.items || [])).catch(() => {});
  }, [backendOnline]);

  const handleAddSeries = async () => {
    if (!newSeriesTitle.trim()) return;
    const item = { title: newSeriesTitle.trim(), logline: '多集短剧系列（共享角色圣经与跨集伏笔）', genre: 'short_drama' };
    if (backendOnline) {
      try {
        const res = await narralumeApi.createSeries(item);
        setSeriesList((prev) => [res, ...prev]);
        setNewSeriesTitle('');
        setToast(`已创建短剧系列《${item.title}》`);
        return;
      } catch {
        // fallback
      }
    }
    setSeriesList((prev) => [{ id: `ser-${Date.now()}`, ...item }, ...prev]);
    setNewSeriesTitle('');
    setToast(`已创建短剧系列《${item.title}》`);
  };

  const handleAddChar = async () => {
    if (!newCharName.trim()) return;
    const item = {
      project_id: projects[0]?.id,
      name: newCharName.trim(),
      role: '主要角色',
      appearance: '电影级自然人像质感',
      costume: newCharCostume.trim() || '系列锁定主服装',
    };
    if (backendOnline) {
      try {
        const res = await narralumeApi.createCharacter(item);
        setCharacters((prev) => [res, ...prev]);
        setNewCharName('');
        setNewCharCostume('');
        setToast(`已登记角色圣经：${item.name}`);
        return;
      } catch {
        // fallback
      }
    }
    setCharacters((prev) => [{ id: `ch-${Date.now()}`, ...item }, ...prev]);
    setNewCharName('');
    setNewCharCostume('');
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-[1320px] space-y-8 px-8 py-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold text-[var(--text)]">项目与多集短剧管理</h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              原生支持「系列 → 分集 → 场次 → 镜头 → 版本」统一工程结构，全剧继承角色与视觉圣经。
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
                      setToast(`备份校验失败：${String(err)}`);
                    }
                    e.target.value = '';
                  }}
                />
              </label>
            )}
            <button
              type="button"
              onClick={async () => {
                const p = await createProjectFromPrompt('新分集创作项目', 'guided');
                navigate(`/projects/${p.id}/guided`);
              }}
              className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium"
            >
              <Plus className="h-4 w-4" />
              <span>新建分集项目</span>
            </button>
          </div>
        </div>

        {/* Series & Story Bible */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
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
                    服装锁定：{String(c.costume || '')}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* All Projects List */}
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-[16px] font-semibold">
            <Film className="h-4 w-4 text-[var(--accent)]" />
            <span>全部工程（{projects.length}）</span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {projects.map((p) => (
              <div key={p.id} className="surface-card overflow-hidden">
                <MediaPreview src={p.cover_url || '/media/coast-closeup.jpg'} alt={p.title} className="aspect-[16/9] w-full object-cover" />
                <div className="space-y-3 p-4">
                  <div>
                    <div className="font-semibold text-[var(--text)]">{p.title}</div>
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
                        {m === 'guided' ? '引导' : m === 'assisted' ? 'AI 辅助' : m === 'manual' ? '专业剪辑' : '自动成片'}
                      </button>
                    ))}
                  </div>
                  {backendOnline && (
                    <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px] text-[var(--muted)]">
                      <button
                        type="button"
                        onClick={async () => {
                          const dup = await narralumeApi.duplicateProject(p.id);
                          await bootstrap();
                          setToast(`已复制工程《${dup.title}》`);
                        }}
                        className="flex items-center gap-1 hover:text-[var(--text)]"
                      >
                        <Copy className="h-3 w-3" />
                        <span>复制</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const bk = await narralumeApi.exportProjectBackup(p.id);
                          const blob = new Blob([JSON.stringify(bk, null, 2)], { type: 'application/json' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${p.title || p.id}_backup.json`;
                          a.click();
                          URL.revokeObjectURL(url);
                          setToast('已导出带 SHA-256 校验和的离线项目备份包');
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
                            setToast(`删除提示：${String(err)}`);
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
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  );
};

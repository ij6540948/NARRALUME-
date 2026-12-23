import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, Film, Plus, Users } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { Frame } from '@/components/Frame';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export const ProjectsPage: React.FC = () => {
  const navigate = useNavigate();
  const { projects, selectProject, backendOnline, setToast } = useStudioStore();
  const [seriesList, setSeriesList] = useState<Array<Record<string, unknown>>>([]);
  const [characters, setCharacters] = useState<Array<Record<string, unknown>>>([]);
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newCharName, setNewCharName] = useState('');
  const [newCharCostume, setNewCharCostume] = useState('');

  useEffect(() => {
    if (!backendOnline) return;
    Promise.all([narralumeApi.listSeries(), narralumeApi.listCharacters()]).then(
      ([series, chars]) => {
        setSeriesList(series.items);
        setCharacters(chars.items);
      },
      (err) => setToast(`没有读到系列和角色：${err.message}`),
    );
  }, [backendOnline, setToast]);

  const handleAddSeries = async () => {
    const title = newSeriesTitle.trim();
    if (!title) return;
    try {
      const created = await narralumeApi.createSeries({ title, logline: '' });
      setSeriesList((prev) => [created, ...prev]);
      setNewSeriesTitle('');
    } catch (err) {
      setToast(`系列没有建成：${(err as Error).message}`);
    }
  };

  const handleAddChar = async () => {
    const name = newCharName.trim();
    if (!name) return;
    try {
      const created = await narralumeApi.createCharacter({ name, role: '', appearance: newCharCostume.trim(), costume: '' });
      setCharacters((prev) => [created, ...prev]);
      setNewCharName('');
      setNewCharCostume('');
    } catch (err) {
      setToast(`角色没有保存：${(err as Error).message}`);
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-[1320px] space-y-8 px-8 py-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold text-[var(--text)]">项目</h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              多集作品放进同一个系列，角色和形象各集共用。
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium"
          >
            <Plus className="h-4 w-4" />
            <span>新建项目</span>
          </button>
        </div>

        {/* Series & Story Bible */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <section className="surface-card space-y-4 p-5">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <BookOpen className="h-4 w-4 text-[var(--accent)]" />
              <span>系列</span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={newSeriesTitle}
                onChange={(e) => setNewSeriesTitle(e.target.value)}
                placeholder="系列名称"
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
              <span>角色</span>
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
                placeholder="长相、服装、气质"
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px]"
              />
              <button type="button" onClick={handleAddChar} className="btn-iris rounded-xl px-4 py-2 text-[13px]">
                添加
              </button>
            </div>
            <div className="space-y-2.5">
              {characters.map((c) => (
                <div key={String(c.id)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--text)]">{String(c.name)}</span>
                    {Boolean(c.role) && (
                      <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--accent)]">{String(c.role)}</span>
                    )}
                  </div>
                  <div className="mt-1 text-[12px] text-[var(--muted)]">
                    {[c.appearance, c.costume].filter(Boolean).join('；')}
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
            <span>全部项目（{projects.length}）</span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {projects.map((p) => (
              <div key={p.id} className="surface-card overflow-hidden">
                <Frame src={p.cover_url} alt={p.title} className="aspect-[16/9] w-full object-cover" />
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
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  );
};

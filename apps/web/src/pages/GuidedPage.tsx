import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, GripHorizontal, Pencil, Plus } from 'lucide-react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';

import { AppShell } from '@/components/AppShell';
import { formatShortDuration } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';
import type { ShotItem } from '@/lib/types';

const STEPS = [
  { num: 1, label: '创意' },
  { num: 2, label: '剧本' },
  { num: 3, label: '分镜' },
  { num: 4, label: '生成' },
  { num: 5, label: '成片' },
];

const DraggableShotCard: React.FC<{
  shot: ShotItem;
  index: number;
  editing: boolean;
  onToggleEdit: () => void;
  onUpdate: (patch: Partial<ShotItem>) => void;
  onDropReorder: (fromId: string, toId: string) => void;
}> = ({ shot, index, editing, onToggleEdit, onUpdate, onDropReorder }) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [over, setOver] = useState(false);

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
      className={`overflow-hidden rounded-2xl border bg-[var(--surface)] transition-all ${
        over ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40' : 'border-[var(--border-subtle)]'
      }`}
    >
      <div className="relative aspect-[16/9] w-full bg-[#151515]">
        <img
          src={shot.preview_url || '/media/coast-lighthouse.jpg'}
          alt={shot.title}
          className="h-full w-full object-cover"
        />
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
          <div className="flex justify-end">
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
        <div className="flex items-center justify-between gap-2 px-4 py-3 text-[13px]">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[12px] font-semibold text-[var(--text)]">
              {index + 1}
            </span>
            <span className="truncate font-medium text-[var(--text)]">{shot.title}</span>
          </div>

          <div className="flex shrink-0 items-center gap-3 text-[12px] text-[var(--muted)]">
            <span className="timecode">{formatShortDuration(shot.duration_frames)}</span>
            <span className="h-3.5 w-px bg-[var(--border-subtle)]" />
            <button
              type="button"
              onClick={onToggleEdit}
              className="flex items-center gap-1 hover:text-[var(--text)]"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>编辑</span>
            </button>
            <span
              title="拖拽镜头卡片调整排序"
              className="flex cursor-grab items-center gap-1 hover:text-[var(--text)]"
            >
              <GripHorizontal className="h-3.5 w-3.5" />
              <span>排序</span>
            </span>
          </div>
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
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [editingShotId, setEditingShotId] = useState<string | null>(null);
  const [tipApplied, setTipApplied] = useState(false);

  useEffect(() => {
    if (projectId) {
      selectProject(projectId);
    }
  }, [projectId, selectProject]);

  if (!project) return null;

  const step = project.guided_step || 3;
  const shots = project.shots ?? [];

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

  const handleApplyDirectorTip = () => {
    const target = shots[2] || shots[0];
    if (target) {
      updateShot(project.id, target.id, {
        title: '特写 · 情绪近景仰望',
        prompt: `${target.prompt} 镜头再推近至肩上特写，放大微表情与眼眶反光。`,
      });
    }
    setTipApplied(true);
    setToast('已应用导演建议并更新第 3 镜头构图');
  };

  const handleConfirmNext = async () => {
    if (step < 5) {
      await updateGuidedStep(project.id, step + 1);
      if (step === 3 && shots[0]) {
        await submitShotGenerate(project.id, shots[0].id);
      }
    } else {
      navigate(`/projects/${project.id}/manual`);
    }
  };

  return (
    <AppShell inWorkspace>
      <div className="mx-auto flex max-w-[1360px] flex-col gap-5 px-6 py-5">
        {/* 5-Step Horizontal Stepper Bar matching 02_引导制作.png */}
        <div className="surface-card flex items-center justify-between gap-2 px-8 py-4">
          {STEPS.map((s, idx) => {
            const done = s.num < step;
            const current = s.num === step;
            return (
              <React.Fragment key={s.num}>
                <button
                  type="button"
                  onClick={() => updateGuidedStep(project.id, s.num)}
                  className={`flex items-center gap-2.5 rounded-full px-4 py-1.5 text-[14px] font-medium transition-all ${
                    current
                      ? 'bg-[var(--accent-soft)] text-[var(--text)] ring-1 ring-[var(--accent)]'
                      : done
                        ? 'text-[var(--text)]'
                        : 'text-[var(--muted-dim)] hover:text-[var(--muted)]'
                  }`}
                >
                  <span
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-semibold ${
                      current
                        ? 'bg-[var(--accent)] text-white'
                        : done
                          ? 'border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border border-[var(--border)] text-[var(--muted-dim)]'
                    }`}
                  >
                    {done ? <Check className="h-3.5 w-3.5" /> : s.num}
                  </span>
                  <span>{s.label}</span>
                </button>
                {idx < STEPS.length - 1 && (
                  <div
                    className={`h-px flex-1 ${
                      s.num < step ? 'bg-[var(--accent)]/60' : 'bg-[var(--border-subtle)]'
                    }`}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Main 2-Column Content: Storyboard Grid + Right Director Tip Panel */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_270px]">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {shots.map((shot, idx) => (
              <DraggableShotCard
                key={shot.id}
                shot={shot}
                index={idx}
                editing={editingShotId === shot.id}
                onToggleEdit={() => setEditingShotId(editingShotId === shot.id ? null : shot.id)}
                onUpdate={(patch) => updateShot(project.id, shot.id, patch)}
                onDropReorder={handleDropReorder}
              />
            ))}
          </div>

          {/* Right Director Tip Panel */}
          <aside className="surface-card flex flex-col gap-4 p-5">
            <h2 className="text-[16px] font-semibold text-[var(--text)]">导演提示</h2>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-4">
              <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">
                第 3 个镜头建议再靠近一些，突出她的情绪，让观众更好地感受到人物的内心。
              </p>
              <button
                type="button"
                onClick={handleApplyDirectorTip}
                className="btn-iris mt-4 w-full rounded-xl py-2 text-[13.5px] font-medium"
              >
                {tipApplied ? '已应用建议' : '应用建议'}
              </button>
            </div>

            <button
              type="button"
              onClick={() => addShot(project.id)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[13.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
            >
              <Plus className="h-4 w-4" />
              <span>添加镜头</span>
            </button>

            <div className="mt-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5 text-[12px] text-[var(--muted)]">
              <div className="font-medium text-[var(--text)]">当前阶段：{STEPS[step - 1]?.label}</div>
              <p className="mt-1 leading-relaxed">
                共 {shots.length} 个分镜，支持拖拽卡片排序与随时切换至 AI 辅助或专业手动继续编辑。
              </p>
            </div>
          </aside>
        </div>

        {/* Bottom Stepper Navigation Bar */}
        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={() => (step > 1 ? updateGuidedStep(project.id, step - 1) : navigate('/'))}
            className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2 text-[13.5px] font-medium text-[var(--text)] hover:bg-[var(--surface-raised)]"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>上一步</span>
          </button>

          <button
            type="button"
            onClick={handleConfirmNext}
            className="btn-iris flex items-center gap-2 rounded-full px-6 py-2.5 text-[14px] font-medium"
          >
            <span>{step === 3 ? '确认分镜，开始生成' : step < 5 ? '保存并进入下一步' : '进入专业精剪'}</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </AppShell>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Download,
  Film,
  GripHorizontal,
  Lock,
  Pencil,
  Plus,
  Sparkles,
  Unlock,
} from 'lucide-react';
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
    updateScriptOutline,
    updateProjectSettings,
    exportTimelineOtio,
    videoWorkersOnline,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];
  const [editingShotId, setEditingShotId] = useState<string | null>(null);
  const [tipApplied, setTipApplied] = useState(false);
  const [ideaText, setIdeaText] = useState(project?.prompt || '');
  const [mood, setMood] = useState('冷调电影感');
  const [scenes, setScenes] = useState(
    project?.script_data?.outline || [
      { scene_id: 'scene-01', title: '第一场 · 海岸启程', summary: '女孩身着深锈棕色连帽大衣站在礁石崖畔，望向远处暮色中的灯塔。' },
      { scene_id: 'scene-02', title: '第二场 · 靠近光束', summary: '海风骤起，她沿着潮湿岩径走向灯塔，镜头逐步推进至人物内心情绪特写。' },
    ],
  );

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, selectProject]);

  useEffect(() => {
    if (project?.prompt) setIdeaText(project.prompt);
  }, [project?.id, project?.prompt]);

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
    if (step === 1) {
      await updateProjectSettings(project.id, { style_mood: mood });
      await updateGuidedStep(project.id, 2);
      return;
    }
    if (step === 2) {
      await updateScriptOutline(project.id, ideaText || project.title, scenes);
      await updateGuidedStep(project.id, 3);
      return;
    }
    if (step === 3) {
      await updateGuidedStep(project.id, 4);
      if (shots[0]) await submitShotGenerate(project.id, shots[0].id);
      return;
    }
    if (step === 4) {
      await updateGuidedStep(project.id, 5);
      return;
    }
    navigate(`/projects/${project.id}/manual`);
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

        {/* Step 1: Idea & Visual Tone */}
        {step === 1 && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_320px]">
            <div className="surface-card space-y-4 p-6">
              <h2 className="text-[18px] font-semibold text-[var(--text)]">核心创意与故事梗概</h2>
              <textarea
                rows={6}
                value={ideaText}
                onChange={(e) => setIdeaText(e.target.value)}
                placeholder="用自然语言描述你想拍的故事、情绪与核心画面……"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 text-[14.5px] leading-relaxed text-[var(--text)]"
              />
              <div>
                <div className="mb-2 text-[13px] font-medium text-[var(--muted)]">影片氛围定调</div>
                <div className="flex flex-wrap gap-2">
                  {['冷调电影感', '纪录片自然光', '都市悬疑短剧', '温暖抒情胶片'].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMood(m)}
                      className={`rounded-full px-4 py-1.5 text-[13px] ${
                        mood === m
                          ? 'btn-iris text-white'
                          : 'border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <aside className="surface-card space-y-4 p-5">
              <div className="text-[15px] font-semibold text-[var(--text)]">故事圣经预览</div>
              <img src="/media/coast-lighthouse.jpg" alt="视觉氛围" className="aspect-[16/9] w-full rounded-xl object-cover" />
              <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
                确定创意后，叙光将保留角色服装与美术基调，平滑过渡至多场次剧本、分镜与多轨成片。
              </p>
            </aside>
          </div>
        )}

        {/* Step 2: Editable Multi-Scene Script */}
        {step === 2 && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_280px]">
            <div className="space-y-3.5">
              {scenes.map((sc, idx) => (
                <div key={sc.scene_id} className="surface-card space-y-2.5 p-5">
                  <div className="flex items-center justify-between">
                    <input
                      type="text"
                      value={sc.title}
                      onChange={(e) =>
                        setScenes((prev) => prev.map((it, i) => (i === idx ? { ...it, title: e.target.value } : it)))
                      }
                      className="flex-1 bg-transparent text-[15px] font-semibold text-[var(--text)] focus:outline-none"
                    />
                    <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                      场次 {idx + 1}
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    value={sc.summary}
                    onChange={(e) =>
                      setScenes((prev) => prev.map((it, i) => (i === idx ? { ...it, summary: e.target.value } : it)))
                    }
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[13px] leading-relaxed text-[var(--muted)]"
                  />
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  setScenes((prev) => [
                    ...prev,
                    { scene_id: `scene-0${prev.length + 1}`, title: `第 ${prev.length + 1} 场 · 情感高潮`, summary: '延续前场因果逻辑与角色造型，推向视觉高潮。' },
                  ])
                }
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Plus className="h-4 w-4" />
                <span>添加场次</span>
              </button>
            </div>
            <aside className="surface-card space-y-3 p-5">
              <h2 className="text-[15px] font-semibold">编剧连续性检查</h2>
              <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
                剧本修改会自动同步到当前工程版本历史；若后续仅改动单场台词，已锁定的其他镜头不会被误删或重跑。
              </p>
            </aside>
          </div>
        )}

        {/* Step 3: 1:1 Storyboard matching reference 02_引导制作.png */}
        {step === 3 && (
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
        )}

        {/* Step 4: Honest Per-Shot Generation & Lock Queue */}
        {step === 4 && (
          <div className="space-y-4">
            <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex items-center gap-2.5 text-[14px]">
                <Clock className="h-4 w-4 text-[var(--accent)]" />
                <span>
                  {videoWorkersOnline > 0
                    ? `已连接 ${videoWorkersOnline} 台本地主力算力机，可直接并发生成镜头`
                    : '等待算力机上线：镜头任务可先持久化入队，待显卡节点上线后自动接管渲染'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => shots.forEach((s) => !s.locked && submitShotGenerate(project.id, s.id))}
                className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[13px] font-medium"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>批量提交未锁定镜头</span>
              </button>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {shots.map((shot, idx) => (
                <div key={shot.id} className="surface-card flex items-center gap-4 p-3.5">
                  <img
                    src={shot.preview_url || '/media/coast-closeup.jpg'}
                    alt={shot.title}
                    className="h-20 w-36 shrink-0 rounded-xl object-cover"
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-[var(--text)]">
                        {idx + 1}. {shot.title}
                      </span>
                      <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                        {shot.status === 'waiting_device' ? '等待算力机上线' : '待生成'}
                      </span>
                    </div>
                    <p className="line-clamp-1 text-[12px] text-[var(--muted)]">{shot.prompt}</p>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={shot.locked}
                        onClick={() => submitShotGenerate(project.id, shot.id)}
                        className="rounded-lg border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-1 text-[12px] text-[var(--text)] disabled:opacity-40"
                      >
                        提交生成版本
                      </button>
                      <button
                        type="button"
                        onClick={() => updateShot(project.id, shot.id, { locked: !shot.locked })}
                        className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
                      >
                        {shot.locked ? <Lock className="h-3.5 w-3.5 text-[var(--accent)]" /> : <Unlock className="h-3.5 w-3.5" />}
                        <span>{shot.locked ? '已锁定' : '锁定镜头'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Step 5: Final Assembly & Export Hub */}
        {step === 5 && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.2fr_1fr]">
            <div className="surface-card overflow-hidden p-4">
              <img src="/media/coast-closeup.jpg" alt="成片预览" className="aspect-[16/9] w-full rounded-xl object-cover" />
            </div>
            <div className="surface-card flex flex-col justify-between gap-4 p-6">
              <div className="space-y-2">
                <h2 className="text-[20px] font-semibold text-[var(--text)]">成片合流与标准工程导出</h2>
                <p className="text-[13px] leading-relaxed text-[var(--muted)]">
                  当前工程包含 {shots.length} 个镜头与完整 5 轨时间线（画面、叠加、字幕、对白、配乐），可直接导出标准时间线工程文件或进入专业手动模式继续精剪。
                </p>
              </div>
              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => exportTimelineOtio(project.id)}
                  className="btn-iris flex items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-medium"
                >
                  <Download className="h-4 w-4" />
                  <span>导出标准多轨时间线工程文件</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/projects/${project.id}/manual`)}
                  className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2.5 text-[14px] text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <Film className="h-4 w-4" />
                  <span>进入专业手动多轨精剪</span>
                </button>
              </div>
            </div>
          </div>
        )}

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

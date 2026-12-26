import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Activity,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Globe2,
  Scissors,
  SplitSquareHorizontal,
  TrendingUp,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { MediaViralPage } from '@/pages/MediaViralPage';
import { useStudioStore } from '@/store/useStudioStore';

type ViralZoneView = 'radar' | 'breakdown' | 'adapt' | 'monitor' | 'shorts';

const VIRAL_ENTRIES: Array<{
  id: ViralZoneView;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'radar',
    label: '热点选题',
    desc: '按赛道抓取爆款榜并立项',
    icon: TrendingUp,
  },
  {
    id: 'breakdown',
    label: '逐镜拆解',
    desc: '参考视频拉片与节奏提取',
    icon: SplitSquareHorizontal,
  },
  {
    id: 'adapt',
    label: '原创改编',
    desc: '保留节奏骨架重建新故事',
    icon: Globe2,
  },
  {
    id: 'shorts',
    label: '长视频切竖屏',
    desc: '自动挑高光切 9:16 短视频',
    icon: Scissors,
  },
  {
    id: 'monitor',
    label: '发布监测',
    desc: '播放量与完播率回流追踪',
    icon: Activity,
  },
];

const BEGINNER_SIX_STEPS: Array<{ step: string; title: string; detail: string; view: ViralZoneView }> = [
  { step: '01', title: '定向抓爆款', detail: '选赛道与播放门槛，滤掉新闻杂讯', view: 'radar' },
  { step: '02', title: '授权导参考', detail: '导入单片或整季授权视频/链接', view: 'breakdown' },
  { step: '03', title: '逐镜拆骨架', detail: '只提炼景别节奏，按需深化关键镜', view: 'breakdown' },
  { step: '04', title: '原创本土改写', detail: '生成目标市场剧本并过四维原创查重', view: 'adapt' },
  { step: '05', title: '多语共享量产', detail: '复用中段共享镜头批量产出多版本', view: 'adapt' },
  { step: '06', title: '监察回流迭代', detail: '追踪真实播放与完播，自动优化配方', view: 'monitor' },
];

export const ViralRemakeZonePage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [showGuide, setShowGuide] = useState(false);
  const { activeProjectId, selectProject } = useStudioStore();

  const rawView = (searchParams.get('view') || searchParams.get('tab') || 'radar') as ViralZoneView;
  const activeView: ViralZoneView = VIRAL_ENTRIES.some((e) => e.id === rawView) ? rawView : 'radar';

  // Preserve explicit ?projectId=... entry context into global activeProjectId so Viral tabs never mis-bind
  useEffect(() => {
    const incomingPid = searchParams.get('projectId');
    if (incomingPid && incomingPid !== activeProjectId) {
      void selectProject(incomingPid);
    }
  }, [searchParams, activeProjectId, selectProject]);

  const selectView = (next: ViralZoneView) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('view', next);
    nextParams.delete('tab');
    setSearchParams(nextParams, { replace: true });
  };

  return (
    <AppShell>
      <div data-testid="viral-remake-zone-page" className="mx-auto max-w-[1440px] space-y-4 px-4 pb-8 pt-1.5 md:px-8">
        {/* Frameless 44px Single-Row Studio Header (Zero Heavy Pill Clutter) */}
        <header className="border-b border-[var(--border-subtle)]">
          <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <div className="flex flex-wrap items-center gap-4">
              <h1 className="text-[15px] font-semibold tracking-tight text-[var(--text)]">爆款复刻</h1>
              <span className="hidden h-3.5 w-px bg-[var(--border)] sm:inline-block" />
              <nav aria-label="爆款复刻工作区" className="flex flex-wrap items-center gap-1">
                {VIRAL_ENTRIES.map((entry) => {
                  const Icon = entry.icon;
                  const active = activeView === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      data-testid={`media-tab-${entry.id}`}
                      onClick={() => selectView(entry.id)}
                      title={entry.desc}
                      className={`relative flex h-[44px] items-center gap-1.5 whitespace-nowrap px-2.5 text-[12.5px] transition-colors ${
                        active
                          ? 'font-semibold text-[var(--text)] after:absolute after:inset-x-2 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--accent)]'
                          : 'font-medium text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{entry.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
            <button
              type="button"
              data-testid="viral-guide-toggle-btn"
              onClick={() => setShowGuide((v) => !v)}
              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors ${
                showGuide
                  ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>使用流程</span>
              {showGuide ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>

          {/* Optional Collapsible 6-Step Beginner Guide */}
          {showGuide && (
            <div
              data-testid="viral-beginner-guide"
              className="mb-3 grid grid-cols-2 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-2.5 md:grid-cols-3 lg:grid-cols-6"
            >
              {BEGINNER_SIX_STEPS.map((st) => (
                <button
                  key={st.step}
                  type="button"
                  onClick={() => selectView(st.view)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5 text-left transition hover:border-[var(--border)] hover:bg-[var(--surface-raised)]/50"
                >
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="timecode font-semibold text-[var(--muted)]">STEP {st.step}</span>
                  </div>
                  <div className="mt-1 text-[12.5px] font-semibold text-[var(--text)]">{st.title}</div>
                  <div className="mt-0.5 text-[11px] leading-snug text-[var(--muted)]">{st.detail}</div>
                </button>
              ))}
            </div>
          )}
        </header>

        {/* Zero-Duplication Embedded Viral Workspace */}
        <MediaViralPage zoneMode="viral" />
      </div>
    </AppShell>
  );
};

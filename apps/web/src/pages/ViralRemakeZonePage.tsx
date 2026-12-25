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
    label: '热点发现与选题',
    desc: '定向抓取爆款榜 · 自动滤杂讯 · 一键立项',
    icon: TrendingUp,
  },
  {
    id: 'breakdown',
    label: '单片与整剧逐镜拆解',
    desc: '双片帧级拉片 · 画面节奏分析 · 整剧聚合',
    icon: SplitSquareHorizontal,
  },
  {
    id: 'adapt',
    label: '翻拍改编与多语变体',
    desc: '六维原创重构 · 反洗稿查重 · 多语批量量产',
    icon: Globe2,
  },
  {
    id: 'monitor',
    label: '发布回流与配方迭代',
    desc: '播放增速监测 · 完播回流 · 胜率因子学习',
    icon: Activity,
  },
  {
    id: 'shorts',
    label: '长片智能切短',
    desc: '长视频自动挑高光 · 不断句 · 跟人脸转 9:16',
    icon: Scissors,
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
    setSearchParams({ view: next }, { replace: true });
  };

  return (
    <AppShell>
      <div data-testid="viral-remake-zone-page" className="mx-auto max-w-[1380px] space-y-5 px-4 py-5 md:px-8">
        {/* Crisp Goal-Direct Viral Remake Zone Header */}
        <header className="space-y-3.5 border-b border-[var(--border-subtle)] pb-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="eyebrow-label">VIRAL REMAKE &amp; GLOBAL LOCALIZATION STUDIO</div>
              <h1 className="mt-0.5 text-[24px] font-semibold tracking-tight text-[var(--text)]">爆款复刻专区</h1>
              <p className="mt-1 text-[13px] text-[var(--muted)]">
                从全球热点雷达、单片与整剧逐镜拆解到四维原创改编、多语变体量产与发布回流迭代的独立工作台。
              </p>
            </div>
            <button
              type="button"
              data-testid="viral-guide-toggle-btn"
              onClick={() => setShowGuide((v) => !v)}
              className={`flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[12px] font-medium transition-colors ${
                showGuide
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>新手六步向导</span>
              {showGuide ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>

          {/* Optional Collapsible 6-Step Beginner Guide */}
          {showGuide && (
            <div
              data-testid="viral-beginner-guide"
              className="grid grid-cols-2 gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3 md:grid-cols-3 lg:grid-cols-6"
            >
              {BEGINNER_SIX_STEPS.map((st) => (
                <button
                  key={st.step}
                  type="button"
                  onClick={() => selectView(st.view)}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5 text-left transition hover:border-[var(--accent)]"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="timecode font-semibold text-[var(--accent)]">STEP {st.step}</span>
                  </div>
                  <div className="mt-1 text-[12.5px] font-semibold text-[var(--text)]">{st.title}</div>
                  <div className="mt-0.5 text-[11px] leading-snug text-[var(--muted)]">{st.detail}</div>
                </button>
              ))}
            </div>
          )}

          {/* 5-Entry Goal-Direct Navigation Bar */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            {VIRAL_ENTRIES.map((entry) => {
              const Icon = entry.icon;
              const active = activeView === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  data-testid={`media-tab-${entry.id}`}
                  onClick={() => selectView(entry.id)}
                  className={`flex items-center gap-2.5 rounded-2xl border px-3 py-3 text-left transition-all ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/55 text-[var(--text)] shadow-xs'
                      : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                  }`}
                >
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                        : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-semibold leading-snug text-[var(--text)]">{entry.label}</div>
                    <div className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug text-[var(--muted)]">{entry.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </header>

        {/* Zero-Duplication Embedded Viral Workspace */}
        <MediaViralPage zoneMode="viral" />
      </div>
    </AppShell>
  );
};

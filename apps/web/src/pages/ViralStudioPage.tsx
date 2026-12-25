import React, { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import { Activity, Award, BookOpen, Flame, GitCompare, Globe2, Layers, Rocket, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';

import { AppShell } from '@/components/AppShell';
import { ReferenceComparePanel } from '@/components/ReferenceComparePanel';
import { SeriesLiveMonitor } from '@/components/SeriesLiveMonitor';
import { UnifiedProductionWorkbench } from '@/components/UnifiedProductionWorkbench';
import { GoldenRecipeFeedbackPanel } from '@/components/viral/GoldenRecipeFeedbackPanel';
import { OverseasDubbingPanel } from '@/components/viral/OverseasDubbingPanel';
import { SeriesRefImportPanel } from '@/components/viral/SeriesRefImportPanel';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { RecipeLibraryItem } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { MakeStudio } from './media/MakeStudio';
import { Production } from './media/Production';
import { Radar, type StudioSeed } from './media/Radar';

const VIRAL_TABS = [
  ['radar', 'viral.tabs.radar', '爆款雷达与采集', Flame],
  ['launch', 'viral.tabs.launch', '统一渐进开工台', Rocket],
  ['series-ref', 'viral.tabs.seriesRef', '参考剧批量解析', BookOpen],
  ['overseas', 'viral.tabs.overseas', '海外批量译制', Globe2],
  ['recipes', 'viral.tabs.recipes', '黄金配方与回流', Award],
  ['monitor', 'viral.tabs.monitor', '整剧与批量实时监控', Activity],
  ['compare', 'viral.tabs.compare', '原片对照与剪辑派生', GitCompare],
] as const;

type ViralTabId = (typeof VIRAL_TABS)[number][0];

/** Independent commercial top-level Viral Remake & Full-Series Production Studio (/viral). */
export const ViralStudioPage: React.FC = () => {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const backendOnline = useStudioStore((s) => s.backendOnline);
  const { data: options, error } = useQuery({
    queryKey: ['viral-options'],
    queryFn: narralumeApi.viralOptions,
    enabled: backendOnline,
    staleTime: Infinity,
  });
  const [seed, setSeed] = useState<StudioSeed | null>(null);
  const [pickedRecipe, setPickedRecipe] = useState<RecipeLibraryItem | null>(null);

  const rawTab = params.get('tab');
  const activeTab: ViralTabId = VIRAL_TABS.some(([id]) => id === rawTab) ? (rawTab as ViralTabId) : 'radar';
  const focusedSeriesId = params.get('series') ?? '';

  const switchTab = (next: string, seriesId?: string) => {
    const nextParams: Record<string, string> = { tab: next };
    if (seriesId) nextParams.series = seriesId;
    else if ((next === 'monitor' || next === 'overseas') && focusedSeriesId) nextParams.series = focusedSeriesId;
    setParams(nextParams);
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-[1600px] space-y-6 px-6 py-6 xl:px-8">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2.5 text-[22px] font-semibold tracking-tight text-[var(--text)]">
              <Flame className="h-5 w-5 shrink-0 text-[var(--accent)]" />
              <span>{t('viral.title', { defaultValue: '爆款复刻与整剧连拍专区' })}</span>
            </h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              {t('viral.subtitle', {
                defaultValue: '从国内外爆款采集、结构改编到长篇小说拆集连拍、实时接管与非破坏时间线派生，一站直通。',
              })}
            </p>
          </div>

          <nav aria-label={t('viral.sharedShortcuts', { defaultValue: '共享资产快捷入口' })} className="flex flex-wrap items-center gap-2">
            <Link
              to="/media?at=cast"
              data-testid="viral-shortcut-cast"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
            >
              <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{t('viral.shortcutCast', { defaultValue: '共享造型室' })}</span>
            </Link>
            <Link
              to="/media?at=library"
              data-testid="viral-shortcut-library"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
            >
              <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{t('viral.shortcutLibrary', { defaultValue: '共享素材与配方库' })}</span>
            </Link>
          </nav>
        </header>

        <Tabs.Root value={activeTab} onValueChange={(v) => switchTab(v)}>
          <Tabs.List aria-label={t('viral.tabsLabel', { defaultValue: '爆款专区功能切换' })} className="studio-tabs-list">
            {VIRAL_TABS.map(([id, key, fallback, Icon]) => (
              <Tabs.Trigger key={id} value={id} data-testid={`viral-tab-${id}`} className="studio-tab-trigger">
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{t(key, { defaultValue: fallback })}</span>
              </Tabs.Trigger>
            ))}
          </Tabs.List>

          <Tabs.Content value="radar" className="mt-6 focus:outline-none">
            {error && (
              <p role="alert" className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[13px] text-[var(--warning)]">
                {sanitizeVisibleText((error as Error).message)}
              </p>
            )}
            {options ? (
              <Radar options={options} onOpen={setSeed} />
            ) : (
              <p className="py-12 text-center text-[13.5px] text-[var(--muted)]">
                {t('viral.radarOfflineHint', { defaultValue: '连接主控后将加载国内外热榜与爆款采集通道。' })}
              </p>
            )}
          </Tabs.Content>

          <Tabs.Content value="launch" className="mt-6 focus:outline-none">
            <UnifiedProductionWorkbench
              options={options}
              initialRecipe={pickedRecipe}
              onClearInitialRecipe={() => setPickedRecipe(null)}
              onOpenMakeStudio={setSeed}
              onSwitchToMonitor={(sid) => switchTab('monitor', sid)}
              onSwitchTab={(next, sid) => switchTab(next, sid)}
              onNavigateTab={(next, sid) => switchTab(next, sid)}
            />
          </Tabs.Content>

          <Tabs.Content value="series-ref" className="mt-6 focus:outline-none">
            <SeriesRefImportPanel />
          </Tabs.Content>

          <Tabs.Content value="overseas" className="mt-6 focus:outline-none">
            <OverseasDubbingPanel initialSeriesId={focusedSeriesId} />
          </Tabs.Content>

          <Tabs.Content value="recipes" className="mt-6 focus:outline-none">
            <GoldenRecipeFeedbackPanel
              onUseRecipe={(recipe) => {
                setPickedRecipe(recipe);
                switchTab('launch');
              }}
            />
          </Tabs.Content>

          <Tabs.Content value="monitor" className="mt-6 space-y-10 focus:outline-none">
            <SeriesLiveMonitor initialSeriesId={focusedSeriesId} />
            <div className="border-t border-[var(--border-subtle)] pt-8">
              <h2 className="mb-4 text-[17px] font-semibold text-[var(--text)]">
                {t('viral.batchOverviewHeading', { defaultValue: '批量变体与单集制作总览' })}
              </h2>
              <Production onStart={() => switchTab('radar')} />
            </div>
          </Tabs.Content>

          <Tabs.Content value="compare" className="mt-6 focus:outline-none">
            <ReferenceComparePanel />
          </Tabs.Content>
        </Tabs.Root>
      </div>

      {seed && options && (
        <MakeStudio
          seed={seed}
          options={options}
          onClose={() => setSeed(null)}
          onStarted={() => {
            setSeed(null);
            switchTab('monitor');
          }}
        />
      )}
    </AppShell>
  );
};

import React, { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import { Flame } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';

import { AppShell } from '@/components/AppShell';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { CastKind } from '@/lib/types';
import { CastRoom } from './media/CastRoom';
import { Library } from './media/Library';
import { MakeStudio } from './media/MakeStudio';
import { Production } from './media/Production';
import { Radar, type StudioSeed } from './media/Radar';

const PLACES = [
  ['radar', '灵感雷达'],
  ['cast', '造型室'],
  ['library', '我的素材'],
  ['production', '生产'],
] as const;

/** 素材区：找灵感、做角色场景道具、管素材、看生产。点开任何一条参考片都进同款工作室。 */
export const MediaPage: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const from = useStudioStore((s) => s.projects.find((p) => p.id === params.get('from')));
  const { data: options, error } = useQuery({ queryKey: ['viral-options'], queryFn: narralumeApi.viralOptions, staleTime: Infinity });
  const [seed, setSeed] = useState<StudioSeed | null>(from ? { references: [], idea: from.prompt } : params.has('topic') ? { references: [], idea: params.get('topic')! } : null);
  const place = PLACES.some(([id]) => id === params.get('at')) ? (params.get('at') as string) : 'radar';
  const go = (at: string) => setParams({ at });
  return (
    <AppShell>
      <div className="mx-auto max-w-[1680px] space-y-8 px-8 py-7">
        <Tabs.Root value={place} onValueChange={go}>
          <Tabs.List aria-label="素材区" className="flex gap-8 border-b border-[var(--border-subtle)]">
            {PLACES.map(([id, label]) => (
              <Tabs.Trigger key={id} value={id} data-testid={`media-${id}`} className="-mb-px border-b-2 border-transparent pb-3 text-[16px] text-[var(--muted)] hover:text-[var(--text)] data-[state=active]:border-[var(--accent)] data-[state=active]:font-medium data-[state=active]:text-[var(--text)]">
                {label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs.Root>
        {(place === 'radar' || place === 'production') && (
          <div
            data-testid="media-viral-bridge"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-2.5 text-[13px]"
          >
            <span className="flex min-w-0 items-center gap-2 text-[var(--muted)]">
              <Flame className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span>需要整部参考剧解析、海外多语种译制或黄金配方复盘？</span>
            </span>
            <Link
              to={place === 'production' ? '/viral?tab=monitor' : '/viral?tab=radar'}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <span>前往爆款复刻与整剧专区</span>
            </Link>
          </div>
        )}
        {error && <p role="alert">{(error as Error).message}</p>}
        {place === 'radar' && options && <Radar options={options} onOpen={setSeed} />}
        {place === 'cast' && <CastRoom first={params.get('open') ?? ''} kind={(params.get('kind') ?? 'character') as CastKind} onKind={(kind) => setParams({ at: 'cast', kind })} />}
        {place === 'library' && <Library find={params.get('q') ?? ''} onStudy={(id) => setSeed({ references: [id] })} />}
        {place === 'production' && <Production onStart={() => go('radar')} />}
      </div>
      {seed && options && (
        <MakeStudio
          seed={seed}
          options={options}
          onClose={() => setSeed(null)}
          onStarted={() => {
            setSeed(null);
            go('production');
          }}
        />
      )}
    </AppShell>
  );
};

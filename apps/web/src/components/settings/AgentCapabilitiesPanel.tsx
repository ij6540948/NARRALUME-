import React, { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import { Cpu, Eye, Globe, Route } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import { AgentCognitionQuotaTab } from './AgentCognitionQuotaTab';
import { AgentMediaSceneTab } from './AgentMediaSceneTab';
import { AgentModelTuneTab } from './AgentModelTuneTab';
import { AgentWebSandboxTab } from './AgentWebSandboxTab';

/** Unified AI capabilities & safety boundary control center mounted in Settings (A14/A20/X02). */
export const AgentCapabilitiesPanel: React.FC = () => {
  const { t } = useTranslation();
  const { projects } = useStudioStore();
  const [sub, setSub] = useState<'media-scene' | 'model-tune' | 'web-sandbox' | 'cognition-quota'>('media-scene');

  const assetsQuery = useQuery({
    queryKey: ['assets', 'agent-capabilities'],
    queryFn: () => narralumeApi.listAssets(),
    staleTime: 15_000,
  });
  const assets = assetsQuery.data?.items ?? [];

  const tabs = [
    ['media-scene', t('agentCaps.tabMediaScene', { defaultValue: '素材理解与场景参考' }), Eye],
    ['model-tune', t('agentCaps.tabModelTune', { defaultValue: '智能选模与可审计调参' }), Cpu],
    ['web-sandbox', t('agentCaps.tabWebSandbox', { defaultValue: '联网检索与命令沙箱' }), Globe],
    ['cognition-quota', t('agentCaps.tabCognitionQuota', { defaultValue: '角色路由与会话额度' }), Route],
  ] as const;

  return (
    <Tabs.Root
      value={sub}
      onValueChange={(v) => setSub(v as typeof sub)}
      data-testid="agent-capabilities-panel"
      className="space-y-5 text-[13px] text-[var(--text)]"
    >
      <Tabs.List aria-label={t('agentCaps.tabsLabel', { defaultValue: '智能调度与安全边界分区' })} className="studio-tabs-list">
        {tabs.map(([id, label, Icon]) => (
          <Tabs.Trigger key={id} value={id} data-testid={`agent-tab-${id}`} className="studio-tab-trigger">
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{label}</span>
          </Tabs.Trigger>
        ))}
      </Tabs.List>

      <Tabs.Content value="media-scene">
        <AgentMediaSceneTab projects={projects} assets={assets} />
      </Tabs.Content>
      <Tabs.Content value="model-tune">
        <AgentModelTuneTab projects={projects} />
      </Tabs.Content>
      <Tabs.Content value="web-sandbox">
        <AgentWebSandboxTab projects={projects} assets={assets} />
      </Tabs.Content>
      <Tabs.Content value="cognition-quota">
        <AgentCognitionQuotaTab projects={projects} />
      </Tabs.Content>
    </Tabs.Root>
  );
};

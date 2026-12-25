import React from 'react';

import { AppShell } from '@/components/AppShell';
import { useProject } from '@/components/ProjectRoute';
import { SoundDesk } from '@/components/SoundDesk';

/** 单独打开的声音页，从 AI 辅助、自动成片和专业剪辑进入；引导流程里嵌在“成片”一步。 */
export const SoundPage: React.FC = () => {
  const project = useProject();
  return (
    <AppShell inWorkspace>
      <div className="mx-auto max-w-[1400px] px-5 py-4">
        <SoundDesk project={project} showStageKits />
      </div>
    </AppShell>
  );
};

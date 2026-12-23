import React from 'react';

import { AppShell } from '@/components/AppShell';
import { useProject } from '@/components/ProjectRoute';
import { SoundDesk } from '@/components/SoundDesk';
import { StageKit } from '@/components/StageKit';

/** 单独打开的声音页，从 AI 辅助和专业剪辑过来；引导流程里直接嵌在“成片”那一步。 */
export const SoundPage: React.FC = () => {
  const project = useProject();
  return (
    <AppShell inWorkspace>
      <div className="mx-auto max-w-[1360px] space-y-4 px-6 py-5">
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">
          <span>这里用</span>
          {['audio.tts', 'audio.sfx', 'audio.music'].map((stage) => (
            <StageKit key={stage} stage={stage} projectId={project.id} />
          ))}
        </div>
        <SoundDesk project={project} />
      </div>
    </AppShell>
  );
};

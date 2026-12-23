import React, { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Loader2, WandSparkles } from 'lucide-react';

import { narralumeApi } from '@/lib/api';

/** 随手写一句，点一下变成专业描述。改完说清补了什么，能接着提要求，也能换回原来的。 */
export const Better: React.FC<{ kind: 'video' | 'image' | 'edit'; text: string; shotId?: string; onChange: (text: string) => void }> = ({ kind, text, shotId, onChange }) => {
  const [mine, setMine] = useState<string | null>(null);
  const [want, setWant] = useState('');
  const make = useMutation({
    mutationFn: (now: { text: string; want: string }) => narralumeApi.better({ kind, ...now, shot_id: shotId }),
    onSuccess: (made, now) => {
      setMine((m) => m ?? now.text);
      setWant('');
      onChange(made.text);
    },
  });
  const go = () => text.trim() && !make.isPending && make.mutate({ text, want });
  return (
    <div data-testid="better" className="space-y-1.5 text-[13px]">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1.5">
        <button type="button" data-testid="better-go" disabled={!text.trim() || make.isPending} onClick={go} className="flex items-center gap-1.5 text-[var(--accent)] disabled:opacity-45">
          {make.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <WandSparkles className="h-3.5 w-3.5" />}
          {make.isPending ? '正在写' : mine === null ? '帮我写专业' : '再改改'}
        </button>
        {mine !== null && (
          <>
            <input value={want} onChange={(e) => setWant(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), go())} aria-label="还想怎么改" placeholder="还想怎么改，比如：更冷清一点" className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-transparent px-2.5 text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
            <button type="button" onClick={() => (onChange(mine), setMine(null), make.reset())} className="text-[var(--muted)] hover:text-[var(--text)]">
              换回我写的
            </button>
          </>
        )}
      </div>
      {make.error && <p role="alert" className="text-[var(--error)]">{make.error.message}</p>}
      {make.data && mine !== null && <p role="status" className="leading-relaxed text-[var(--muted)]">{make.data.why}</p>}
    </div>
  );
};

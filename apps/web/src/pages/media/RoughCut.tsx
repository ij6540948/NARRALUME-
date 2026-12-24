import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Ear, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { StageKit } from '@/components/StageKit';
import { narralumeApi } from '@/lib/api';
import type { AssetRecord } from '@/lib/types';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { useStudioStore } from '@/store/useStudioStore';
import { Choice, Option, PILL, PRIMARY, Spin } from './ui';

/** 选剪法、写要求，然后打开剪辑台，由 OpenReel 自带的 AI 剪辑来剪。能选什么、默认选什么都由主控给。 */
export const RoughCut: React.FC<{ assets: AssetRecord[]; onClose: () => void }> = ({ assets, onClose }) => {
  const { setToast, bootstrap } = useStudioStore();
  const navigate = useNavigate();
  const { data: options, error } = useQuery({ queryKey: ['rough-options'], queryFn: narralumeApi.roughOptions });
  const aspects = usePlatformOptions().data?.aspects;
  const [picked, setPicked] = useState<{ style?: string; ratio?: string }>({});
  const [want, setWant] = useState('');
  const [busy, setBusy] = useState(false);
  const spoken = assets.filter((a) => a.media_info.audio);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const body = () => {
    if (!options || !aspects) return !error && <Spin />;
    const { style, ratio } = { style: options.start, ratio: options.ratio, ...picked };
    const hear = async () => {
      await narralumeApi.touchUp({ id: options.listen, asset_ids: spoken.map((a) => a.id) });
      setToast('正在听台词，听完再剪会更准');
    };
    const go = async () => {
      const { project_id } = await narralumeApi.startRough({ asset_ids: assets.map((a) => a.id), style, ratio, want });
      await bootstrap();
      navigate(`/projects/${project_id}/manual?cut=1`);
    };
    return (
      <>
        <ul className="grid gap-2 sm:grid-cols-2">
          {options.styles.map((s) => (
            <li key={s.id}>
              <button type="button" aria-pressed={s.id === style} disabled={busy} onClick={() => setPicked({ ...picked, style: s.id })} className="h-full w-full rounded-xl border border-[var(--border)] px-4 py-3 text-left hover:border-[var(--accent)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]">
                <span className="block text-[14.5px] font-medium">{s.id}</span>
                <span className="mt-0.5 block text-[13px] leading-relaxed text-[var(--muted)]">{s.what}</span>
              </button>
            </li>
          ))}
        </ul>
        <textarea rows={3} value={want} onChange={(e) => setWant(e.target.value)} aria-label="想剪成什么样" placeholder="想剪成什么样、大约多长？可以不写" className="w-full shrink-0 resize-none rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[14px] leading-relaxed placeholder:text-[var(--muted-dim)]" />
        <div className="flex flex-wrap items-center gap-2">
          <Choice label="画面" value={ratio}>
            {(close) => aspects.map((a) => <Option key={a.id} on={a.id === ratio} onClick={() => (setPicked({ ...picked, ratio: a.id }), close())}>{a.id}</Option>)}
          </Choice>
          <StageKit stage="cut" name="AI 剪辑" className={PILL} />
          {spoken.length > 0 && (
            <button type="button" data-testid="rough-hear" disabled={busy} title="先把说的话听出来，才不会剪断话" onClick={() => void attempt(hear)} className={PILL}>
              <Ear className="h-3.5 w-3.5" />
              先听台词
            </button>
          )}
        </div>
        <button type="button" data-testid="rough-go" disabled={busy} onClick={() => void attempt(go)} className={`${PRIMARY} self-end`}>
          {busy ? <Spin /> : <ArrowRight className="h-4 w-4" />}
          到剪辑台开始剪
        </button>
      </>
    );
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content aria-describedby={undefined} data-testid="rough-cut" className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[calc(100%-32px)] max-w-[720px] -translate-x-1/2 -translate-y-1/2 flex-col gap-5 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--text)] shadow-2xl">
          <div className="flex items-center justify-between gap-4">
            <Dialog.Title className="text-[18px] font-semibold">把这 {assets.length} 个素材剪成片子</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-5 w-5" />
            </Dialog.Close>
          </div>
          {error && <p role="alert">{(error as Error).message}</p>}
          {body()}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

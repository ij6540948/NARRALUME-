import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as Popover from '@radix-ui/react-popover';
import { Loader2, Mic as MicIcon, Square } from 'lucide-react';
import WaveSurfer from 'wavesurfer.js';
import RecordPlugin from 'wavesurfer.js/dist/plugins/record.esm.js';
import { create } from 'zustand';

import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

const BOX = 'textarea:not([readonly]):not([disabled]), .ProseMirror[contenteditable="true"]';

/** 正在往哪个框里说；同一时间只有一处在听。 */
const useVoice = create<{ box: HTMLElement | null; ending: boolean }>(() => ({ box: null, ending: false }));
let recorder: RecordPlugin | null = null;
let keep = true;
const finish = (use = true): unknown => {
  if (!recorder?.isRecording()) return use || useVoice.setState({ box: null }); // 还没开始录就不要了
  keep = use;
  useVoice.setState({ ending: true });
  return recorder.stopRecording();
};

const why = (err: Error) =>
  !navigator.mediaDevices
    ? '在装主控的那台电脑上打开，才能用麦克风'
    : /denied|not allowed/i.test(err.message)
      ? '浏览器还没有允许用麦克风。点地址栏左边的图标，把麦克风打开'
      : /not found/i.test(err.message)
        ? '没有找到麦克风，插上再试'
        : err.message;

/** Insert dictated text using standard Range/Selection and setRangeText APIs, keeping React controlled inputs and TipTap/ProseMirror synced. */
function insertTextCleanly(box: HTMLElement, text: string): void {
  box.focus();
  if (box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) {
    const start = box.selectionStart ?? box.value.length;
    const end = box.selectionEnd ?? box.value.length;
    const prevValue = box.value;
    box.setRangeText(text, start, end, 'end');
    const tracker = (box as unknown as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker;
    if (tracker) tracker.setValue(prevValue);
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    return;
  }

  // TipTap editor instance or ProseMirror view on .ProseMirror[contenteditable="true"]
  const tiptapEditor = (box as unknown as { editor?: { commands?: { insertContent?: (content: string) => boolean } } }).editor;
  if (tiptapEditor?.commands?.insertContent) {
    tiptapEditor.commands.insertContent(text);
    return;
  }
  const pmView = (box as unknown as { pmViewDesc?: { view?: { state: { tr: { insertText: (s: string) => unknown } }; dispatch: (tr: unknown) => void } } }).pmViewDesc?.view;
  if (pmView) {
    pmView.dispatch(pmView.state.tr.insertText(text));
    return;
  }

  // Standard Selection/Range fallback for generic contenteditable hosts
  const selection = window.getSelection();
  if (selection) {
    const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : document.createRange();
    if (!box.contains(range.commonAncestorContainer)) {
      range.selectNodeContents(box);
      range.collapse(false);
    }
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  } else {
    box.textContent = `${box.textContent ?? ''}${text}`;
  }
  box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}

/** 录音和跳动的波形是 wavesurfer 自带的。边说边出字，说完整段再听一遍，放进光标所在的位置。 */
const Listening: React.FC<{ box: HTMLElement }> = ({ box }) => {
  const wave = useRef<HTMLSpanElement>(null);
  const ending = useVoice((s) => s.ending);
  const [words, setWords] = useState('');
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const { setToast } = useStudioStore.getState();
    const surfer = WaveSurfer.create({ container: wave.current!, height: 26, waveColor: '#8295e8', cursorWidth: 0, barWidth: 2, barGap: 2, barRadius: 2, normalize: true });
    const rec = surfer.registerPlugin(RecordPlugin.create({ renderRecordedAudio: false, scrollingWaveform: true, mediaRecorderTimeslice: 800 }));
    const pieces: Blob[] = [];
    let [asking, over] = [false, false];
    const hear = async (sound: Blob) => (await narralumeApi.voiceText(sound)).text;
    const close = () => {
      over = true;
      useVoice.setState({ box: null, ending: false });
    };
    rec.on('record-progress', (ms) => setSeconds(Math.floor(ms / 1000)));
    rec.on('record-data-available', (piece) => {
      pieces.push(piece);
      if (asking || !rec.isRecording()) return;
      asking = true;
      hear(new Blob(pieces, { type: piece.type }))
        .then((text) => !over && setWords(text), () => undefined) // 中途没听清不打断，说完再整段听一遍
        .finally(() => (asking = false));
    });
    rec.on('record-end', async (sound) => {
      if (over) return;
      try {
        const text = keep ? await hear(sound) : '';
        if (text) insertTextCleanly(box, text);
        else if (keep) setToast('没有听到说话');
      } catch (err) {
        setToast((err as Error).message);
      }
      close();
    });
    recorder = rec;
    keep = true;
    rec.startRecording({ channelCount: 1, noiseSuppression: true }).then(
      () => over && rec.destroy(),
      (err: Error) => over || (setToast(why(err)), close()),
    );
    return () => {
      over = true;
      surfer.destroy();
    };
  }, [box]);
  return (
    <div role="status" data-testid="voice-words" className="w-[min(360px,80vw)] rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-left text-[13.5px] leading-relaxed text-[var(--text)] shadow-[var(--shadow-card)]">
      <span ref={wave} aria-hidden="true" className="mb-1.5 block" />
      <span className="block max-h-40 overflow-y-auto">{words || '在听，说吧'}</span>
      <span className="mt-1 block text-[12px] text-[var(--muted)]">{ending ? '正在整理成文字' : `${seconds} 秒。再点一下就放进去，按 Esc 不要了`}</span>
    </div>
  );
};

const VoiceButton: React.FC<{ find: () => HTMLElement | null; label?: string }> = ({ find, label }) => {
  const { box, ending } = useVoice();
  const [mine, setMine] = useState<HTMLElement | null>(null);
  const live = box !== null && mine === box;
  const look = live ? 'bg-[var(--error)] text-white' : label ? 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]' : 'border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--muted)] hover:text-[var(--text)]';
  return (
    <Popover.Root open={live}>
      <Popover.Portal>
        <Popover.Content side={label ? 'bottom' : 'top'} align="start" sideOffset={8} collisionPadding={12} onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()} className="z-[90]">
          {live && <Listening box={box} />}
        </Popover.Content>
      </Popover.Portal>
      <Popover.Anchor asChild>
      <button
        type="button"
        data-testid="voice"
        aria-pressed={live}
        aria-label={live ? '说完了' : '口述'}
        title={live ? '说完了' : '用说的，自动变成文字'}
        disabled={ending || (box !== null && !live)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (live) return finish();
          const target = find();
          setMine(target);
          useVoice.setState({ box: target });
        }}
        className={`flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full text-[13px] disabled:opacity-50 ${label ? 'px-2' : 'w-8 justify-center'} ${look}`}
      >
        {live && ending ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : live ? <Square className="h-3.5 w-3.5 fill-current" /> : <MicIcon className="h-4 w-4" />}
        {label && <span>{live ? '说完了' : label}</span>}
      </button>
      </Popover.Anchor>
    </Popover.Root>
  );
};

/** 主要的输入框旁边一直看得见的麦克风；装着输入框的那一层要带 data-speak。 */
export const Mic: React.FC<{ label?: string }> = ({ label }) => {
  const here = useRef<HTMLSpanElement>(null);
  return (
    <span ref={here} className="inline-flex">
      <VoiceButton label={label} find={() => here.current?.closest('[data-speak]')?.querySelector<HTMLElement>(BOX) ?? null} />
    </span>
  );
};

/** 其余写字的框，光标点进去，右下角就出现麦克风。 */
export const VoiceLayer: React.FC = () => {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState({ left: 0, top: 0 });
  const dialog = box?.closest<HTMLElement>('[role="dialog"]') ?? null; // 弹窗里的跟着弹窗走，点它不会把弹窗关掉

  useEffect(() => {
    const look = () => {
      if (useVoice.getState().box) return;
      const el = document.activeElement as HTMLElement | null;
      setBox(el?.matches(BOX) && !el.closest('[data-speak]') ? el : null);
    };
    const later = () => window.setTimeout(look);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !useVoice.getState().box) return;
      e.stopPropagation();
      finish(false);
    };
    document.addEventListener('focusin', look);
    document.addEventListener('focusout', later);
    window.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('focusin', look);
      document.removeEventListener('focusout', later);
      window.removeEventListener('keydown', esc, true);
    };
  }, []);

  useEffect(() => {
    if (!box) return;
    const follow = () => {
      const r = box.getBoundingClientRect();
      const h = dialog?.getBoundingClientRect() ?? { left: 0, top: 0 };
      setPlace({ left: r.right - h.left + (dialog?.scrollLeft ?? 0) - 38, top: r.bottom - h.top + (dialog?.scrollTop ?? 0) - 38 });
    };
    follow();
    const size = new ResizeObserver(follow);
    size.observe(box);
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      size.disconnect();
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [box, dialog]);

  if (!box?.isConnected) return null;
  return createPortal(
    <span style={{ position: dialog ? 'absolute' : 'fixed', ...place, zIndex: 60 }}>
      <VoiceButton find={() => box} />
    </span>,
    dialog ?? document.body,
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Square } from 'lucide-react';

import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getBrowserSpeechCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

type DictationStatusInfo = Awaited<ReturnType<typeof narralumeApi.getDictationStatus>>;

let cachedDictationStatusPromise: Promise<DictationStatusInfo | null> | null = null;

function fetchDictationStatusShared(): Promise<DictationStatusInfo | null> {
  if (!cachedDictationStatusPromise) {
    cachedDictationStatusPromise = narralumeApi.getDictationStatus().catch(() => {
      cachedDictationStatusPromise = null;
      return null;
    });
  }
  return cachedDictationStatusPromise;
}

interface VoiceDictationButtonProps {
  /** Current text inside the target input (so dictation appends cleanly without clobbering) */
  value: string;
  /** Called with updated full text as speech streams in or completes */
  onChange: (nextValue: string) => void;
  /** Visual density: 'pill' for hero/step toolbars, 'icon' for compact chat/prompt corners */
  variant?: 'pill' | 'icon';
  /** Surface styling: 'dark' for darkroom hero glass, 'surface' for theme-adaptive cards */
  tone?: 'dark' | 'surface';
  /** Optional accessible label & label text */
  label?: string;
  testId?: string;
  className?: string;
}

/**
 * Commercial Studio Voice Dictation Control:
 * 1. Instant streaming W3C Web Speech API on localhost/HTTPS (real-time words as you speak).
 * 2. Automatic fallback to MediaRecorder -> /api/v1/audio/transcribe if browser cloud speech
 *    is blocked/unreachable (e.g., offline or no proxy) or on Firefox.
 * 3. Mobile HTTP LAN fallback via native audio capture input so iPhone/iPad can also dictate.
 */
export const VoiceDictationButton: React.FC<VoiceDictationButtonProps> = ({
  value,
  onChange,
  variant = 'pill',
  tone = 'surface',
  label = '语音口述',
  testId = 'voice-dictation-btn',
  className = '',
}) => {
  const { locale, backendOnline, setToast } = useStudioStore();
  const [phase, setPhase] = useState<'idle' | 'listening' | 'recording' | 'transcribing'>('idle');
  const [interim, setInterim] = useState('');
  const [dictationStatus, setDictationStatus] = useState<DictationStatusInfo | null>(null);

  useEffect(() => {
    if (!backendOnline) {
      setDictationStatus(null);
      return;
    }
    let active = true;
    void fetchDictationStatusShared().then((status) => {
      if (active && status) setDictationStatus(status);
    });
    return () => {
      active = false;
    };
  }, [backendOnline]);

  const dictationEngineLabel = dictationStatus
    ? dictationStatus.faster_whisper_local
      ? '本地语音识别就绪'
      : dictationStatus.cloud_ai_provider || dictationStatus.server_asr_ready
        ? '云端转写就绪'
        : '浏览器原生识别'
    : '浏览器原生识别';

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const baseTextRef = useRef('');
  const committedRef = useRef('');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const speechRef = useRef<SpeechRecognitionLike | null>(null);
  const wantContinuousRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const joinClean = (prefix: string, spoken: string) => {
    const a = prefix.trimEnd();
    const b = spoken.trim();
    if (!a) return b;
    if (!b) return a;
    const sep = /[\u4e00-\u9fff，。！？、；：]$/.test(a) || /^[\u4e00-\u9fff，。！？、；：]/.test(b) ? '' : ' ';
    return `${a}${sep}${b}`;
  };

  const cleanupMediaStream = () => {
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    streamRef.current = null;
    recorderRef.current = null;
  };

  useEffect(() => {
    return () => {
      wantContinuousRef.current = false;
      try {
        speechRef.current?.abort();
      } catch {
        // ignore
      }
      speechRef.current = null;
      cleanupMediaStream();
    };
  }, []);

  const uploadAndTranscribe = async (blob: Blob, filename = 'dictation.webm') => {
    if (!backendOnline) {
      setPhase('idle');
      setToast('离线预览模式下请使用 Chrome / Edge 实时麦克风听写');
      return;
    }
    setPhase('transcribing');
    try {
      const lang = locale === 'en' ? 'en' : 'zh';
      const res = await narralumeApi.transcribeVoice(blob, filename, lang);
      if (res.ok && res.text) {
        onChangeRef.current(joinClean(baseTextRef.current, res.text));
        setToast('语音口述已转写填入');
      } else {
        setToast(res.message || '未识别到清晰语音，请靠近麦克风重试');
      }
    } catch (err) {
      setToast(`语音转写失败：${String(err)}`);
    } finally {
      setPhase('idle');
      setInterim('');
    }
  };

  const startMediaRecorderFallback = async (reasonToast?: string) => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      // Plain HTTP LAN on iOS/Android restricts getUserMedia; open native mobile audio capture
      if (fileInputRef.current) {
        setToast('局域网 HTTP 下请直接点手机键盘麦克风听写，或通过系统录音导入转写');
        fileInputRef.current.click();
      } else {
        setToast('当前浏览器不支持麦克风权限，请在本机地址或 HTTPS 下使用，或使用输入法语音听写');
      }
      setPhase('idle');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mimeType || 'audio/webm' });
        cleanupMediaStream();
        if (blob.size > 0) {
          void uploadAndTranscribe(blob, 'director_voice.webm');
        } else {
          setPhase('idle');
        }
      };
      rec.start();
      setPhase('recording');
      setToast(reasonToast || '麦克风录音中，请直接口述，说完再次点击停止并自动转写');
    } catch (err) {
      cleanupMediaStream();
      setPhase('idle');
      const msg = String(err || '');
      if (msg.includes('NotAllowed') || msg.includes('Permission')) {
        setToast('浏览器未授予麦克风权限，请点击地址栏左侧麦克风图标允许访问');
      } else if (msg.includes('NotFound')) {
        setToast('未检测到可用麦克风设备，请检查电脑麦克风连接');
      } else {
        setToast('无法启动麦克风，请检查系统录音设备权限');
      }
    }
  };

  const stopDictation = () => {
    wantContinuousRef.current = false;
    if (phaseRef.current === 'listening' && speechRef.current) {
      try {
        speechRef.current.stop();
      } catch {
        // ignore
      }
      speechRef.current = null;
      setPhase('idle');
      setInterim('');
      return;
    }
    if (phaseRef.current === 'recording' && recorderRef.current) {
      try {
        recorderRef.current.stop();
      } catch {
        cleanupMediaStream();
        setPhase('idle');
      }
    }
  };

  const startDictation = () => {
    baseTextRef.current = value;
    committedRef.current = '';
    setInterim('');

    const SpeechCtor = getBrowserSpeechCtor();
    if (SpeechCtor && window.isSecureContext) {
      try {
        const rec = new SpeechCtor();
        rec.lang = locale === 'en' ? 'en-US' : 'zh-CN';
        rec.continuous = true;
        rec.interimResults = true;
        wantContinuousRef.current = true;
        speechRef.current = rec;

        rec.onresult = (ev) => {
          let newlyCommitted = '';
          let liveInterim = '';
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const res = ev.results[i];
            const txt = res[0]?.transcript || '';
            if (res.isFinal) {
              newlyCommitted += txt;
            } else {
              liveInterim += txt;
            }
          }
          if (newlyCommitted) {
            committedRef.current = joinClean(committedRef.current, newlyCommitted);
          }
          setInterim(liveInterim);
          const combinedSpoken = joinClean(committedRef.current, liveInterim);
          onChangeRef.current(joinClean(baseTextRef.current, combinedSpoken));
        };

        rec.onerror = (ev) => {
          const code = String(ev?.error || '');
          if (code === 'not-allowed' || code === 'audio-capture') {
            wantContinuousRef.current = false;
            speechRef.current = null;
            setPhase('idle');
            setInterim('');
            setToast(
              code === 'audio-capture'
                ? '未检测到麦克风设备，请确认电脑已接入麦克风'
                : '麦克风权限被拒绝，请在浏览器地址栏允许访问麦克风',
            );
            return;
          }
          if (code === 'network' || code === 'service-not-allowed') {
            // Seamlessly switch to local MediaRecorder -> backend ASR (essential in mainland CN without proxy)
            wantContinuousRef.current = false;
            try {
              rec.abort();
            } catch {
              // ignore
            }
            speechRef.current = null;
            setInterim('');
            void startMediaRecorderFallback('已自动切换本机麦克风录音转写，请继续口述，说完点击停止');
            return;
          }
          if (code !== 'no-speech' && code !== 'aborted') {
            wantContinuousRef.current = false;
            speechRef.current = null;
            setPhase('idle');
            setInterim('');
          }
        };

        rec.onend = () => {
          if (wantContinuousRef.current && speechRef.current === rec) {
            try {
              rec.start();
              return;
            } catch {
              // fall through to idle
            }
          }
          if (phaseRef.current === 'listening') {
            setPhase('idle');
            setInterim('');
          }
        };

        rec.start();
        setPhase('listening');
        setToast('麦克风已开启，请直接说出你的想法，说完点击停止');
        return;
      } catch {
        // Fall through to MediaRecorder fallback
      }
    }

    void startMediaRecorderFallback();
  };

  const handleToggle = () => {
    if (phase === 'transcribing') return;
    if (phase === 'listening' || phase === 'recording') {
      stopDictation();
    } else {
      startDictation();
    }
  };

  const handleMobileAudioFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    baseTextRef.current = value;
    void uploadAndTranscribe(file, file.name || 'mobile_voice.m4a');
  };

  const isActive = phase === 'listening' || phase === 'recording';
  const isBusy = phase === 'transcribing';

  const activePillCls =
    'border-[var(--cinema-mark)] bg-[var(--cinema-mark)]/18 text-white shadow-[0_0_0_1px_rgba(217,79,51,0.35)]';
  const idlePillCls =
    tone === 'dark'
      ? 'text-white/78 hover:bg-white/10 hover:text-white'
      : 'border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]';

  const activeIconCls = 'bg-[var(--cinema-mark)] text-white shadow-sm';
  const idleIconCls =
    tone === 'dark'
      ? 'text-white/70 hover:bg-white/12 hover:text-white'
      : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]';

  return (
    <>
      <button
        type="button"
        data-testid={testId}
        data-dictation-status={dictationEngineLabel}
        aria-pressed={isActive}
        aria-label={isActive ? '停止麦克风口述' : isBusy ? '正在转写语音' : `麦克风语音口述（${dictationEngineLabel}）`}
        title={
          isActive
            ? phase === 'recording'
              ? `录音中，点击停止并自动转写（${dictationEngineLabel}）`
              : `实时听写中，点击停止（${dictationEngineLabel}）`
            : isBusy
              ? `正在转写语音…（${dictationEngineLabel}）`
              : `点击开启麦克风语音口述（${dictationEngineLabel}）`
        }
        disabled={isBusy}
        onClick={handleToggle}
        className={
          variant === 'icon'
            ? `relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-all disabled:opacity-60 ${
                isActive ? activeIconCls : idleIconCls
              } ${className}`
            : `relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-medium transition-all disabled:opacity-60 ${
                isActive
                  ? tone === 'dark'
                    ? activePillCls
                    : 'border border-[var(--cinema-mark)] bg-[var(--cinema-mark)]/12 text-[var(--cinema-mark)]'
                  : idlePillCls
              } ${className}`
        }
      >
        {isBusy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : isActive ? (
          <>
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--cinema-mark)] opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--cinema-mark)]" />
            </span>
            {variant === 'icon' && <Square className="h-2.5 w-2.5 fill-current" />}
          </>
        ) : (
          <Mic className="h-3.5 w-3.5" />
        )}

        {variant === 'pill' && (
          <span>
            {isBusy
              ? '正在转写…'
              : isActive
                ? interim
                  ? '聆听中 · 点击停止'
                  : phase === 'recording'
                    ? '录音中 · 点击停止'
                    : '正在聆听…'
                : label}
          </span>
        )}
      </button>

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        capture="user"
        onChange={handleMobileAudioFile}
        className="hidden"
      />
    </>
  );
};

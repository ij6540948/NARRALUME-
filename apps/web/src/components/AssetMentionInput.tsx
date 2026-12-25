import React, { useEffect, useRef, useState } from 'react';
import { AtSign, Layers, Music } from 'lucide-react';

import { MediaPreview } from './MediaPreview';
import { formatFriendlyAssetName } from './VisualAssetPicker';
import { narralumeApi } from '@/lib/api';

export interface MentionCandidate {
  kind: 'asset' | 'reference_pack';
  id: string;
  label: string;
  token: string;
  mime?: string;
  pack_type?: string;
  thumb_url?: string | null;
  ref_count?: number;
}

interface AssetMentionInputProps {
  projectId?: string;
  value: string;
  onChange: (val: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  className?: string;
  backendOnline?: boolean;
  testId?: string;
}

/**
 * Reusable prompt / director input with live `@asset` & `@pack` autocomplete (A03-08, A14-04).
 */
export const AssetMentionInput: React.FC<AssetMentionInputProps> = ({
  projectId,
  value,
  onChange,
  onSubmit,
  placeholder,
  multiline = false,
  rows = 3,
  className = '',
  backendOnline = false,
  testId,
}) => {
  const [open, setOpen] = useState(false);
  const [openDownward, setOpenDownward] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<MentionCandidate[]>([]);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const match = value.match(/@([^\s@]*)$/);
    if (!match) {
      setOpen(false);
      return;
    }
    const rect = inputRef.current?.getBoundingClientRect();
    setOpenDownward(Boolean(rect && rect.top < 260));
    const q = match[1] ?? '';
    setQuery(q);
    setOpen(true);
    setHighlightIdx(0);
    if (!backendOnline) {
      setItems([]);
      return;
    }
    let cancelled = false;
    narralumeApi
      .searchAssetMentions(projectId, q)
      .then((res) => {
        if (!cancelled) setItems((res.items || []) as unknown as MentionCandidate[]);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [value, projectId, backendOnline]);

  const insertCandidate = (cand: MentionCandidate) => {
    const next = value.replace(/@([^\s@]*)$/, `${cand.token} `);
    onChange(next);
    setOpen(false);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (open && items.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIdx((i) => (i + 1) % items.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIdx((i) => (i - 1 + items.length) % items.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        insertCandidate(items[highlightIdx] || items[0]);
        return;
      }
      if (e.key === 'Escape') {
        setOpen(false);
        return;
      }
    }
    if (!multiline && e.key === 'Enter' && !e.shiftKey && onSubmit) {
      e.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className="relative w-full">
      {multiline ? (
        <textarea
          ref={inputRef as React.RefObject<HTMLTextAreaElement>}
          data-testid={testId}
          rows={rows}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder || '输入指令或提示词，输入 @ 可直接引用项目素材或参考包...'}
          className={className}
        />
      ) : (
        <input
          ref={inputRef as React.RefObject<HTMLInputElement>}
          data-testid={testId}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder || '输入指令，支持 @引用素材或参考包...'}
          className={className}
        />
      )}

      {open && (
        <div
          data-testid="asset-mention-popover"
          className={`absolute left-0 z-50 max-h-[240px] w-full min-w-[260px] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-2xl ${
            openDownward ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
          }`}
        >
          <div className="flex items-center justify-between px-2 py-1 text-[11px] text-[var(--muted)]">
            <span className="flex items-center gap-1">
              <AtSign className="h-3 w-3 text-[var(--accent)]" />
              引用素材与参考包 {query ? `· "${query}"` : ''}
            </span>
            <span>Enter 插入</span>
          </div>
          {items.length === 0 ? (
            <div className="px-2.5 py-2 text-[11.5px] text-[var(--muted)]">暂无匹配素材，上传素材或创建参考包后即可 @ 引用</div>
          ) : (
            items.map((cand, idx) => (
              <button
                key={`${cand.kind}-${cand.id}`}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertCandidate(cand);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12px] ${
                  idx === highlightIdx ? 'bg-[var(--accent-soft)] text-[var(--text)]' : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                }`}
              >
                {cand.kind === 'reference_pack' ? (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Layers className="h-3.5 w-3.5" />
                  </div>
                ) : cand.mime?.startsWith('audio/') ? (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--surface-raised)] text-[var(--accent)]">
                    <Music className="h-3.5 w-3.5" />
                  </div>
                ) : (
                  <div className="h-7 w-10 shrink-0 overflow-hidden rounded-md bg-[#151515]">
                    <MediaPreview
                      src={cand.thumb_url || `/api/v1/assets/${cand.id}/content`}
                      mime={cand.mime}
                      alt={cand.label}
                      className="h-full w-full object-cover"
                    />
                  </div>
                )}
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--text)]">
                  {cand.kind === 'reference_pack'
                    ? cand.label
                    : formatFriendlyAssetName({ original_name: cand.label, mime: cand.mime, id: cand.id })}
                </span>
                <span className="shrink-0 rounded-full bg-[var(--bg)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                  {cand.kind === 'reference_pack'
                    ? cand.pack_type === 'character'
                      ? '人物包'
                      : cand.pack_type === 'product'
                        ? '商品包'
                        : cand.pack_type === 'scene'
                          ? '场景包'
                          : cand.pack_type === 'style'
                            ? '风格包'
                            : '参考包'
                    : cand.mime?.startsWith('video/')
                      ? '视频'
                      : cand.mime?.startsWith('audio/')
                        ? '音频'
                        : '图片'}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

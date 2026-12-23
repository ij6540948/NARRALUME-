import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import Mention from '@tiptap/extension-mention';
import Placeholder from '@tiptap/extension-placeholder';
import { Mic } from '@/components/Voice';
import { EditorContent, ReactRenderer, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion';
import { Clapperboard, ImageIcon, UserRound } from 'lucide-react';

import type { Mentioned } from '@/lib/types';

interface ListHandle {
  press: (e: KeyboardEvent) => boolean;
}
const KIND_NAMES = { shot: '镜头', sheet: '设定图', cast: '造型', asset: '素材' };

const List: React.FC<SuggestionProps<Mentioned, Mentioned> & { ref?: React.Ref<ListHandle> }> = ({ items, command, ref }) => {
  const [at, setAt] = useState(0);
  useEffect(() => setAt(0), [items]);
  useImperativeHandle(ref, () => ({
    press: (e) => {
      if (!items.length) return false;
      if (e.key === 'ArrowDown') setAt((at + 1) % items.length);
      else if (e.key === 'ArrowUp') setAt((at + items.length - 1) % items.length);
      else if (e.key === 'Enter' || e.key === 'Tab') command(items[at]);
      else return false;
      return true;
    },
  }));
  return (
    <div role="listbox" data-testid="mention-list" className="z-[80] max-h-[300px] w-[300px] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-1.5 text-[var(--text)] shadow-2xl">
      {items.length === 0 && <p className="px-3 py-3 text-[12.5px] text-[var(--muted)]">没有叫这个名字的。</p>}
      {items.map((m, i) => (
        <button key={`${m.kind}${m.id}`} type="button" role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onClick={() => command(m)} className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[13px] aria-selected:bg-[var(--accent-soft)]">
          {m.picture ? <img src={m.picture} alt="" className="h-8 w-12 shrink-0 rounded-md object-cover" /> : <span className="flex h-8 w-12 shrink-0 items-center justify-center rounded-md bg-[var(--surface)] text-[var(--muted)]">{m.kind === 'shot' ? <Clapperboard className="h-4 w-4" /> : m.kind === 'asset' ? <ImageIcon className="h-4 w-4" /> : <UserRound className="h-4 w-4" />}</span>}
          <span className="min-w-0 flex-1 truncate">{m.name}</span>
          <span className="shrink-0 text-[11.5px] text-[var(--muted)]">{KIND_NAMES[m.kind]}</span>
        </button>
      ))}
    </div>
  );
};

const picked = (editor: Editor): Mentioned[] => {
  const out: Mentioned[] = [];
  editor.state.doc.descendants((n) => {
    if (n.type.name === 'mention') out.push({ kind: n.attrs.kind, id: n.attrs.id, name: n.attrs.label });
  });
  return out;
};

/** 能用 @ 点名的输入框。回车发出去，Shift 加回车换行。 */
export const MentionBox: React.FC<{ options: Mentioned[]; placeholder: string; disabled: boolean; onSend: (text: string, mentions: Mentioned[]) => void; children: React.ReactNode }> = ({ options, placeholder, disabled, onSend, children }) => {
  const all = useRef(options);
  all.current = options;
  const [empty, setEmpty] = useState(true);
  const choosing = useRef(false);
  const send = useRef<() => boolean>(() => false);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: false, bulletList: false, orderedList: false, blockquote: false, codeBlock: false, horizontalRule: false }),
      Placeholder.configure({ placeholder }),
      Mention.extend({ addAttributes: () => ({ id: {}, label: {}, kind: {} }) }).configure({
        HTMLAttributes: { class: 'mention' },
        suggestion: {
          allowedPrefixes: null,
          placement: 'top-start',
          items: ({ query }) => all.current.filter((m) => m.name.toLowerCase().includes(query.toLowerCase())).slice(0, 40),
          command: ({ editor: e, range, props }) => {
            const m = props as unknown as Mentioned;
            e.chain().focus().insertContentAt(range, [{ type: 'mention', attrs: { id: m.id, label: m.name, kind: m.kind } }, { type: 'text', text: ' ' }]).run();
          },
          render: () => {
            let list: ReactRenderer<ListHandle>;
            let close: () => void;
            return {
              onStart: (props) => {
                choosing.current = true;
                list = new ReactRenderer(List, { props, editor: props.editor });
                close = props.mount(list.element as HTMLElement);
              },
              onUpdate: (props) => list.updateProps(props),
              onKeyDown: ({ event }: SuggestionKeyDownProps) => list.ref?.press(event) ?? false,
              onExit: () => {
                choosing.current = false;
                close();
                list.destroy();
              },
            };
          },
        },
      }),
    ],
    editorProps: {
      attributes: { 'data-testid': 'ai-chat-input', role: 'textbox', 'aria-label': placeholder, class: 'max-h-[140px] min-h-[24px] overflow-y-auto text-[13.5px] leading-relaxed text-[var(--text)] outline-none' },
      handleKeyDown: (_, e) => !choosing.current && e.key === 'Enter' && !e.shiftKey && !e.isComposing && send.current(),
    },
    onUpdate: ({ editor: e }) => setEmpty(!e.getText().trim()),
  });
  send.current = () => {
    if (editor && !disabled && editor.getText().trim()) {
      onSend(editor.getText({ blockSeparator: '\n' }).trim(), picked(editor));
      editor.commands.clearContent(true);
    }
    return true;
  };
  return (
    <form
      data-speak
      className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--bg)]/60 px-3.5 py-2.5 focus-within:border-[var(--accent)]"
      onSubmit={(e) => {
        e.preventDefault();
        send.current();
      }}
    >
      <EditorContent editor={editor} />
      <div className="mt-2 flex items-center gap-2">
        <Mic />
        <fieldset disabled={disabled || empty} className="flex min-w-0 flex-1 items-center gap-2">
          {children}
        </fieldset>
      </div>
    </form>
  );
};

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Printer,
  Redo2,
  RemoveFormatting,
  Search,
  Strikethrough,
  Subscript as SubIcon,
  Superscript as SupIcon,
  Table2,
  Type,
  Underline as UnderlineIcon,
  Undo2,
  Download,
  MoreHorizontal,
} from 'lucide-react';
import {
  FONTS,
  SIZES,
  findState,
  insertPageBreak,
  nextMatch,
  replaceAll,
  replaceCurrent,
  setSearch,
} from './docFormatting';
import { downloadDoc, printDoc } from './docPrint';

/**
 * The formatting toolbar of the shared document (Google Docs style). Every
 * button is an ordinary edit by the member who presses it, so authorship and
 * edit capture are unchanged. Read-only viewers (staff, history, paused
 * editing) keep find, print and download only.
 */
export default function DocToolbar({
  editor,
  editable,
  title,
  onImageFile,
}: {
  editor: Editor | null;
  editable: boolean;
  title: string;
  onImageFile?: (file: File) => Promise<void>;
}) {
  // Re-render on every editor change (selection or content), at most once a frame.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!editor) return;
    let raf = 0;
    const bump = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        setTick((t) => t + 1);
      });
    };
    editor.on('transaction', bump);
    return () => {
      editor.off('transaction', bump);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [editor]);
  const [menu, setMenu] = useState<null | 'table' | 'more' | 'link'>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findTerm, setFindTerm] = useState('');
  const [replaceWith, setReplaceWith] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  if (!editor) return null;
  const c = () => editor.chain().focus();
  const on = (name: string, attrs?: Record<string, unknown>) => editor.isActive(name, attrs);
  const block = on('heading', { level: 1 })
    ? 'h1'
    : on('heading', { level: 2 })
      ? 'h2'
      : on('heading', { level: 3 })
        ? 'h3'
        : 'p';
  const ts = editor.getAttributes('textStyle') as {
    fontFamily?: string;
    fontSize?: string;
    color?: string;
  };
  const inTable = on('table');
  const fs = findState(editor);

  const Btn = ({
    label,
    icon,
    active,
    disabled,
    onClick,
    testid,
  }: {
    label: string;
    icon: ReactNode;
    active?: boolean;
    disabled?: boolean;
    onClick: () => void;
    testid?: string;
  }) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      data-testid={testid}
      className={`flex h-7 min-w-7 items-center justify-center rounded px-1 text-gray-700 hover:bg-gray-100 disabled:opacity-40 ${active ? 'bg-blue-100 text-blue-800' : ''}`}
    >
      {icon}
    </button>
  );
  const Sep = () => <span className="mx-0.5 h-5 w-px bg-gray-200" aria-hidden />;
  const ed = !editable;
  const sz = 15;

  return (
    <div
      className="relative flex flex-wrap items-center gap-0.5 border-b border-gray-200 bg-gray-50 px-2 py-1 text-xs"
      role="toolbar"
      aria-label="Formatting"
      data-testid="collab-doc-toolbar"
    >
      <Btn label="Undo" icon={<Undo2 size={sz} />} disabled={ed} onClick={() => c().undo().run()} />
      <Btn label="Redo" icon={<Redo2 size={sz} />} disabled={ed} onClick={() => c().redo().run()} />
      <Sep />
      <select
        aria-label="Text style"
        title="Text style"
        disabled={ed}
        value={block}
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'p') c().setParagraph().run();
          else
            c()
              .setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 })
              .run();
        }}
        className="h-7 rounded border border-gray-300 bg-white px-1"
      >
        <option value="p">Normal text</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
      </select>
      <select
        aria-label="Font"
        title="Font"
        disabled={ed}
        value={ts.fontFamily ?? ''}
        onChange={(e) =>
          e.target.value ? c().setFontFamily(e.target.value).run() : c().unsetFontFamily().run()
        }
        className="h-7 w-28 rounded border border-gray-300 bg-white px-1"
      >
        {FONTS.map(([v, label]) => (
          <option key={label} value={v}>
            {label}
          </option>
        ))}
      </select>
      <select
        aria-label="Font size"
        title="Font size"
        disabled={ed}
        value={ts.fontSize ?? ''}
        onChange={(e) =>
          e.target.value ? c().setFontSize(e.target.value).run() : c().unsetFontSize().run()
        }
        className="h-7 w-16 rounded border border-gray-300 bg-white px-1"
      >
        <option value="">Size</option>
        {SIZES.map((s) => (
          <option key={s} value={s}>
            {s.replace('px', '')}
          </option>
        ))}
      </select>
      <Sep />
      <Btn
        label="Bold"
        icon={<Bold size={sz} />}
        active={on('bold')}
        disabled={ed}
        onClick={() => c().toggleBold().run()}
      />
      <Btn
        label="Italic"
        icon={<Italic size={sz} />}
        active={on('italic')}
        disabled={ed}
        onClick={() => c().toggleItalic().run()}
      />
      <Btn
        label="Underline"
        icon={<UnderlineIcon size={sz} />}
        active={on('underline')}
        disabled={ed}
        onClick={() => c().toggleUnderline().run()}
      />
      <Btn
        label="Strikethrough"
        icon={<Strikethrough size={sz} />}
        active={on('strike')}
        disabled={ed}
        onClick={() => c().toggleStrike().run()}
      />
      <label
        title="Text colour"
        className={`flex h-7 cursor-pointer items-center gap-0.5 rounded px-1 hover:bg-gray-100 ${ed ? 'pointer-events-none opacity-40' : ''}`}
      >
        <Type size={sz} style={{ color: ts.color ?? undefined }} />
        <input
          type="color"
          aria-label="Text colour"
          className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
          value={ts.color && /^#[0-9a-f]{6}$/i.test(ts.color) ? ts.color : '#000000'}
          onChange={(e) => c().setColor(e.target.value).run()}
        />
      </label>
      <label
        title="Highlight colour"
        className={`flex h-7 cursor-pointer items-center gap-0.5 rounded px-1 hover:bg-gray-100 ${ed ? 'pointer-events-none opacity-40' : ''}`}
      >
        <Highlighter size={sz} />
        <input
          type="color"
          aria-label="Highlight colour"
          className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
          defaultValue="#fde047"
          onChange={(e) => c().setHighlight({ color: e.target.value }).run()}
        />
      </label>
      <Btn
        label="Link"
        icon={<Link2 size={sz} />}
        active={on('link')}
        disabled={ed}
        onClick={() => {
          setLinkUrl((editor.getAttributes('link').href as string) ?? '');
          setMenu(menu === 'link' ? null : 'link');
        }}
      />
      <Sep />
      <Btn
        label="Align left"
        icon={<AlignLeft size={sz} />}
        active={editor.isActive({ textAlign: 'left' })}
        disabled={ed}
        onClick={() => c().setTextAlign('left').run()}
      />
      <Btn
        label="Align centre"
        icon={<AlignCenter size={sz} />}
        active={editor.isActive({ textAlign: 'center' })}
        disabled={ed}
        onClick={() => c().setTextAlign('center').run()}
      />
      <Btn
        label="Align right"
        icon={<AlignRight size={sz} />}
        active={editor.isActive({ textAlign: 'right' })}
        disabled={ed}
        onClick={() => c().setTextAlign('right').run()}
      />
      <Btn
        label="Justify"
        icon={<AlignJustify size={sz} />}
        active={editor.isActive({ textAlign: 'justify' })}
        disabled={ed}
        onClick={() => c().setTextAlign('justify').run()}
      />
      <Sep />
      <Btn
        label="Bulleted list"
        icon={<List size={sz} />}
        active={on('bulletList')}
        disabled={ed}
        onClick={() => c().toggleBulletList().run()}
      />
      <Btn
        label="Numbered list"
        icon={<ListOrdered size={sz} />}
        active={on('orderedList')}
        disabled={ed}
        onClick={() => c().toggleOrderedList().run()}
      />
      <Btn
        label="Checklist"
        icon={<ListChecks size={sz} />}
        active={on('taskList')}
        disabled={ed}
        onClick={() => c().toggleTaskList().run()}
      />
      <Btn
        label="Decrease indent"
        icon={<IndentDecrease size={sz} />}
        disabled={ed}
        onClick={() =>
          on('taskItem') ? c().liftListItem('taskItem').run() : c().liftListItem('listItem').run()
        }
      />
      <Btn
        label="Increase indent"
        icon={<IndentIncrease size={sz} />}
        disabled={ed}
        onClick={() =>
          on('taskItem') ? c().sinkListItem('taskItem').run() : c().sinkListItem('listItem').run()
        }
      />
      <Sep />
      <Btn
        label="Table"
        icon={<Table2 size={sz} />}
        active={menu === 'table'}
        disabled={ed}
        onClick={() => setMenu(menu === 'table' ? null : 'table')}
        testid="collab-tb-table"
      />
      {onImageFile && (
        <Btn
          label="Insert image"
          icon={<ImagePlus size={sz} />}
          disabled={ed || busy}
          onClick={() => fileRef.current?.click()}
        />
      )}
      <Btn
        label="More formatting"
        icon={<MoreHorizontal size={sz} />}
        active={menu === 'more'}
        disabled={ed}
        onClick={() => setMenu(menu === 'more' ? null : 'more')}
        testid="collab-tb-more"
      />
      <Btn
        label="Clear formatting"
        icon={<RemoveFormatting size={sz} />}
        disabled={ed}
        onClick={() => c().unsetAllMarks().clearNodes().run()}
      />
      <Sep />
      <Btn
        label="Find and replace"
        icon={<Search size={sz} />}
        active={findOpen}
        onClick={() => setFindOpen(!findOpen)}
        testid="collab-tb-find"
      />
      <Btn
        label="Print or save as PDF"
        icon={<Printer size={sz} />}
        onClick={() => printDoc(editor, title)}
      />
      <Btn
        label="Download as Word (.doc)"
        icon={<Download size={sz} />}
        onClick={() => void downloadDoc(editor, title)}
      />
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        className="hidden"
        aria-label="Image file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f || !onImageFile) return;
          setBusy(true);
          setNote('Uploading the image...');
          void onImageFile(f)
            .then(() => setNote(null))
            .catch(() => setNote('The image could not be added. Please try again.'))
            .finally(() => setBusy(false));
        }}
      />
      {note && <span className="ml-1 text-gray-500">{note}</span>}

      {menu === 'link' && (
        <form
          className="absolute left-2 top-full z-30 mt-1 flex gap-1 rounded border border-gray-200 bg-white p-2 shadow"
          onSubmit={(e) => {
            e.preventDefault();
            const url = linkUrl.trim();
            if (!url) c().extendMarkRange('link').unsetLink().run();
            else
              c()
                .extendMarkRange('link')
                .setLink({ href: /^(https?:|mailto:)/i.test(url) ? url : `https://${url}` })
                .run();
            setMenu(null);
          }}
        >
          <input
            autoFocus
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="Paste or type a link"
            aria-label="Link address"
            className="w-64 rounded border border-gray-300 px-2 py-0.5"
          />
          <button type="submit" className="rounded bg-blue-600 px-2 text-white">
            Apply
          </button>
          {on('link') && (
            <button
              type="button"
              className="rounded border border-gray-300 px-2"
              onClick={() => {
                c().extendMarkRange('link').unsetLink().run();
                setMenu(null);
              }}
            >
              Remove link
            </button>
          )}
        </form>
      )}

      {menu === 'table' && (
        <div
          className="absolute left-2 top-full z-30 mt-1 grid w-52 gap-0.5 rounded border border-gray-200 bg-white p-1 shadow"
          role="menu"
          aria-label="Table"
        >
          {(
            [
              [
                'Insert table (3 x 3)',
                () => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
                false,
              ],
              ['Add row below', () => c().addRowAfter().run(), !inTable],
              ['Add row above', () => c().addRowBefore().run(), !inTable],
              ['Add column right', () => c().addColumnAfter().run(), !inTable],
              ['Add column left', () => c().addColumnBefore().run(), !inTable],
              ['Delete row', () => c().deleteRow().run(), !inTable],
              ['Delete column', () => c().deleteColumn().run(), !inTable],
              ['Merge or split cells', () => c().mergeOrSplit().run(), !inTable],
              ['Header row on or off', () => c().toggleHeaderRow().run(), !inTable],
              ['Delete table', () => c().deleteTable().run(), !inTable],
            ] as Array<[string, () => void, boolean]>
          ).map(([label, run, disabled]) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              disabled={disabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                run();
                setMenu(null);
              }}
              className="rounded px-2 py-1 text-left hover:bg-gray-100 disabled:opacity-40"
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {menu === 'more' && (
        <div
          className="absolute left-2 top-full z-30 mt-1 grid w-52 gap-0.5 rounded border border-gray-200 bg-white p-1 shadow"
          role="menu"
          aria-label="More formatting"
        >
          {(
            [
              ['Subscript', () => c().toggleSubscript().run(), <SubIcon key="s" size={14} />],
              ['Superscript', () => c().toggleSuperscript().run(), <SupIcon key="p" size={14} />],
              ['Quote', () => c().toggleBlockquote().run(), null],
              ['Code block', () => c().toggleCodeBlock().run(), null],
              ['Horizontal line', () => c().setHorizontalRule().run(), null],
              ['Page break (Ctrl+Enter)', () => insertPageBreak(editor), null],
              ['Remove highlight', () => c().unsetHighlight().run(), null],
              ['Default text colour', () => c().unsetColor().run(), null],
            ] as Array<[string, () => void, ReactNode]>
          ).map(([label, run, icon]) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                run();
                setMenu(null);
              }}
              className="flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-gray-100"
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      )}

      {findOpen && (
        <div
          className="flex w-full flex-wrap items-center gap-1 pt-1"
          data-testid="collab-find-bar"
        >
          <input
            autoFocus
            value={findTerm}
            onChange={(e) => {
              setFindTerm(e.target.value);
              setSearch(editor, e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                nextMatch(editor, e.shiftKey ? -1 : 1);
              }
              if (e.key === 'Escape') {
                setSearch(editor, '');
                setFindOpen(false);
              }
            }}
            placeholder="Find in document"
            aria-label="Find in document"
            className="w-40 rounded border border-gray-300 px-2 py-0.5"
          />
          <span className="text-gray-500" data-testid="collab-find-count">
            {findTerm
              ? `${fs?.matches.length ? fs.current + 1 : 0} of ${fs?.matches.length ?? 0}`
              : ''}
          </span>
          <button
            type="button"
            className="rounded border border-gray-300 px-1.5"
            onClick={() => nextMatch(editor, -1)}
          >
            Previous
          </button>
          <button
            type="button"
            className="rounded border border-gray-300 px-1.5"
            onClick={() => nextMatch(editor, 1)}
          >
            Next
          </button>
          {editable && (
            <>
              <input
                value={replaceWith}
                onChange={(e) => setReplaceWith(e.target.value)}
                placeholder="Replace with"
                aria-label="Replace with"
                className="w-36 rounded border border-gray-300 px-2 py-0.5"
              />
              <button
                type="button"
                className="rounded border border-gray-300 px-1.5"
                onClick={() => replaceCurrent(editor, replaceWith)}
              >
                Replace
              </button>
              <button
                type="button"
                className="rounded border border-gray-300 px-1.5"
                onClick={() => replaceAll(editor, replaceWith)}
              >
                Replace all
              </button>
            </>
          )}
          <button
            type="button"
            className="ml-auto text-gray-500 hover:text-gray-800"
            onClick={() => {
              setSearch(editor, '');
              setFindOpen(false);
            }}
          >
            Close
          </button>
        </div>
      )}
    </div>
  );
}

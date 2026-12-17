/**
 * Описание события — редактор с форматированием (решение владельца
 * 2026-12-17, по образцу таск-трекера владельца: TipTap, хранится Markdown).
 * Отдельный чанк: грузится вместе с окном события. Показ — `EventDescription`
 * (react-markdown), выгрузка в Google — Markdown → HTML (lib/calendar/google.ts).
 */
import { useRef } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Markdown } from "@tiptap/markdown";
import { Placeholder } from "@tiptap/extensions";
import {
  Bold,
  Eraser,
  Heading2,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Quote,
  Strikethrough,
} from "lucide-react";

import { cn } from "@/lib/utils";

export const DESCRIPTION_MAX = 20000;

export default function DescriptionEditor({
  value,
  onChange,
  placeholder = "Повестка, ссылки, что подготовить",
  id,
}: {
  value: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  id?: string;
}) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        codeBlock: false,
        horizontalRule: false,
        underline: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder }),
      // Перевод строки в старом описании (обычный текст) — перенос строки.
      Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
    ],
    content: value,
    contentType: "markdown",
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        class:
          "md-content min-h-28 max-h-80 overflow-y-auto px-3 py-2 text-base outline-none pointer-fine:text-sm",
        "aria-label": "Описание",
      },
    },
    onUpdate: ({ editor: ed }) => {
      const md = ed.isEmpty ? "" : ed.getMarkdown();
      onChangeRef.current(md);
    },
  });

  return (
    <div className="overflow-hidden rounded-md border bg-background focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
      <Toolbar editor={editor} />
      <EditorContent editor={editor} />
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor | null }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) =>
      ed
        ? {
            bold: ed.isActive("bold"),
            italic: ed.isActive("italic"),
            strike: ed.isActive("strike"),
            heading: ed.isActive("heading"),
            bulletList: ed.isActive("bulletList"),
            orderedList: ed.isActive("orderedList"),
            taskList: ed.isActive("taskList"),
            blockquote: ed.isActive("blockquote"),
            link: ed.isActive("link"),
          }
        : null,
  });
  if (!editor) return <div className="h-10 border-b bg-muted/40" />;
  const chain = () => editor.chain().focus();
  const setLink = () => {
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("Адрес ссылки (пусто — убрать ссылку)", prev ?? "https://");
    if (url === null) return;
    const href = url.trim();
    if (!href || href === "https://") chain().extendMarkRange("link").unsetLink().run();
    else
      chain()
        .extendMarkRange("link")
        .setLink({ href: /^[a-z][a-z0-9+.-]*:/i.test(href) ? href : `https://${href}` })
        .run();
  };
  const tools = [
    {
      icon: Heading2,
      label: "Заголовок",
      on: state?.heading,
      run: () => chain().toggleHeading({ level: 2 }).run(),
    },
    {
      icon: Bold,
      label: "Жирный (Ctrl+B)",
      on: state?.bold,
      run: () => chain().toggleBold().run(),
    },
    {
      icon: Italic,
      label: "Курсив (Ctrl+I)",
      on: state?.italic,
      run: () => chain().toggleItalic().run(),
    },
    {
      icon: Strikethrough,
      label: "Зачёркнутый",
      on: state?.strike,
      run: () => chain().toggleStrike().run(),
    },
    { sep: true },
    {
      icon: List,
      label: "Список",
      on: state?.bulletList,
      run: () => chain().toggleBulletList().run(),
    },
    {
      icon: ListOrdered,
      label: "Нумерованный список",
      on: state?.orderedList,
      run: () => chain().toggleOrderedList().run(),
    },
    {
      icon: ListChecks,
      label: "Чек-лист",
      on: state?.taskList,
      run: () => chain().toggleTaskList().run(),
    },
    {
      icon: Quote,
      label: "Цитата",
      on: state?.blockquote,
      run: () => chain().toggleBlockquote().run(),
    },
    { sep: true },
    { icon: Link2, label: "Ссылка", on: state?.link, run: setLink },
    {
      icon: Eraser,
      label: "Убрать форматирование",
      on: false,
      run: () => chain().unsetAllMarks().clearNodes().run(),
    },
  ] as const;
  return (
    <div
      className="flex flex-wrap items-center gap-0.5 border-b bg-muted/40 px-1 py-1"
      role="toolbar"
      aria-label="Форматирование"
    >
      {tools.map((t, i) =>
        "sep" in t ? (
          <span key={i} className="mx-0.5 h-5 w-px bg-border" />
        ) : (
          <button
            key={i}
            type="button"
            title={t.label}
            aria-label={t.label}
            aria-pressed={!!t.on}
            // Кнопка не забирает фокус: выделение в тексте остаётся.
            onMouseDown={(e) => e.preventDefault()}
            onClick={t.run}
            className={cn(
              "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground",
              t.on && "bg-background text-foreground shadow-xs",
            )}
          >
            <t.icon className="size-4" />
          </button>
        ),
      )}
    </div>
  );
}

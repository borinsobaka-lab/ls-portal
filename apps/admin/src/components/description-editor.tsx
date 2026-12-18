/**
 * Описание с форматированием (решения владельца 2026-12-17, по образцу
 * таск-трекера владельца: TipTap). Одно и то же поле — у события календаря,
 * календаря, проекта (хранится Markdown: `value` / `onChange`, показ —
 * `MarkdownDescription`, в Google — Markdown → HTML, lib/calendar/google.ts)
 * и у задачи и шаблона в окне постановки (хранится документ BlockNote:
 * `initialDoc` / `onDocChange` — документ TipTap, перевод —
 * lib/rich-text/blocknote.ts; картинки в тексте — `images`,
 * `components/description-images.tsx`). Отдельный чанк: грузить через `lazy`.
 */
import { useRef } from "react";
import {
  EditorContent,
  useEditor,
  useEditorState,
  type Editor,
  type JSONContent,
} from "@tiptap/react";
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

import { BLOCKNOTE_EXTENSIONS } from "@/components/description-embeds";
import {
  TrailingParagraph,
  imagePasteDrop,
  type ImageTarget,
} from "@/components/description-image-ops";
import { ImageButton } from "@/components/description-images";
import { cn } from "@/lib/utils";

type Props = {
  placeholder?: string;
  id?: string;
  /** Высота поля без прокрутки: `compact` — для коротких описаний. */
  size?: "compact" | "normal";
  /** Подпись поля для экранного диктора (по умолчанию «Описание»). */
  label?: string;
  /** Курсор в поле сразу (комментарий задачи). */
  autoFocus?: boolean;
} & (
  | {
      value: string;
      onChange: (markdown: string) => void;
      initialDoc?: never;
      onDocChange?: never;
      images?: never;
    }
  | {
      initialDoc: JSONContent | null;
      onDocChange: (doc: JSONContent | null) => void;
      /**
       * Картинки в тексте (описание задачи): кнопка «Картинка», вставка из
       * буфера и перетаскивание — `components/description-images.tsx`. Нет —
       * картинок не вставить.
       */
      images?: ImageTarget;
      value?: never;
      onChange?: never;
    }
);

export default function DescriptionEditor(props: Props) {
  const {
    placeholder = "Повестка, ссылки, что подготовить",
    id,
    size = "normal",
    label = "Описание",
    autoFocus = false,
  } = props;
  const docMode = props.onDocChange !== undefined;
  const onChangeRef = useRef(props);
  onChangeRef.current = props;
  const editor = useEditor({
    immediatelyRender: false,
    autofocus: autoFocus ? "end" : false,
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
      // Описание задачи — документ BlockNote: его картинки, файлы, упоминания,
      // цвета и id блоков сохраняются как есть.
      ...(docMode ? [...BLOCKNOTE_EXTENSIONS, TrailingParagraph] : []),
    ],
    ...(docMode
      ? { content: props.initialDoc ?? "" }
      : { content: props.value, contentType: "markdown" as const }),
    editorProps: {
      ...imagePasteDrop(
        () => editorRef.current,
        () => onChangeRef.current.images,
      ),
      attributes: {
        ...(id ? { id } : {}),
        class:
          (size === "compact" ? "min-h-16 " : "min-h-28 ") +
          "md-content max-h-80 overflow-y-auto px-3 py-2 text-base outline-none pointer-fine:text-sm",
        "aria-label": label,
      },
    },
    onUpdate: ({ editor: ed }) => {
      const p = onChangeRef.current;
      if (p.onDocChange) p.onDocChange(ed.isEmpty ? null : ed.getJSON());
      else p.onChange?.(ed.isEmpty ? "" : ed.getMarkdown());
    },
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  return (
    <div className="overflow-hidden rounded-md border border-input bg-field transition-colors focus-within:border-ring focus-within:bg-background focus-within:ring-[3px] focus-within:ring-ring/50">
      <Toolbar editor={editor} images={props.images} />
      <EditorContent editor={editor} />
    </div>
  );
}

function Toolbar({ editor, images }: { editor: Editor | null; images?: ImageTarget }) {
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
      {images && (
        <>
          <span className="mx-0.5 h-5 w-px bg-border" />
          <ImageButton editor={editor} target={images} />
        </>
      )}
    </div>
  );
}

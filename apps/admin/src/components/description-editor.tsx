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
import Mention from "@tiptap/extension-mention";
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
  AtSign,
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
import { MentionList } from "@/components/mention-suggest";
import { useMentionSuggest, type MentionCandidate } from "@/hooks/use-mention-suggest";
import { mentionMarkdown, readMention } from "@/lib/rich-text/mention-md";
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
      /**
       * Кого можно упомянуть через «@» (комментарий задачи); в Markdown —
       * `[@Имя](mention:<id>)`, lib/rich-text/mention-md.ts.
       */
      mentions?: MentionCandidate[];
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
      mentions?: never;
    }
);

const NO_MENTIONS: MentionCandidate[] = [];

/** Упоминание, которое хранится в Markdown ссылкой `mention:<id>`. */
const MarkdownMention = Mention.extend({
  markdownTokenName: "personMention",
  markdownTokenizer: {
    name: "personMention",
    level: "inline" as const,
    start: (src: string) => src.indexOf("[@"),
    tokenize: (src: string) => {
      const m = readMention(src);
      return m ? { type: "personMention", raw: m.raw, id: m.id, label: m.label } : undefined;
    },
  },
  parseMarkdown: (token, helpers) =>
    helpers.createNode("mention", { id: token.id, label: token.label }),
  renderMarkdown: (node) =>
    mentionMarkdown(String(node.attrs?.id ?? ""), String(node.attrs?.label ?? "")),
});

export default function DescriptionEditor(props: Props) {
  const {
    placeholder = "Повестка, ссылки, что подготовить",
    id,
    size = "normal",
    label = "Описание",
    autoFocus = false,
  } = props;
  const docMode = props.onDocChange !== undefined;
  const withMentions = props.mentions !== undefined;
  const { suggest, suggestion } = useMentionSuggest(props.mentions ?? NO_MENTIONS);
  const box = useRef<HTMLDivElement>(null);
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
      ...(withMentions
        ? [
            MarkdownMention.configure({
              HTMLAttributes: { class: "md-mention" },
              suggestions: [suggestion("@")],
            }),
          ]
        : []),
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
    <div ref={box} className="relative">
      <div className="overflow-hidden rounded-md border border-input bg-field transition-colors focus-within:border-ring focus-within:bg-background focus-within:ring-[3px] focus-within:ring-ring/50">
        <Toolbar editor={editor} images={props.images} mentions={withMentions} />
        <EditorContent editor={editor} />
      </div>
      {suggest && suggest.items.length > 0 && suggest.rect && (
        // Под строкой с курсором и внутри поля: у окна карточки свой сдвиг,
        // `fixed` в нём считался бы не от экрана.
        <MentionList
          suggest={suggest}
          className="absolute inset-x-0 max-h-64"
          style={{ top: suggest.rect.bottom - (box.current?.getBoundingClientRect().top ?? 0) + 6 }}
        />
      )}
    </div>
  );
}

function Toolbar({
  editor,
  images,
  mentions,
}: {
  editor: Editor | null;
  images?: ImageTarget;
  mentions?: boolean;
}) {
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
    ...(mentions
      ? [
          {
            icon: AtSign,
            label: "Упомянуть коллегу (@)",
            on: false,
            run: () => {
              // «@» посреди слова список не откроет — ставим его после пробела.
              const { from } = editor.state.selection;
              const before = editor.state.doc.textBetween(Math.max(0, from - 1), from, " ", " ");
              chain()
                .insertContent(before.trim() ? " @" : "@")
                .run();
            },
          },
        ]
      : []),
    {
      icon: Eraser,
      label: "Убрать форматирование",
      on: false,
      run: () => chain().unsetAllMarks().clearNodes().run(),
    },
  ] as const;
  return (
    <div
      className="flex flex-wrap items-center gap-0.5 border-b bg-muted/40 px-1 py-1 max-md:flex-nowrap max-md:justify-between max-md:gap-0"
      role="toolbar"
      aria-label="Форматирование"
    >
      {tools.map((t, i) =>
        "sep" in t ? (
          <span key={i} className="mx-0.5 h-5 w-px shrink-0 bg-border max-md:hidden" />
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
              "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground max-md:w-auto max-md:min-w-0 max-md:flex-1 transition-colors hover:bg-background hover:text-foreground",
              t.on && "bg-background text-foreground shadow-xs",
            )}
          >
            <t.icon className="size-4" />
          </button>
        ),
      )}
      {images && (
        <>
          <span className="mx-0.5 h-5 w-px shrink-0 bg-border max-md:hidden" />
          <ImageButton editor={editor} target={images} />
        </>
      )}
    </div>
  );
}

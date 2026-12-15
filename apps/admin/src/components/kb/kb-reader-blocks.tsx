/**
 * Блоки статьи обычным React — лёгкий показ без редактора (kb-reader.tsx).
 * Разметка и классы повторяют то, что рисует BlockNote «только для чтения»
 * (версия 0.56): на них написаны его стили и наши `.kb-document` в
 * styles.css, поэтому вид совпадает. Здесь только текст, списки, таблица,
 * спойлер и колонки; файлы и упоминания рисует тот, кто зовёт (`parts`), —
 * этот файл не знает ни про Supabase, ни про роутер и проверяется тестом
 * через `renderToStaticMarkup`.
 */
import { createContext, Fragment, useContext, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import {
  inlineTree,
  isTextBlock,
  needsTrailingBreak,
  numberedIndexes,
  readerHref,
  tableLayout,
  type ReaderBlock,
  type ReaderInline,
  type ReaderInlineNode,
  type ReaderMark,
} from "@/lib/kb/reader-doc";

export type ReaderParts = {
  /** Упоминание сотрудника (аватарка и имя). */
  mention: (userId: string, name: string) => React.ReactNode;
  /** Содержимое блока-файла: картинка, видео, аудио, PDF, файл, галерея, видео с сервиса. */
  media: (block: ReaderBlock) => React.ReactNode;
  /** Свои отметки чек-листа читателя; без них — отметки автора из документа. */
  ownChecks?: ReadonlySet<string>;
};

const PLAIN_PARTS: ReaderParts = {
  mention: (userId, name) => (
    <span className="kb-mention" data-user-id={userId}>
      {name || "Сотрудник"}
    </span>
  ),
  media: () => null,
};

const PartsContext = createContext<ReaderParts>(PLAIN_PARTS);

/** Блоки документа; `parts` — как рисовать файлы и упоминания. */
export function ReaderBlocks({ blocks, parts }: { blocks: ReaderBlock[]; parts?: ReaderParts }) {
  return (
    <PartsContext.Provider value={parts ?? PLAIN_PARTS}>
      <BlockGroup blocks={blocks} />
    </PartsContext.Provider>
  );
}

function BlockGroup({ blocks }: { blocks: ReaderBlock[] }) {
  const indexes = numberedIndexes(blocks);
  return (
    <div className="bn-block-group" data-node-type="blockGroup">
      {blocks.map((block, i) => (
        <Block key={block.id ?? i} block={block} index={indexes[i]} />
      ))}
    </div>
  );
}

const colorOf = (v: unknown) => (typeof v === "string" && v && v !== "default" ? v : undefined);

function Block({ block, index }: { block: ReaderBlock; index: number | null }) {
  const textColor = colorOf(block.props.textColor);
  const backgroundColor = colorOf(block.props.backgroundColor);
  const toggle =
    block.type === "toggleListItem" ||
    (block.type === "heading" && block.props.isToggleable === true);
  const content = (
    <BlockContent
      block={block}
      index={index}
      textColor={textColor}
      backgroundColor={backgroundColor}
    />
  );
  const children = block.children.length > 0 ? <BlockGroup blocks={block.children} /> : null;
  return (
    <div className="bn-block-outer" data-node-type="blockOuter" data-id={block.id}>
      <div
        className="bn-block"
        data-node-type="blockContainer"
        data-id={block.id}
        data-text-color={textColor}
        data-background-color={backgroundColor}
      >
        {toggle ? (
          <Toggle id={block.id ?? ""}>
            {content}
            {children}
          </Toggle>
        ) : (
          <>
            {content}
            {children}
          </>
        )}
      </div>
    </div>
  );
}

// --- Сворачиваемый блок ---------------------------------------------------------------

/**
 * «Раскрыт ли» спойлер или сворачиваемый заголовок — там же, где его держит
 * редактор (localStorage `toggle-<id>`): раскрытое при чтении раскрыто и в
 * правке, и наоборот.
 */
const toggleListeners = new Set<() => void>();
const subscribeToggles = (notify: () => void) => {
  toggleListeners.add(notify);
  return () => toggleListeners.delete(notify);
};
function readToggle(id: string): boolean {
  try {
    return window.localStorage.getItem(`toggle-${id}`) === "true";
  } catch {
    return false;
  }
}
function writeToggle(id: string, open: boolean) {
  try {
    window.localStorage.setItem(`toggle-${id}`, open ? "true" : "false");
  } catch {
    // Хранилище закрыто (частный режим) — блок раскроется до перезагрузки.
    memoryToggles.set(id, open);
  }
  for (const notify of toggleListeners) notify();
}
const memoryToggles = new Map<string, boolean>();

function Toggle({ id, children }: { id: string; children: React.ReactNode }) {
  const open = useSyncExternalStore(
    subscribeToggles,
    () => memoryToggles.get(id) ?? readToggle(id),
    () => false,
  );
  return (
    <div className="bn-toggle-wrapper bn-toggle-frame">
      <button
        type="button"
        className="bn-toggle-button"
        aria-label="Развернуть или свернуть"
        aria-expanded={open}
        onClick={() =>
          // Сразу в разметку: переход к заголовку внутри блока (revealKbBlock)
          // нажимает кнопку и тут же прокручивает к нему.
          flushSync(() => writeToggle(id, !open))
        }
      >
        <svg
          aria-hidden="true"
          xmlns="http://www.w3.org/2000/svg"
          height="24px"
          viewBox="0 -960 960 960"
          width="24px"
          fill="CURRENTCOLOR"
        >
          <path d="M320-200v-560l440 280-440 280Z" />
        </svg>
      </button>
      {/* Вложенное остаётся в разметке и у свёрнутого — его прячет стиль
          редактора по aria-expanded: поиск по странице и якоря его находят. */}
      <div className="bn-toggle-slot">{children}</div>
    </div>
  );
}

// --- Содержимое блока -------------------------------------------------------------------

/** Свои блоки редактора (React) лежат в такой обёртке — на неё опираются стили колонок. */
function ReactBlock({
  type,
  fileBlock,
  children,
  ...attrs
}: {
  type: string;
  fileBlock?: boolean;
  children?: React.ReactNode;
  "data-text-alignment"?: string;
  "data-background-color"?: string;
  "data-text-color"?: string;
}) {
  return (
    <div
      className={`react-renderer node-${type} bn-react-node-view-renderer`}
      contentEditable={false}
    >
      <div
        className="bn-block-content"
        data-content-type={type}
        data-file-block={fileBlock ? "true" : undefined}
        data-node-view-wrapper=""
        style={{ whiteSpace: "normal" }}
        {...attrs}
      >
        {children}
      </div>
    </div>
  );
}

const REACT_FILE_BLOCKS = new Set(["video", "audio", "pdf"]);

function BlockContent({
  block,
  index,
  textColor,
  backgroundColor,
}: {
  block: ReaderBlock;
  index: number | null;
  textColor: string | undefined;
  backgroundColor: string | undefined;
}) {
  const parts = useContext(PartsContext);
  const { type, props } = block;
  const alignment =
    typeof props.textAlignment === "string" && props.textAlignment !== "left"
      ? props.textAlignment
      : undefined;
  const common = {
    "data-background-color": backgroundColor,
    "data-text-color": textColor,
    "data-text-alignment": alignment,
  };

  if (isTextBlock(type)) {
    const level = type === "heading" ? Number(props.level ?? 1) : 0;
    const Tag =
      type === "heading"
        ? (`h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6")
        : type === "quote"
          ? "blockquote"
          : "p";
    const checked = type === "checkListItem" && props.checked === true;
    return (
      <div
        className="bn-block-content"
        data-content-type={type}
        {...common}
        data-level={level > 1 ? level : undefined}
        data-is-toggleable={type === "heading" && props.isToggleable === true ? "true" : undefined}
        data-index={index ?? undefined}
        data-checked={checked ? "true" : undefined}
        data-own-checked={
          type === "checkListItem" && block.id && parts.ownChecks?.has(block.id)
            ? "true"
            : undefined
        }
      >
        {type === "checkListItem" && (
          <div contentEditable={false}>
            <input type="checkbox" checked={checked} disabled readOnly />
          </div>
        )}
        <Tag className="bn-inline-content">
          <Inline content={block.inline} />
        </Tag>
      </div>
    );
  }
  if (type === "divider") {
    return (
      <div className="bn-block-content" data-content-type="divider" contentEditable={false}>
        <hr />
      </div>
    );
  }
  if (type === "table") {
    return (
      <div className="bn-block-content" data-content-type="table" {...common}>
        <Table content={block.table} />
      </div>
    );
  }
  if (type === "columns") {
    return (
      <ReactBlock type="columns">
        <div className="kb-columns-anchor" contentEditable={false} />
      </ReactBlock>
    );
  }
  if (type === "column") {
    return (
      <ReactBlock type="column">
        <div className="kb-column-anchor" contentEditable={false} />
      </ReactBlock>
    );
  }
  if (type === "image") {
    return (
      <div
        className="bn-block-content"
        data-content-type="image"
        {...common}
        data-file-block=""
        contentEditable={false}
      >
        {parts.media(block)}
      </div>
    );
  }
  return (
    <ReactBlock type={type} fileBlock={REACT_FILE_BLOCKS.has(type)} {...common}>
      {parts.media(block)}
    </ReactBlock>
  );
}

// --- Таблица ------------------------------------------------------------------------

function Table({ content }: { content: unknown }) {
  const table = tableLayout(content);
  const style: React.CSSProperties & Record<"--default-cell-min-width", string> = {
    "--default-cell-min-width": "120px",
    ...("width" in table.size
      ? { width: `${table.size.width}px` }
      : { minWidth: `${table.size.minWidth}px` }),
  };
  return (
    <div className="tableWrapper">
      <div className="tableWrapper-inner">
        <table style={style}>
          <colgroup>
            {table.cols.map((width, i) => (
              <col key={i} style={width ? { width: `${width}px` } : undefined} />
            ))}
          </colgroup>
          <tbody>
            {table.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => {
                  const Cell = cell.header ? "th" : "td";
                  // Атрибут редактора: по нему его стили считают ширину колонки.
                  const width = cell.colwidth ? { colwidth: cell.colwidth.join(",") } : {};
                  return (
                    <Cell
                      key={c}
                      colSpan={cell.colspan}
                      rowSpan={cell.rowspan}
                      {...width}
                      data-background-color={cell.backgroundColor ?? undefined}
                      data-text-color={cell.textColor ?? undefined}
                      data-text-alignment={cell.textAlignment ?? undefined}
                    >
                      <p>
                        <Inline content={cell.content} />
                      </p>
                    </Cell>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-widgets-container" style={{ position: "relative" }} />
    </div>
  );
}

// --- Строчное содержимое ------------------------------------------------------------

function Inline({ content }: { content: ReaderInline[] }) {
  return (
    <>
      <InlineNodes nodes={inlineTree(content)} />
      {needsTrailingBreak(content) && <br className="ProseMirror-trailingBreak" />}
    </>
  );
}

function InlineNodes({ nodes }: { nodes: ReaderInlineNode[] }) {
  const parts = useContext(PartsContext);
  return (
    <>
      {nodes.map((node, i) => {
        if ("mark" in node) {
          return (
            <Mark key={i} mark={node.mark}>
              <InlineNodes nodes={node.children} />
            </Mark>
          );
        }
        if (node.type === "mention") {
          return (
            <span
              key={i}
              className="react-renderer node-mention bn-ic-react-node-view-renderer"
              contentEditable={false}
            >
              <span
                className="bn-inline-content-section"
                data-inline-content-type="mention"
                style={{ whiteSpace: "normal" }}
              >
                {parts.mention(node.props.userId, node.props.name)}
              </span>
            </span>
          );
        }
        return <Text key={i} text={node.text} />;
      })}
    </>
  );
}

/** Перенос строки внутри блока (Shift+Enter) — `<br>`, как у редактора. */
function Text({ text }: { text: string }) {
  if (!text.includes("\n")) return <>{text}</>;
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {line}
        </Fragment>
      ))}
    </>
  );
}

function Mark({ mark, children }: { mark: ReaderMark; children: React.ReactNode }) {
  switch (mark.kind) {
    case "bold":
      return <strong>{children}</strong>;
    case "italic":
      return <em>{children}</em>;
    case "underline":
      return <u>{children}</u>;
    case "strike":
      return <s>{children}</s>;
    case "code":
      return <code>{children}</code>;
    case "textColor":
    case "backgroundColor":
      return (
        <span data-style-type={mark.kind} data-value={mark.value} data-editable="">
          {children}
        </span>
      );
    case "link":
      return (
        <a
          href={readerHref(mark.href)}
          target="_blank"
          rel="noopener noreferrer nofollow"
          data-inline-content-type="link"
        >
          {children}
        </a>
      );
  }
}

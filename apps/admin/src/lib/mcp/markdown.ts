import { marked, type Token, type Tokens } from "marked";

/**
 * Markdown агента ↔ документы портала (MCP.md, решение 7).
 *
 * - Документ редактора BlockNote (описание задачи, статья базы знаний, урок
 *   «Академии») — `blocksToMarkdown` / `markdownToBlocks` / `mergeMarkdownDoc`.
 * - Сообщение чата (ProseMirror) — `chatDocToMarkdown` / `markdownToChatDoc`.
 *
 * Упоминание человека — ссылка `[@Имя](mention:<id>)` (как в комментариях
 * задач, lib/rich-text/mention-md.ts).
 *
 * Главное правило: документ, который агент прочитал и вернул без правок,
 * остаётся ТЕМ ЖЕ (те же блоки, id, props, вложенность). Для этого:
 *
 * - блок, которого в Markdown нет (картинка, файл, видео…), агент видит
 *   строкой-меткой `{{block:<id> …}}`; блок с вложенными (колонки, спойлер,
 *   абзац с отступами, сворачиваемый заголовок) — парой меток
 *   `{{block:<id> …}}` … `{{/block:<id>}}` с содержимым между ними. Метка на
 *   месте — блок возвращается как был; убрал метку — блок удалён;
 * - блок, чей текст Markdown исказил бы («1. Введение», «---», пробелы в
 *   начале), тоже отдаётся меткой — `blocksToMarkdown` это проверяет сам
 *   (текст → блок должен дать тот же тип и текст), а затем проверяет документ
 *   целиком и прячет в метки всё, что не вернулось бы на место;
 * - при записи (`mergeMarkdownDoc`) блоки нового текста выравниваются с
 *   прежними: неизменённый блок берётся прежним целиком (с цветом,
 *   подчёркиванием, шириной колонок — тем, чего в Markdown нет), изменённый
 *   блок того же типа между совпавшими соседями наследует id и оформление,
 *   таблица сливается по строкам и ячейкам, пустые абзацы остаются на местах.
 */

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

export type Block = {
  id: string;
  type: string;
  props: Rec;
  content?: unknown;
  children: Block[];
};

type Styles = { bold?: true; italic?: true; underline?: true; strike?: true; code?: true };
type InlineText = { type: "text"; text: string; styles: Styles };
type InlineLink = { type: "link"; href: string; content: InlineText[] };
type InlineMention = { type: "mention"; props: { userId: string; name: string } };
type Inline = InlineText | InlineLink | InlineMention;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MENTION_HREF = /^mention:([0-9a-f-]{36}|all)$/i;
const BLOCK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const OPEN_MARK = /^\{\{block:([A-Za-z0-9_-]{1,64})(?:\s[^}]*)?\}\}$/;
const CLOSE_MARK = /^\{\{\/block:([A-Za-z0-9_-]{1,64})\}\}$/;

const TEXT_PROPS = { textColor: "default", backgroundColor: "default", textAlignment: "left" };
const LIST_TYPES = new Set(["bulletListItem", "numberedListItem", "checkListItem"]);
const TEXT_TYPES = new Set(["paragraph", "heading", "quote", ...LIST_TYPES]);
/** Блоки, которые Markdown передаёт текстом; остальные — меткой. */
const MD_TYPES = new Set([...TEXT_TYPES, "table", "divider"]);
/** Стили текста, которые Markdown выражает; прочие (подчёркивание, цвет) — нет. */
const MD_STYLES = ["bold", "italic", "strike", "code"] as const;

const newId = () => crypto.randomUUID();

/** Прежние адреса ссылок документа: вид в Markdown → исходный адрес. */
type Known = Map<string, string> | undefined;

/** Безопасный адрес новой ссылки: схемы, которые показывает портал, путь портала, якорь статьи. */
function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (/^(https?:\/\/|ftps?:\/\/|mailto:|tel:|callto:|sms:|xmpp:)/i.test(href)) return href;
  if ((href.startsWith("/") && !href.startsWith("//")) || href.startsWith("#")) return href;
  return null;
}

/** Ссылка, уже стоявшая в документе, сохраняет исходный адрес (kbfile:, tg://, с пробелами). */
function linkHref(raw: string, known: Known): string | null {
  return known?.get(raw) ?? safeHref(raw);
}

// ================================================================ Markdown → строчное

type InlineToken = Token;

/** Разметка внутри строки: стили складываются по вложенности. */
function inlineFromTokens(
  tokens: InlineToken[] | undefined,
  styles: Styles = {},
  known?: Known,
): Inline[] {
  const out: Inline[] = [];
  const push = (text: string, s: Styles) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last?.type === "text" && JSON.stringify(last.styles) === JSON.stringify(s))
      last.text += text;
    else out.push({ type: "text", text, styles: { ...s } });
  };
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "strong":
        out.push(
          ...inlineFromTokens((token as Tokens.Strong).tokens, { ...styles, bold: true }, known),
        );
        break;
      case "em":
        out.push(
          ...inlineFromTokens((token as Tokens.Em).tokens, { ...styles, italic: true }, known),
        );
        break;
      case "del":
        out.push(
          ...inlineFromTokens((token as Tokens.Del).tokens, { ...styles, strike: true }, known),
        );
        break;
      case "codespan":
        // Внутри кода сущности HTML не раскрываются: «&amp;» — это пять знаков.
        push((token as Tokens.Codespan).text, { ...styles, code: true });
        break;
      case "br":
        push("\n", styles);
        break;
      case "checkbox":
        // Флажок пункта «рыхлого» списка лежит внутри абзаца — он уже учтён в типе блока.
        break;
      case "link": {
        const link = token as Tokens.Link;
        const mention = MENTION_HREF.exec(link.href);
        if (mention) {
          const name = plain(inlineFromTokens(link.tokens)).replace(/^@/, "");
          out.push({ type: "mention", props: { userId: mention[1].toLowerCase(), name } });
          break;
        }
        const href = linkHref(link.href, known);
        const content = inlineFromTokens(link.tokens, styles, known).filter(
          (i): i is InlineText => i.type === "text",
        );
        if (href && content.length > 0) out.push({ type: "link", href, content });
        else for (const c of content) push(c.text, c.styles);
        break;
      }
      case "image": {
        const image = token as Tokens.Image;
        push(image.text || image.href, styles);
        break;
      }
      case "html":
        // Сырой HTML в документ не попадает: остаётся как текст.
        push((token as Tokens.HTML).text, styles);
        break;
      case "escape":
        push((token as Tokens.Escape).text, styles);
        break;
      case "text": {
        const text = token as Tokens.Text;
        if (text.tokens?.length) out.push(...inlineFromTokens(text.tokens, styles, known));
        else push(unescapeEntities(text.text), styles);
        break;
      }
      default:
        push("raw" in token && typeof token.raw === "string" ? token.raw : "", styles);
    }
  }
  // Соседние куски одного стиля после рекурсии — склеить.
  const merged: Inline[] = [];
  for (const item of out) {
    const last = merged[merged.length - 1];
    if (
      item.type === "text" &&
      last?.type === "text" &&
      JSON.stringify(last.styles) === JSON.stringify(item.styles)
    ) {
      last.text += item.text;
    } else merged.push(item);
  }
  return merged;
}

function unescapeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

const plain = (inline: Inline[]): string =>
  inline
    .map((i) =>
      i.type === "text"
        ? i.text
        : i.type === "link"
          ? i.content.map((c) => c.text).join("")
          : `@${i.props.name}`,
    )
    .join("");

// ================================================================ Markdown → BlockNote

function textBlock(
  type: string,
  content: Inline[],
  extra: Rec = {},
  children: Block[] = [],
): Block {
  return { id: newId(), type, props: { ...TEXT_PROPS, ...extra }, content, children };
}

function blocksFromTokens(tokens: Token[], known?: Known): Block[] {
  const out: Block[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case "space":
        break;
      case "heading": {
        const h = token as Tokens.Heading;
        out.push(
          textBlock("heading", inlineFromTokens(h.tokens, {}, known), {
            level: Math.min(h.depth, 3),
          }),
        );
        break;
      }
      case "paragraph": {
        const p = token as Tokens.Paragraph;
        const only = p.tokens.length === 1 ? p.tokens[0] : null;
        if (only?.type === "image") {
          const image = only as Tokens.Image;
          if (image.href.startsWith("kbfile:")) {
            out.push({
              id: newId(),
              type: "image",
              props: { url: image.href, caption: image.text ?? "", name: "", showPreview: true },
              children: [],
            });
            break;
          }
        }
        out.push(textBlock("paragraph", inlineFromTokens(p.tokens, {}, known)));
        break;
      }
      case "text": {
        const t = token as Tokens.Text;
        out.push(
          textBlock(
            "paragraph",
            inlineFromTokens(
              t.tokens ?? [{ type: "text", raw: t.text, text: t.text } as Token],
              {},
              known,
            ),
          ),
        );
        break;
      }
      case "blockquote": {
        const inner = blocksFromTokens((token as Tokens.Blockquote).tokens, known);
        // Цитата BlockNote — один текстовый блок: абзацы внутри — через перенос строки.
        const content: Inline[] = [];
        inner.forEach((b, i) => {
          if (i > 0) content.push({ type: "text", text: "\n", styles: {} });
          if (Array.isArray(b.content)) content.push(...(b.content as Inline[]));
        });
        out.push(textBlock("quote", content));
        break;
      }
      case "list": {
        const list = token as Tokens.List;
        list.items.forEach((item, index) => {
          // Первая строка пункта — его текст; абзацы и блоки ниже — вложенные.
          let own: Inline[] | null = null;
          const children: Block[] = [];
          for (const t of item.tokens) {
            if (t.type === "checkbox" || t.type === "space") continue;
            if (own === null && (t.type === "text" || t.type === "paragraph")) {
              own = inlineFromTokens(
                (t as Tokens.Text).tokens ?? [
                  { type: "text", raw: "", text: (t as Tokens.Text).text } as Token,
                ],
                {},
                known,
              );
              continue;
            }
            own ??= [];
            children.push(...blocksFromTokens([t], known));
          }
          if (item.task) {
            out.push(textBlock("checkListItem", own ?? [], { checked: !!item.checked }, children));
          } else if (list.ordered) {
            const start = index === 0 && typeof list.start === "number" ? list.start : 1;
            out.push(
              textBlock("numberedListItem", own ?? [], start > 1 ? { start } : {}, children),
            );
          } else {
            out.push(textBlock("bulletListItem", own ?? [], {}, children));
          }
        });
        break;
      }
      case "code": {
        // Блока кода в редакторе портала нет — строки моноширинным текстом.
        const code = token as Tokens.Code;
        const lines = code.text.split("\n");
        const content: Inline[] = [];
        lines.forEach((line, i) => {
          if (i > 0) content.push({ type: "text", text: "\n", styles: {} });
          if (line) content.push({ type: "text", text: line, styles: { code: true } });
        });
        out.push(textBlock("paragraph", content));
        break;
      }
      case "table": {
        const table = token as Tokens.Table;
        const row = (cells: Tokens.TableCell[]) => ({
          cells: cells.map((c) => ({
            type: "tableCell",
            content: inlineFromTokens(c.tokens, {}, known),
            props: { colspan: 1, rowspan: 1, ...TEXT_PROPS },
          })),
        });
        out.push({
          id: newId(),
          type: "table",
          props: { textColor: "default" },
          content: {
            type: "tableContent",
            columnWidths: table.header.map(() => null),
            headerRows: 1,
            rows: [row(table.header), ...table.rows.map(row)],
          },
          children: [],
        });
        break;
      }
      case "hr":
        out.push({ id: newId(), type: "divider", props: {}, children: [] });
        break;
      case "html": {
        const html = (token as Tokens.HTML).text.trim();
        // Комментарий HTML — разделитель соседних списков, в документ не идёт.
        if (/^<!--[\s\S]*-->$/.test(html)) break;
        out.push(textBlock("paragraph", [{ type: "text", text: html, styles: {} }]));
        break;
      }
      default:
        if ("raw" in token && typeof token.raw === "string" && token.raw.trim()) {
          out.push(textBlock("paragraph", [{ type: "text", text: token.raw.trim(), styles: {} }]));
        }
    }
  }
  return out;
}

const parseMd = (markdown: string, known?: Known): Block[] =>
  blocksFromTokens(marked.lexer(markdown.replace(/\r\n?/g, "\n")), known);

function blockText(block: Block): string {
  return inlineText(block.content);
}

function inlineText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      if (typeof c === "string") return c;
      if (!isRec(c)) return "";
      if (c.type === "text") return String(c.text ?? "");
      if (c.type === "link") return inlineText(c.content);
      if (c.type === "mention" && isRec(c.props)) return `@${String(c.props.name ?? "")}`;
      return "";
    })
    .join("");
}

const isBlock = (v: unknown): v is Block => isRec(v) && typeof v.type === "string";
const kidsOf = (b: Block): Block[] => (Array.isArray(b.children) ? b.children.filter(isBlock) : []);
const propsOf = (b: Block): Rec => (isRec(b.props) ? b.props : {});

// ================================================================ BlockNote → Markdown

/** Знаки разметки внутри строки; «&» — только перед тем, что похоже на сущность HTML. */
const escapeMd = (text: string) =>
  text.replace(/([\\`*_[\]<>~])/g, "\\$1").replace(/&(?=#?\w+;)/g, "\\&");

/** Начало строки, которое Markdown принял бы за список, заголовок, черту или таблицу. */
function escapeLineStart(line: string): string {
  return line
    .replace(/^(\s*)(\d{1,9})([.)])(?=\s|$)/, "$1$2\\$3")
    .replace(/^(\s*)([-+])(?=\s|$)/, "$1\\$2")
    .replace(/^(\s*)(#{1,6})(?=\s|$)/, "$1\\$2")
    .replace(/^(\s*)([-=])(?=[-=\s]*$)/, "$1\\$2")
    .replace(/^(\s*)([-|:])(?=[-|:\s]*$)(?=.*-)(?=.*\|)/, "$1\\$2");
}

function codeMd(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = /^`|`$/.test(text) ? " " : "";
  return fence + pad + text + pad + fence;
}

function styledMd(text: string, styles: unknown): string {
  if (!text) return "";
  const s = isRec(styles) ? styles : {};
  if (s.code) return codeMd(text);
  // Пробелы по краям выносятся за разметку: «** жирный**» Markdown не поймёт.
  const lead = /^\s*/.exec(text)?.[0] ?? "";
  const trail = /\s*$/.exec(text.slice(lead.length))?.[0] ?? "";
  let core = escapeMd(text.slice(lead.length, text.length - trail.length));
  if (!core) return text;
  if (s.bold) core = `**${core}**`;
  if (s.italic) core = `*${core}*`;
  if (s.strike) core = `~~${core}~~`;
  return lead + core + trail;
}

/** Адрес ссылки в Markdown: с пробелом, скобкой — в угловых скобках. */
function hrefMd(href: string): string {
  const plainHref =
    /^[^\s<>()\\]+$/.test(href) && !Array.from(href).some((ch) => ch.charCodeAt(0) < 0x20);
  if (plainHref) return href;
  return `<${href.replace(/[<>\\\n\r]/g, (c) => encodeURIComponent(c))}>`;
}

function inlineMd(content: unknown): string {
  if (typeof content === "string") return escapeMd(content);
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      if (typeof c === "string") return escapeMd(c);
      if (!isRec(c)) return "";
      if (c.type === "text") return styledMd(String(c.text ?? ""), c.styles);
      if (c.type === "link") return `[${inlineMd(c.content)}](${hrefMd(String(c.href ?? ""))})`;
      if (c.type === "mention" && isRec(c.props)) {
        const id = String(c.props.userId ?? "");
        const name = String(c.props.name ?? "").replace(/\n/g, " ");
        return UUID.test(id) ? `[@${escapeMd(name)}](mention:${id})` : escapeMd(`@${name}`);
      }
      return "";
    })
    .join("");
}

const BLOCK_LABEL: Record<string, string> = {
  image: "картинка",
  video: "видео",
  audio: "аудио",
  file: "файл",
  pdf: "PDF",
  gallery: "картинки в ряд",
  embed: "видео с сервиса",
  columns: "колонки",
  column: "колонка",
  toggleListItem: "спойлер",
  paragraph: "абзац",
  heading: "заголовок",
  quote: "цитата",
  bulletListItem: "пункт списка",
  numberedListItem: "пункт нумерованного списка",
  checkListItem: "пункт чек-листа",
  table: "таблица",
  divider: "разделитель",
};

function deepText(block: Block): string {
  const own =
    block.type === "table" ? tableText(block.content).join(" | ") : inlineText(block.content);
  const inner = kidsOf(block).map(deepText).filter(Boolean);
  return [own, ...inner].filter(Boolean).join(" / ");
}

function tableText(content: unknown): string[] {
  if (!isRec(content) || !Array.isArray(content.rows)) return [];
  return content.rows.flatMap((row) =>
    (isRec(row) && Array.isArray(row.cells) ? row.cells : []).map((cell) =>
      inlineText(isRec(cell) && cell.type === "tableCell" ? cell.content : cell),
    ),
  );
}

const oneLine = (text: string, max: number) =>
  text.replace(/[{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Строка-метка блока: что это и что внутри. `open` — метка блока с содержимым ниже. */
function marker(block: Block, open = false): string {
  const props = propsOf(block);
  const label =
    block.type === "heading" && props.isToggleable
      ? "сворачиваемый заголовок"
      : (BLOCK_LABEL[block.type] ?? block.type);
  const name = [props.name, props.caption, props.title, block.type === "embed" && props.url]
    .filter((v): v is string => typeof v === "string" && !!v.trim())
    .join(", ");
  const own = inlineText(block.content);
  const text = open ? "" : deepText(block);
  const note = [
    label,
    name && `«${name}»`,
    open ? own && `«${oneLine(own, 500)}»` : text && `текст: ${text}`,
  ]
    .filter(Boolean)
    .join(" ");
  return `{{block:${block.id} ${oneLine(note, open ? 700 : 4000)}}}`;
}

function tableMd(content: unknown): string {
  if (!isRec(content) || !Array.isArray(content.rows)) return "";
  const rows = content.rows.map((row) => {
    const cells = isRec(row) && Array.isArray(row.cells) ? row.cells : [];
    return cells.map((cell) => {
      const inline = isRec(cell) && cell.type === "tableCell" ? cell.content : cell;
      return (
        inlineMd(inline)
          .replace(/\n/g, " ")
          // Черта без экранирования (перед ней чётное число «\») разбила бы ячейку.
          .replace(/\\*\|/g, (m) => (m.length % 2 === 1 ? `${m.slice(0, -1)}\\|` : m))
          .trim() || " "
      );
    });
  });
  if (rows.length === 0) return "";
  const width = Math.max(1, ...rows.map((r) => r.length));
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? " ").join(" | ")} |`;
  return [
    line(rows[0]),
    `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
    ...rows.slice(1).map(line),
  ].join("\n");
}

/** Сам блок в Markdown (без вложенных) и отступ его вложенных. */
function ownMd(block: Block, indent: string, number: number, bullet: string) {
  const props = propsOf(block);
  const text = inlineMd(block.content);
  const lines = (prefix: string, body: string[]) =>
    body.map((l, i) => indent + (i === 0 ? prefix : " ".repeat(prefix.length)) + l).join("\n");
  const broken = (prefix: string) =>
    lines(
      prefix,
      text.split("\n").map((l, i, all) => escapeLineStart(l) + (i < all.length - 1 ? "  " : "")),
    );
  switch (block.type) {
    case "paragraph":
      return { md: text.trim() ? broken("") : "", childIndent: indent };
    case "heading": {
      const level = Math.min(Math.max(Number(props.level) || 1, 1), 6);
      return {
        md: `${indent}${"#".repeat(level)} ${text.replace(/\n/g, " ")}`.trimEnd(),
        childIndent: indent,
      };
    }
    case "quote":
      return {
        md: text
          .split("\n")
          .map((l) => `${indent}> ${escapeLineStart(l)}`)
          .join("\n"),
        childIndent: indent,
      };
    case "bulletListItem":
      return { md: broken(`${bullet} `), childIndent: `${indent}  ` };
    case "numberedListItem": {
      const prefix = `${number}. `;
      return { md: broken(prefix), childIndent: indent + " ".repeat(prefix.length) };
    }
    case "checkListItem":
      return {
        md: broken(props.checked ? `${bullet} [x] ` : `${bullet} [ ] `),
        childIndent: `${indent}  `,
      };
    case "table":
      return {
        md: tableMd(block.content)
          .split("\n")
          .filter(Boolean)
          .map((l) => indent + l)
          .join("\n"),
        childIndent: indent,
      };
    case "divider":
      return { md: `${indent}---`, childIndent: indent };
    default:
      return { md: "", childIndent: indent };
  }
}

// ---------------------------------------------------------------- вид блока в Markdown

const norm = (text: string) => text.replace(/\s+/g, " ").trim();

const mdStyleKey = (styles: unknown) => {
  const s = isRec(styles) ? styles : {};
  return MD_STYLES.filter((k) => s[k]).join(",");
};

/** Строчное содержимое так, как его различает Markdown (текст, стили, адрес ссылки). */
function canonInline(content: unknown): unknown[] {
  if (!Array.isArray(content)) return typeof content === "string" ? [[content, ""]] : [];
  return content.map((c) => {
    if (!isRec(c)) return [String(c ?? ""), ""];
    if (c.type === "link") return ["L", String(c.href ?? ""), canonInline(c.content)];
    if (c.type === "mention") return ["M", isRec(c.props) ? String(c.props.userId ?? "") : ""];
    return [String(c.text ?? ""), mdStyleKey(c.styles)];
  });
}

const cellContent = (cell: unknown) =>
  isRec(cell) && cell.type === "tableCell" ? cell.content : cell;
const rowCells = (row: unknown): unknown[] =>
  isRec(row) && Array.isArray(row.cells) ? row.cells : [];
const tableRows = (content: unknown): unknown[] =>
  isRec(content) && Array.isArray(content.rows) ? content.rows : [];
const cellKey = (cell: unknown) => JSON.stringify(canonInline(cellContent(cell)));
const rowKey = (row: unknown) => JSON.stringify(rowCells(row).map(cellKey));

/** Ключ блока, разобранного из Markdown: равные ключи — блок не меняли. */
function keyOf(block: Block): string {
  if (block.type === "divider") return "divider";
  if (block.type === "table")
    return `table|${JSON.stringify(tableRows(block.content).map(rowKey))}`;
  const props = propsOf(block);
  const extra =
    block.type === "heading"
      ? String(props.level ?? "")
      : block.type === "checkListItem"
        ? String(!!props.checked)
        : "";
  return `${block.type}|${extra}|${JSON.stringify(canonInline(block.content))}`;
}

type Self = {
  /** Markdown блока самого по себе; пусто — блока в тексте не видно (пустой абзац). */
  md: string;
  /** Markdown возвращает блок того же типа с тем же текстом. */
  ok: boolean;
  key: string;
  /** Блок, разобранный из своего Markdown (таблице — ячейки для слияния). */
  parsed: Block | null;
};

type Ctx = {
  known: Map<string, string>;
  /** Блоки, которые проверка документа велела отдать меткой. */
  forced: Set<string>;
  self: WeakMap<object, Self>;
};

function collectHrefs(blocks: unknown, known: Map<string, string>): void {
  const inline = (content: unknown) => {
    if (!Array.isArray(content)) return;
    for (const c of content) {
      if (isRec(c) && c.type === "link" && typeof c.href === "string") {
        const shown = hrefMd(c.href);
        if (shown.startsWith("<")) known.set(shown.slice(1, -1), c.href);
      }
    }
  };
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const b of list) {
      if (!isBlock(b)) continue;
      if (b.type === "table")
        for (const cell of tableRows(b.content).flatMap(rowCells)) inline(cellContent(cell));
      else inline(b.content);
      walk(b.children);
    }
  };
  walk(blocks);
  // Исходный адрес — сам себе; он главнее закодированного вида другого адреса.
  const own = (content: unknown) => {
    if (!Array.isArray(content)) return;
    for (const c of content)
      if (isRec(c) && c.type === "link" && typeof c.href === "string") known.set(c.href, c.href);
  };
  const walkOwn = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const b of list) {
      if (!isBlock(b)) continue;
      if (b.type === "table")
        for (const cell of tableRows(b.content).flatMap(rowCells)) own(cellContent(cell));
      else own(b.content);
      walkOwn(b.children);
    }
  };
  walkOwn(blocks);
}

function newCtx(doc: unknown): Ctx {
  const known = new Map<string, string>();
  collectHrefs(doc, known);
  return { known, forced: new Set(), self: new WeakMap() };
}

function selfOf(block: Block, ctx: Ctx): Self {
  const cached = ctx.self.get(block);
  if (cached) return cached;
  const made = computeSelf(block, ctx);
  ctx.self.set(block, made);
  return made;
}

function computeSelf(block: Block, ctx: Ctx): Self {
  const bad: Self = { md: "", ok: false, key: "", parsed: null };
  if (!MD_TYPES.has(block.type)) return bad;
  const { md } = ownMd(block, "", 1, "-");
  if (md === "") {
    // Пустой абзац и пустая таблица в Markdown не видны; пустой заголовок — виден.
    return block.type === "paragraph" || block.type === "table"
      ? { md, ok: true, key: "", parsed: null }
      : bad;
  }
  const parsed = parseMd(md, ctx.known);
  if (parsed.length !== 1) return { ...bad, md };
  const [one] = parsed;
  if (one.type !== block.type || one.children.length > 0) return { ...bad, md };
  const props = propsOf(block);
  if (block.type === "heading" && Number(props.level || 1) !== one.props.level)
    return { ...bad, md };
  if (block.type === "checkListItem" && !!props.checked !== !!one.props.checked)
    return { ...bad, md };
  if (block.type === "table") {
    const before = tableRows(block.content).map((r) =>
      rowCells(r).map((c) => norm(inlineText(cellContent(c)))),
    );
    const after = tableRows(one.content).map((r) =>
      rowCells(r).map((c) => norm(inlineText(cellContent(c)))),
    );
    const flat = (rows: string[][]) =>
      rows.map((r) => r.filter(Boolean).join("\u0001")).join("\u0002");
    if (before.length !== after.length || flat(before) !== flat(after)) return { ...bad, md };
  } else if (block.type !== "divider") {
    const text = blockText(block);
    if (norm(text) !== norm(blockText(one))) return { ...bad, md };
    // Текст, похожий на метку, меткой и был бы прочитан.
    if (OPEN_MARK.test(text.trim()) || CLOSE_MARK.test(text.trim())) return { ...bad, md };
  }
  return { md, ok: true, key: keyOf(one), parsed: one };
}

type Mode = "md" | "mark" | "box" | "hidden";

/**
 * Как блок выглядит в Markdown: `md` — текстом, `mark` — меткой, `box` —
 * парой меток с содержимым между ними, `hidden` — никак (пустой абзац).
 */
function modeOf(block: Block, ctx: Ctx): Mode {
  const kids = kidsOf(block).length > 0;
  const opaque = kids ? "box" : "mark";
  if (!MD_TYPES.has(block.type) || ctx.forced.has(block.id)) return opaque;
  // Вложенное Markdown выражает только у пунктов списка.
  if (kids && !LIST_TYPES.has(block.type)) return "box";
  const self = selfOf(block, ctx);
  if (!self.ok) return opaque;
  if (self.md === "") return kids ? "box" : "hidden";
  return "md";
}

function renderBlocks(blocks: Block[], indent: string, out: string[], ctx: Ctx, nested: boolean) {
  let number = 0;
  let previous = "";
  let bullet = "-";
  let first = true;
  for (const block of blocks) {
    const mode = modeOf(block, ctx);
    if (mode === "hidden") continue;
    const listed = mode === "md" && LIST_TYPES.has(block.type);
    // Пустая строка между блоками; пункты одного списка — подряд.
    if (first ? nested && !listed : !(listed && previous === block.type)) out.push("");
    else if (first && !nested && out.length > 0) out.push("");
    first = false;
    if (mode !== "md") {
      previous = "";
      number = 0;
      if (mode === "mark") {
        out.push(indent + marker(block));
      } else {
        out.push(indent + marker(block, true));
        renderBlocks(kidsOf(block), indent, out, ctx, false);
        out.push("", `${indent}{{/block:${block.id}}}`);
      }
      continue;
    }
    if (block.type === "numberedListItem") {
      const start = Number(propsOf(block).start);
      number =
        previous === block.type
          ? number + 1
          : Number.isFinite(start) && start > 0
            ? Math.floor(start)
            : 1;
    } else number = 0;
    // Маркированный список и чек-лист подряд Markdown склеил бы в один — у второго другой маркер.
    if (block.type === "bulletListItem" || block.type === "checkListItem") {
      if (previous !== block.type)
        bullet =
          previous === "bulletListItem" || previous === "checkListItem"
            ? bullet === "-"
              ? "*"
              : "-"
            : "-";
    }
    const own = ownMd(block, indent, number, bullet);
    out.push(own.md);
    previous = block.type;
    const kids = kidsOf(block);
    if (kids.length > 0) renderBlocks(kids, own.childIndent, out, ctx, true);
  }
}

function render(doc: Block[], ctx: Ctx): string {
  const out: string[] = [];
  renderBlocks(doc, "", out, ctx, false);
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (isRec(a) && isRec(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

/** Блоки, которые слияние без правок не вернуло на место: их надо отдать меткой. */
function strayBlocks(before: Block[], after: Block[], ctx: Ctx, out: Set<string>): void {
  const byId = new Map(after.map((b) => [b.id, b]));
  const sameOrder = before.length === after.length && before.every((b, i) => after[i]?.id === b.id);
  before.forEach((old, i) => {
    const next = sameOrder ? after[i] : byId.get(old.id);
    if (next === old) return;
    const add = () => {
      if (typeof old.id === "string" && BLOCK_ID.test(old.id) && !ctx.forced.has(old.id))
        out.add(old.id);
    };
    if (!next || !sameOrder) return add();
    const { children: c1, ...own1 } = old;
    const { children: c2, ...own2 } = next;
    if (!deepEqual(own1, own2)) return add();
    const size = out.size;
    strayBlocks(kidsOf(old), Array.isArray(c2) ? c2.filter(isBlock) : [], ctx, out);
    if (out.size === size && !deepEqual(c1, c2)) add();
  });
}

/**
 * Документ BlockNote → Markdown для агента. Результат проверяется: слияние
 * его же обратно (`mergeMarkdownDoc`) обязано дать исходный документ; что не
 * сходится — уходит в метки `{{block:id}}`. `verify: false` — без проверки
 * (быстрее; для текста, который назад не вернётся).
 */
export function blocksToMarkdown(blocks: unknown, options: { verify?: boolean } = {}): string {
  if (!Array.isArray(blocks)) return "";
  const doc = blocks.filter(isBlock);
  const ctx = newCtx(doc);
  let md = render(doc, ctx);
  if (options.verify === false) return md;
  for (let round = 0; round < 5; round += 1) {
    const merged = mergeWith(md, doc, ctx).blocks;
    if (deepEqual(doc, merged)) return md;
    const stray = new Set<string>();
    strayBlocks(doc, merged, ctx, stray);
    if (stray.size === 0) break;
    for (const id of stray) ctx.forced.add(id);
    md = render(doc, ctx);
  }
  if (deepEqual(doc, mergeWith(md, doc, ctx).blocks)) return md;
  // Крайний случай: каждый блок верхнего уровня — меткой целиком.
  return doc.map((b) => marker(b)).join("\n\n");
}

// ================================================================ Markdown → документ (слияние)

/** Блок нового текста: обычный или метка прежнего блока (с содержимым между метками). */
type Piece = { block: Block; kids: Piece[] } | { ref: string; kids: Piece[] | null };

function fold(blocks: Block[]): Piece[] {
  const mark = (b: Block, re: RegExp) =>
    b.type === "paragraph" && b.children.length === 0
      ? (re.exec(blockText(b).trim())?.[1] ?? null)
      : null;
  const out: Piece[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (mark(block, CLOSE_MARK)) continue;
    const ref = mark(block, OPEN_MARK);
    if (!ref) {
      out.push({ block, kids: fold(block.children) });
      continue;
    }
    let close = -1;
    for (let j = i + 1; j < blocks.length && close < 0; j += 1)
      if (mark(blocks[j], CLOSE_MARK) === ref) close = j;
    if (close < 0) out.push({ ref, kids: null });
    else {
      out.push({ ref, kids: fold(blocks.slice(i + 1, close)) });
      i = close;
    }
  }
  return out;
}

/** Пары совпавших позиций двух списков (наибольшая общая подпоследовательность). */
function lcsPairs(n: number, m: number, eq: (i: number, j: number) => boolean): [number, number][] {
  const pairs: [number, number][] = [];
  let start = 0;
  while (start < n && start < m && eq(start, start)) {
    pairs.push([start, start]);
    start += 1;
  }
  let endA = n;
  let endB = m;
  const tail: [number, number][] = [];
  while (endA > start && endB > start && eq(endA - 1, endB - 1)) {
    endA -= 1;
    endB -= 1;
    tail.push([endA, endB]);
  }
  const a = endA - start;
  const b = endB - start;
  if (a > 0 && b > 0) {
    if (a * b > 4_000_000) {
      // Очень большой документ: жадно, с окном поиска.
      let from = start;
      for (let i = start; i < endA; i += 1) {
        for (let j = from; j < Math.min(endB, from + 400); j += 1) {
          if (eq(i, j)) {
            pairs.push([i, j]);
            from = j + 1;
            break;
          }
        }
      }
    } else {
      const width = b + 1;
      const table = new Uint32Array((a + 1) * width);
      for (let i = a - 1; i >= 0; i -= 1)
        for (let j = b - 1; j >= 0; j -= 1)
          table[i * width + j] = eq(start + i, start + j)
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      let i = 0;
      let j = 0;
      while (i < a && j < b) {
        if (eq(start + i, start + j)) {
          pairs.push([start + i, start + j]);
          i += 1;
          j += 1;
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
        else j += 1;
      }
    }
  }
  return [...pairs, ...tail.reverse()];
}

type MergeState = {
  ctx: Ctx;
  byId: Map<string, Block>;
  used: Set<string>;
  /** Все метки нового текста: эти прежние блоки вернутся по метке, а не по соседству. */
  refs: Set<string>;
  pending: { block: Block; key: string }[];
  lost: string[];
  warnings: string[];
};

const blockName = (block: Block) => {
  const text = oneLine(deepText(block), 60);
  return `${BLOCK_LABEL[block.type] ?? block.type}${text ? ` «${text}»` : ""}`;
};

const hasExtraStyles = (styles: unknown) =>
  isRec(styles) && Object.keys(styles).some((k) => !(MD_STYLES as readonly string[]).includes(k));

/**
 * Текст изменённого блока: куски, оставшиеся как были, получают прежние
 * стили, которых нет в Markdown (подчёркивание, цвет). Что не нашлось — false.
 */
function mergeInline(next: unknown, previous: unknown): { content: unknown; lost: boolean } {
  if (!Array.isArray(next) || !Array.isArray(previous)) return { content: next, lost: false };
  const extras: { text: string; md: string; styles: Rec }[] = [];
  const scan = (items: unknown[]) => {
    for (const c of items) {
      if (!isRec(c)) continue;
      if (c.type === "link" && Array.isArray(c.content)) scan(c.content);
      else if (
        c.type === "text" &&
        hasExtraStyles(c.styles) &&
        typeof c.text === "string" &&
        c.text
      )
        extras.push({ text: c.text, md: mdStyleKey(c.styles), styles: c.styles as Rec });
    }
  };
  scan(previous);
  if (extras.length === 0) return { content: next, lost: false };
  const content = (next as Inline[]).map((c) =>
    c.type === "link" ? { ...c, content: c.content.map((t) => ({ ...t })) } : { ...c },
  );
  const apply = (items: (Inline | InlineText)[], extra: (typeof extras)[number]): boolean => {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.type === "link") {
        if (apply(item.content, extra)) return true;
        continue;
      }
      if (
        item.type !== "text" ||
        hasExtraStyles(item.styles) ||
        mdStyleKey(item.styles) !== extra.md
      )
        continue;
      const at = item.text.indexOf(extra.text);
      if (at < 0) continue;
      const parts: InlineText[] = [];
      if (at > 0) parts.push({ ...item, text: item.text.slice(0, at) });
      parts.push({ type: "text", text: extra.text, styles: { ...extra.styles } as Styles });
      const rest = item.text.slice(at + extra.text.length);
      if (rest) parts.push({ ...item, text: rest });
      items.splice(i, 1, ...parts);
      return true;
    }
    return false;
  };
  let lost = false;
  for (const extra of extras) if (!apply(content, extra)) lost = true;
  return { content, lost };
}

/** Таблица после правки: прежние строки и ячейки, что не менялись, — как были. */
function mergeTable(next: Block, old: Block, state: MergeState): unknown {
  const fresh = next.content;
  const before = old.content;
  const canon = selfOf(old, state.ctx).parsed;
  if (!isRec(before) || !isRec(fresh) || !canon) return fresh;
  const oldRows = tableRows(before);
  const canonRows = tableRows(canon.content);
  const newRows = tableRows(fresh);
  if (oldRows.length !== canonRows.length) return fresh;
  const oldWidth = Math.max(0, ...canonRows.map((r) => rowCells(r).length));
  const newWidth = Math.max(0, ...newRows.map((r) => rowCells(r).length));
  const canonKeys = canonRows.map(rowKey);
  const newKeys = newRows.map(rowKey);
  const pairs = lcsPairs(newRows.length, oldRows.length, (i, j) => newKeys[i] === canonKeys[j]);
  const matched = new Map(pairs);
  let lost = false;
  const rows: unknown[] = [];
  let from = 0;
  newRows.forEach((row, i) => {
    const same = matched.get(i);
    if (same !== undefined) {
      rows.push(oldRows[same]);
      from = same + 1;
      return;
    }
    // Изменённая строка — следующая прежняя строка до ближайшей совпавшей.
    const limit = pairs.find(([n]) => n > i)?.[1] ?? oldRows.length;
    if (from >= limit) return void rows.push(row);
    const oldRow = oldRows[from];
    const oldCells = rowCells(oldRow);
    const canonCells = rowCells(canonRows[from]);
    from += 1;
    const cells = rowCells(row);
    if (oldCells.length !== cells.length || !isRec(oldRow)) {
      if (JSON.stringify(oldCells).match(/"(colspan|rowspan)":(?!1\b)\d/)) lost = true;
      return void rows.push(row);
    }
    rows.push({
      ...oldRow,
      cells: cells.map((cell, c) => {
        const prev = oldCells[c];
        if (cellKey(cell) === cellKey(canonCells[c])) return prev;
        if (!isRec(prev) || prev.type !== "tableCell" || !isRec(cell)) return cell;
        const merged = mergeInline(cell.content, prev.content);
        if (merged.lost) lost = true;
        return { ...prev, content: merged.content };
      }),
    });
  });
  const widths = Array.isArray(before.columnWidths) ? before.columnWidths : null;
  if (oldWidth !== newWidth && widths?.some((w) => w !== null && w !== undefined)) lost = true;
  if (lost) state.lost.push(blockName(old));
  return {
    ...before,
    columnWidths: oldWidth === newWidth ? before.columnWidths : fresh.columnWidths,
    rows,
  };
}

/** Изменённый блок того же типа: прежние id и оформление, новый текст. */
function changedBlock(next: Block, old: Block, kids: Piece[], state: MergeState): Block {
  const oldProps = propsOf(old);
  const props: Rec = { ...oldProps };
  if (next.type === "heading") props.level = next.props.level;
  if (next.type === "checkListItem") props.checked = next.props.checked;
  let content: unknown;
  if (next.type === "table") content = mergeTable(next, old, state);
  else {
    const merged = mergeInline(next.content, old.content);
    if (merged.lost) state.lost.push(blockName(old));
    content = merged.content;
  }
  const out: Block = { ...old, props, children: mergeLevel(kids, kidsOf(old), state) };
  if (content !== undefined) out.content = content;
  return out;
}

function claimDeep(block: Block, state: MergeState): void {
  if (typeof block.id === "string") state.used.add(block.id);
  for (const child of kidsOf(block)) claimDeep(child, state);
}

const sameList = (a: Block[], b: unknown) =>
  Array.isArray(b) ? a.length === b.length && a.every((v, i) => v === b[i]) : a.length === 0;

/** Прежний блок с новым содержимым между его метками. */
function boxBlock(old: Block, kids: Piece[], state: MergeState): Block {
  let children = mergeLevel(kids, kidsOf(old), state);
  if (old.type === "columns" && children.some((c) => c.type !== "column")) {
    // Колонки состоят только из колонок: прочее уходит в последнюю колонку.
    const columns = children.filter((c) => c.type === "column");
    const rest = children.filter((c) => c.type !== "column");
    if (columns.length === 0) {
      state.warnings.push(
        "Между метками блока «колонки» не осталось меток колонок — блок возвращён как был",
      );
      for (const block of rest) state.used.delete(block.id);
      claimDeep(old, state);
      return old;
    }
    const last = columns[columns.length - 1];
    columns[columns.length - 1] = { ...last, children: [...kidsOf(last), ...rest] };
    children = columns;
    state.warnings.push(
      "Блоки между метками «колонки», но вне колонок, перенесены в последнюю колонку",
    );
  }
  if (old.type === "column" && children.length === 0) children = [textBlock("paragraph", [])];
  return sameList(children, old.children) ? old : { ...old, children };
}

function mergeLevel(pieces: Piece[], olds: Block[], state: MergeState): Block[] {
  const { ctx, used } = state;
  // Метки без прежнего блока: одиночная пропадает, содержимое пары остаётся на месте.
  const items: Piece[] = [];
  const flatten = (list: Piece[]) => {
    for (const p of list) {
      if ("ref" in p && !state.byId.has(p.ref)) {
        if (p.kids) flatten(p.kids);
      } else items.push(p);
    }
  };
  flatten(pieces);

  const position = new Map(olds.map((b, i) => [b, i]));
  const visible = olds.filter((b) => modeOf(b, ctx) !== "hidden" || state.refs.has(b.id));
  const oldKeys = visible.map((b) => (modeOf(b, ctx) === "md" ? selfOf(b, ctx).key : null));
  const newKeys = items.map((p) => ("ref" in p ? null : keyOf(p.block)));
  const pairs = lcsPairs(items.length, visible.length, (i, j) => {
    const p = items[i];
    return "ref" in p ? visible[j].id === p.ref : oldKeys[j] !== null && oldKeys[j] === newKeys[i];
  });
  const matched = new Map(pairs);

  const out: Block[] = [];
  /** Позиция прежнего блока среди своих соседей для каждого блока результата (или -1). */
  const source: number[] = [];
  const put = (block: Block, old?: Block) => {
    out.push(block);
    source.push(old ? (position.get(old) ?? -1) : -1);
  };
  let from = 0;
  items.forEach((piece, i) => {
    if ("ref" in piece) {
      const old = state.byId.get(piece.ref)!;
      if (used.has(old.id)) {
        // Блок уже вставлен выше: повтор метки не создаёт копию.
        if (piece.kids) for (const b of mergeLevel(piece.kids, [], state)) put(b);
        return;
      }
      if (piece.kids === null) {
        claimDeep(old, state);
        put(old, old);
      } else {
        used.add(old.id);
        put(boxBlock(old, piece.kids, state), old);
      }
      if (matched.has(i)) from = matched.get(i)! + 1;
      return;
    }
    const same = matched.get(i);
    if (same !== undefined && !used.has(visible[same].id)) {
      const old = visible[same];
      used.add(old.id);
      const children = mergeLevel(piece.kids, kidsOf(old), state);
      put(sameList(children, old.children) ? old : { ...old, children }, old);
      from = same + 1;
      return;
    }
    // Изменённый блок: прежний блок того же типа до ближайшего совпавшего соседа.
    const limit = pairs.find(([n]) => n > i)?.[1] ?? visible.length;
    for (let j = from; j < limit; j += 1) {
      const old = visible[j];
      if (old.type !== piece.block.type || !MD_TYPES.has(old.type)) continue;
      if (used.has(old.id) || state.refs.has(old.id) || !BLOCK_ID.test(String(old.id))) continue;
      used.add(old.id);
      from = j + 1;
      put(changedBlock(piece.block, old, piece.kids, state), old);
      return;
    }
    const block = piece.block;
    block.children = mergeLevel(piece.kids, [], state);
    state.pending.push({ block, key: newKeys[i] ?? "" });
    put(block);
  });

  // Пустые абзацы в Markdown не видны: остаются рядом с прежним соседом сверху.
  const hidden = (b: Block) =>
    modeOf(b, ctx) === "hidden" && !used.has(b.id) && !state.refs.has(b.id);
  if (!olds.some(hidden)) return out;
  const result: Block[] = [];
  const lead: Block[] = [];
  let k = 0;
  while (k < olds.length && hidden(olds[k])) lead.push(olds[k++]);
  const nextVisible = k < olds.length ? k : -1;
  const after = new Map<number, Block[]>();
  for (let i = k; i < olds.length; i += 1) {
    if (!hidden(olds[i])) continue;
    let anchor = i - 1;
    while (anchor >= 0 && hidden(olds[anchor])) anchor -= 1;
    after.set(anchor, [...(after.get(anchor) ?? []), olds[i]]);
  }
  const keep = (list: Block[]) => {
    for (const b of list) {
      used.add(b.id);
      result.push(b);
    }
  };
  // Ведущие пустые абзацы — перед первым прежним блоком, если он остался (или текста нет вовсе).
  const leadAt = nextVisible < 0 ? (out.length === 0 ? 0 : -1) : source.indexOf(nextVisible);
  if (leadAt === 0 || (leadAt < 0 && nextVisible < 0 && out.length === 0)) keep(lead);
  out.forEach((block, i) => {
    if (i > 0 && i === leadAt) keep(lead);
    result.push(block);
    const tail = source[i] >= 0 ? after.get(source[i]) : undefined;
    if (tail) keep(tail);
  });
  return result;
}

function mergeWith(markdown: string, doc: Block[], ctx: Ctx) {
  const state: MergeState = {
    ctx,
    byId: new Map(),
    used: new Set(),
    refs: new Set(),
    pending: [],
    lost: [],
    warnings: [],
  };
  const index = (list: Block[]) => {
    for (const b of list) {
      if (typeof b.id === "string" && !state.byId.has(b.id)) state.byId.set(b.id, b);
      index(kidsOf(b));
    }
  };
  index(doc);
  const pieces = fold(parseMd(markdown, ctx.known));
  const collect = (list: Piece[]) => {
    for (const p of list) {
      if ("ref" in p) state.refs.add(p.ref);
      if (p.kids) collect(p.kids);
    }
  };
  collect(pieces);
  const blocks = mergeLevel(pieces, doc, state);
  // Блок переехал (в другой пункт, в колонку): прежний с тем же текстом ещё свободен.
  if (state.pending.length > 0) {
    const free = new Map<string, Block[]>();
    for (const old of state.byId.values()) {
      if (state.used.has(old.id) || modeOf(old, ctx) !== "md") continue;
      const key = selfOf(old, ctx).key;
      free.set(key, [...(free.get(key) ?? []), old]);
    }
    for (const { block, key } of state.pending) {
      const old = free.get(key)?.find((b) => !state.used.has(b.id));
      if (!old) continue;
      state.used.add(old.id);
      block.id = old.id;
      block.props = old.props;
      if (old.content !== undefined) block.content = old.content;
    }
  }
  return { blocks, lostFormatting: [...new Set(state.lost)], warnings: state.warnings };
}

export type MergeResult = {
  blocks: Block[];
  /** Изменённые блоки, у которых не удалось сохранить оформление (подчёркивание, цвет, ширины таблицы). */
  lostFormatting: string[];
  /** Что в разметке меток пришлось поправить. */
  warnings: string[];
};

/**
 * Markdown агента поверх прежнего документа: неизменённые блоки — прежние
 * целиком, изменённые наследуют id и оформление, метки возвращают свои блоки.
 * Текст из `blocksToMarkdown(previous)` без правок даёт документ, равный
 * `previous`.
 */
export function mergeMarkdownDoc(markdown: string, previous: unknown): MergeResult {
  const doc = Array.isArray(previous) ? previous.filter(isBlock) : [];
  return mergeWith(markdown, doc, newCtx(doc));
}

/**
 * Markdown → блоки BlockNote. `previous` — прежний документ: то же, что
 * `mergeMarkdownDoc(markdown, previous).blocks`.
 */
export function markdownToBlocks(markdown: string, previous?: unknown): Block[] {
  return mergeMarkdownDoc(markdown, previous).blocks;
}

// ================================================================ сообщения чата

export type ChatNode = {
  type: string;
  text?: string;
  attrs?: Rec;
  marks?: { type: string; attrs?: Rec }[];
  content?: ChatNode[];
};

function chatInline(inline: Inline[]): ChatNode[] {
  const out: ChatNode[] = [];
  const pushText = (text: string, styles: Styles, href?: string) => {
    const marks: NonNullable<ChatNode["marks"]> = [];
    if (styles.bold) marks.push({ type: "bold" });
    if (styles.italic) marks.push({ type: "italic" });
    if (styles.strike) marks.push({ type: "strike" });
    if (styles.code) marks.push({ type: "code" });
    if (href) marks.push({ type: "link", attrs: { href } });
    text.split("\n").forEach((part, i) => {
      if (i > 0) out.push({ type: "hardBreak" });
      if (part)
        out.push(marks.length ? { type: "text", text: part, marks } : { type: "text", text: part });
    });
  };
  for (const item of inline) {
    if (item.type === "text") pushText(item.text, item.styles);
    else if (item.type === "link")
      for (const c of item.content) pushText(c.text, c.styles, item.href);
    else out.push({ type: "mention", attrs: { id: item.props.userId, label: item.props.name } });
  }
  return out;
}

function chatNodes(blocks: Block[]): ChatNode[] {
  const out: ChatNode[] = [];
  const paragraph = (content: unknown): ChatNode => ({
    type: "paragraph",
    content: chatInline(Array.isArray(content) ? (content as Inline[]) : []),
  });
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i];
    if (
      block.type === "bulletListItem" ||
      block.type === "numberedListItem" ||
      block.type === "checkListItem"
    ) {
      const ordered = block.type === "numberedListItem";
      const items: ChatNode[] = [];
      while (i < blocks.length && blocks[i].type === block.type) {
        const item = blocks[i];
        const content = Array.isArray(item.content) ? [...(item.content as Inline[])] : [];
        if (item.type === "checkListItem") {
          content.unshift({ type: "text", text: item.props.checked ? "☑ " : "☐ ", styles: {} });
        }
        items.push({
          type: "listItem",
          content: [paragraph(content), ...chatNodes(item.children)],
        });
        i += 1;
      }
      out.push({ type: ordered ? "orderedList" : "bulletList", content: items });
      continue;
    }
    if (block.type === "quote") {
      out.push({ type: "blockquote", content: [paragraph(block.content)] });
    } else if (block.type === "heading") {
      const content = (Array.isArray(block.content) ? (block.content as Inline[]) : []).map((c) =>
        c.type === "text" ? { ...c, styles: { ...c.styles, bold: true as const } } : c,
      );
      out.push(paragraph(content));
    } else if (
      block.type === "table" &&
      isRec(block.content) &&
      Array.isArray(block.content.rows)
    ) {
      for (const row of block.content.rows) {
        const cells = isRec(row) && Array.isArray(row.cells) ? row.cells : [];
        const line: Inline[] = [];
        cells.forEach((cell, n) => {
          if (n > 0) line.push({ type: "text", text: " | ", styles: {} });
          const content = isRec(cell) ? cell.content : cell;
          if (Array.isArray(content)) line.push(...(content as Inline[]));
        });
        out.push(paragraph(line));
      }
    } else if (block.type === "divider") {
      out.push(paragraph([{ type: "text", text: "———", styles: {} }]));
    } else if (block.type === "paragraph") {
      out.push(paragraph(block.content));
    }
    out.push(...chatNodes(block.children));
    i += 1;
  }
  return out;
}

function chatText(node: ChatNode, out: string[], prefix = ""): void {
  switch (node.type) {
    case "text":
      out.push(node.text ?? "");
      return;
    case "mention":
      out.push(`@${String(node.attrs?.label ?? "")}`);
      return;
    case "hardBreak":
      out.push("\n");
      return;
    case "paragraph":
      out.push(prefix);
      node.content?.forEach((c) => chatText(c, out));
      out.push("\n");
      return;
    case "bulletList":
    case "orderedList":
      node.content?.forEach((item, i) =>
        item.content?.forEach((c, j) =>
          chatText(c, out, j === 0 ? (node.type === "bulletList" ? "• " : `${i + 1}. `) : "   "),
        ),
      );
      return;
    case "blockquote":
      node.content?.forEach((c) => chatText(c, out, "> "));
      return;
    default:
      node.content?.forEach((c) => chatText(c, out, prefix));
  }
}

/**
 * Markdown → сообщение чата: документ редактора, чистый текст (как его
 * считает портал — lib/chats/content.ts `docText`) и упомянутые.
 */
export function markdownToChatDoc(markdown: string): {
  doc: ChatNode;
  text: string;
  mentions: string[];
  mentionAll: boolean;
} {
  const blocks = blocksFromTokens(marked.lexer(markdown.replace(/\r\n?/g, "\n")));
  const content = chatNodes(blocks);
  const doc: ChatNode = {
    type: "doc",
    content: content.length ? content : [{ type: "paragraph", content: [] }],
  };
  const parts: string[] = [];
  chatText(doc, parts);
  const ids = new Set<string>();
  const walk = (node: ChatNode) => {
    if (node.type === "mention" && typeof node.attrs?.id === "string") ids.add(node.attrs.id);
    node.content?.forEach(walk);
  };
  walk(doc);
  return {
    doc,
    text: parts
      .join("")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    mentions: [...ids].filter((id) => UUID.test(id)),
    mentionAll: ids.has("all"),
  };
}

function chatMarksMd(node: ChatNode): string {
  let text = node.text ?? "";
  const marks = node.marks ?? [];
  const has = (type: string) => marks.some((m) => m.type === type);
  if (has("code")) text = "`" + text.replace(/`/g, "'") + "`";
  else {
    text = styledMd(text, { bold: has("bold"), italic: has("italic"), strike: has("strike") });
  }
  const link = marks.find((m) => m.type === "link");
  const href = typeof link?.attrs?.href === "string" ? link.attrs.href : null;
  return href ? `[${text}](${href})` : text;
}

function chatMd(node: ChatNode, out: string[], prefix = ""): void {
  switch (node.type) {
    case "text":
      out.push(chatMarksMd(node));
      return;
    case "mention": {
      const id = String(node.attrs?.id ?? "");
      const label = String(node.attrs?.label ?? "").replace(/[[\]\n]/g, " ");
      out.push(UUID.test(id) || id === "all" ? `[@${label}](mention:${id})` : `@${label}`);
      return;
    }
    case "hardBreak":
      out.push("  \n");
      return;
    case "paragraph":
      out.push(prefix);
      node.content?.forEach((c) => chatMd(c, out));
      out.push("\n");
      return;
    case "bulletList":
    case "orderedList":
      node.content?.forEach((item, i) =>
        item.content?.forEach((c, j) =>
          chatMd(c, out, j === 0 ? (node.type === "bulletList" ? "- " : `${i + 1}. `) : "   "),
        ),
      );
      return;
    case "blockquote":
      node.content?.forEach((c) => chatMd(c, out, "> "));
      return;
    default:
      node.content?.forEach((c) => chatMd(c, out, prefix));
  }
}

/** Сообщение чата → Markdown (упоминания — ссылками `mention:`). */
export function chatDocToMarkdown(doc: unknown): string {
  if (!isRec(doc)) return "";
  const out: string[] = [];
  chatMd(doc as unknown as ChatNode, out);
  return out
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Чистый текст документа BlockNote — когда разметка не нужна (превью, поиск). */
export function blocksToText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((b) => (isRec(b) ? deepTextAny(b as unknown as Block) : ""))
    .filter(Boolean)
    .join("\n");
}

function deepTextAny(block: Block): string {
  const own = inlineText(block.content);
  const inner = (Array.isArray(block.children) ? block.children : [])
    .map(deepTextAny)
    .filter(Boolean);
  return [own, ...inner].filter(Boolean).join("\n");
}

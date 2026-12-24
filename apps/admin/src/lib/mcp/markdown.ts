import { marked, type Token, type Tokens } from "marked";

/**
 * Markdown агента ↔ документы портала (MCP.md, решение 7).
 *
 * - Документ редактора BlockNote (описание задачи, статья базы знаний, урок
 *   «Академии») — `blocksToMarkdown` / `markdownToBlocks`.
 * - Сообщение чата (ProseMirror) — `chatDocToMarkdown` / `markdownToChatDoc`.
 *
 * Упоминание человека — ссылка `[@Имя](mention:<id>)` (как в комментариях
 * задач, lib/rich-text/mention-md.ts).
 *
 * Блоки, которых в Markdown нет (картинка, файл, видео, колонки, спойлер…),
 * агент видит строкой-меткой `{{block:<id> …}}`. При записи метка, оставшаяся
 * в тексте, возвращает на место исходный блок прежнего документа — правка
 * текста статьи не теряет её картинки и файлы. Убрал метку — блок удалён.
 * Блоки с тем же текстом получают прежние id: на них держатся личные отметки
 * чек-листов и ссылки на заголовки.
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
const PLACEHOLDER = /^\{\{block:([A-Za-z0-9_-]{1,64})(?:\s[^}]*)?\}\}$/;

const TEXT_PROPS = { textColor: "default", backgroundColor: "default", textAlignment: "left" };
const TEXT_TYPES = new Set([
  "paragraph",
  "heading",
  "quote",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
]);

const newId = () => crypto.randomUUID();

/** Безопасный адрес ссылки: http(s), почта, телефон, путь портала, якорь статьи. */
function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (/^(https?:\/\/|mailto:|tel:)/i.test(href)) return href;
  if ((href.startsWith("/") && !href.startsWith("//")) || href.startsWith("#")) return href;
  return null;
}

// ================================================================ Markdown → строчное

type InlineToken = Token;

/** Разметка внутри строки: стили складываются по вложенности. */
function inlineFromTokens(tokens: InlineToken[] | undefined, styles: Styles = {}): Inline[] {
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
        out.push(...inlineFromTokens((token as Tokens.Strong).tokens, { ...styles, bold: true }));
        break;
      case "em":
        out.push(...inlineFromTokens((token as Tokens.Em).tokens, { ...styles, italic: true }));
        break;
      case "del":
        out.push(...inlineFromTokens((token as Tokens.Del).tokens, { ...styles, strike: true }));
        break;
      case "codespan":
        push(unescapeEntities((token as Tokens.Codespan).text), { ...styles, code: true });
        break;
      case "br":
        push("\n", styles);
        break;
      case "link": {
        const link = token as Tokens.Link;
        const mention = MENTION_HREF.exec(link.href);
        if (mention) {
          const name = plain(inlineFromTokens(link.tokens)).replace(/^@/, "");
          out.push({ type: "mention", props: { userId: mention[1].toLowerCase(), name } });
          break;
        }
        const href = safeHref(link.href);
        const content = inlineFromTokens(link.tokens, styles).filter(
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
        if (text.tokens?.length) out.push(...inlineFromTokens(text.tokens, styles));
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

function blocksFromTokens(tokens: Token[]): Block[] {
  const out: Block[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case "space":
        break;
      case "heading": {
        const h = token as Tokens.Heading;
        out.push(textBlock("heading", inlineFromTokens(h.tokens), { level: Math.min(h.depth, 3) }));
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
        out.push(textBlock("paragraph", inlineFromTokens(p.tokens)));
        break;
      }
      case "text": {
        const t = token as Tokens.Text;
        out.push(
          textBlock(
            "paragraph",
            inlineFromTokens(t.tokens ?? [{ type: "text", raw: t.text, text: t.text } as Token]),
          ),
        );
        break;
      }
      case "blockquote": {
        const inner = blocksFromTokens((token as Tokens.Blockquote).tokens);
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
        for (const item of list.items) {
          const own: Inline[] = [];
          const children: Block[] = [];
          for (const t of item.tokens) {
            if (t.type === "checkbox") continue;
            if (t.type === "text" || t.type === "paragraph") {
              const inner = inlineFromTokens(
                (t as Tokens.Text).tokens ?? [
                  { type: "text", raw: "", text: (t as Tokens.Text).text } as Token,
                ],
              );
              if (own.length > 0 && inner.length > 0)
                own.push({ type: "text", text: "\n", styles: {} });
              own.push(...inner);
            } else {
              children.push(...blocksFromTokens([t]));
            }
          }
          if (item.task) {
            out.push(textBlock("checkListItem", own, { checked: !!item.checked }, children));
          } else if (list.ordered) {
            out.push(textBlock("numberedListItem", own, {}, children));
          } else {
            out.push(textBlock("bulletListItem", own, {}, children));
          }
        }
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
            content: inlineFromTokens(c.tokens),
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
      case "html":
        out.push(
          textBlock("paragraph", [
            { type: "text", text: (token as Tokens.HTML).text.trim(), styles: {} },
          ]),
        );
        break;
      default:
        if ("raw" in token && typeof token.raw === "string" && token.raw.trim()) {
          out.push(textBlock("paragraph", [{ type: "text", text: token.raw.trim(), styles: {} }]));
        }
    }
  }
  return out;
}

function indexBlocks(blocks: unknown, byId: Map<string, Block>, byText: Map<string, string[]>) {
  if (!Array.isArray(blocks)) return;
  for (const raw of blocks) {
    if (!isRec(raw) || typeof raw.type !== "string") continue;
    const block = raw as unknown as Block;
    if (typeof block.id === "string") {
      byId.set(block.id, block);
      if (TEXT_TYPES.has(block.type)) {
        const key = `${block.type}|${blockText(block)}`;
        byText.set(key, [...(byText.get(key) ?? []), block.id]);
      }
    }
    indexBlocks(block.children, byId, byText);
  }
}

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

/**
 * Markdown → блоки BlockNote. `previous` — прежний документ: метки
 * `{{block:id}}` возвращают его блоки, совпавший текст — прежние id.
 */
export function markdownToBlocks(markdown: string, previous?: unknown): Block[] {
  const byId = new Map<string, Block>();
  const byText = new Map<string, string[]>();
  indexBlocks(previous, byId, byText);
  const used = new Set<string>();

  const restore = (blocks: Block[]): Block[] =>
    blocks.flatMap((block) => {
      if (block.type === "paragraph") {
        const m = PLACEHOLDER.exec(blockText(block).trim());
        if (m) {
          const original = byId.get(m[1]);
          // Метка без блока (id выдуман или блок уже вставлен выше) — пропускается.
          if (!original || used.has(original.id)) return [];
          used.add(original.id);
          return [original];
        }
      }
      const next = { ...block, children: restore(block.children) };
      if (TEXT_TYPES.has(next.type)) {
        const ids = byText.get(`${next.type}|${blockText(next)}`);
        const id = ids?.find((i) => !used.has(i));
        if (id) {
          used.add(id);
          next.id = id;
        }
      }
      return [next];
    });

  return restore(blocksFromTokens(marked.lexer(markdown.replace(/\r\n?/g, "\n"))));
}

// ================================================================ BlockNote → Markdown

const escapeMd = (text: string) => text.replace(/([\\`*_[\]<>])/g, "\\$1");

function styledMd(text: string, styles: unknown): string {
  if (!text) return "";
  const s = isRec(styles) ? styles : {};
  if (s.code) return "`" + text.replace(/`/g, "'") + "`";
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

function inlineMd(content: unknown): string {
  if (typeof content === "string") return escapeMd(content);
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      if (typeof c === "string") return escapeMd(c);
      if (!isRec(c)) return "";
      if (c.type === "text") return styledMd(String(c.text ?? ""), c.styles);
      if (c.type === "link") return `[${inlineMd(c.content)}](${String(c.href ?? "")})`;
      if (c.type === "mention" && isRec(c.props)) {
        const id = String(c.props.userId ?? "");
        const name = String(c.props.name ?? "")
          .replace(/[[\]\n]/g, " ")
          .trim();
        return UUID.test(id) ? `[@${name}](mention:${id})` : `@${name}`;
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
  toggleListItem: "спойлер",
};

function deepText(block: Block): string {
  const own = TEXT_TYPES.has(block.type) || block.type === "toggleListItem" ? blockText(block) : "";
  const inner = (Array.isArray(block.children) ? block.children : []).map(deepText).filter(Boolean);
  return [own, ...inner].filter(Boolean).join(" / ");
}

/** Строка-метка блока, которого нет в Markdown: что это и что внутри. */
function placeholder(block: Block): string {
  const props = isRec(block.props) ? block.props : {};
  const label = BLOCK_LABEL[block.type] ?? block.type;
  const name = [props.name, props.caption, props.title]
    .filter((v): v is string => typeof v === "string" && !!v.trim())
    .join(", ");
  const text = deepText(block);
  const note = [label, name && `«${name}»`, text && `текст: ${text}`]
    .filter(Boolean)
    .join(" ")
    .replace(/[{}\n]/g, " ")
    .slice(0, 1500);
  return `{{block:${block.id} ${note}}}`;
}

function tableMd(content: unknown): string {
  if (!isRec(content) || !Array.isArray(content.rows)) return "";
  const rows = content.rows.map((row) => {
    const cells = isRec(row) && Array.isArray(row.cells) ? row.cells : [];
    return cells.map((cell) => {
      const inline = isRec(cell) && cell.type === "tableCell" ? cell.content : cell;
      return inlineMd(inline).replace(/\|/g, "\\|").replace(/\n/g, " ") || " ";
    });
  });
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? " ").join(" | ")} |`;
  return [
    line(rows[0]),
    `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
    ...rows.slice(1).map(line),
  ].join("\n");
}

function blocksMd(blocks: unknown, indent: string, out: string[]): void {
  if (!Array.isArray(blocks)) return;
  let number = 0;
  let previous = "";
  for (const raw of blocks) {
    if (!isRec(raw) || typeof raw.type !== "string") continue;
    const block = raw as unknown as Block;
    const props = isRec(block.props) ? block.props : {};
    const text = inlineMd(block.content);
    const multi = (prefix: string, body: string) =>
      body
        .split("\n")
        .map((l, i) => indent + (i === 0 ? prefix : " ".repeat(prefix.length)) + l)
        .join("\n");
    const isList = block.type.endsWith("ListItem") && block.type !== "toggleListItem";
    // Пустая строка между блоками; пункты одного списка — подряд.
    if (out.length > 0 && !(isList && previous === block.type)) out.push("");
    if (block.type !== "numberedListItem") number = 0;
    let childIndent = indent;
    switch (block.type) {
      case "paragraph":
        out.push(multi("", text.replace(/\n/g, "  \n")));
        break;
      case "heading":
        out.push(
          `${indent}${"#".repeat(Math.min(Math.max(Number(props.level) || 1, 1), 6))} ${text.replace(/\n/g, " ")}`,
        );
        break;
      case "quote":
        out.push(
          text
            .split("\n")
            .map((l) => `${indent}> ${l}`)
            .join("\n"),
        );
        break;
      case "bulletListItem":
        out.push(multi("- ", text));
        childIndent = indent + "  ";
        break;
      case "numberedListItem":
        number += 1;
        out.push(multi(`${number}. `, text));
        childIndent = indent + "   ";
        break;
      case "checkListItem":
        out.push(multi(props.checked ? "- [x] " : "- [ ] ", text));
        childIndent = indent + "  ";
        break;
      case "table":
        out.push(
          tableMd(block.content)
            .split("\n")
            .map((l) => indent + l)
            .join("\n"),
        );
        break;
      case "divider":
        out.push(`${indent}---`);
        break;
      default:
        // Блок со своими вложенными (колонки, спойлер) — одной меткой целиком.
        out.push(indent + placeholder(block));
        previous = block.type;
        continue;
    }
    previous = block.type;
    if (Array.isArray(block.children) && block.children.length > 0) {
      const inner: string[] = [];
      blocksMd(block.children, childIndent === indent ? indent + "  " : childIndent, inner);
      if (inner.length > 0) out.push(...inner);
    }
  }
}

/** Документ BlockNote → Markdown для агента. */
export function blocksToMarkdown(blocks: unknown): string {
  const out: string[] = [];
  blocksMd(blocks, "", out);
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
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

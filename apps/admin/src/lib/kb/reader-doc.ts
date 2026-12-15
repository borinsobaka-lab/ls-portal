/**
 * Документ статьи (BlockNote, массив блоков) для лёгкого показа без редактора
 * (components/kb/kb-reader.tsx): что показ умеет, нумерация списков, вложение
 * строчных стилей, безопасные ссылки, раскладка таблицы. Без React и без
 * кода BlockNote — правила сняты с его разметки (версия 0.56) и проверены
 * попиксельным сравнением с редактором «только для чтения».
 *
 * Чего показ не знает (новый блок, строчный элемент, стиль, непривычная
 * форма данных) — `readerProblem` называет причину, и документ показывает
 * прежний редактор: ни одна статья не должна потерять содержимое. Если и
 * редактор документ не открыл (блока нет в его схеме) — «мягкий» разбор
 * (`lenient`): незнакомый блок — абзацем с его текстом, незнакомый стиль
 * пропускается, вложенное остаётся.
 */

export type ReaderStyles = Record<string, unknown>;
export type ReaderText = { type: "text"; text: string; styles?: ReaderStyles };
export type ReaderLink = { type: "link"; href: string; content: ReaderText[] };
export type ReaderMention = { type: "mention"; props: { userId: string; name: string } };
export type ReaderInline = ReaderText | ReaderLink | ReaderMention;

export type ReaderBlock = {
  id?: string;
  type: string;
  props: Record<string, unknown>;
  /** Строчное содержимое текстового блока. */
  inline: ReaderInline[];
  /** Содержимое таблицы — как в документе. */
  table?: unknown;
  children: ReaderBlock[];
};

/** Блоки с текстом внутри. */
const TEXT_BLOCKS = new Set([
  "paragraph",
  "heading",
  "quote",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "toggleListItem",
]);
/** Блоки без текста: файлы, колонки, разделитель. */
const VOID_BLOCKS = new Set([
  "divider",
  "image",
  "video",
  "audio",
  "file",
  "pdf",
  "gallery",
  "embed",
  "columns",
  "column",
]);
const NEEDS_ID = new Set(["heading", "checkListItem", "toggleListItem"]);
const STYLE_KEYS = [
  "bold",
  "italic",
  "underline",
  "strike",
  "code",
  "textColor",
  "backgroundColor",
] as const;
const KNOWN_STYLES = new Set<string>(STYLE_KEYS);

export const isTextBlock = (type: string) => TEXT_BLOCKS.has(type);

class Unsupported extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Текст незнакомого строчного элемента — что удаётся достать (мягкий разбор). */
function looseText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.map(looseText).join("");
  if (!isRecord(raw)) return "";
  if (typeof raw.text === "string") return raw.text;
  return looseText(raw.content);
}

function normalizeText(raw: unknown, where: string, lenient: boolean): ReaderText {
  if (typeof raw === "string") return { type: "text", text: raw };
  if (!isRecord(raw) || raw.type !== "text" || typeof raw.text !== "string") {
    if (lenient) return { type: "text", text: looseText(raw) };
    throw new Unsupported(`строчный элемент в ${where}`);
  }
  let styles = raw.styles;
  if (styles !== undefined && !isRecord(styles)) {
    if (!lenient) throw new Unsupported(`стили в ${where}`);
    styles = undefined;
  }
  for (const key of Object.keys(styles ?? {})) {
    if (!KNOWN_STYLES.has(key) && !lenient) throw new Unsupported(`стиль «${key}»`);
  }
  return { type: "text", text: raw.text, styles: styles as ReaderStyles | undefined };
}

function normalizeInline(raw: unknown, where: string, lenient = false): ReaderInline[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === "string") return raw ? [{ type: "text", text: raw }] : [];
  if (!Array.isArray(raw)) {
    if (lenient) return normalizeInline(looseText(raw), where);
    throw new Unsupported(`содержимое ${where}`);
  }
  return raw.map((item): ReaderInline => {
    if (typeof item === "string") return { type: "text", text: item };
    if (!isRecord(item)) {
      if (lenient) return { type: "text", text: looseText(item) };
      throw new Unsupported(`строчный элемент в ${where}`);
    }
    if (item.type === "text") return normalizeText(item, where, lenient);
    if (item.type === "link" && (typeof item.href === "string" || !lenient)) {
      if (typeof item.href !== "string") throw new Unsupported("ссылка без адреса");
      const content =
        typeof item.content === "string"
          ? [{ type: "text" as const, text: item.content }]
          : Array.isArray(item.content)
            ? item.content.map((c) => normalizeText(c, "ссылке", lenient))
            : null;
      if (!content) {
        if (lenient) return { type: "text", text: item.href };
        throw new Unsupported("ссылка без текста");
      }
      return { type: "link", href: item.href, content };
    }
    if (item.type === "mention") {
      const props = isRecord(item.props) ? item.props : {};
      return {
        type: "mention",
        props: { userId: String(props.userId ?? ""), name: String(props.name ?? "") },
      };
    }
    if (lenient) return { type: "text", text: looseText(item) };
    throw new Unsupported(`строчный элемент «${String(item.type)}»`);
  });
}

/**
 * Мягкий разбор: что бы ни лежало в блоке, получается блок, который показ
 * нарисует, — незнакомое становится абзацем с текстом, вложенное остаётся.
 */
function looseBlock(raw: unknown, seq: { n: number }): ReaderBlock {
  const src = isRecord(raw) ? raw : { content: looseText(raw) };
  const children = Array.isArray(src.children)
    ? src.children.map((child) => looseBlock(child, seq))
    : [];
  const props = isRecord(src.props) ? src.props : {};
  const type = typeof src.type === "string" ? src.type : "paragraph";
  const known = TEXT_BLOCKS.has(type) || VOID_BLOCKS.has(type) || type === "table";
  const id = typeof src.id === "string" && src.id ? src.id : `reader-${(seq.n += 1)}`;
  const block: ReaderBlock = { id, type, props, inline: [], children };
  if (type === "table") {
    try {
      tableLayout(src.content);
      return { ...block, table: src.content };
    } catch {
      return { ...block, type: "paragraph", props: {} };
    }
  }
  if (VOID_BLOCKS.has(type)) return block;
  if (type === "heading") {
    const level = Number(props.level ?? 1);
    block.props = {
      ...props,
      level: Number.isInteger(level) && level >= 1 && level <= 6 ? level : 1,
    };
  }
  block.inline = normalizeInline(src.content, "блоке", true);
  return known ? block : { ...block, type: "paragraph", props: {} };
}

function normalizeBlock(raw: unknown): ReaderBlock {
  if (!isRecord(raw)) throw new Unsupported("блок не объект");
  const type = raw.type === undefined ? "paragraph" : raw.type;
  if (typeof type !== "string") throw new Unsupported("блок без типа");
  if (raw.props !== undefined && !isRecord(raw.props)) throw new Unsupported("свойства блока");
  if (raw.children !== undefined && !Array.isArray(raw.children)) {
    throw new Unsupported("вложенные блоки");
  }
  const block: ReaderBlock = {
    id: typeof raw.id === "string" ? raw.id : undefined,
    type,
    props: (raw.props as Record<string, unknown> | undefined) ?? {},
    inline: [],
    children: ((raw.children as unknown[] | undefined) ?? []).map((child) => normalizeBlock(child)),
  };
  // Якорь оглавления, своя отметка чек-листа и «раскрыт ли» держатся на id
  // блока: редактор выдаёт его сам, лёгкий показ — нет.
  if (!block.id && NEEDS_ID.has(type)) throw new Unsupported(`блок «${type}» без id`);
  if (TEXT_BLOCKS.has(type)) {
    block.inline = normalizeInline(raw.content, `блоке «${type}»`);
    if (type === "heading") {
      const level = block.props.level ?? 1;
      if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 6) {
        throw new Unsupported("уровень заголовка");
      }
    }
  } else if (type === "table") {
    tableLayout(raw.content);
    block.table = raw.content;
  } else if (!VOID_BLOCKS.has(type)) {
    throw new Unsupported(`блок «${type}»`);
  }
  return block;
}

/**
 * Документ для показа либо причина, по которой лёгкий показ его не берёт
 * (тогда — прежний редактор).
 */
export function readerDocument(
  doc: unknown,
): { ok: true; blocks: ReaderBlock[] } | { ok: false; problem: string } {
  try {
    if (doc === null || doc === undefined) return { ok: true, blocks: [] };
    if (!Array.isArray(doc)) throw new Unsupported("документ не список блоков");
    return { ok: true, blocks: doc.map((block) => normalizeBlock(block)) };
  } catch (e) {
    return { ok: false, problem: e instanceof Error ? e.message : "неизвестная ошибка" };
  }
}

/**
 * Документ «как получится» — когда его не взял ни лёгкий показ, ни редактор:
 * весь текст остаётся на экране, незнакомые блоки — абзацами.
 */
export function readerDocumentLoose(doc: unknown): ReaderBlock[] {
  const seq = { n: 0 };
  return Array.isArray(doc) ? doc.map((block) => looseBlock(block, seq)) : [];
}

/** Причина, по которой документ показывает прежний редактор; null — лёгкий показ справится. */
export function readerProblem(doc: unknown): string | null {
  const res = readerDocument(doc);
  return res.ok ? null : res.problem;
}

// --- Нумерация ------------------------------------------------------------------

/**
 * Номера пунктов нумерованного списка среди соседних блоков: первый в
 * цепочке — `start` (или 1), дальше по порядку; любой другой блок цепочку
 * рвёт. У остальных блоков — null.
 */
export function numberedIndexes(blocks: ReaderBlock[]): (number | null)[] {
  let prev: number | null = null;
  return blocks.map((b) => {
    if (b.type !== "numberedListItem") {
      prev = null;
      return null;
    }
    const start = Number(b.props.start);
    prev = prev === null ? (Number.isFinite(start) && start > 0 ? Math.floor(start) : 1) : prev + 1;
    return prev;
  });
}

// --- Строчное содержимое ------------------------------------------------------------

/** Схемы ссылок, которые пропускает редактор (TipTap Link). */
const LINK_SCHEMES = new Set([
  "http",
  "https",
  "ftp",
  "ftps",
  "mailto",
  "tel",
  "callto",
  "sms",
  "cid",
  "xmpp",
]);

/**
 * Адрес ссылки для показа — по правилу редактора: относительные (`/kb/…`,
 * `#id`) и разрешённые схемы — как есть, всё прочее (`javascript:`, `data:`,
 * `vbscript:`, и со вставленными пробелами и управляющими знаками) — пустой
 * адрес: ссылка остаётся текстом и никуда не ведёт.
 */
export function readerHref(href: string): string {
  // Браузер выбрасывает из адреса пробельные и управляющие знаки — «java\nscript:».
  const compact = Array.from(href)
    .filter((ch) => ch.charCodeAt(0) > 0x20)
    .join("");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)?.[1];
  if (!scheme) return href;
  return LINK_SCHEMES.has(scheme.toLowerCase()) ? href : "";
}

export type ReaderMark =
  | { kind: "bold" | "italic" | "underline" | "strike" | "code" }
  | { kind: "textColor" | "backgroundColor"; value: string }
  | { kind: "link"; href: string };

export type ReaderLeaf = { type: "text"; text: string } | ReaderMention;
export type ReaderMarkNode = { mark: ReaderMark; children: ReaderInlineNode[] };
export type ReaderInlineNode = ReaderLeaf | ReaderMarkNode;

const markKey = (m: ReaderMark) =>
  m.kind === "link" ? `link:${m.href}` : "value" in m ? `${m.kind}:${m.value}` : m.kind;

/** Стили фрагмента — в порядке вложения редактора: жирный снаружи, ссылка внутри. */
function marksOf(styles: ReaderStyles | undefined, href: string | null): ReaderMark[] {
  const out: ReaderMark[] = [];
  for (const key of STYLE_KEYS) {
    const value = styles?.[key];
    if (key === "textColor" || key === "backgroundColor") {
      if (typeof value === "string" && value && value !== "default") {
        out.push({ kind: key, value });
      }
    } else if (value === true) {
      out.push({ kind: key });
    }
  }
  if (href !== null) out.push({ kind: "link", href });
  return out;
}

/**
 * Строчное содержимое деревом стилей — как его рисует редактор: соседние
 * фрагменты с общим началом стилей лежат в одном элементе
 * (`<strong>a<em>b</em></strong>`), ссылка — внутри остальных.
 */
export function inlineTree(content: ReaderInline[]): ReaderInlineNode[] {
  const root: ReaderInlineNode[] = [];
  let open: { key: string; children: ReaderInlineNode[] }[] = [];
  const push = (marks: ReaderMark[], leaf: ReaderLeaf) => {
    let keep = 0;
    while (keep < open.length && keep < marks.length && open[keep].key === markKey(marks[keep])) {
      keep += 1;
    }
    open = open.slice(0, keep);
    for (const mark of marks.slice(keep)) {
      const node: ReaderMarkNode = { mark, children: [] };
      (open.length ? open[open.length - 1].children : root).push(node);
      open.push({ key: markKey(mark), children: node.children });
    }
    const target = open.length ? open[open.length - 1].children : root;
    const last = target[target.length - 1];
    if (leaf.type === "text" && last && "type" in last && last.type === "text") {
      last.text += leaf.text;
    } else {
      target.push(leaf.type === "text" ? { ...leaf } : leaf);
    }
  };
  for (const item of content) {
    if (item.type === "mention") push([], item);
    else if (item.type === "text") {
      if (item.text) push(marksOf(item.styles, null), { type: "text", text: item.text });
    } else {
      for (const part of item.content) {
        if (part.text) push(marksOf(part.styles, item.href), { type: "text", text: part.text });
      }
    }
  }
  return root;
}

/** Содержимое пусто или кончается переносом строки — редактор дописывает пустой перенос. */
export function needsTrailingBreak(content: ReaderInline[]): boolean {
  let lastText: string | null = "";
  let any = false;
  for (const item of content) {
    if (item.type === "mention") {
      any = true;
      lastText = null;
      continue;
    }
    const text = item.type === "text" ? item.text : item.content.map((c) => c.text).join("");
    if (!text) continue;
    any = true;
    lastText = text;
  }
  return !any || (lastText !== null && lastText.endsWith("\n"));
}

// --- Таблица ------------------------------------------------------------------------

export type ReaderCell = {
  header: boolean;
  colspan: number;
  rowspan: number;
  /** Ширины колонок ячейки из документа (атрибут `colwidth`). */
  colwidth: (number | null)[] | null;
  backgroundColor: string | null;
  textColor: string | null;
  textAlignment: string | null;
  content: ReaderInline[];
};
export type ReaderTable = {
  rows: ReaderCell[][];
  /** Ширины колонок (по первой строке); null — колонка без заданной ширины. */
  cols: (number | null)[];
  /** `width` (у всех колонок есть ширина) или `min-width` таблицы, px. */
  size: { width: number } | { minWidth: number };
};

const CELL_MIN_WIDTH = 120;

const color = (v: unknown) => (typeof v === "string" && v && v !== "default" ? v : null);
const span = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 1 ? v : 1);

/** Раскладка таблицы по содержимому блока; непривычная форма — исключение (страховка). */
export function tableLayout(content: unknown): ReaderTable {
  if (!isRecord(content) || !Array.isArray(content.rows)) throw new Unsupported("таблица");
  const headerRows = typeof content.headerRows === "number" ? content.headerRows : 0;
  const headerCols = typeof content.headerCols === "number" ? content.headerCols : 0;
  const widths = Array.isArray(content.columnWidths) ? (content.columnWidths as unknown[]) : [];
  // Сколько ещё строк колонка занята ячейкой, объединённой по вертикали выше.
  const busy: number[] = [];
  const rows = content.rows.map((row, r) => {
    if (!isRecord(row) || !Array.isArray(row.cells)) throw new Unsupported("строка таблицы");
    let column = 0;
    const cells = row.cells.map((raw, c): ReaderCell => {
      const cell = isRecord(raw) && raw.type === "tableCell" ? raw : null;
      if (isRecord(raw) && !cell) throw new Unsupported("ячейка таблицы");
      const props = cell && isRecord(cell.props) ? cell.props : {};
      const colspan = span(props.colspan);
      const rowspan = span(props.rowspan);
      while ((busy[column] ?? 0) > 0) column += 1;
      const own = Array.from({ length: colspan }, (_, i) => {
        const w = widths[column + i];
        return typeof w === "number" && w > 0 ? w : null;
      });
      for (let i = 0; i < colspan; i += 1) busy[column + i] = rowspan;
      column += colspan;
      return {
        // Заголовочная — по номеру ячейки в строке, как у редактора.
        header: r < headerRows || c < headerCols,
        colspan,
        rowspan,
        colwidth: own.some((w) => w !== null) ? own : null,
        backgroundColor: color(props.backgroundColor),
        textColor: color(props.textColor),
        textAlignment:
          typeof props.textAlignment === "string" && props.textAlignment !== "left"
            ? props.textAlignment
            : null,
        content: normalizeInline(cell ? cell.content : raw, "ячейке таблицы"),
      };
    });
    for (let i = 0; i < busy.length; i += 1) busy[i] = Math.max(0, (busy[i] ?? 0) - 1);
    return cells;
  });
  const cols = (rows[0] ?? []).flatMap((cell) => cell.colwidth ?? Array(cell.colspan).fill(null));
  const total = cols.reduce<number>((sum, w) => sum + (w ?? CELL_MIN_WIDTH), 0);
  return {
    rows,
    cols,
    size: cols.length > 0 && cols.every((w) => w !== null) ? { width: total } : { minWidth: total },
  };
}

// --- Свои блоки ---------------------------------------------------------------------

export type GalleryImage = { url: string; name: string };

/** Картинки блока «Картинки в ряд» — из его свойства `images` (JSON). */
export function parseGalleryImages(raw: unknown): GalleryImage[] {
  try {
    const list = JSON.parse(String(raw ?? "[]")) as unknown;
    return Array.isArray(list)
      ? list
          .filter((i): i is GalleryImage => !!i && typeof (i as GalleryImage).url === "string")
          .map((i) => ({ url: i.url, name: typeof i.name === "string" ? i.name : "" }))
      : [];
  } catch {
    return [];
  }
}
